import * as vscode from "vscode";
import { GitProvider } from "./gitProvider";
import { Bitbucket } from "bitbucket";
import type { Schema } from "bitbucket";
import {
  CreateTokenOption,
  GoLive,
  ProviderDescription,
  PullRequest,
  PullRequestSearchResult,
  Job,
  JobStatus,
} from "./types";
import type { JobKind, JobTiming, MajorBranchCheck } from "./types";
import {
  isMajorBranchCheckName,
  pickJobTiming,
} from "../pipeline/jobKindUtils";
import { SecretsManager, SecretSource } from "../secretsManager";
import { PROVIDER_ENV_VAR_NAMES } from "../envFileCredentials";
import { Logger } from "../../logger";
import { PROVIDER_BATCH_PROFILES, mapWithConcurrency } from "../concurrency";
import { t } from "../../i18n/i18n";
import {
  promptForToken,
  showAuthFailureGuidance,
} from "../providerCredentials";

export class GitProviderBitbucket extends GitProvider {
  // A Pull Request updated before the oldest commit of a window cannot belong to it. Widened by a
  // margin: branches live long and clocks drift.
  private static readonly PR_WINDOW_MARGIN_DAYS = 7;

  private oldestCommitDateWithMargin(commits: any[]): Date | undefined {
    const times = (commits || [])
      .map((commit) => new Date(commit?.date || "").getTime())
      .filter((time) => !isNaN(time));
    if (times.length === 0) {
      return undefined;
    }
    return new Date(
      Math.min(...times) -
        GitProviderBitbucket.PR_WINDOW_MARGIN_DAYS * 24 * 60 * 60 * 1000,
    );
  }

  bitbucketClient: InstanceType<typeof Bitbucket> | null = null;
  workspace: string | null = null;
  repoSlug: string | null = null;
  secretTokenIdentifier: string = "";

  describeGitProvider(): ProviderDescription {
    return {
      providerLabel: "Bitbucket",
      pullRequestLabel: t("pullRequestLabel"),
      pullRequestsWebUrl: this.repoInfo?.webUrl
        ? `${this.repoInfo.webUrl}/pull-requests`
        : "",
    };
  }

  async disconnect(): Promise<void> {
    const secretKeys = [
      `${this.hostKey}_BITBUCKET_TOKEN`,
      `${this.hostKey}_BITBUCKET_EMAIL`,
    ];
    for (const key of secretKeys) {
      try {
        await SecretsManager.deleteSecret(key);
      } catch {
        // Ignore if secret doesn't exist
      }
    }

    this.bitbucketClient = null;
    this.workspace = null;
    this.repoSlug = null;
    this.isActive = false;
    Logger.log(
      `Disconnected from Bitbucket (${this.repoInfo?.host || "unknown host"})`,
    );
    await super.disconnect();
  }

  getCreateTokenOptions(): CreateTokenOption[] {
    // Repository-scoped access token URL: build from repoInfo when available
    const host = this.repoInfo?.host || "bitbucket.org";
    const owner = this.repoInfo?.owner || "";
    const repo = this.repoInfo?.repo || "";
    const repoAccessTokenUrl =
      owner && repo
        ? `https://${host}/${owner}/${repo}/admin/access-tokens`
        : "https://support.atlassian.com/bitbucket-cloud/docs/access-tokens/";
    return [
      {
        id: "repoToken",
        label: t("createBitbucketRepoToken"),
        url: repoAccessTokenUrl,
        scopesHint:
          "Repositories: Read, Pull requests: Write, Issues: Write, Pipelines: Write",
      },
      {
        id: "atlassianApiToken",
        label: t("createBitbucketAtlassianToken"),
        url: "https://id.atlassian.com/manage-profile/security/api-tokens",
        creationHint: t("atlassianApiTokenWithScopesHint"),
        scopesHint:
          "read:pipeline:bitbucket, read:pullrequest:bitbucket, read:repository:bitbucket, read:me, read:user:bitbucket, write:issue:bitbucket, write:pullrequest:bitbucket, write:repository:bitbucket",
      },
    ];
  }

  async authenticate(): Promise<boolean | null> {
    const options = this.getCreateTokenOptions();
    const repoOption = options.find((option) => option.id === "repoToken");
    const atlassianOption = options.find(
      (option) => option.id === "atlassianApiToken",
    );

    // A Repository Access Token (repo admin) is used as a Bearer token (token only),
    // while an Atlassian account API token (non-admin) is used with the account email
    // (Basic auth). Let the user pick which kind matches their permissions.
    const repoLabel = t("bitbucketUseRepoAccessToken");
    const atlassianLabel = t("bitbucketUseAtlassianApiToken");
    const choice = await vscode.window.showInformationMessage(
      t("bitbucketTokenKindPrompt"),
      { modal: true },
      repoLabel,
      atlassianLabel,
    );
    if (!choice) {
      return null;
    }

    if (choice === repoLabel && repoOption) {
      return await this.authenticateWithToken(repoOption);
    }
    if (atlassianOption) {
      return await this.authenticateWithEmailAndToken(atlassianOption);
    }
    return null;
  }

  private async authenticateWithToken(
    createOption: CreateTokenOption,
  ): Promise<boolean | null> {
    const token = await promptForToken({
      providerLabel: "Bitbucket",
      inputPrompt: t("bitbucketEnterToken"),
      createTokenOptions: [createOption],
    });
    if (!token) {
      return null;
    }
    await SecretsManager.setSecret(this.hostKey + "_BITBUCKET_TOKEN", token);
    await SecretsManager.deleteSecret(this.hostKey + "_BITBUCKET_EMAIL").catch(
      () => {},
    );
    await this.initializeClient("", token);
    return this.isActive;
  }

  private async authenticateWithEmailAndToken(
    createOption: CreateTokenOption,
  ): Promise<boolean | null> {
    // Ask the questions first (token choice + creation page if needed), then the
    // plain value inputs: token, then email.
    const token = await promptForToken({
      providerLabel: "Bitbucket",
      inputPrompt: t("bitbucketEnterToken"),
      createTokenOptions: [createOption],
    });
    if (!token) {
      return null;
    }
    const email = await vscode.window.showInputBox({
      prompt: t("bitbucketEnterEmail"),
      ignoreFocusOut: true,
      placeHolder: t("emailPlaceholder"),
    });
    if (!email) {
      return null;
    }
    await SecretsManager.setSecret(this.hostKey + "_BITBUCKET_EMAIL", email);
    await SecretsManager.setSecret(this.hostKey + "_BITBUCKET_TOKEN", token);
    await this.initializeClient(email, token);
    return this.isActive;
  }

  async initialize() {
    this.secretTokenIdentifier = this.hostKey + "_BITBUCKET_TOKEN";
    const resolvedToken = await SecretsManager.resolveSecret(
      this.hostKey + "_BITBUCKET_TOKEN",
      PROVIDER_ENV_VAR_NAMES.bitbucketToken,
    );
    const token = resolvedToken?.value || "";
    const email =
      (await SecretsManager.getSecret(
        this.hostKey + "_BITBUCKET_EMAIL",
        PROVIDER_ENV_VAR_NAMES.bitbucketEmail,
      )) || "";

    if (token && this.repoInfo?.host && this.repoInfo.remoteUrl) {
      await this.initializeClient(email, token, resolvedToken?.source);
    }
  }

  private async initializeClient(
    email: string,
    token: string,
    credentialSource?: SecretSource,
  ): Promise<void> {
    if (email) {
      this.bitbucketClient = new Bitbucket({
        auth: {
          username: email,
          password: token,
        },
      } as any);
    } else {
      this.bitbucketClient = new Bitbucket({
        auth: {
          token: token,
        },
      } as any);
    }

    // Extract workspace and repo slug from remote URL (common formats)
    // Examples:
    // git@bitbucket.org:workspace/repo.git
    // https://bitbucket.org/workspace/repo.git
    const parts = GitProviderBitbucket.workspaceAndSlug(
      this.repoInfo!.remoteUrl,
    );
    if (parts) {
      this.workspace = parts[0];
      this.repoSlug = parts[1];
      // validate credentials by requesting repository info
      try {
        await this.bitbucketClient.repositories.get({
          workspace: this.workspace,
          repo_slug: this.repoSlug,
        } as any);
        await this.logApiCall("repositories.get", { caller: "initialize" });
        this.isActive = true;
      } catch (err) {
        Logger.log(`Bitbucket repository access check failed: ${String(err)}`);
        this.isActive = false;
        await showAuthFailureGuidance({
          providerName: "Bitbucket",
          guidance: t("bitbucketAuthInfo"),
          retry: () => this.reauthenticateAndRefresh(),
          docUrl:
            "https://support.atlassian.com/bitbucket-cloud/docs/access-tokens/",
          onlyIfPipelineConfigured: true,
          credentialSource,
        });
      }
    } else {
      Logger.log(
        `Could not extract Bitbucket workspace/repo from remote URL: ${this.repoInfo!.remoteUrl}`,
      );
      this.isActive = false;
    }
  }

  async listOpenPullRequests(): Promise<PullRequest[]> {
    if (!this.bitbucketClient || !this.workspace || !this.repoSlug) {
      return [];
    }
    try {
      // Bitbucket Cloud API: GET /repositories/{workspace}/{repo_slug}/pullrequests
      const response = await this.bitbucketClient.pullrequests.list({
        workspace: this.workspace,
        repo_slug: this.repoSlug,
      } as any);
      await this.logApiCall("pullrequests.list", {
        caller: "listOpenPullRequests",
      });
      const values =
        response && response.data && response.data.values
          ? response.data.values
          : [];
      return await this.convertAndCollectJobsList(values, { withJobs: true });
    } catch (err) {
      Logger.log(`Error fetching Bitbucket pull requests: ${String(err)}`);
      return [];
    }
  }

  async getPullRequestByNumber(
    number: number,
    options?: { withJobs?: boolean },
  ): Promise<PullRequest | null> {
    if (!this.bitbucketClient || !this.workspace || !this.repoSlug) {
      return null;
    }
    try {
      const response = await this.bitbucketClient.pullrequests.get({
        workspace: this.workspace,
        repo_slug: this.repoSlug,
        pull_request_id: number,
      });
      await this.logApiCall("pullrequests.get", {
        caller: "getPullRequestByNumber",
        number,
      });
      const raw: any = response?.data;
      if (raw) {
        await this.completeMergeCommitDate(raw);
      }
      const converted = await this.convertAndCollectJobsList(raw ? [raw] : [], {
        withJobs: options?.withJobs === true,
      });
      return converted[0] || null;
    } catch (err) {
      Logger.log(`Error fetching PR #${number}: ${String(err)}`);
      return null;
    }
  }

  // A Pull Request says which commit merged it, not when: the commit does
  private async completeMergeCommitDate(rawPr: any): Promise<void> {
    const hash = rawPr?.merge_commit?.hash;
    if (rawPr?.state !== "MERGED" || !hash || rawPr.merge_commit.date) {
      return;
    }
    try {
      const response = await this.bitbucketClient!.commits.get({
        workspace: this.workspace!,
        repo_slug: this.repoSlug!,
        commit: hash,
      } as any);
      await this.logApiCall("commits.get", {
        caller: "completeMergeCommitDate",
        commit: hash,
      });
      const date = (response?.data as any)?.date;
      if (date) {
        rawPr.merge_commit.date = date;
      }
    } catch (e) {
      Logger.log(`Error reading merge commit ${hash}: ${String(e)}`);
    }
  }

  // Bitbucket never returns more than 50 Pull Requests per page
  private static readonly SEARCH_MAX_PAGE_SIZE = 50;

  /**
   * Bitbucket filters on its side: "~" is its case-insensitive "contains". One page is read, the
   * most recently updated first. Declined and superseded Pull Requests are left out by the query.
   */
  async searchPullRequests(
    query: string,
    options?: { limit?: number },
  ): Promise<PullRequestSearchResult | null> {
    if (!this.bitbucketClient || !this.workspace || !this.repoSlug) {
      return null;
    }
    const limit = this.searchLimit(options);
    const text = String(query || "").trim();
    if (!text) {
      return { pullRequests: [], truncated: false };
    }
    try {
      const q = this.buildSearchFilter(text);
      const response = await this.bitbucketClient.pullrequests.list({
        workspace: this.workspace,
        repo_slug: this.repoSlug,
        q,
        sort: "-updated_on",
        pagelen: Math.min(limit, GitProviderBitbucket.SEARCH_MAX_PAGE_SIZE),
      } as any);
      await this.logApiCall("pullrequests.list", {
        caller: "searchPullRequests",
        limit,
      });
      const values = response?.data?.values || [];
      return this.buildSearchResult(
        await this.convertAndCollectJobsList(values, { withJobs: false }),
        limit,
      );
    } catch (err) {
      Logger.log(`Error searching Bitbucket Pull Requests: ${String(err)}`);
      return { pullRequests: [], truncated: false };
    }
  }

  /**
   * The Bitbucket filter of a text typed by the user. The text sits inside a quoted string of the
   * filter language: its backslashes and double quotes are escaped so it cannot close the string
   * and add conditions of its own.
   */
  private buildSearchFilter(text: string): string {
    // Every word must be found, in the title or in the description, as on the other providers
    const words = text
      .split(/\s+/)
      .filter((word) => word !== "")
      .map((word) => word.replace(/\\/g, "\\\\").replace(/"/g, '\\"'));
    const wordFilters = words.map(
      (word) => `(title ~ "${word}" OR description ~ "${word}")`,
    );
    return `${wordFilters.join(" AND ")} AND (state = "OPEN" OR state = "MERGED")`;
  }

  async getActivePullRequestFromBranch(
    branchName: string,
  ): Promise<PullRequest | null> {
    if (!this.bitbucketClient || !this.workspace || !this.repoSlug) {
      return null;
    }
    try {
      const response = await this.bitbucketClient.pullrequests.list({
        workspace: this.workspace,
        repo_slug: this.repoSlug,
        q: `source.branch.name = "${branchName}" AND state = "OPEN"`,
      } as any);
      await this.logApiCall("pullrequests.list", {
        caller: "getActivePullRequestFromBranch",
        q: `source.branch.name = "${branchName}" AND state = "OPEN"`,
      });
      const values =
        response && response.data && response.data.values
          ? response.data.values
          : [];
      if (!values || values.length === 0) {
        return null;
      }
      const converted = await this.convertAndCollectJobsList(
        values.slice(0, 1),
        { withJobs: true },
      );
      return converted[0] || null;
    } catch (err) {
      Logger.log(
        `Error fetching active PR for branch ${branchName}: ${String(err)}`,
      );
      return null;
    }
  }

  /**
   * Bitbucket Cloud paginates list responses (pull requests, commits...). Each
   * response only carries one page of `values` plus a `next` link when more
   * pages exist. This helper follows `next` (via the `page` param) and returns
   * every item across all pages, so callers never silently miss results.
   * `pagelen` maxes out at 50 for pull requests and 100 for commits.
   */
  private async fetchAllPages(
    listFn: (params: any) => Promise<any>,
    params: any,
    maxPages: number = 50,
  ): Promise<any[]> {
    const all: any[] = [];
    let page = 1;
    while (page <= maxPages) {
      const response = await listFn({ ...params, page });
      const values =
        response && response.data && response.data.values
          ? response.data.values
          : [];
      all.push(...values);
      if (!response?.data?.next || values.length === 0) {
        break;
      }
      page++;
    }
    return all;
  }

  async listPullRequestsInBranchSinceLastMerge(
    currentBranchName: string,
    targetBranchName: string,
    childBranchesNames: string[],
  ): Promise<PullRequest[]> {
    if (!this.bitbucketClient || !this.workspace || !this.repoSlug) {
      return [];
    }

    try {
      // Step 1: Find the last merged PR from currentBranch to targetBranch.
      // Sort most-recent-first and take a single result so [0] is reliably the
      // latest merge, independent of the API's default ordering.
      const lastMergeResponse = await this.bitbucketClient.pullrequests.list({
        workspace: this.workspace,
        repo_slug: this.repoSlug,
        q: `source.branch.name = "${currentBranchName}" AND destination.branch.name = "${targetBranchName}" AND state = "MERGED"`,
        sort: "-updated_on",
        pagelen: 1,
      } as any);
      await this.logApiCall("pullrequests.list", {
        caller: "listPullRequestsInBranchSinceLastMerge",
        action: "findLastMerged",
        q: `source.branch.name = "${currentBranchName}" AND destination.branch.name = "${targetBranchName}" AND state = "MERGED"`,
      });

      const lastMergePRs =
        lastMergeResponse &&
        lastMergeResponse.data &&
        lastMergeResponse.data.values
          ? lastMergeResponse.data.values
          : [];
      const lastMergeToTarget =
        lastMergePRs.length > 0 ? lastMergePRs[0] : null;

      // Step 2: Get commits between branches (paginated: a busy branch can have
      // far more than one page of commits since the last merge)
      const exclude = lastMergeToTarget
        ? lastMergeToTarget.merge_commit?.hash
        : targetBranchName;
      const commits = await this.fetchAllPages(
        (params) => this.bitbucketClient!.commits.list(params),
        {
          workspace: this.workspace,
          repo_slug: this.repoSlug,
          include: currentBranchName,
          exclude,
          pagelen: 100,
        },
      );
      await this.logApiCall("commits.list", {
        caller: "listPullRequestsInBranchSinceLastMerge",
        include: currentBranchName,
        exclude,
      });

      if (commits.length === 0) {
        return [];
      }

      // Bitbucket's commits.list returns FULL 40-char hashes, while
      // pullrequests.list returns merge_commit.hash ABBREVIATED to 12 chars.
      // An exact-string Set lookup would therefore never match, so we keep the
      // full hashes and compare with prefix awareness in Step 4.
      const commitHashes: string[] = commits.map((c: any) => c.hash);

      // Step 3-6: Get merged PRs targeting currentBranch and child branches,
      // keep those whose merge commit belongs to our commit list, dedupe, convert
      const allBranches = [currentBranchName, ...childBranchesNames];
      return await this.collectMergedPRsForCommits(
        allBranches,
        commitHashes,
        this.oldestCommitDateWithMargin(commits),
        new Map(commits.map((c: any) => [c.hash, c.date])),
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
    if (!this.bitbucketClient || !this.workspace || !this.repoSlug) {
      return undefined;
    }
    try {
      const response = await this.bitbucketClient.repositories.listCommitsAt({
        workspace: this.workspace,
        repo_slug: this.repoSlug,
        revision: branchName,
        pagelen: 1,
      } as any);
      await this.logApiCall("repositories.listCommitsAt", {
        caller: "getBranchLatestCommitId",
        revision: branchName,
      });
      return response?.data?.values?.[0]?.hash;
    } catch (err) {
      Logger.log(
        `Error fetching latest commit for branch ${branchName}: ${String(err)}`,
      );
      return undefined;
    }
  }

  /**
   * Lists the go lives (merges into a top branch such as main/prod), most recent
   * first. Each merged PR into the branch is a go live; only the merge commit and
   * a few display fields are returned (no PR contents).
   */
  async fetchGoLives(branchName: string): Promise<GoLive[]> {
    if (!this.bitbucketClient || !this.workspace || !this.repoSlug) {
      return [];
    }
    try {
      const q = `destination.branch.name = "${branchName}" AND state = "MERGED"`;
      // A couple of pages of recent promotions is plenty for the selector
      const values = await this.fetchAllPages(
        (params) => this.bitbucketClient!.pullrequests.list(params),
        {
          workspace: this.workspace,
          repo_slug: this.repoSlug,
          q,
          sort: "-updated_on",
          pagelen: 50,
        },
        2,
      );
      await this.logApiCall("pullrequests.list", {
        caller: "fetchGoLives",
        q,
      });
      return values
        .filter((pr: any) => pr?.merge_commit?.hash)
        .map((pr: any) => ({
          id: pr.merge_commit.hash,
          prNumber: pr.id,
          title: pr.title,
          mergeDate: pr.updated_on,
          webUrl: pr.links?.html?.href || pr.links?.self?.href || "",
        }));
    } catch (err) {
      Logger.log(`Error fetching Bitbucket go lives: ${String(err)}`);
      return [];
    }
  }

  /**
   * Lists the Pull Requests carried by a specific go live (merge commit
   * `mergeCommitId`) into a top branch. Commits introduced by the go live are
   * those reachable from the merge commit but not from its first parent (the
   * mainline before the go live), so other go lives are excluded.
   */
  async listPullRequestsInGoLive(
    branchName: string,
    childBranchesNames: string[],
    mergeCommitId: string,
  ): Promise<PullRequest[]> {
    if (
      !this.bitbucketClient ||
      !this.workspace ||
      !this.repoSlug ||
      !mergeCommitId
    ) {
      return [];
    }

    // Return the cached result: a given go live never changes
    const cacheKey = this.getLatestMergeCacheKey(
      branchName,
      childBranchesNames,
      mergeCommitId,
    );
    const cached = this.getCachedLatestMergePrs(cacheKey);
    if (cached) {
      return cached;
    }

    try {
      // Step 1: Resolve the merge commit's first parent (the mainline before the
      // go live). Without it we cannot bound the go live and would over-report
      // every merged PR, so bail out rather than returning everything.
      let firstParent: string | undefined;
      try {
        const commitResponse =
          await this.bitbucketClient.repositories.getCommit({
            workspace: this.workspace,
            repo_slug: this.repoSlug,
            commit: mergeCommitId,
          } as any);
        await this.logApiCall("repositories.getCommit", {
          caller: "listPullRequestsInGoLive",
          commit: mergeCommitId,
        });
        firstParent = (commitResponse?.data?.parents ?? [])[0]?.hash;
      } catch (err) {
        Logger.log(
          `Error fetching merge commit ${mergeCommitId}: ${String(err)}`,
        );
      }
      if (!firstParent) {
        return [];
      }

      // Step 2: Commits introduced by the go live (paginated)
      const commits = await this.fetchAllPages(
        (params) => this.bitbucketClient!.commits.list(params),
        {
          workspace: this.workspace,
          repo_slug: this.repoSlug,
          include: mergeCommitId,
          exclude: firstParent,
          pagelen: 100,
        },
      );
      await this.logApiCall("commits.list", {
        caller: "listPullRequestsInGoLive",
        include: mergeCommitId,
        exclude: firstParent,
      });
      if (commits.length === 0) {
        return [];
      }
      const commitHashes: string[] = commits.map((c: any) => c.hash);

      // Step 3-5: same matching as listPullRequestsInBranchSinceLastMerge
      const allBranches = [branchName, ...childBranchesNames];
      const result = await this.collectMergedPRsForCommits(
        allBranches,
        commitHashes,
        this.oldestCommitDateWithMargin(commits),
        new Map(commits.map((c: any) => [c.hash, c.date])),
      );
      this.setCachedLatestMergePrs(cacheKey, result);
      return result;
    } catch (err) {
      Logger.log(`Error in listPullRequestsInGoLive: ${String(err)}`);
      return [];
    }
  }

  /**
   * Shared tail of the "PRs in branch" queries: fetch all merged PRs targeting
   * each branch in `allBranches`, keep those whose merge commit is part of
   * `commitHashes`, dedupe by PR id and convert to the common PullRequest shape.
   * Bitbucket's commits.list returns FULL 40-char hashes while pullrequests.list
   * returns merge_commit.hash ABBREVIATED to 12 chars, so we compare with prefix
   * awareness instead of exact equality.
   */
  private async collectMergedPRsForCommits(
    allBranches: string[],
    commitHashes: string[],
    // Oldest commit of the window: Pull Requests updated before that cannot belong to it
    updatedAfter?: Date,
    // Date of each commit: the one of its merge commit is when a Pull Request was merged
    commitDates?: Map<string, string>,
  ): Promise<PullRequest[]> {
    // Bounded in time: without it every page of the merged history of the branch was walked to
    // keep the handful of Pull Requests that belong to the window. Bounded in parallelism too:
    // one page walk per branch at once makes Bitbucket answer with 429s.
    const prResults = await mapWithConcurrency(
      allBranches,
      async (branchName) =>
        await this.fetchMergedPullRequestsRaw(
          branchName,
          updatedAfter,
          "collectMergedPRsForCommits",
        ),
      PROVIDER_BATCH_PROFILES.bitbucket,
    );
    const allMergedPRs: any[] = prResults.flat();

    const relevantPRs = allMergedPRs.filter((pr) => {
      const mergeCommitHash = pr.merge_commit?.hash;
      if (!mergeCommitHash) {
        return false;
      }
      const matching = commitHashes.find(
        (hash) =>
          hash === mergeCommitHash ||
          hash.startsWith(mergeCommitHash) ||
          mergeCommitHash.startsWith(hash),
      );
      const mergedAt = matching ? commitDates?.get(matching) : undefined;
      if (mergedAt) {
        pr.merge_commit.date = mergedAt;
      }
      return !!matching;
    });

    const uniquePRsMap = new Map();
    for (const pr of relevantPRs) {
      if (!uniquePRsMap.has(pr.id)) {
        uniquePRsMap.set(pr.id, pr);
      }
    }
    const uniquePRs = Array.from(uniquePRsMap.values());

    return await this.convertAndCollectJobsList(uniquePRs, {
      withJobs: false,
    });
  }

  async listMergedPullRequestsIntoBranch(
    targetBranchName: string,
    updatedAfter?: Date,
  ): Promise<PullRequest[]> {
    if (!this.bitbucketClient || !this.workspace || !this.repoSlug) {
      return [];
    }
    const merged = await this.fetchMergedPullRequestsRaw(
      targetBranchName,
      updatedAfter,
      "listMergedPullRequestsIntoBranch",
    );
    return await this.convertAndCollectJobsList(merged, { withJobs: false });
  }

  /**
   * The merged Pull Requests targeting one branch, updated since `updatedAfter`. Never throws:
   * a branch that cannot be read is an empty list and a log line.
   */
  private async fetchMergedPullRequestsRaw(
    branchName: string,
    updatedAfter: Date | undefined,
    caller: string,
  ): Promise<any[]> {
    try {
      const q =
        `destination.branch.name = "${branchName}" AND state = "MERGED"` +
        (updatedAfter
          ? ` AND updated_on >= ${JSON.stringify(updatedAfter.toISOString())}`
          : "");
      // Paginate: a branch can have more merged PRs than fit on one page
      const values = await this.fetchAllPages(
        (params) => this.bitbucketClient!.pullrequests.list(params),
        {
          workspace: this.workspace!,
          repo_slug: this.repoSlug!,
          q,
          pagelen: 50,
        },
      );
      await this.logApiCall("pullrequests.list", {
        caller,
        action: "fetchMergedPRs",
        q,
      });
      return values;
    } catch (err) {
      Logger.log(
        `Error fetching merged PRs for branch ${branchName}: ${String(err)}`,
      );
      return [];
    }
  }

  convertToPullRequest(pr: any): PullRequest {
    return {
      id: pr.id,
      number: pr.id,
      title: pr.title,
      description: pr.description || "",
      state: (pr.state || "").toLowerCase() as PullRequest["state"],
      authorLabel: pr.author?.display_name || pr.author?.username || "unknown",
      authorPictureUrl: pr.author?.links?.avatar?.href || undefined,
      webUrl: pr.links?.html?.href || pr.links?.self?.href || "",
      sourceBranch: pr.source?.branch?.name || "",
      targetBranch: pr.destination?.branch?.name || "",
      // updated_on moves with every comment, the one of the deployment job included: the date
      // of the merge commit is used when a caller could read it
      mergeDate:
        pr.state === "MERGED"
          ? pr.merge_commit?.date || pr.updated_on || undefined
          : undefined,
      createdAt: pr.created_on || undefined,
      updatedAt: pr.updated_on || undefined,
      jobsStatus: "unknown",
    };
  }

  getCreatePullRequestUrl(
    sourceBranch: string,
    targetBranch: string,
  ): string | null {
    if (!this.repoInfo?.webUrl) {
      return null;
    }
    // Bitbucket: https://bitbucket.org/owner/repo/pull-requests/new?source=source&dest=target&title=MAJOR:%20sourceBranch%20to%20targetBranch
    const title = `MAJOR: ${sourceBranch} to ${targetBranch}`;
    return `${this.repoInfo.webUrl}/pull-requests/new?source=${encodeURIComponent(sourceBranch)}&dest=${encodeURIComponent(targetBranch)}&title=${encodeURIComponent(title)}`;
  }

  // Fetch build statuses for a Bitbucket PR.
  // Primary: commit statuses API (covers external CI like Jenkins, CircleCI, etc.)
  // Fallback: Bitbucket Pipelines (for repos using native Bitbucket CI)
  private async fetchLatestJobsForPullRequest(
    rawPr: any,
    pr: PullRequest,
  ): Promise<Job[]> {
    if (!this.bitbucketClient || !this.workspace || !this.repoSlug) {
      return [];
    }

    // Primary: commit statuses reported against the PR (Jenkins, external CI)
    try {
      const statusResponse =
        await this.bitbucketClient.repositories.listPullRequestStatuses({
          workspace: this.workspace,
          repo_slug: this.repoSlug,
          pull_request_id: rawPr.id, // rawPr.id is always a Bitbucket integer PR id
        } as any);
      await this.logApiCall("repositories.listPullRequestStatuses", {
        caller: "fetchLatestJobsForPullRequest",
        pull_request_id: pr.id,
      });
      const statuses = statusResponse?.data?.values ?? [];
      if (statuses.length > 0) {
        return statuses.map((s: any) => ({
          name: s.name || s.key || "Build",
          status: this.mapCommitStatusStateToJobStatus(s.state),
          webUrl: s.url || undefined,
          startedAt: s.created_on || undefined,
          updatedAt: s.updated_on || undefined,
          raw: s,
        }));
      }
    } catch (err) {
      Logger.log(`Error fetching PR commit statuses: ${String(err)}`);
    }

    // Fallback: Bitbucket Pipelines
    try {
      const commit =
        rawPr && rawPr.source && rawPr.source.commit
          ? rawPr.source.commit.hash
          : undefined;
      const q = commit
        ? `target.commit.hash = "${commit}"`
        : `target.ref_name = "${pr.sourceBranch}"`;
      const response = await this.bitbucketClient.pipelines.list({
        workspace: this.workspace,
        repo_slug: this.repoSlug,
        q,
        sort: "-created_on",
      } as any);
      await this.logApiCall("pipelines.list", {
        caller: "fetchLatestJobsForPullRequest",
        q,
      });
      const values = response?.data?.values ?? [];
      if (values.length === 0) {
        return [];
      }
      const pipeline: any = values[0];
      return [
        {
          name:
            pipeline?.target?.selector?.pattern ||
            pipeline.target?.type ||
            pipeline.uuid ||
            "Default pipeline name",
          status: this.mapPipelineStateToJobStatus(pipeline.state),
          webUrl: this.pipelineWebUrl(pipeline),
          startedAt: pipeline.created_on || undefined,
          updatedAt: pipeline.updated_on || undefined,
          raw: pipeline,
        },
      ];
    } catch (err) {
      Logger.log(
        `Error fetching jobs for PR on branch ${pr.sourceBranch}: ${String(err)}`,
      );
      return [];
    }
  }

  async getJobsForBranchLatestCommit(
    branchName: string,
  ): Promise<{ jobs: Job[]; jobsStatus: JobStatus } | null> {
    if (!this.bitbucketClient || !this.workspace || !this.repoSlug) {
      return null;
    }

    // Primary: the Bitbucket Pipelines of the branch. When they cannot be read (Pipelines not
    // enabled, a token without the pipeline:read scope), the commit statuses are still read: a
    // repository built by Jenkins has nothing else
    let pipelines: any[] = [];
    try {
      pipelines = await this.listBranchPipelines(
        branchName,
        "getJobsForBranchLatestCommit",
      );
    } catch (e) {
      Logger.log(
        `Error fetching pipelines for branch ${branchName}, reading its commit statuses: ${String(e)}`,
      );
    }
    const deploymentPipelines = pickBitbucketBranchDeploymentPipelines(
      pipelines,
      branchName,
    );
    if (deploymentPipelines.length > 0) {
      const job = this.pipelineToJob(deploymentPipelines[0]);
      return { jobs: [job], jobsStatus: this.computeJobsStatus([job]) };
    }

    // Fallback: commit statuses for the latest commit on the branch (Jenkins, external CI). The
    // pipelines left out above report a commit status too: it is not a deployment either
    try {
      const leftOutBuildNumbers = new Set(
        pipelines
          .map((pipeline: any) => String(pipeline?.build_number || ""))
          .filter(Boolean),
      );
      const statusJobs = this.leaveOutMajorBranchChecks(
        await this.listBranchCommitStatusJobs(
          branchName,
          "getJobsForBranchLatestCommit",
        ),
      ).filter((job) => {
        const statusUrl = String(job.webUrl || "");
        const buildNumber = this.isRepositoryUrl(statusUrl)
          ? /\/results\/(\d+)/.exec(statusUrl)?.[1]
          : undefined;
        return !buildNumber || !leftOutBuildNumbers.has(buildNumber);
      });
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

  /**
   * The last major branch deployment check of a branch: the newest run of the
   * check-major-branch-deployment custom pipeline on the branch (scheduled or started by hand). A
   * custom pipeline renamed by the project is still found by its "Check Major Branch Deployment"
   * step. A Jenkins reporting a commit status named after the check is read when no pipeline
   * holds one.
   */
  async getMajorBranchDeploymentCheck(
    branchName: string,
  ): Promise<MajorBranchCheck | null> {
    if (!this.bitbucketClient || !this.workspace || !this.repoSlug) {
      return null;
    }
    try {
      const customPipelines = (
        await this.listBranchPipelines(
          branchName,
          "getMajorBranchDeploymentCheck",
        )
      ).filter(
        (pipeline: any) =>
          pipeline?.target?.ref_name === branchName &&
          pipeline?.target?.selector?.type === "custom",
      );
      const named = customPipelines.find((pipeline: any) =>
        isMajorBranchCheckName(pipeline.target?.selector?.pattern),
      );
      if (named) {
        return this.toMajorBranchCheck(this.pipelineToJob(named));
      }
      for (const pipeline of customPipelines.slice(0, 3)) {
        const jobs = await this.listJobsOfRunCached(
          this.pipelineToJob(pipeline),
          `bitbucket:${pipeline.uuid || pipeline.build_number}`,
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
        ),
      );
    } catch (e) {
      Logger.log(
        `Error reading the deployment check of branch ${branchName}: ${String(e)}`,
      );
      return null;
    }
  }

  // The 30 most recent pipelines of a branch, newest first. The deployment arrow and the deployment
  // check of a branch share one call per refresh.
  private listBranchPipelines(
    branchName: string,
    caller: string,
  ): Promise<any[]> {
    return this.shareRecentCall(`bitbucket:pipelines:${branchName}`, () =>
      this.fetchBranchPipelines(branchName, caller),
    );
  }

  private async fetchBranchPipelines(
    branchName: string,
    caller: string,
  ): Promise<any[]> {
    const q = `target.ref_name = "${branchName}"`;
    const response = await this.bitbucketClient!.pipelines.list({
      workspace: this.workspace,
      repo_slug: this.repoSlug,
      q,
      sort: "-created_on",
      // Enough to reach the deployment behind the nightly checks
      pagelen: 30,
    } as any);
    await this.logApiCall("pipelines.list", { caller, q });
    return response?.data?.values ?? [];
  }

  // The commit statuses of the latest commit of a branch (Jenkins, external CI), as jobs. One call
  // per refresh, shared like listBranchPipelines.
  private listBranchCommitStatusJobs(
    branchName: string,
    caller: string,
  ): Promise<Job[]> {
    return this.shareRecentCall(`bitbucket:statuses:${branchName}`, () =>
      this.fetchBranchCommitStatusJobs(branchName, caller),
    );
  }

  private async fetchBranchCommitStatusJobs(
    branchName: string,
    caller: string,
  ): Promise<Job[]> {
    // listCommitsAt maps to /commits/{revision}, the canonical endpoint for branch commits
    const commitsResponse =
      await this.bitbucketClient!.repositories.listCommitsAt({
        workspace: this.workspace,
        repo_slug: this.repoSlug,
        revision: branchName,
        pagelen: 1,
      } as any);
    await this.logApiCall("repositories.listCommitsAt", {
      caller,
      revision: branchName,
    });
    const latestCommit = commitsResponse?.data?.values?.[0]?.hash;
    if (!latestCommit) {
      return [];
    }
    const statusResponse =
      await this.bitbucketClient!.repositories.listCommitStatuses({
        workspace: this.workspace,
        repo_slug: this.repoSlug,
        commit: latestCommit,
      } as any);
    await this.logApiCall("repositories.listCommitStatuses", {
      caller,
      commit: latestCommit,
    });
    return (statusResponse?.data?.values ?? []).map((s: any) => ({
      name: s.name || s.key || "Build",
      status: this.mapCommitStatusStateToJobStatus(s.state),
      webUrl: s.url || undefined,
      startedAt: s.created_on || undefined,
      updatedAt: s.updated_on || undefined,
      raw: s,
    }));
  }

  // One pipeline as the Job the pipeline diagram displays
  private pipelineToJob(pipeline: any): Job {
    return {
      name:
        pipeline?.target?.selector?.pattern ||
        pipeline?.target?.type ||
        pipeline?.uuid ||
        "Default pipeline name",
      status: this.mapPipelineStateToJobStatus(pipeline?.state),
      webUrl: this.pipelineWebUrl(pipeline),
      startedAt: pipeline?.created_on || undefined,
      updatedAt: pipeline?.completed_on || pipeline?.updated_on || undefined,
      raw: pipeline,
    };
  }

  /**
   * Workspace and repository slug of a remote URL (git@bitbucket.org:workspace/repo.git,
   * https://bitbucket.org/workspace/repo.git), the slug without the ".git" of a clone address:
   * the Pull Request endpoints accept it, the pipelines ones answer 404.
   */
  static workspaceAndSlug(remoteUrl: string): [string, string] | null {
    const match = String(remoteUrl || "").match(
      /[:/]([^/:]+)\/([^/]+?)(\.git)?\/?$/,
    );
    return match ? [match[1], match[2]] : null;
  }

  /**
   * The step of the pipeline a comment links to: .../pipelines/results/<build number>. The
   * checks of a Pull Request are steps of one pipeline, so the one of the kind asked for is
   * looked for.
   */
  async getJobTiming(
    jobUrl: string,
    kind?: JobKind,
  ): Promise<JobTiming | null> {
    const buildNumber = this.isRepositoryUrl(jobUrl)
      ? /\/pipelines\/results\/(\d+)/.exec(jobUrl)?.[1]
      : undefined;
    if (
      !this.bitbucketClient ||
      !this.workspace ||
      !this.repoSlug ||
      !buildNumber
    ) {
      return null;
    }
    const response = await this.bitbucketClient.pipelines.listSteps({
      workspace: this.workspace,
      repo_slug: this.repoSlug,
      pipeline_uuid: buildNumber,
    } as any);
    await this.logApiCall("pipelines.listSteps", {
      caller: "getJobTiming",
      pipeline: buildNumber,
    });
    return pickJobTiming(
      ((response?.data as any)?.values ?? []).map((step: any) => ({
        name: String(step.name || ""),
        startedAt: step.started_on || undefined,
        finishedAt: step.completed_on || undefined,
        waiting: step.state?.name !== "COMPLETED",
      })),
      kind,
    );
  }

  /**
   * The steps of a Bitbucket pipeline, each one with the link to its own page.
   *
   * A pipeline is listed either as itself (it has a uuid) or as the commit status it reports,
   * which only carries the address of its page: the build number at the end of that address
   * names the pipeline as well as its uuid does.
   */
  async listJobsOfRun(run: Job): Promise<Job[]> {
    if (!this.bitbucketClient || !this.workspace || !this.repoSlug) {
      return [];
    }
    // The status of another CI can end the same way: only an address of this repository counts
    const statusUrl = String(run.webUrl || run.raw?.url || "");
    const buildNumber =
      run.raw?.build_number ||
      (this.isRepositoryUrl(statusUrl)
        ? /\/results\/(\d+)/.exec(statusUrl)?.[1]
        : undefined);
    const pipelineId = String(
      (run.raw?.build_number && run.raw?.uuid) || buildNumber || "",
    );
    if (!pipelineId) {
      return [];
    }
    const response = await this.bitbucketClient.pipelines.listSteps({
      workspace: this.workspace,
      repo_slug: this.repoSlug,
      pipeline_uuid: pipelineId,
    } as any);
    await this.logApiCall("pipelines.listSteps", {
      caller: "listJobsOfRun",
      pipeline: pipelineId,
    });
    const steps: any[] = (response?.data as any)?.values ?? [];
    const pipelineUrl =
      buildNumber && this.repoInfo?.webUrl
        ? `${this.repoInfo.webUrl}/pipelines/results/${buildNumber}`
        : "";
    return steps.map((step: any) => ({
      name: String(step.name || ""),
      status: this.mapPipelineStateToJobStatus(step.state),
      webUrl:
        pipelineUrl && step.uuid
          ? `${pipelineUrl}/steps/${encodeURIComponent(step.uuid)}`
          : run.webUrl,
      updatedAt: step.completed_on || step.started_on || undefined,
      startedAt: step.started_on || run.startedAt || undefined,
    }));
  }

  // The API gives a pipeline no web address: its page is the build number under the repository
  private pipelineWebUrl(pipeline: any): string | undefined {
    if (pipeline?.links?.html?.href) {
      return pipeline.links.html.href;
    }
    return pipeline?.build_number && this.repoInfo?.webUrl
      ? `${this.repoInfo.webUrl}/pipelines/results/${pipeline.build_number}`
      : undefined;
  }

  // True for an address under the page of this repository. The slug is compared whatever its
  // case: a remote can be written with capitals Bitbucket does not use in its own links
  private isRepositoryUrl(url: string): boolean {
    const base = String(this.repoInfo?.webUrl || "")
      .toLowerCase()
      .replace(/\/+$/, "");
    return (
      !!base &&
      String(url || "")
        .toLowerCase()
        .startsWith(`${base}/`)
    );
  }

  private mapPipelineStateToJobStatus(
    state: Schema.PipelineState | undefined,
  ): JobStatus {
    if (!state) {
      return "unknown";
    }
    // Bitbucket Pipeline state structure:
    // - state.name: Current stage (e.g., "PENDING", "IN_PROGRESS", "COMPLETED")
    // - state.result.name: Final result (e.g., "SUCCESSFUL", "FAILED", "STOPPED", "ERROR")
    // Priority: check result first for completed pipelines, then stage
    const stateAny = state as any;
    const resultName = stateAny.result?.name;
    const stageName = stateAny.name;
    const statusString = resultName || stageName;
    if (!statusString) {
      return "unknown";
    }
    const statusLower = String(statusString).toLowerCase();
    // Map Bitbucket pipeline states to JobStatus
    // Stage states
    if (statusLower === "pending" || statusLower === "queued") {
      return "pending";
    }
    if (statusLower === "in_progress" || statusLower === "running") {
      return "running";
    }
    // Result states (for completed pipelines)
    if (statusLower === "successful" || statusLower === "passed") {
      return "success";
    }
    if (
      statusLower === "failed" ||
      statusLower === "error" ||
      statusLower === "stopped" ||
      statusLower === "expired" ||
      statusLower === "unhandled"
    ) {
      return "failed";
    }
    // If completed but no clear result
    if (statusLower === "completed") {
      return "unknown";
    }
    return "unknown";
  }

  // Maps Bitbucket commit status state strings to JobStatus.
  // Used for external CI systems (Jenkins, CircleCI, etc.) that report via the commit status API.
  private mapCommitStatusStateToJobStatus(
    state: string | undefined,
  ): JobStatus {
    if (!state) {
      return "unknown";
    }
    switch (String(state).toUpperCase()) {
      case "SUCCESSFUL":
        return "success";
      case "FAILED":
        return "failed";
      case "INPROGRESS":
        return "running";
      case "STOPPED":
        return "failed";
      default:
        return "unknown";
    }
  }

  // Helper to convert raw Bitbucket PR and attach jobs/jobsStatus
  // Batch helper: convert an array of raw Bitbucket PRs and enrich each with jobs
  private async convertAndCollectJobsList(
    rawPrs: Schema.PaginatedPullrequests["values"],
    options: { withJobs: boolean },
  ): Promise<PullRequest[]> {
    if (!rawPrs || rawPrs.length === 0) {
      return [];
    }
    // Bounded: Promise.all over every Pull Request fires one pipeline call each at once, and
    // Bitbucket answers a burst like that with 429s that cost more than the queue saves
    const converted: PullRequest[] = await mapWithConcurrency(
      rawPrs,
      async (r) => {
        const conv = this.convertToPullRequest(r);
        if (options.withJobs === true) {
          try {
            const jobs = await this.fetchLatestJobsForPullRequest(r, conv);
            conv.jobs = jobs;
            conv.jobsStatus = this.computeJobsStatus(jobs);
          } catch (e) {
            Logger.log(
              `Error fetching jobs for PR #${conv.number}: ${String(e)}`,
            );
          }
        }
        return conv;
      },
      PROVIDER_BATCH_PROFILES.bitbucket,
    );
    return converted;
  }
}

/**
 * The pipelines of a branch whose result the deployment arrow of the branch shows, newest first,
 * out of the pipelines Bitbucket lists for its name.
 *
 * Only the pipelines of a push to the branch itself count: a Pull Request pipeline has another
 * kind of target, a custom pipeline (the major branch deployment check, or any pipeline started
 * by hand from its selector) deploys nothing, and neither does a scheduled run.
 */
export function pickBitbucketBranchDeploymentPipelines(
  pipelines: any[],
  branchName: string,
): any[] {
  return (pipelines || []).filter(
    (pipeline: any) =>
      pipeline?.target?.type === "pipeline_ref_target" &&
      pipeline.target.ref_name === branchName &&
      pipeline.target.selector?.type !== "custom" &&
      pipeline.trigger?.name !== "SCHEDULE",
  );
}
