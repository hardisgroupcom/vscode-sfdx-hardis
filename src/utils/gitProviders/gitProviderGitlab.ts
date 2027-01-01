import { GitProvider } from "./gitProvider";
import * as vscode from "vscode";
import { Gitlab } from "@gitbeaker/rest";
import type {
  MergeRequestSchemaWithBasicLabels,
  Camelize,
} from "@gitbeaker/rest";
import {
  CreateTokenOption,
  GoLive,
  ProviderDescription,
  PullRequest,
  PullRequestSearchResult,
  Job,
  JobStatus,
} from "./types";
import type { JobTiming, MajorBranchCheck } from "./types";
import { mapGitLabMergeStatus } from "./utils/mergeStatus";
import { isMajorBranchCheckName } from "../pipeline/jobKindUtils";
import { SecretsManager } from "../secretsManager";
import { GITLAB_CLI } from "./utils/gitlabCli";
import {
  forgetProviderCliToken,
  getCachedProviderCliToken,
  getProviderCliToken,
} from "./utils/providerCliToken";
import {
  ensureProviderCliLogin,
  getProviderCliTokenOrWarn,
  providerCliChoiceLabel,
  warnNoValidProviderCliLogin,
} from "./utils/providerCliSetup";
import { PROVIDER_ENV_VAR_NAMES } from "../envFileCredentials";
import { CacheManager } from "../cache-manager";
import { Logger } from "../../logger";
import {
  PROVIDER_BATCH_PROFILES,
  httpStatusOf,
  mapWithConcurrency,
  mapWithConcurrencySettled,
} from "../concurrency";
import { t } from "../../i18n/i18n";
import {
  promptForToken,
  showAuthFailureGuidance,
} from "../providerCredentials";

export class GitProviderGitlab extends GitProvider {
  // gitbeaker paginates until exhaustion unless it is told otherwise
  private static readonly MERGED_MR_MAX_PAGES = 5;
  // Pipelines of a branch read for its deployment arrow and its deployment check: enough to reach
  // the last deployment behind two weeks of nightly checks and merge request pipelines
  private static readonly BRANCH_PIPELINES_PAGE_SIZE = 20;
  // Commit statuses looked up at once, for each major branch of the diagram
  private static readonly STATUS_LOOKUP_BATCH_SIZE = 10;
  // A merge request is updated when it is merged, but branches live long and clocks drift, so the
  // time bound is widened before it is used
  private static readonly MR_WINDOW_MARGIN_DAYS = 7;
  // Is a commit status a GitLab job, by status id: see isGitlabJob
  private gitlabJobByStatusId: Map<number, Promise<boolean>> | undefined;

  /**
   * The oldest date among a set of commits, widened by a margin, or undefined when none of them
   * carries a usable date. Bounds a merge request listing in time instead of walking the whole
   * merged history of a branch.
   */
  private oldestCommitDateWithMargin(commits: any[]): Date | undefined {
    const times = (commits || [])
      .map((commit) =>
        new Date(
          commit?.committedDate ||
            commit?.committed_date ||
            commit?.createdAt ||
            commit?.created_at ||
            "",
        ).getTime(),
      )
      .filter((time) => !isNaN(time));
    if (times.length === 0) {
      return undefined;
    }
    return new Date(
      Math.min(...times) -
        GitProviderGitlab.MR_WINDOW_MARGIN_DAYS * 24 * 60 * 60 * 1000,
    );
  }

  gitlabClient: InstanceType<typeof Gitlab> | null = null;
  gitlabProjectPath: string | null = null;
  gitlabProjectId: number | null = null;
  secretTokenIdentifier: string = "";
  // Connected with the login of the GitLab CLI (glab) rather than with a stored token
  private usesCli = false;
  // GitLab refused the token during the last access check
  private tokenRefused = false;

  getCreateTokenOptions(): CreateTokenOption[] {
    if (!this.repoInfo?.host) {
      return [];
    }
    return [
      {
        id: "pat",
        label: t("createGitlabPat"),
        url: `https://${this.repoInfo.host}/-/user_settings/personal_access_tokens?name=sfdx-hardis&scopes=api,read_user,read_repository,write_repository`,
        scopesHint: "api, read_user, read_repository, write_repository",
      },
    ];
  }

  async authenticate(): Promise<boolean | null> {
    const tokenLabel = t("gitAuthToken");
    const cliLabel = await providerCliChoiceLabel(GITLAB_CLI);
    const choice = await vscode.window.showInformationMessage(
      t("gitAuthMethod", { provider: "GitLab" }),
      {
        modal: true,
        detail: t("gitAuthMethodDetail", {
          cliName: GITLAB_CLI.name,
          company: GITLAB_CLI.company,
        }),
      },
      cliLabel,
      tokenLabel,
    );
    if (choice === cliLabel) {
      return (await ensureProviderCliLogin(GITLAB_CLI, this.cliTarget()))
        ? await this.authenticateWithCli()
        : null;
    }
    return choice === tokenLabel ? await this.authenticateWithToken() : null;
  }

  /**
   * The token the commands run from the extension get, when the provider is connected with the
   * GitLab CLI login (collectProviderCredentialEnvVars). Null otherwise.
   */
  async getNativeSessionToken(): Promise<string | null> {
    if (!this.isActive || !this.usesCli) {
      return null;
    }
    return (await getProviderCliToken(GITLAB_CLI, this.cliTarget())).token;
  }

  async disconnect(): Promise<void> {
    // GitLab uses PAT tokens stored in secrets
    // Delete the stored token
    if (this.secretTokenIdentifier) {
      try {
        await SecretsManager.deleteSecret(this.secretTokenIdentifier);
      } catch {
        // Ignore if secret doesn't exist
      }
    } else if (this.repoInfo?.host) {
      // Fallback if secretTokenIdentifier wasn't set
      const hostKey = this.repoInfo.host.replace(/\./g, "_").toUpperCase();
      try {
        await SecretsManager.deleteSecret(`${hostKey}_TOKEN`);
      } catch {
        // Ignore if secret doesn't exist
      }
    }

    await SecretsManager.deleteSecret(this.hostKey + "_GITLAB_CLI_AUTH").catch(
      () => {},
    );
    if (this.repoInfo?.host) {
      forgetProviderCliToken(GITLAB_CLI, this.cliTarget());
    }
    this.usesCli = false;

    // Drop the cached project id (computed from host + path, both still set here)
    // so a future reconnect re-validates instead of trusting a stale entry.
    if (this.gitlabProjectPath) {
      await CacheManager.delete("orgs", this.gitlabProjectIdCacheKey());
    }

    this.gitlabClient = null;
    this.gitlabProjectPath = null;
    this.gitlabProjectId = null;
    this.isActive = false;
    Logger.log(
      `Disconnected from GitLab (${this.repoInfo?.host || "unknown host"})`,
    );
    await super.disconnect();
  }

  describeGitProvider(): ProviderDescription {
    return {
      providerLabel: "GitLab",
      pullRequestLabel: t("mergeRequestLabel"),
      pullRequestsWebUrl: this.repoInfo?.webUrl
        ? `${this.repoInfo.webUrl}/-/merge_requests`
        : "",
    };
  }

  async initialize() {
    // Check if we have info to connect to Gitlab using Gitbeaker
    this.isActive = false;
    this.secretTokenIdentifier = this.hostKey + "_TOKEN";
    this.usesCli = !!(await SecretsManager.getSecret(
      this.hostKey + "_GITLAB_CLI_AUTH",
    ));
    const resolvedToken = this.usesCli
      ? undefined
      : await SecretsManager.resolveSecret(
          this.secretTokenIdentifier,
          PROVIDER_ENV_VAR_NAMES.gitlabToken,
        );
    const gitlabToken =
      this.usesCli && this.repoInfo?.host
        ? await getProviderCliTokenOrWarn(GITLAB_CLI, this.cliTarget(), () =>
            this.authenticateWithCli(),
          )
        : resolvedToken?.value;
    if (gitlabToken && this.repoInfo?.host && this.repoInfo?.remoteUrl) {
      const host =
        this.repoInfo.host === "gitlab.com"
          ? "https://gitlab.com"
          : `https://${this.repoInfo.host}`;
      this.gitlabClient = this.usesCli
        ? this.createCliClient(host)
        : new Gitlab({
            host: host,
            token: gitlabToken,
          });
      // Extract project path from current git remote url, supporting nested groups
      // Examples:
      // - https://gitlab.com/group/project.git => group/project
      // - git@gitlab.com:group/project.git => group/project
      // - https://gitlab.hardis-group.com/busalesforce/hardis-group-interne/hardis-sfdx-official => busalesforce/hardis-group-interne/hardis-sfdx-official
      // - git@gitlab.hardis-group.com:busalesforce/hardis-group-interne/hardis-sfdx-official.git => busalesforce/hardis-group-interne/hardis-sfdx-official

      const remoteUrl = this.repoInfo.remoteUrl;

      // Match both SSH and HTTPS, with or without .git, and support nested groups
      // SSH: git@gitlab.com:group/subgroup/project.git
      // HTTPS: https://gitlab.com/group/subgroup/project.git
      // HTTPS (no .git): https://gitlab.hardis-group.com/busalesforce/hardis-group-interne/hardis-sfdx-official
      const sshMatch = remoteUrl.match(/^git@[^:]+:([^ ]+?)(\.git)?$/);
      const httpsMatch = remoteUrl.match(/^https?:\/\/[^/]+\/(.+?)(\.git)?$/);

      if (sshMatch && sshMatch[1]) {
        this.gitlabProjectPath = sshMatch[1];
      } else if (httpsMatch && httpsMatch[1]) {
        this.gitlabProjectPath = httpsMatch[1];
      } else {
        this.gitlabProjectPath = null;
      }
      if (this.gitlabProjectPath) {
        await this.resolveGitlabAccess();
      } else {
        Logger.log(
          `Could not extract GitLab project path from remote URL: ${this.repoInfo.remoteUrl}`,
        );
      }
      if (!this.isActive && this.usesCli && this.tokenRefused) {
        void warnNoValidProviderCliLogin(GITLAB_CLI, this.cliTarget(), () =>
          this.authenticateWithCli(),
        );
      } else if (!this.isActive) {
        await showAuthFailureGuidance({
          providerName: "GitLab",
          guidance: t("gitlabAuthInfo"),
          retry: () => this.reauthenticateAndRefresh(),
          docUrl:
            "https://docs.gitlab.com/user/profile/personal_access_tokens/",
          onlyIfPipelineConfigured: true,
          credentialSource: resolvedToken?.source,
        });
      }
    }
  }

  private async authenticateWithCli(): Promise<boolean> {
    // Only the choice is stored, the token stays in glab
    await SecretsManager.setSecret(this.hostKey + "_GITLAB_CLI_AUTH", "true");
    await SecretsManager.deleteSecret(this.hostKey + "_TOKEN").catch(() => {});
    await this.initialize();
    return this.isActive;
  }

  private async authenticateWithToken(): Promise<boolean | null> {
    const token = await promptForToken({
      providerLabel: "GitLab",
      inputPrompt: t("gitlabEnterPAT"),
      createTokenOptions: this.getCreateTokenOptions(),
    });
    if (!token) {
      return null;
    }
    await SecretsManager.setSecret(this.secretTokenIdentifier, token);
    await SecretsManager.deleteSecret(this.hostKey + "_GITLAB_CLI_AUTH").catch(
      () => {},
    );
    await this.initialize();
    return this.isActive;
  }

  /**
   * GitLab client authenticated with the glab login. The token of a browser login is only accepted
   * as a Bearer token, like a personal access token can be. It expires: the current one is asked
   * for at each call. When GitLab refuses it (401: revoked, or glab logged in again since), glab is
   * asked again once and the request is sent again with the new token.
   */
  private createCliClient(host: string): InstanceType<typeof Gitlab> {
    const client = new Gitlab({
      host: host,
      oauthToken: async () =>
        (await getProviderCliToken(GITLAB_CLI, this.cliTarget())).token || "",
    });
    for (const resource of Object.values(client) as any[]) {
      const requester = resource?.requester;
      for (const method of ["get", "post", "put", "patch", "delete"]) {
        const send = requester?.[method];
        if (!send) {
          continue;
        }
        requester[method] = async (...args: unknown[]) => {
          const used = getCachedProviderCliToken(GITLAB_CLI, this.cliTarget());
          try {
            return await send(...args);
          } catch (e) {
            if (httpStatusOf(e) !== 401) {
              throw e;
            }
            const { token } = await getProviderCliToken(
              GITLAB_CLI,
              this.cliTarget(),
              { refresh: true },
            );
            if (!token || token === used) {
              throw e;
            }
            return await send(...args);
          }
        };
      }
    }
    return client;
  }

  private cliTarget(): { host: string } {
    return { host: this.repoInfo?.host || "gitlab.com" };
  }

  // Cache key for the (stable) GitLab project id, scoped to host + project path.
  // Stored in the long-lived "orgs" cache section so it survives hard refreshes;
  // it is self-healed by the background re-validation on each initialize().
  private gitlabProjectIdCacheKey(): string {
    return `gitlabProjectId:${this.repoInfo?.host}:${this.gitlabProjectPath}`;
  }

  // Validate the GitLab token and resolve the project id. The token is ALWAYS
  // re-checked (Users.showCurrentUser) so isActive reflects whether the token is
  // still valid on every init. The project id is stable, so when it is cached we
  // skip the extra Projects.show lookup; otherwise both calls run in parallel
  // (≈halves cold init time) and the resolved id is cached for next time.
  private async resolveGitlabAccess(): Promise<boolean> {
    if (!this.gitlabClient || !this.gitlabProjectPath) {
      return false;
    }
    this.tokenRefused = false;
    const cacheKey = this.gitlabProjectIdCacheKey();
    const cachedProjectId = CacheManager.get<number>("orgs", cacheKey);
    const PROJECT_ID_TTL_MS = 1000 * 60 * 60 * 24 * 30; // 30 days
    try {
      if (cachedProjectId) {
        // Project id known — only verify the token is still valid.
        const currentUser = await this.gitlabClient.Users.showCurrentUser();
        await this.logApiCall("Users.showCurrentUser", {
          caller: "initialize",
        });
        if (!currentUser || !currentUser.id) {
          Logger.log(
            `Gitlab authentication failed: could not fetch current user with provided token.`,
          );
          // Token no longer valid — drop the cached id so a later init re-resolves.
          await CacheManager.delete("orgs", cacheKey);
          return false;
        }
        this.gitlabProjectId = cachedProjectId;
        this.isActive = true;
        // Refresh the cache TTL while the token remains valid.
        await CacheManager.set(
          "orgs",
          cacheKey,
          cachedProjectId,
          PROJECT_ID_TTL_MS,
        );
        return true;
      }

      // No cached project id: validate the token and resolve the project id in
      // parallel, distinguishing "invalid token" from "no access to project".
      const [userResult, projectResult] = await Promise.allSettled([
        this.gitlabClient.Users.showCurrentUser(),
        this.gitlabClient.Projects.show(this.gitlabProjectPath),
      ]);
      await this.logApiCall("Users.showCurrentUser", { caller: "initialize" });
      await this.logApiCall("Projects.show", { caller: "initialize" });
      const currentUser =
        userResult.status === "fulfilled" ? userResult.value : null;
      this.tokenRefused =
        userResult.status === "rejected" &&
        httpStatusOf(userResult.reason) === 401;
      const project =
        projectResult.status === "fulfilled" ? projectResult.value : null;
      if (!currentUser || !currentUser.id) {
        Logger.log(
          `Gitlab authentication failed: could not fetch current user with provided token.`,
        );
        return false;
      }
      if (!project || !project.id) {
        // Token is valid but the user cannot access this project.
        Logger.log(
          `Gitlab authentication succeeded, but project '${this.gitlabProjectPath}' is not accessible with this token (insufficient access or wrong path).`,
        );
        return false;
      }
      this.gitlabProjectId = project.id;
      this.isActive = true;
      await CacheManager.set("orgs", cacheKey, project.id, PROJECT_ID_TTL_MS);
      return true;
    } catch (err) {
      this.tokenRefused = httpStatusOf(err) === 401;
      Logger.log(`Gitlab access check failed: ${String(err)}`);
      return false;
    }
  }

  getNameForPullRequest(): string {
    return "Merge Request";
  }

  async listOpenPullRequests(): Promise<PullRequest[]> {
    if (!this.gitlabClient || !this.gitlabProjectId) {
      return [];
    }
    const mergeRequests = await this.gitlabClient!.MergeRequests.all({
      projectId: this.gitlabProjectId!,
      state: "opened",
      perPage: 100,
    });
    await this.logApiCall("MergeRequests.all", {
      caller: "listOpenPullRequests",
      state: "opened",
    });
    return await this.convertAndCollectJobsList(mergeRequests, {
      withJobs: true,
    });
  }

  async getPullRequestByNumber(
    number: number,
    options?: { withJobs?: boolean },
  ): Promise<PullRequest | null> {
    if (!this.gitlabClient || !this.gitlabProjectId) {
      return null;
    }
    try {
      const mergeRequest = await this.gitlabClient.MergeRequests.show(
        this.gitlabProjectId,
        number,
      );
      await this.logApiCall("MergeRequests.show", {
        caller: "getPullRequestByNumber",
        number,
      });
      const converted = await this.convertAndCollectJobsList(
        [mergeRequest as any],
        { withJobs: options?.withJobs === true },
      );
      return converted[0] || null;
    } catch (err) {
      Logger.log(`Error fetching MR !${number}: ${String(err)}`);
      return null;
    }
  }

  /**
   * GitLab searches the title and the description of the merge requests on its side. The request
   * carries no state: the API takes a single one, and both the opened and the merged ones are
   * wanted, so the closed and locked ones are dropped here.
   */
  async searchPullRequests(
    query: string,
    options?: { limit?: number },
  ): Promise<PullRequestSearchResult | null> {
    if (!this.gitlabClient || !this.gitlabProjectId) {
      return null;
    }
    const limit = this.searchLimit(options);
    const text = String(query || "").trim();
    if (!text) {
      return { pullRequests: [], truncated: false };
    }
    try {
      const mergeRequests = await this.gitlabClient.MergeRequests.all({
        projectId: this.gitlabProjectId,
        search: text,
        // Not in the gitbeaker types, sent to the API as it is
        in: "title,description",
        orderBy: "updated_at",
        sort: "desc",
        // Twice the limit, because the closed ones are only dropped once they are received
        perPage: Math.min(limit * 2, 100),
        // gitbeaker walks every page unless it is told not to
        maxPages: 1,
      } as any);
      await this.logApiCall("MergeRequests.all", {
        caller: "searchPullRequests",
        in: "title,description",
        limit,
      });
      const kept: any[] = (mergeRequests || []).filter(
        (mergeRequest: any) =>
          mergeRequest?.state === "opened" || mergeRequest?.state === "merged",
      );
      return this.buildSearchResult(
        await this.convertAndCollectJobsList(kept, { withJobs: false }),
        limit,
      );
    } catch (err) {
      Logger.log(`Error searching GitLab Merge Requests: ${String(err)}`);
      return { pullRequests: [], truncated: false };
    }
  }

  async getActivePullRequestFromBranch(
    branchName: string,
  ): Promise<PullRequest | null> {
    if (!this.gitlabClient || !this.gitlabProjectId) {
      return null;
    }
    try {
      const mergeRequests = await this.gitlabClient.MergeRequests.all({
        projectId: this.gitlabProjectId,
        sourceBranch: branchName,
        state: "opened",
        perPage: 2,
        orderBy: "updated_at",
        sort: "desc",
      });
      await this.logApiCall("MergeRequests.all", {
        caller: "getActivePullRequestFromBranch",
        sourceBranch: branchName,
        state: "opened",
      });
      if (!mergeRequests || mergeRequests.length === 0) {
        return null;
      }
      const converted = await this.convertAndCollectJobsList(mergeRequests, {
        withJobs: true,
      });
      return converted[0] || null;
    } catch (err) {
      Logger.log(
        `Error fetching active MR for branch ${branchName}: ${String(err)}`,
      );
      return null;
    }
  }

  // The goal if this method is to list all MRs that have been merged in branch name, but also those who has been merged in branches at previous level
  // For example, on a pipeline integ -> uat -> preprod -> prod
  // If we call this method with branch name uat, we need to have the MRs merged in uat, but also the MRs merged to integ (whose commits are present in uat) since the last MR merged between uat and preprod
  async listPullRequestsInBranchSinceLastMerge(
    currentBranchName: string, // ex: uat
    targetBranchName: string, // ex: preprod
    childBranchesNames: string[], // ex: [integ]
  ): Promise<PullRequest[]> {
    if (!this.gitlabClient || !this.gitlabProjectId) {
      return [];
    }

    try {
      // Step 1: Find the last merge from currentBranch to targetBranch
      const lastMergeToTarget = await this.findLastMergedMR(
        currentBranchName,
        targetBranchName,
      );

      // Step 2: Get all commits in currentBranch since that merge (or all if no previous merge)
      const commitsSinceLastMerge = await this.getCommitsSinceLastMerge(
        currentBranchName,
        lastMergeToTarget,
      );

      if (commitsSinceLastMerge.length === 0) {
        return [];
      }

      // Create a Set of commit SHAs for fast lookup
      const commitSHAs = new Set(commitsSinceLastMerge.map((c) => c.id));

      // Step 3-6: Get merged MRs targeting currentBranch and child branches,
      // keep those whose merge commit belongs to our commit list, dedupe, convert
      const allBranches = [currentBranchName, ...childBranchesNames];
      return await this.collectMergedMRsForCommits(
        allBranches,
        commitSHAs,
        this.oldestCommitDateWithMargin(commitsSinceLastMerge),
      );
    } catch (err) {
      Logger.log(
        `Error in listPullRequestsInBranchSinceLastMerge: ${String(err)}`,
      );
      return [];
    }
  }

  async getBranchLatestCommitId(
    branchName: string,
  ): Promise<string | undefined> {
    if (!this.gitlabClient || !this.gitlabProjectId) {
      return undefined;
    }
    try {
      const branch = await this.gitlabClient.Branches.show(
        this.gitlabProjectId,
        branchName,
      );
      await this.logApiCall("Branches.show", {
        caller: "getBranchLatestCommitId",
        branch: branchName,
      });
      return (branch as any)?.commit?.id;
    } catch (err) {
      Logger.log(
        `Error fetching latest commit for branch ${branchName}: ${String(err)}`,
      );
      return undefined;
    }
  }

  /**
   * Lists the go lives (merges into a top branch such as main/prod), most recent
   * first. Each merged MR into the branch is a go live; only the merge commit and
   * a few display fields are returned (no MR contents).
   */
  async fetchGoLives(branchName: string): Promise<GoLive[]> {
    if (!this.gitlabClient || !this.gitlabProjectId) {
      return [];
    }
    try {
      const mergedMRs = await this.gitlabClient.MergeRequests.all({
        projectId: this.gitlabProjectId,
        targetBranch: branchName,
        state: "merged",
        orderBy: "updated_at",
        sort: "desc",
        perPage: 100,
        maxPages: 1,
      });
      await this.logApiCall("MergeRequests.all", {
        caller: "fetchGoLives",
        targetBranch: branchName,
      });
      return mergedMRs
        .map((mr: any) => {
          const id = String(mr.mergeCommitSha || mr.merge_commit_sha || "");
          return {
            id,
            prNumber: mr.iid,
            title: mr.title,
            mergeDate: mr.mergedAt || mr.merged_at || mr.updatedAt,
            webUrl: mr.webUrl || mr.web_url || "",
          };
        })
        .filter((g) => g.id);
    } catch (err) {
      Logger.log(`Error fetching GitLab go lives: ${String(err)}`);
      return [];
    }
  }

  /**
   * Lists the Merge Requests carried by a specific go live (merge commit
   * `mergeCommitSha`) into a top branch. Commits introduced by the go live are
   * those reachable from the merge commit but not from its first parent (the
   * mainline before the go live), so other go lives are excluded.
   */
  async listPullRequestsInGoLive(
    branchName: string,
    childBranchesNames: string[],
    mergeCommitSha: string,
  ): Promise<PullRequest[]> {
    if (!this.gitlabClient || !this.gitlabProjectId || !mergeCommitSha) {
      return [];
    }

    // Return the cached result: a given go live never changes
    const cacheKey = this.getLatestMergeCacheKey(
      branchName,
      childBranchesNames,
      mergeCommitSha,
    );
    const cached = this.getCachedLatestMergePrs(cacheKey);
    if (cached) {
      return cached;
    }

    try {
      // Step 1: Resolve the merge commit's first parent (the mainline before the
      // go live). Without it we cannot bound the go live, so bail out rather than
      // over-reporting every merged MR.
      let firstParent: string | undefined;
      try {
        const mergeCommit = await this.gitlabClient.Commits.show(
          this.gitlabProjectId,
          mergeCommitSha,
        );
        await this.logApiCall("Commits.show", {
          caller: "listPullRequestsInGoLive",
          sha: mergeCommitSha,
        });
        const parentIds =
          (mergeCommit as any).parent_ids ||
          (mergeCommit as any).parentIds ||
          [];
        firstParent = parentIds[0];
      } catch (err) {
        Logger.log(
          `Error fetching merge commit ${mergeCommitSha}: ${String(err)}`,
        );
      }
      if (!firstParent) {
        return [];
      }

      // Step 2: Commits introduced by the go live (straight diff
      // firstParent..mergeCommit)
      const comparison = await this.gitlabClient.Repositories.compare(
        this.gitlabProjectId,
        firstParent,
        mergeCommitSha,
        { straight: true },
      );
      await this.logApiCall("Repositories.compare", {
        caller: "listPullRequestsInGoLive",
        from: firstParent,
        to: mergeCommitSha,
      });
      const comparedCommits: any[] = (comparison as any).commits || [];
      if (comparedCommits.length === 0) {
        return [];
      }
      const commitSHAs = new Set<string>(
        comparedCommits.map((c) => c.id as string),
      );
      // The merge commit itself may not be part of the compare result, so add it
      // so the go-live promotion MR matches too.
      commitSHAs.add(mergeCommitSha);

      // Step 3-5: same matching as listPullRequestsInBranchSinceLastMerge
      const allBranches = [branchName, ...childBranchesNames];
      const result = await this.collectMergedMRsForCommits(
        allBranches,
        commitSHAs,
        this.oldestCommitDateWithMargin(comparedCommits),
      );
      this.setCachedLatestMergePrs(cacheKey, result);
      return result;
    } catch (err) {
      Logger.log(`Error in listPullRequestsInGoLive: ${String(err)}`);
      return [];
    }
  }

  /**
   * Shared tail of the "MRs in branch" queries: fetch all merged MRs targeting
   * each branch in `allBranches`, keep those whose merge (or last) commit SHA is
   * part of `commitSHAs`, dedupe by MR iid and convert to the common PullRequest
   * shape.
   */
  private async collectMergedMRsForCommits(
    allBranches: string[],
    commitSHAs: Set<string>,
    // Oldest commit of the window: the listing is bounded to the merge requests updated since
    // then rather than walking the whole merged history of the branch
    updatedAfter?: Date,
  ): Promise<PullRequest[]> {
    const mrResults = await mapWithConcurrency(
      allBranches,
      async (branchName) =>
        await this.fetchMergedMergeRequestsRaw(
          branchName,
          updatedAfter,
          "collectMergedMRsForCommits",
        ),
      PROVIDER_BATCH_PROFILES.gitlab,
    );
    const allMergedMRs: Array<
      | MergeRequestSchemaWithBasicLabels
      | Camelize<MergeRequestSchemaWithBasicLabels>
    > = mrResults.flat();

    const relevantMRs = allMergedMRs.filter((mr) => {
      const mergeCommitSha = (mr.mergeCommitSha || mr.merge_commit_sha) as
        | string
        | undefined;
      if (mergeCommitSha && commitSHAs.has(mergeCommitSha)) {
        return true;
      }
      // Also check if the MR's SHA (last commit before merge) is in our commits
      const sha = mr.sha as string | undefined;
      if (sha && commitSHAs.has(sha)) {
        return true;
      }
      return false;
    });

    const uniqueMRsMap = new Map<number, (typeof relevantMRs)[0]>();
    for (const mr of relevantMRs) {
      if (mr.iid && !uniqueMRsMap.has(mr.iid)) {
        uniqueMRsMap.set(mr.iid, mr);
      }
    }
    const uniqueMRs = Array.from(uniqueMRsMap.values());

    return await this.convertAndCollectJobsList(uniqueMRs, {
      withJobs: false,
    });
  }

  async listMergedPullRequestsIntoBranch(
    targetBranchName: string,
    updatedAfter?: Date,
  ): Promise<PullRequest[]> {
    if (!this.gitlabClient || !this.gitlabProjectId) {
      return [];
    }
    const merged = await this.fetchMergedMergeRequestsRaw(
      targetBranchName,
      updatedAfter,
      "listMergedPullRequestsIntoBranch",
    );
    return await this.convertAndCollectJobsList(merged, { withJobs: false });
  }

  /**
   * The merged merge requests targeting one branch, updated since `updatedAfter`. Never throws:
   * a branch that cannot be read is an empty list and a log line.
   */
  private async fetchMergedMergeRequestsRaw(
    branchName: string,
    updatedAfter: Date | undefined,
    caller: string,
  ): Promise<
    Array<
      | MergeRequestSchemaWithBasicLabels
      | Camelize<MergeRequestSchemaWithBasicLabels>
    >
  > {
    try {
      const mergedMRs = await this.gitlabClient!.MergeRequests.all({
        projectId: this.gitlabProjectId!,
        targetBranch: branchName,
        state: "merged",
        perPage: 100,
        // gitbeaker walks EVERY page by default: on a project with hundreds of merged merge
        // requests that pulled the whole history of the branch to keep the handful that
        // belong to the window. The window is bounded in time, and the number of pages is
        // capped so a busy branch cannot turn into an unbounded crawl.
        maxPages: GitProviderGitlab.MERGED_MR_MAX_PAGES,
        ...(updatedAfter ? { updatedAfter: updatedAfter.toISOString() } : {}),
      });
      await this.logApiCall("MergeRequests.all", {
        caller,
        action: "fetchMergedMRs",
        targetBranch: branchName,
        updatedAfter: updatedAfter?.toISOString(),
      });
      return mergedMRs;
    } catch (err) {
      Logger.log(
        `Error fetching merged MRs for branch ${branchName}: ${String(err)}`,
      );
      return [];
    }
  }

  /**
   * Find the last merge request that was merged from sourceBranch to targetBranch
   */
  private async findLastMergedMR(
    sourceBranch: string,
    targetBranch: string,
  ): Promise<
    | MergeRequestSchemaWithBasicLabels
    | Camelize<MergeRequestSchemaWithBasicLabels>
    | null
  > {
    try {
      const mergedMRs = await this.gitlabClient!.MergeRequests.all({
        projectId: this.gitlabProjectId!,
        sourceBranch: sourceBranch,
        targetBranch: targetBranch,
        state: "merged",
        orderBy: "updated_at",
        sort: "desc",
        perPage: 1,
        maxPages: 1,
      });
      await this.logApiCall("MergeRequests.all", {
        caller: "findLastMergedMR",
        sourceBranch,
        targetBranch,
      });

      return mergedMRs.length > 0 ? mergedMRs[0] : null;
    } catch (err) {
      Logger.log(
        `Error finding last merged MR from ${sourceBranch} to ${targetBranch}: ${String(err)}`,
      );
      return null;
    }
  }

  // Pages of commits asked together: enough to cut the wait, few enough not to be throttled
  private static readonly COMMIT_PAGES_AT_ONCE = 4;
  // 20,000 commits: far beyond any real window, only there so a provider that never returns a
  // short page cannot make this loop forever
  private static readonly COMMIT_MAX_PAGES = 200;

  /**
   * Get all commits in the branch since the last merge (or all commits if no previous merge)
   */
  private async getCommitsSinceLastMerge(
    branchName: string,
    lastMerge:
      | MergeRequestSchemaWithBasicLabels
      | Camelize<MergeRequestSchemaWithBasicLabels>
      | null,
  ): Promise<any[]> {
    try {
      const options: any = {
        refName: branchName,
        perPage: 100,
      };

      // If there was a previous merge, get commits since that merge commit
      if (lastMerge) {
        const mergeCommitSha =
          lastMerge.mergeCommitSha || lastMerge.merge_commit_sha;
        if (mergeCommitSha) {
          // Get commits since the merge commit
          options.since = lastMerge.mergedAt || lastMerge.merged_at;
        }
      }

      // gitbeaker walks the pages one after the other, and a window can hold a thousand commits
      // (a branch never merged as a whole into its target, as with promotion branches, has no
      // "since"): ten round trips in a row before anything else can start. The pages are
      // independent, so they are read a few at a time, until one comes back incomplete.
      const perPage = options.perPage;
      const commits: any[] = [];
      // Most windows fit in one page: it is asked alone, and the waves only start after a
      // full one
      const firstPage = await this.gitlabClient!.Commits.all(
        this.gitlabProjectId!,
        { ...options, page: 1, maxPages: 1 },
      );
      commits.push(...(Array.isArray(firstPage) ? firstPage : []));
      let nextPage = 2;
      let lastPageReached = commits.length < perPage;
      while (
        !lastPageReached &&
        nextPage <= GitProviderGitlab.COMMIT_MAX_PAGES
      ) {
        const pageNumbers = Array.from(
          { length: GitProviderGitlab.COMMIT_PAGES_AT_ONCE },
          (_unused, index) => nextPage + index,
        );
        const pages = await Promise.all(
          pageNumbers.map((page) =>
            this.gitlabClient!.Commits.all(this.gitlabProjectId!, {
              ...options,
              page,
              maxPages: 1,
            }),
          ),
        );
        for (const page of pages) {
          const pageCommits = Array.isArray(page) ? page : [];
          commits.push(...pageCommits);
          if (pageCommits.length < perPage) {
            lastPageReached = true;
          }
        }
        nextPage += GitProviderGitlab.COMMIT_PAGES_AT_ONCE;
      }
      await this.logApiCall("Commits.all", {
        caller: "getCommitsSinceLastMerge",
        ...options,
      });

      return commits;
    } catch (err) {
      Logger.log(
        `Error fetching commits for branch ${branchName}: ${String(err)}`,
      );
      return [];
    }
  }

  // Batch helper: convert an array of raw merge requests and enrich each with jobs
  private async convertAndCollectJobsList(
    rawMrs: Array<
      | MergeRequestSchemaWithBasicLabels
      | Camelize<MergeRequestSchemaWithBasicLabels>
    >,
    options: { withJobs: boolean },
  ): Promise<PullRequest[]> {
    if (!rawMrs || rawMrs.length === 0) {
      return [];
    }
    // Bounded: Promise.all over every merge request fires one pipeline call per merge request at
    // once, and GitLab answers a burst like that with 429s that cost more than the queue saves
    const converted: PullRequest[] = await mapWithConcurrency(
      rawMrs,
      async (mr) => {
        const pr = this.convertToPullRequest(mr);
        if (options.withJobs === true) {
          try {
            const jobs = await this.fetchLatestJobsForPullRequest(mr);
            pr.jobs = jobs;
            pr.jobsStatus = this.computeJobsStatus(jobs);
          } catch (e) {
            Logger.log(
              `Error fetching jobs for MR !${pr.number}: ${String(e)}`,
            );
          }
        }
        return pr;
      },
      PROVIDER_BATCH_PROFILES.gitlab,
    );
    return converted;
  }

  // Fetch jobs for the latest pipeline related to the merge request.
  // Prefer mr.head_pipeline if available, otherwise try pipelines by SHA or MR pipelines endpoint.
  private async fetchLatestJobsForPullRequest(
    mr:
      | MergeRequestSchemaWithBasicLabels
      | Camelize<MergeRequestSchemaWithBasicLabels>,
  ): Promise<Job[]> {
    try {
      const projectId = this.gitlabProjectId!;
      const mrIid = mr.iid!;
      // What the merge request page itself shows: the pipeline of its head commit. When the
      // response carries it there is nothing to aggregate and no older run can contradict it.
      const headPipeline: any =
        (mr as any).head_pipeline || (mr as any).headPipeline;
      if (headPipeline?.status) {
        return [this.pipelineToJob(headPipeline)];
      }
      // Collect pipelines for the merge request (Gitbeaker: MergeRequests.pipelines)
      let pipelines: any[] = [];
      try {
        // @ts-ignore - method signature may differ across gitbeaker versions
        pipelines = await this.gitlabClient?.Pipelines.all(projectId, {
          sha: mr.sha,
          perPage: 5,
          maxPages: 1,
          orderBy: "updated_at",
          sort: "desc",
        });
        await this.logApiCall("Pipelines.all", {
          caller: "fetchLatestJobsForPullRequest",
          pr: mrIid,
          sha: mr.sha,
        });
      } catch (e) {
        Logger.log(`Error fetching pipelines for MR !${mrIid}: ${String(e)}`);
        return [];
      }

      if (!Array.isArray(pipelines) || pipelines.length === 0) {
        // Fallback: commit statuses (Jenkins, etc.)
        const sha = mr.sha;
        if (sha) {
          try {
            // @ts-ignore - Commits.allStatuses is part of gitbeaker but may be missing from some type versions
            const statuses: any[] =
              (await this.gitlabClient!.Commits.allStatuses(
                projectId,
                String(sha),
              )) || [];
            await this.logApiCall("Commits.allStatuses", {
              caller: "fetchLatestJobsForPullRequest",
              sha,
            });
            return this.mapGitLabCommitStatusesToJobs(statuses);
          } catch (e) {
            Logger.log(
              `Error fetching commit statuses for MR !${mrIid}: ${String(e)}`,
            );
          }
        }
        return [];
      }

      // Only the pipeline the merge request page itself displays, never the whole list: see
      // pickMergeRequestPipeline. Handing several pipelines to computeJobsStatus made a green
      // merge request red, since that helper answers "failed" as soon as one entry failed.
      const pipeline = this.pickMergeRequestPipeline(pipelines);
      return pipeline ? [this.pipelineToJob(pipeline)] : [];
    } catch (e) {
      Logger.log(`Unexpected error fetching MR pipelines: ${String(e)}`);
      return [];
    }
  }

  async getJobsForBranchLatestCommit(
    branchName: string,
  ): Promise<{ jobs: Job[]; jobsStatus: JobStatus } | null> {
    if (!this.gitlabClient || !this.gitlabProjectId) {
      return null;
    }
    try {
      // Fetch pipelines for the branch (most recent first)
      const pipelines = await this.listBranchPipelines(
        branchName,
        "getJobsForBranchLatestCommit",
      );
      if (pipelines === null) {
        return null;
      }
      const selection = pickGitlabBranchDeploymentPipelines(pipelines);

      if (selection.readCommitStatuses) {
        // Fallback: commit statuses (Jenkins, etc.)
        try {
          const statusJobs = await this.listBranchCommitStatusJobs(
            branchName,
            "getJobsForBranchLatestCommit",
            (name) => !isMajorBranchCheckName(name),
          );
          return {
            jobs: statusJobs,
            jobsStatus: this.computeJobsStatus(statusJobs),
          };
        } catch (e) {
          Logger.log(
            `Error fetching commit statuses for branch ${branchName}: ${String(e)}`,
          );
          return { jobs: [], jobsStatus: "unknown" };
        }
      }

      // Use the most recent deployment pipeline. The order is recomputed rather than taken from
      // the API answer, so a retried or canceled older run cannot be picked as the current one
      const pipeline = await this.newestDeploymentPipeline(selection.pipelines);
      const converted: Job[] = pipeline ? [this.pipelineToJob(pipeline)] : [];

      return { jobs: converted, jobsStatus: this.computeJobsStatus(converted) };
    } catch (e) {
      Logger.log(`Unexpected error fetching branch pipelines: ${String(e)}`);
      return null;
    }
  }

  /**
   * The last major branch deployment check of a branch: the check_deploy_to_current_branch_org
   * job of the newest scheduled, manual (web) or API pipeline of the branch that ran it. A
   * Jenkins reporting a commit status named after it is read when no pipeline holds one.
   */
  async getMajorBranchDeploymentCheck(
    branchName: string,
  ): Promise<MajorBranchCheck | null> {
    if (!this.gitlabClient || !this.gitlabProjectId) {
      return null;
    }
    try {
      const pipelines =
        (await this.listBranchPipelines(
          branchName,
          "getMajorBranchDeploymentCheck",
        )) || [];
      // Newest first, the order recomputed as newestPipeline does
      const candidates = pipelines
        .filter((pipeline) =>
          GITLAB_CHECK_PIPELINE_SOURCES.includes(pipeline?.source),
        )
        .sort((a, b) => this.pipelineRank(b) - this.pipelineRank(a));
      for (const pipeline of candidates.slice(0, 3)) {
        const jobs = await this.listJobsOfRunCached(
          this.pipelineToJob(pipeline),
          `gitlab:${pipeline.id}`,
        );
        const check = this.pickMajorBranchCheckJob(jobs);
        if (check) {
          return this.toMajorBranchCheck(check);
        }
      }
      return this.pickMajorBranchCheckFromStatuses(
        await this.listBranchCommitStatusJobs(
          branchName,
          "getMajorBranchDeploymentCheck",
          isMajorBranchCheckName,
        ),
      );
    } catch (e) {
      Logger.log(
        `Error reading the deployment check of branch ${branchName}: ${String(e)}`,
      );
      return null;
    }
  }

  /**
   * The newest pipeline of a list that is not a major branch deployment check. A manual, API or
   * trigger pipeline can deploy the branch or run the check: its jobs tell (read once it is over,
   * see listJobsOfRunCached). Scheduled pipelines are already out of the list.
   */
  private newestDeploymentPipeline(pipelines: any[]): Promise<any | null> {
    const newestFirst = (pipelines || [])
      .filter((pipeline) => pipeline)
      .sort((a, b) => this.pipelineRank(b) - this.pipelineRank(a));
    return this.firstRunWithoutMajorBranchCheck(newestFirst, {
      mayRunCheck: (pipeline) =>
        GITLAB_MAY_RUN_CHECK_SOURCES.includes(pipeline.source),
      toJob: (pipeline) => this.pipelineToJob(pipeline),
      key: (pipeline) => `gitlab:${pipeline.id}`,
    });
  }

  // The 20 most recently updated pipelines of a branch, null when GitLab gave no answer. The
  // deployment arrow and the deployment check of a branch share one call per refresh.
  private listBranchPipelines(
    branchName: string,
    caller: string,
  ): Promise<any[] | null> {
    return this.shareRecentCall(`gitlab:pipelines:${branchName}`, () =>
      this.fetchBranchPipelines(branchName, caller),
    );
  }

  private async fetchBranchPipelines(
    branchName: string,
    caller: string,
  ): Promise<any[] | null> {
    try {
      // @ts-ignore - method signature may differ across gitbeaker versions
      const pipelines: any[] = await this.gitlabClient!.Pipelines.all(
        this.gitlabProjectId!,
        {
          ref: branchName,
          orderBy: "updated_at",
          sort: "desc",
          perPage: GitProviderGitlab.BRANCH_PIPELINES_PAGE_SIZE,
          maxPages: 1,
        },
      );
      await this.logApiCall("Pipelines.all", {
        caller,
        ref: branchName,
        perPage: GitProviderGitlab.BRANCH_PIPELINES_PAGE_SIZE,
      });
      return Array.isArray(pipelines) ? pipelines : [];
    } catch (e) {
      Logger.log(
        `Error fetching pipelines for branch ${branchName}: ${String(e)}`,
      );
      return null;
    }
  }

  // The commit statuses of the latest commit of a branch (Jenkins, etc.) whose name is wanted, as
  // jobs, without the GitLab jobs of the other branches
  private async listBranchCommitStatusJobs(
    branchName: string,
    caller: string,
    isWanted: (name: string) => boolean,
  ): Promise<Job[]> {
    const statuses = (
      await this.shareRecentCall(`gitlab:statuses:${branchName}`, () =>
        this.fetchBranchCommitStatuses(branchName, caller),
      )
    ).filter((status) => isWanted(status.name || ""));
    return this.mapGitLabCommitStatusesToJobs(
      await this.leaveOutJobsOfOtherBranches(statuses, branchName),
    );
  }

  // One call per refresh, shared like listBranchPipelines
  private async fetchBranchCommitStatuses(
    branchName: string,
    caller: string,
  ): Promise<any[]> {
    const projectId = this.gitlabProjectId!;
    const commits = await this.gitlabClient!.Commits.all(projectId, {
      refName: branchName,
      perPage: 1,
    });
    await this.logApiCall("Commits.all", {
      caller,
      action: "getLatestCommitSha",
    });
    const latestCommitSha = (commits as any[])[0]?.id;
    if (!latestCommitSha) {
      return [];
    }
    // @ts-ignore - Commits.allStatuses is part of gitbeaker but may be missing from some type versions
    const statuses: any[] =
      (await this.gitlabClient!.Commits.allStatuses(
        projectId,
        String(latestCommitSha),
      )) || [];
    await this.logApiCall("Commits.allStatuses", {
      caller,
      sha: latestCommitSha,
    });
    return statuses;
  }

  /**
   * GitLab lists its own CI jobs among the statuses of a commit, whatever the branch they ran on: with
   * two major branches on the same commit, the check of one would show on the other. The status of an
   * external CI (Jenkins...) is kept whatever its ref, which GitLab guesses when the CI does not send
   * it. When GitLab does not tell which one it is, the status is left out: no check is better than
   * the check of another branch.
   */
  private async leaveOutJobsOfOtherBranches(
    statuses: any[],
    branchName: string,
  ): Promise<any[]> {
    const isKept = await mapWithConcurrencySettled(
      statuses,
      async (status) =>
        !!status.target_url ||
        !status.ref ||
        status.ref === branchName ||
        !(await this.isGitlabJob(status.id)),
      GitProviderGitlab.STATUS_LOOKUP_BATCH_SIZE,
      (e, status) =>
        Logger.log(
          `Commit status ${status.name} left out of branch ${branchName}, GitLab did not tell if it is a job of ${status.ref}: ${String(e)}`,
        ),
    );
    return statuses.filter((_status, index) => isKept[index]);
  }

  // Only a GitLab job answers to the Jobs API, the status of an external CI is not found there. That
  // never changes, so it is asked once per status. Any other error is not an answer.
  private isGitlabJob(statusId: number): Promise<boolean> {
    if (!this.gitlabJobByStatusId) {
      this.gitlabJobByStatusId = new Map();
    }
    const known = this.gitlabJobByStatusId;
    let answer = known.get(statusId);
    if (!answer) {
      answer = this.fetchIsGitlabJob(statusId).catch((e) => {
        known.delete(statusId);
        throw e;
      });
      known.set(statusId, answer);
    }
    return answer;
  }

  private async fetchIsGitlabJob(statusId: number): Promise<boolean> {
    try {
      const job: any = await this.gitlabClient!.Jobs.show(
        this.gitlabProjectId!,
        statusId,
      );
      await this.logApiCall("Jobs.show", {
        caller: "isGitlabJob",
        jobId: statusId,
      });
      return job?.id === statusId;
    } catch (e) {
      if (httpStatusOf(e) === 404) {
        return false;
      }
      throw e;
    }
  }

  /** One GitLab pipeline as the Job the pipeline diagram displays. */
  private pipelineToJob(pipeline: any): Job {
    return {
      name: pipeline.ref || pipeline.sha || String(pipeline.id || ""),
      status: this.mapGitLabPipelineStatusToJobStatus(pipeline.status),
      webUrl: pipeline.web_url || pipeline.webUrl || undefined,
      updatedAt: pipeline.updated_at || pipeline.updatedAt || undefined,
      startedAt:
        pipeline.started_at ||
        pipeline.startedAt ||
        pipeline.created_at ||
        pipeline.createdAt ||
        undefined,
      raw: pipeline,
    };
  }

  /** The job a comment links to: .../-/jobs/<job id> */
  async getJobTiming(jobUrl: string): Promise<JobTiming | null> {
    const jobId = Number(/\/-\/jobs\/(\d+)/.exec(jobUrl || "")?.[1]);
    if (!this.gitlabClient || !this.gitlabProjectId || !jobId) {
      return null;
    }
    const job: any = await this.gitlabClient.Jobs.show(
      this.gitlabProjectId,
      jobId,
    );
    await this.logApiCall("Jobs.show", { caller: "getJobTiming", jobId });
    const startedAt = job?.started_at || job?.startedAt;
    return startedAt
      ? {
          startedAt,
          finishedAt: job.finished_at || job.finishedAt || undefined,
        }
      : null;
  }

  /**
   * The jobs of a pipeline, each one with the link to its own page. A job of a later stage is
   * "created" while the pipeline runs: it is listed as pending, since it will run. A manual or
   * skipped job is not waited for by anybody.
   */
  async listJobsOfRun(run: Job): Promise<Job[]> {
    const pipelineId = Number(run.raw?.id);
    // A commit status of an external CI has no pipeline to open
    if (
      !this.gitlabClient ||
      !this.gitlabProjectId ||
      !pipelineId ||
      !(run.raw?.web_url || run.raw?.webUrl)
    ) {
      return [];
    }
    const jobs: any[] =
      (await this.gitlabClient.Jobs.all(this.gitlabProjectId, {
        pipelineId,
        perPage: 100,
        maxPages: 1,
      })) || [];
    await this.logApiCall("Jobs.all", {
      caller: "listJobsOfRun",
      pipelineId,
    });
    return jobs.map((job: any) => ({
      name: String(job.name || ""),
      status: this.mapGitLabPipelineStatusToJobStatus(job.status),
      webUrl: job.web_url || job.webUrl || run.webUrl,
      updatedAt: job.finished_at || job.started_at || job.created_at,
      startedAt: job.started_at || job.startedAt || job.created_at,
    }));
  }

  /**
   * The one pipeline of a merge request's head commit that its CI status must be read from: the
   * newest `merge_request_event` one, and the newest of all of them when the project runs no
   * detached merge request pipelines.
   *
   * GitLab keeps every pipeline that ever ran on a commit, and a merge request commonly has two:
   * the detached merge request pipeline that validates it, and the branch pipeline of the push
   * that created the branch. They run different jobs and can disagree. This is how GitLab picks
   * `head_pipeline`, the status its own merge request page shows, and it costs nothing: the merge
   * request LIST response carries no `head_pipeline` (only the single merge request endpoint
   * does), so reproducing the choice here saves one API call per merge request.
   *
   * Reporting them all instead drew a merge request red while GitLab showed it green, because
   * computeJobsStatus answers "failed" as soon as one entry failed.
   *
   * Deployment pipelines are not concerned: they are read by getJobsForBranchLatestCommit, which
   * keeps looking at the branch pipelines and leaves the merge request ones out.
   */
  private pickMergeRequestPipeline(pipelines: any[]): any | null {
    const all = (pipelines || []).filter((pipeline) => pipeline);
    if (all.length === 0) {
      return null;
    }
    const mergeRequestPipelines = all.filter(
      (pipeline) => pipeline?.source === "merge_request_event",
    );
    return this.newestPipeline(
      mergeRequestPipelines.length > 0 ? mergeRequestPipelines : all,
    );
  }

  /**
   * The most recently updated pipeline of a list. The order is recomputed rather than trusted from
   * the API answer: `order_by` is a query parameter, and a caller that forgets it would otherwise
   * silently report a retried or canceled older run as the current one.
   */
  private newestPipeline(pipelines: any[]): any | null {
    let newest: any = null;
    for (const pipeline of pipelines || []) {
      if (!pipeline) {
        continue;
      }
      if (!newest || this.pipelineRank(pipeline) > this.pipelineRank(newest)) {
        newest = pipeline;
      }
    }
    return newest;
  }

  /** How recent a pipeline is: its update date, and its id when the dates are missing. */
  private pipelineRank(pipeline: any): number {
    const raw =
      pipeline?.updated_at ||
      pipeline?.updatedAt ||
      pipeline?.created_at ||
      pipeline?.createdAt;
    const time = raw ? new Date(raw).getTime() : NaN;
    if (Number.isFinite(time)) {
      return time;
    }
    return Number(pipeline?.id) || 0;
  }

  private mapGitLabPipelineStatusToJobStatus(status: string): JobStatus {
    switch ((status || "").toLowerCase()) {
      case "success":
        return "success";
      case "failed":
      case "canceled":
        return "failed";
      case "running":
        return "running";
      case "pending":
      case "created":
      case "waiting_for_resource":
      case "preparing":
      case "scheduled":
        return "pending";
      default:
        return "unknown";
    }
  }

  // Map GitLab commit statuses (Jenkins, etc.) to Job[].
  // Deduplicates by name, keeping the latest entry per context name.
  private mapGitLabCommitStatusesToJobs(statuses: any[]): Job[] {
    const latestByName = new Map<string, any>();
    for (const s of statuses) {
      const key = s.name || "external-ci";
      const existing = latestByName.get(key);
      const existingTime = existing
        ? new Date(existing.finished_at || existing.created_at || 0)
        : new Date(0);
      const sTime = new Date(s.finished_at || s.created_at || 0);
      if (sTime > existingTime) {
        latestByName.set(key, s);
      }
    }
    return Array.from(latestByName.values()).map((s: any) => ({
      name: s.name || "external-ci",
      status: this.mapGitLabPipelineStatusToJobStatus(s.status),
      webUrl: s.target_url || undefined,
      updatedAt: s.finished_at || s.created_at || undefined,
      raw: s,
    }));
  }

  convertToPullRequest(mr: any): PullRequest {
    return {
      id: mr.id,
      number: mr.iid,
      title: mr.title,
      description: String(mr.description),
      state: (mr.state === "opened"
        ? "open"
        : mr.state === "merged"
          ? "merged"
          : mr.state === "closed"
            ? "closed"
            : mr.state) as PullRequest["state"],
      webUrl: String(mr.web_url),
      authorLabel: mr.author?.username || mr.author?.name || "unknown",
      authorPictureUrl: mr.author?.avatar_url || undefined,
      // The DORA metrics of sfdx-hardis name the users this way
      author: mr.author
        ? {
            name: mr.author.name || undefined,
            username: mr.author.username || undefined,
          }
        : undefined,
      sourceBranch: String(mr.source_branch),
      targetBranch: String(mr.target_branch),
      mergeDate: mr.merged_at || undefined,
      createdAt: mr.created_at || undefined,
      updatedAt: mr.updated_at || undefined,
      jobsStatus: "unknown",
      // GitLab computes the merge of open Merge Requests in the background and sends the verdict
      // in the list payload, so reading it costs nothing
      mergeStatus: mr.state === "opened" ? mapGitLabMergeStatus(mr) : undefined,
    };
  }

  getCreatePullRequestUrl(
    sourceBranch: string,
    targetBranch: string,
  ): string | null {
    if (!this.repoInfo?.webUrl) {
      return null;
    }
    // GitLab: https://gitlab.com/owner/repo/-/merge_requests/new?merge_request[source_branch]=source&merge_request[target_branch]=target&merge_request[title]=MAJOR:%20sourceBranch%20to%20targetBranch
    const title = `MAJOR: ${sourceBranch} to ${targetBranch}`;
    return `${this.repoInfo.webUrl}/-/merge_requests/new?merge_request[source_branch]=${encodeURIComponent(sourceBranch)}&merge_request[target_branch]=${encodeURIComponent(targetBranch)}&merge_request[title]=${encodeURIComponent(title)}`;
  }
}

/**
 * The pipelines of a branch whose result the deployment arrow of the branch shows, out of the
 * ones GitLab lists for it, and whether the commit statuses must be read instead.
 *
 * Merge request pipelines validate a merge request, they deploy nothing. Scheduled pipelines are
 * not deployments either: the nightly major branch deployment check runs in one, and it used to
 * replace the status of the last real deployment on the arrow. Manual (`web`), API and trigger
 * pipelines are kept: many projects deploy that way. One of them that ran the check is left out
 * later, from its jobs (newestDeploymentPipeline).
 *
 * The commit statuses (Jenkins, an external CI) are read only when GitLab runs nothing but merge
 * request pipelines on the branch. A list holding only scheduled pipelines says the branch has a
 * GitLab CI that did not deploy lately: the arrow is then unknown.
 */
export function pickGitlabBranchDeploymentPipelines(pipelines: any[]): {
  pipelines: any[];
  readCommitStatuses: boolean;
} {
  const all = (pipelines || []).filter((pipeline) => pipeline);
  const notMergeRequest = all.filter(
    (pipeline) => pipeline.source !== "merge_request_event",
  );
  return {
    pipelines: notMergeRequest.filter(
      (pipeline) =>
        !GITLAB_NOT_DEPLOYMENT_PIPELINE_SOURCES.includes(pipeline.source),
    ),
    readCommitStatuses: all.length > 0 && notMergeRequest.length === 0,
  };
}

// Sources of the pipelines that never deploy a branch (see pickGitlabBranchDeploymentPipelines)
const GITLAB_NOT_DEPLOYMENT_PIPELINE_SOURCES = ["schedule"];

// Sources of the pipelines that can either deploy a branch or run the major branch deployment check
const GITLAB_MAY_RUN_CHECK_SOURCES = ["web", "api", "trigger"];

// Sources of the pipelines that run the major branch deployment check
const GITLAB_CHECK_PIPELINE_SOURCES = [
  "schedule",
  ...GITLAB_MAY_RUN_CHECK_SOURCES,
];
