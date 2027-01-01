import * as vscode from "vscode";
import { GitProvider } from "./gitProvider";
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
import { mapAzureMergeStatus } from "./utils/mergeStatus";
import { azurePictureUrl } from "./utils/azureIdentity";
import { isSameServer } from "../userPictures";
import * as azdev from "azure-devops-node-api";
import { GitApi } from "azure-devops-node-api/GitApi";
import {
  PullRequestStatus,
  GitPullRequest,
  GitStatusState,
} from "azure-devops-node-api/interfaces/GitInterfaces";
import { Logger } from "../../logger";
import { PROVIDER_BATCH_PROFILES, mapWithConcurrency } from "../concurrency";
import {
  getCachedPullRequestDescription,
  repositoryKeyFromRemoteUrl,
  setCachedPullRequestDescription,
} from "../pullRequestDescriptionCache";
import { SecretsManager, SecretSource } from "../secretsManager";
import { PROVIDER_ENV_VAR_NAMES } from "../envFileCredentials";
import { BuildApi } from "azure-devops-node-api/BuildApi";
import { BearerCredentialHandler } from "azure-devops-node-api/handlers/bearertoken";
import { t } from "../../i18n/i18n";
import {
  promptForToken,
  showAuthFailureGuidance,
} from "../providerCredentials";
import { httpStatusOf } from "../concurrency";
import {
  acceptsAzureCliTokens,
  AZURE_CLI,
  readAzureOrganizationTenant,
} from "./utils/azureCli";
import { ProviderCliTarget } from "./utils/providerCliCommands";
import {
  forgetProviderCliToken,
  getProviderCliToken,
} from "./utils/providerCliToken";
import {
  ensureProviderCliLogin,
  getProviderCliTokenOrWarn,
  providerCliChoiceLabel,
  warnNoValidProviderCliLogin,
} from "./utils/providerCliSetup";

/**
 * Azure DevOps Git Provider
 *
 * Authentication:
 * - OAuth (Microsoft Account): Works for users in the same tenant
 * - Personal Access Token (PAT): Required for guest users or cross-tenant access
 *
 * Guest User Issue:
 * When a user from a different Azure AD tenant (e.g., user@external.com accessing an org
 * in different-tenant.com), OAuth tokens may fail with "TF400813: User is not authorized"
 * even though authentication succeeds. This is because the OAuth token doesn't grant
 * proper permissions for guest users.
 *
 * Solution:
 * The initialize() method will:
 * 1. Use the login of the Azure CLI (az) when the user chose it: it is made in the tenant of the
 *    organization, which also works for guest users
 * 2. Otherwise check for a stored PAT in VS Code secrets
 * 3. If found, use PAT authentication
 * 4. Otherwise, fall back to OAuth
 *
 * The authenticate() method offers users the choice between OAuth, the Azure CLI and PAT.
 */
export class GitProviderAzure extends GitProvider {
  private static readonly AZURE_DEVOPS_SCOPE =
    "499b84ac-1321-427f-aa17-267ca6975798/.default";

  connection: azdev.WebApi | null = null;
  gitApi: GitApi | null = null;
  buildApi: BuildApi | null = null;
  // Set when connected through the VS Code Microsoft session: its token expires after about an
  // hour, and refreshCredentials() swaps the fresh one into this handler, shared by every API client
  private oauthHandler: BearerCredentialHandler | null = null;
  // State of refreshCredentials(): last check time, the check in progress, and the Microsoft
  // session last given to initialize(). The session id, unlike its token, survives the hourly
  // token renewal, so a session that failed is not retried every hour.
  private static readonly CREDENTIALS_CHECK_INTERVAL_MS = 60 * 1000;
  private credentialsCheckedAt = 0;
  private credentialsCheck: Promise<void> | null = null;
  private lastTriedOAuthSessionId: string | null = null;
  private usesPersonalAccessToken = false;
  // Set when connected with the login of the Azure CLI (az). Its token is the same kind as the one
  // of the Microsoft session, and is renewed the same way.
  private cliTarget: ProviderCliTarget | null = null;

  describeGitProvider(): ProviderDescription {
    return {
      providerLabel: "Azure DevOps",
      pullRequestLabel: t("pullRequestLabel"),
      pullRequestsWebUrl: this.repoInfo?.webUrl
        ? `${this.repoInfo.webUrl}/pullrequests`
        : "",
    };
  }

  handlesNativeGitAuth(): boolean {
    return true;
  }

  async disconnect(): Promise<void> {
    // Azure DevOps can use either OAuth (VS Code authentication) or PAT
    // Delete PAT if stored
    try {
      await SecretsManager.deleteSecret(this.hostKey + "_TOKEN");
    } catch {
      // Ignore if secret doesn't exist
    }

    // OAuth sessions are managed by VS Code and cannot be removed programmatically,
    // so remember the explicit disconnect to prevent initialize() from silently
    // re-connecting from the still-present session.
    await SecretsManager.setSecret(this.hostKey + "_DISCONNECTED", "true");
    await SecretsManager.deleteSecret(this.hostKey + "_AZURE_CLI_AUTH").catch(
      () => {},
    );
    if (this.cliTarget) {
      forgetProviderCliToken(AZURE_CLI, this.cliTarget);
    }
    this.cliTarget = null;
    this.oauthHandler = null;
    this.connection = null;
    this.gitApi = null;
    this.buildApi = null;
    this.isActive = false;
    Logger.log(
      `Disconnected from Azure DevOps (${this.repoInfo?.host || "unknown host"})`,
    );
    await super.disconnect();
  }

  getCreateTokenOptions(): CreateTokenOption[] {
    const orgUrl = this.buildOrganizationUrl();
    const url = orgUrl
      ? `${orgUrl}/_usersSettings/tokens`
      : "https://dev.azure.com/_usersSettings/tokens";
    return [
      {
        id: "pat",
        label: t("createAzurePat"),
        url,
        scopesHint:
          "Code (Read & Write), Build (Read & Execute), Work Items (Read & Write)",
      },
    ];
  }

  async authenticate(): Promise<boolean | null> {
    const oauthLabel = t("azureDevOpsAuthOAuth");
    const patLabel = t("azureDevOpsAuthPAT");
    // The Azure CLI logs in to the tenant of the organization, and only if it has one
    const organizationUrl = this.buildOrganizationUrl();
    const tenant = organizationUrl
      ? await readAzureOrganizationTenant(organizationUrl)
      : null;
    const cliLabel = acceptsAzureCliTokens(tenant)
      ? await providerCliChoiceLabel(AZURE_CLI)
      : null;
    const choice = await vscode.window.showInformationMessage(
      t("gitAuthMethod", { provider: "Azure DevOps" }),
      {
        modal: true,
        detail: cliLabel ? undefined : t("azureCliRefusedByOrganization"),
      },
      oauthLabel,
      ...(cliLabel ? [cliLabel] : []),
      patLabel,
    );

    if (!choice) {
      return null;
    }

    if (choice === patLabel) {
      return await this.authenticateWithPAT();
    }

    if (choice === cliLabel) {
      const target = this.buildCliTarget(tenant);
      return (await ensureProviderCliLogin(AZURE_CLI, target))
        ? await this.authenticateWithCli(target)
        : null;
    }

    return await this.authenticateWithOAuth();
  }

  private async authenticateWithPAT(): Promise<boolean | null> {
    const token = await promptForToken({
      providerLabel: "Azure DevOps",
      inputPrompt: t("azureDevOpsEnterPAT"),
      createTokenOptions: this.getCreateTokenOptions(),
    });

    if (!token) {
      return null;
    }

    // An organization that refuses the Azure CLI leaves that choice to the others of the host
    const replacesCli = (await this.readCliTarget()) !== null;
    await SecretsManager.setSecret(this.hostKey + "_TOKEN", token);
    await this.forgetSecrets(
      "_DISCONNECTED",
      ...(replacesCli ? ["_AZURE_CLI_AUTH"] : []),
    );
    await this.initialize();
    return this.isActive;
  }

  private async authenticateWithCli(
    target: ProviderCliTarget,
  ): Promise<boolean> {
    // The choice and the tenant are stored, never the token. It is used before a stored PAT, which
    // is kept: another organization of the host may only accept that one
    await SecretsManager.setSecret(
      this.hostKey + "_AZURE_CLI_AUTH",
      target.tenant || "true",
    );
    await this.forgetSecrets("_DISCONNECTED");
    await this.initialize();
    return this.isActive;
  }

  private buildCliTarget(tenant: string | null): ProviderCliTarget {
    const host = this.repoInfo?.host || "dev.azure.com";
    return tenant ? { host, tenant } : { host };
  }

  private async forgetSecrets(...suffixes: string[]): Promise<void> {
    for (const suffix of suffixes) {
      await SecretsManager.deleteSecret(this.hostKey + suffix).catch(() => {});
    }
  }

  /**
   * The login of the Azure CLI to use when the user chose it, else null. The choice is kept for the
   * host, which every organization of dev.azure.com shares, while each has its own tenant: it is
   * asked again, and the stored one is only used when the server does not tell it.
   */
  private async readCliTarget(): Promise<ProviderCliTarget | null> {
    const cliAuth = await SecretsManager.getSecret(
      this.hostKey + "_AZURE_CLI_AUTH",
    );
    if (!cliAuth) {
      return null;
    }
    const organizationUrl = this.buildOrganizationUrl();
    const tenant =
      (organizationUrl &&
        (await readAzureOrganizationTenant(organizationUrl))) ||
      (cliAuth === "true" ? null : cliAuth);
    return acceptsAzureCliTokens(tenant) ? this.buildCliTarget(tenant) : null;
  }

  private async authenticateWithOAuth(): Promise<boolean> {
    const session = await vscode.authentication.getSession(
      "microsoft",
      [GitProviderAzure.AZURE_DEVOPS_SCOPE],
      { forceNewSession: true },
    );

    if (!session?.accessToken) {
      return false;
    }

    // The PAT kept behind the Azure CLI choice would be used before the session
    const replacesCli = (await this.readCliTarget()) !== null;
    await this.forgetSecrets(
      "_DISCONNECTED",
      ...(replacesCli ? ["_AZURE_CLI_AUTH", "_TOKEN"] : []),
    );
    await this.initialize();
    return this.isActive;
  }

  async initialize() {
    this.cliTarget = await this.readCliTarget();
    const resolvedPat = this.cliTarget
      ? undefined
      : await SecretsManager.resolveSecret(
          this.hostKey + "_TOKEN",
          PROVIDER_ENV_VAR_NAMES.azureToken,
        );
    const pat = resolvedPat?.value;
    const credentialSource: SecretSource | undefined = resolvedPat?.source;
    let authHandler: any;
    this.oauthHandler = null;
    this.usesPersonalAccessToken = !!pat;
    if (pat) {
      authHandler = azdev.getPersonalAccessTokenHandler(pat);
    } else if (this.cliTarget) {
      const target = this.cliTarget;
      const token = await getProviderCliTokenOrWarn(AZURE_CLI, target, () =>
        this.authenticateWithCli(target),
      );
      authHandler = token ? new BearerCredentialHandler(token) : null;
      this.oauthHandler = authHandler;
    } else {
      // The native VS Code (OAuth) session cannot be removed programmatically, so
      // honor an explicit disconnect to avoid silently re-connecting from it.
      const disconnected = await SecretsManager.getSecret(
        this.hostKey + "_DISCONNECTED",
      );
      if (disconnected) {
        return;
      }
      const { session } = await this.getOAuthSession();
      authHandler = session
        ? new BearerCredentialHandler(session.accessToken)
        : null;
      this.oauthHandler = authHandler;
      this.lastTriedOAuthSessionId = session?.id || null;
    }

    if (!authHandler || !this.repoInfo) {
      return;
    }

    const orgUrl = this.buildOrganizationUrl();
    if (!orgUrl) {
      return;
    }

    this.connection = new azdev.WebApi(orgUrl, authHandler);

    try {
      this.gitApi = await this.connection.getGitApi();
      await this.logApiCall("connection.getGitApi", { caller: "initialize" });

      // Validate token by requesting repository info. Its id is kept: the build listings can be
      // scoped to this repository instead of scanning every pipeline of the project.
      const repository = await this.gitApi.getRepository(
        this.repoInfo.repo,
        this.repoInfo.owner,
      );
      this.azureRepositoryId = repository?.id || null;
      await this.logApiCall("gitApi.getRepository", { caller: "initialize" });

      this.buildApi = await this.connection.getBuildApi();
      await this.logApiCall("connection.getBuildApi", { caller: "initialize" });

      this.isActive = true;
    } catch (e: any) {
      Logger.log(
        `Azure DevOps authentication failed: ${e?.message || String(e)}`,
      );
      this.gitApi = null;
      this.isActive = false;
      if (this.cliTarget && [401, 403].includes(httpStatusOf(e) || 0)) {
        // The account az is logged in with has no access to the organization
        const target = this.cliTarget;
        void warnNoValidProviderCliLogin(AZURE_CLI, target, () =>
          this.authenticateWithCli(target),
        );
        return;
      }
      await showAuthFailureGuidance({
        providerName: "Azure DevOps",
        guidance: t("azureDevOpsAuthInfo"),
        retry: () => this.reauthenticateAndRefresh(),
        docUrl:
          "https://learn.microsoft.com/en-us/azure/devops/organizations/accounts/use-personal-access-tokens-to-authenticate",
        onlyIfPipelineConfigured: true,
        credentialSource,
      });
    }
  }

  /**
   * The Microsoft session token, or the one of the Azure CLI, when the provider is connected with
   * it rather than with a Personal Access Token. Read from VS Code or az at each call, which renew
   * it silently: the caller must not keep it, it expires after about an hour. The CLI sends it as
   * a Bearer token (azdev.getHandlerFromToken).
   *
   * A command reads it once, when it starts: one that runs longer than the token still lives is
   * rejected by Azure DevOps on the way. A stored Personal Access Token has no such limit.
   *
   * Silent: it is read for every command launch, and must never put a sign-in request on the
   * Accounts menu of a user who just signed out.
   */
  async getNativeSessionToken(): Promise<string | null> {
    if (!this.isActive || this.usesPersonalAccessToken) {
      return null;
    }
    const { session } = await this.getOAuthSession({ silent: true });
    return session?.accessToken || null;
  }

  /**
   * The provider instance lives as long as the window, and the Microsoft session token it was
   * built with expires after about an hour. Every call then failed with 401 and was answered with
   * an empty list, while the provider still looked connected: with several windows open, only the
   * one initialized last showed Azure DevOps data. The current token is read again here (VS Code
   * renews it silently) and swapped into the handler all the API clients share.
   *
   * A window that started before the Microsoft session was available initialized as not
   * connected and stayed so: it is initialized again once a session it has not tried yet is there.
   * A window whose session was signed out shows as not connected.
   *
   * Called on every getInstance(): checked at most once a minute, and concurrent calls share one
   * check.
   */
  async refreshCredentials(): Promise<void> {
    if (this.credentialsCheck) {
      return this.credentialsCheck;
    }
    if (
      Date.now() - this.credentialsCheckedAt <
      GitProviderAzure.CREDENTIALS_CHECK_INTERVAL_MS
    ) {
      return;
    }
    this.credentialsCheck = this.checkCredentials().finally(() => {
      this.credentialsCheckedAt = Date.now();
      this.credentialsCheck = null;
    });
    return this.credentialsCheck;
  }

  private async checkCredentials(): Promise<void> {
    if (this.oauthHandler && this.isActive) {
      const { session, failed } = await this.getOAuthSession();
      if (session && session.accessToken !== this.oauthHandler.token) {
        Logger.log("Azure DevOps: Microsoft session token renewed");
        this.oauthHandler.token = session.accessToken;
        this.resetPullRequestBuildIndex();
      } else if (!session && !failed) {
        // Signed out: every call would answer 401 while still looking connected
        Logger.log("Azure DevOps: Microsoft session signed out");
        this.oauthHandler = null;
        this.connection = null;
        this.gitApi = null;
        this.buildApi = null;
        this.isActive = false;
        this.lastTriedOAuthSessionId = null;
        this.resetPullRequestBuildIndex();
      }
      return;
    }
    // A PAT does not expire under the window, and a rejected one waits for the user, like a login
    // of the Azure CLI
    if (this.isActive || this.usesPersonalAccessToken || this.cliTarget) {
      return;
    }
    const disconnected = await SecretsManager.getSecret(
      this.hostKey + "_DISCONNECTED",
    );
    if (disconnected) {
      return;
    }
    const { session } = await this.getOAuthSession();
    // A session that already failed is not retried: initialize() would show its failure guidance again
    if (session && session.id !== this.lastTriedOAuthSessionId) {
      this.lastTriedOAuthSessionId = session.id;
      await this.initialize();
    }
  }

  // failed: the session could not be read, which does not mean it is gone.
  // silent: no sign-in request is added to the Accounts menu when there is no session.
  // The login of the Azure CLI answers like a session when the provider is connected with it.
  private async getOAuthSession(options: { silent?: boolean } = {}): Promise<{
    session: Pick<vscode.AuthenticationSession, "id" | "accessToken"> | null;
    failed: boolean;
  }> {
    if (this.cliTarget) {
      const { token, reason } = await getProviderCliToken(
        AZURE_CLI,
        this.cliTarget,
      );
      return {
        session: token
          ? { id: AZURE_CLI.executable, accessToken: token }
          : null,
        failed: reason === "failed",
      };
    }
    try {
      const session = await vscode.authentication.getSession(
        "microsoft",
        [GitProviderAzure.AZURE_DEVOPS_SCOPE],
        options.silent ? { silent: true } : { createIfNone: false },
      );
      return {
        session: session?.accessToken ? session : null,
        failed: false,
      };
    } catch (e: any) {
      Logger.log(
        `Unable to read the Microsoft session for Azure DevOps: ${e?.message || String(e)}`,
      );
      return { session: null, failed: true };
    }
  }

  // The pictures of Azure DevOps are only given to somebody who is connected
  async getPictureHeaders(url: string): Promise<Record<string, string>> {
    const options: { headers: Record<string, string> } = { headers: {} };
    if (this.connection && isSameServer(url, this.connection.serverUrl)) {
      this.connection.authHandler.prepareRequest(options as any);
    }
    return options.headers;
  }

  private buildOrganizationUrl(): string | null {
    if (!this.repoInfo?.webUrl) {
      return null;
    }

    // Extract organization from webUrl (format: https://host/org/project/_git/repo)
    const match = this.repoInfo.webUrl.match(/^https?:\/\/([^/]+)\/([^/]+)/);
    if (!match) {
      return null;
    }

    const [, host, organization] = match;
    return `https://${host}/${organization}`;
  }

  async listOpenPullRequests(): Promise<PullRequest[]> {
    if (!this.repoInfo || !this.gitApi) {
      return [];
    }
    try {
      const prs = await this.listPullRequestsPaged(
        { status: PullRequestStatus.Active },
        "listOpenPullRequests",
      );
      return await this.convertAndCollectJobsList(
        await this.completeTruncatedDescriptions(prs || []),
        "",
        {
          withJobs: true,
        },
      );
    } catch {
      return [];
    }
  }

  async getPullRequestByNumber(
    number: number,
    options?: { withJobs?: boolean },
  ): Promise<PullRequest | null> {
    if (!this.repoInfo || !this.gitApi) {
      return null;
    }
    try {
      const pullRequest = await this.gitApi.getPullRequestById(
        number,
        this.repoInfo.owner,
      );
      await this.logApiCall("getPullRequestById", {
        caller: "getPullRequestByNumber",
        number,
      });
      if (!pullRequest) {
        return null;
      }
      const branchName = (pullRequest.targetRefName || "").replace(
        "refs/heads/",
        "",
      );
      const converted = await this.convertAndCollectJobsList(
        [pullRequest],
        branchName,
        { withJobs: options?.withJobs === true },
      );
      return converted[0] || null;
    } catch (err) {
      Logger.log(`Error fetching PR ${number}: ${String(err)}`);
      return null;
    }
  }

  // Azure DevOps has no text search of Pull Requests: the most recent ones are listed, then
  // filtered here. 3 pages of 100 keep a keystroke cheap on a repository with a long history.
  private static readonly SEARCH_PAGE_SIZE = 100;
  private static readonly SEARCH_MAX_PAGES = 3;
  // The listed Pull Requests are kept this long, so that the next keystrokes do not page again
  private static readonly SEARCH_LIST_MAX_AGE_MS = 60 * 1000;
  private searchListCache?: {
    fetchedAt: number;
    pullRequests: Promise<GitPullRequest[]>;
  };

  /**
   * Filters the most recent Pull Requests of the repository on their title, description and
   * source branch. `truncated` says the repository has more Pull Requests than the pages read,
   * so an older one can be missing from the answer.
   *
   * The list API cuts descriptions at 400 characters. They are not read again one by one: a
   * search that misses a word far down a description is cheaper than one call per Pull Request.
   */
  async searchPullRequests(
    query: string,
    options?: { limit?: number },
  ): Promise<PullRequestSearchResult | null> {
    if (!this.repoInfo || !this.gitApi) {
      return null;
    }
    const limit = this.searchLimit(options);
    const text = String(query || "").trim();
    if (!text) {
      return { pullRequests: [], truncated: false };
    }
    try {
      const listed = await this.listPullRequestsForSearch();
      const truncated =
        listed.length >=
        GitProviderAzure.SEARCH_PAGE_SIZE * GitProviderAzure.SEARCH_MAX_PAGES;
      const matching = listed
        .filter(
          (rawPr) =>
            rawPr.status === PullRequestStatus.Active ||
            rawPr.status === PullRequestStatus.Completed,
        )
        .filter((rawPr) =>
          this.pullRequestMatchesSearch(text, {
            title: rawPr.title,
            description: rawPr.description,
            sourceBranch: (rawPr.sourceRefName || "").replace(
              /^refs\/heads\//,
              "",
            ),
          }),
        )
        .map((rawPr) => {
          const pullRequest = this.convertToPullRequest(rawPr, "");
          // A completed Pull Request is a merged one: Azure DevOps closes without merging by
          // abandoning, and those are already left out
          if (rawPr.status === PullRequestStatus.Completed) {
            pullRequest.state = "merged";
          }
          return pullRequest;
        });
      return this.buildSearchResult(matching, limit, truncated);
    } catch (err) {
      // Nothing is kept from a failed listing: the next keystroke asks again
      this.searchListCache = undefined;
      Logger.log(`Error searching Azure DevOps Pull Requests: ${String(err)}`);
      return { pullRequests: [], truncated: false };
    }
  }

  /**
   * The Pull Requests a search filters, whatever their status, most recent first. The promise is
   * kept rather than its result, so that two keystrokes in a row share one listing.
   */
  private listPullRequestsForSearch(): Promise<GitPullRequest[]> {
    const cached = this.searchListCache;
    if (
      cached &&
      Date.now() - cached.fetchedAt < GitProviderAzure.SEARCH_LIST_MAX_AGE_MS
    ) {
      return cached.pullRequests;
    }
    const pullRequests = this.listPullRequestsPaged(
      { status: PullRequestStatus.All },
      "searchPullRequests",
      {
        pageSize: GitProviderAzure.SEARCH_PAGE_SIZE,
        maxPages: GitProviderAzure.SEARCH_MAX_PAGES,
      },
    );
    this.searchListCache = { fetchedAt: Date.now(), pullRequests };
    return pullRequests;
  }

  async getActivePullRequestFromBranch(
    branchName: string,
  ): Promise<PullRequest | null> {
    if (!this.repoInfo || !this.gitApi) {
      return null;
    }
    try {
      const prs = await this.gitApi.getPullRequests(
        this.repoInfo.repo,
        {
          sourceRefName: `refs/heads/${branchName}`,
          status: PullRequestStatus.Active,
        },
        this.repoInfo.owner,
        undefined,
        undefined,
        1, // top: only need the first one
      );
      await this.logApiCall("gitApi.getPullRequests", {
        caller: "getActivePullRequestFromBranch",
        sourceRefName: `refs/heads/${branchName}`,
        status: "Active",
      });
      if (!prs || prs.length === 0) {
        return null;
      }
      const converted = await this.convertAndCollectJobsList(
        prs.slice(0, 1),
        branchName,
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

  async listPullRequestsInBranchSinceLastMerge(
    currentBranchName: string,
    targetBranchName: string,
    childBranchesNames: string[],
  ): Promise<PullRequest[]> {
    if (!this.repoInfo || !this.gitApi) {
      return [];
    }

    try {
      // Step 1: Find the last completed PR from currentBranch to targetBranch
      const lastMergedPRs = await this.gitApi.getPullRequests(
        this.repoInfo.repo,
        {
          sourceRefName: `refs/heads/${currentBranchName}`,
          targetRefName: `refs/heads/${targetBranchName}`,
          status: PullRequestStatus.Completed,
        },
        this.repoInfo.owner,
        undefined,
        undefined,
        1, // top: only need the latest one
      );
      await this.logApiCall("gitApi.getPullRequests", {
        caller: "listPullRequestsInBranchSinceLastMerge",
        action: "findLastMerged",
        sourceRefName: `refs/heads/${currentBranchName}`,
        targetRefName: `refs/heads/${targetBranchName}`,
        status: "Completed",
      });

      const lastMergedPrToTarget =
        lastMergedPRs && lastMergedPRs.length > 0 ? lastMergedPRs[0] : null;

      // Step 2: Get commits since last merge
      const commitsCriteria: any = {
        compareVersion: {
          version: currentBranchName,
          versionType: 0, // GitVersionType.Branch
        },
      };

      // If there was a previous merge, use the merge commit (from target branch) as the base comparison point
      if (lastMergedPrToTarget?.lastMergeSourceCommit?.commitId) {
        commitsCriteria.itemVersion = {
          version: lastMergedPrToTarget?.lastMergeSourceCommit?.commitId,
          versionType: 2, // GitVersionType.Commit
        };
      } else {
        // No previous merge, compare against target branch to get all commits
        // Just list all commits in currentBranch
        commitsCriteria.itemVersion = {
          version: targetBranchName,
          versionType: 0, // GitVersionType.Branch
        };
      }

      const commits = await this.gitApi.getCommitsBatch(
        commitsCriteria,
        this.repoInfo.repo,
        this.repoInfo.owner,
      );
      await this.logApiCall("gitApi.getCommitsBatch", {
        caller: "listPullRequestsInBranchSinceLastMerge",
        ...commitsCriteria,
      });

      if (!commits || commits.length === 0) {
        return [];
      }

      // Create a Set of commit IDs for fast lookup
      const commitIds = new Set(
        commits.map((c) => c.commitId).filter((id): id is string => !!id),
      );

      // Step 3-6: Get completed PRs targeting currentBranch and child branches,
      // keep those whose merge commit belongs to our commit list, dedupe, convert
      const allBranches = [currentBranchName, ...childBranchesNames];
      return await this.collectMergedPRsForCommits(
        allBranches,
        commitIds,
        currentBranchName,
        this.oldestCommitDateWithMargin(commits),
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
    if (!this.repoInfo || !this.gitApi) {
      return undefined;
    }
    try {
      const branch = await this.gitApi.getBranch(
        this.repoInfo.repo,
        branchName,
        this.repoInfo.owner,
      );
      await this.logApiCall("gitApi.getBranch", {
        caller: "getBranchLatestCommitId",
        branch: branchName,
      });
      return branch?.commit?.commitId;
    } catch (err) {
      Logger.log(
        `Error fetching latest commit for branch ${branchName}: ${String(err)}`,
      );
      return undefined;
    }
  }

  /**
   * Lists the go lives (completed PRs into a top branch such as main/prod), most
   * recent first. Each completed PR into the branch is a go live; only the merge
   * commit and a few display fields are returned (no PR contents).
   */
  async fetchGoLives(branchName: string): Promise<GoLive[]> {
    if (!this.repoInfo || !this.gitApi) {
      return [];
    }
    try {
      const prs = await this.gitApi.getPullRequests(
        this.repoInfo.repo,
        {
          targetRefName: `refs/heads/${branchName}`,
          status: PullRequestStatus.Completed,
        },
        this.repoInfo.owner,
        undefined,
        undefined,
        100, // top: a page of recent promotions is plenty for the selector
      );
      await this.logApiCall("gitApi.getPullRequests", {
        caller: "fetchGoLives",
        targetRefName: `refs/heads/${branchName}`,
        status: "Completed",
      });
      return (prs || [])
        .filter((pr: any) => pr?.lastMergeCommit?.commitId)
        .map((pr: any) => ({
          id: pr.lastMergeCommit.commitId,
          prNumber: pr.pullRequestId,
          title: pr.title,
          mergeDate: pr.closedDate
            ? new Date(pr.closedDate).toISOString()
            : undefined,
          webUrl: this.buildPullRequestWebUrl(pr),
        }));
    } catch (err) {
      Logger.log(`Error fetching Azure go lives: ${String(err)}`);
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
    if (!this.repoInfo || !this.gitApi || !mergeCommitId) {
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
      // go live). Without it we cannot bound the go live, so bail out rather than
      // over-reporting every completed PR.
      let firstParent: string | undefined;
      try {
        const mergeCommit = await this.gitApi.getCommit(
          mergeCommitId,
          this.repoInfo.repo,
          this.repoInfo.owner,
        );
        await this.logApiCall("gitApi.getCommit", {
          caller: "listPullRequestsInGoLive",
          commitId: mergeCommitId,
        });
        firstParent = mergeCommit?.parents?.[0];
      } catch (err) {
        Logger.log(
          `Error fetching merge commit ${mergeCommitId}: ${String(err)}`,
        );
      }
      if (!firstParent) {
        return [];
      }

      // Step 2: Commits introduced by the go live (firstParent..mergeCommit)
      const commits = await this.gitApi.getCommitsBatch(
        {
          compareVersion: {
            version: mergeCommitId,
            versionType: 2, // GitVersionType.Commit
          },
          itemVersion: {
            version: firstParent,
            versionType: 2, // GitVersionType.Commit
          },
        } as any,
        this.repoInfo.repo,
        this.repoInfo.owner,
      );
      await this.logApiCall("gitApi.getCommitsBatch", {
        caller: "listPullRequestsInGoLive",
        compareVersion: mergeCommitId,
        itemVersion: firstParent,
      });
      if (!commits || commits.length === 0) {
        return [];
      }
      const commitIds = new Set(
        commits.map((c) => c.commitId).filter((id): id is string => !!id),
      );
      // The merge commit itself may not be part of the batch, so add it so the
      // go-live promotion PR matches too.
      commitIds.add(mergeCommitId);

      // Step 3-5: same matching as listPullRequestsInBranchSinceLastMerge
      const allBranches = [branchName, ...childBranchesNames];
      const result = await this.collectMergedPRsForCommits(
        allBranches,
        commitIds,
        branchName,
        this.oldestCommitDateWithMargin(commits),
      );
      this.setCachedLatestMergePrs(cacheKey, result);
      return result;
    } catch (err) {
      Logger.log(`Error in listPullRequestsInGoLive: ${String(err)}`);
      return [];
    }
  }

  /**
   * Shared tail of the "PRs in branch" queries: fetch all completed PRs targeting
   * each branch in `allBranches`, keep those whose merge (or source) commit id is
   * part of `commitIds`, dedupe by PR id and convert to the common PullRequest
   * shape.
   */
  private async collectMergedPRsForCommits(
    allBranches: string[],
    commitIds: Set<string>,
    convertBranchName: string,
    // Oldest commit of the window: the listing is bounded to the Pull Requests closed since then
    // rather than crawling the whole completed history of the branch
    closedSince?: Date,
  ): Promise<PullRequest[]> {
    const prResults = await mapWithConcurrency(
      allBranches,
      async (branchName) =>
        await this.fetchCompletedPullRequestsRaw(
          branchName,
          closedSince,
          "collectMergedPRsForCommits",
        ),
      PROVIDER_BATCH_PROFILES.azure,
    );
    const allMergedPRs: any[] = prResults.flat();

    const relevantPRs = allMergedPRs.filter((pr) => {
      const mergeCommitId = pr.lastMergeCommit?.commitId;
      if (mergeCommitId && commitIds.has(mergeCommitId)) {
        return true;
      }
      // Also check the source commit (last commit from the PR branch before merge)
      const sourceCommitId = pr.lastMergeSourceCommit?.commitId;
      if (sourceCommitId && commitIds.has(sourceCommitId)) {
        return true;
      }
      return false;
    });

    const uniquePRsMap = new Map();
    for (const pr of relevantPRs) {
      if (!uniquePRsMap.has(pr.pullRequestId)) {
        uniquePRsMap.set(pr.pullRequestId, pr);
      }
    }
    const uniquePRs = await this.completeTruncatedDescriptions(
      Array.from(uniquePRsMap.values()),
    );

    return await this.convertAndCollectJobsList(uniquePRs, convertBranchName, {
      withJobs: false,
    });
  }

  async listMergedPullRequestsIntoBranch(
    targetBranchName: string,
    updatedAfter?: Date,
  ): Promise<PullRequest[]> {
    if (!this.repoInfo || !this.gitApi) {
      return [];
    }
    const completed = await this.fetchCompletedPullRequestsRaw(
      targetBranchName,
      updatedAfter,
      "listMergedPullRequestsIntoBranch",
    );
    // The promotionPullRequests declaration sits below the 400 characters the LIST API keeps
    const withDescriptions =
      await this.completeTruncatedDescriptions(completed);
    return await this.convertAndCollectJobsList(
      withDescriptions,
      targetBranchName,
      { withJobs: false },
    );
  }

  /**
   * The completed Pull Requests targeting one branch, closed since `closedSince`. Never throws:
   * a branch that cannot be read is an empty list and a log line.
   */
  private async fetchCompletedPullRequestsRaw(
    branchName: string,
    closedSince: Date | undefined,
    caller: string,
  ): Promise<GitPullRequest[]> {
    try {
      return await this.listPullRequestsPaged(
        {
          targetRefName: `refs/heads/${branchName}`,
          status: PullRequestStatus.Completed,
          ...(closedSince
            ? {
                minTime: closedSince,
                // 2 = Closed: a Pull Request that brought a commit of this window into the
                // branch cannot have closed before that commit existed
                queryTimeRangeType: 2,
              }
            : {}),
        },
        caller,
      );
    } catch (err) {
      Logger.log(
        `Error fetching completed PRs for branch ${branchName}: ${String(err)}`,
      );
      return [];
    }
  }

  /**
   * Azure DevOps truncates the description of a Pull Request returned by the LIST API at 400
   * characters, with no marker saying so. The DevOps Pipeline reads the `promotionPullRequests`
   * declaration of a promotion branch out of that description, and it sits below the navigation
   * block and the introduction, so on a promotion carrying more than a story or two it is cut off
   * entirely: the promotion expands into nothing, its stories are never marked as already
   * promoted, and the branch counters are wrong.
   *
   * The single Pull Request API returns the whole description, so it is read again for every
   * listed Pull Request whose description is long enough to have been cut. Mirrors
   * AzureDevopsProvider.completeTruncatedDescription in sfdx-hardis.
   */
  private static readonly LIST_DESCRIPTION_TRUNCATION_LENGTH = 400;

  private async completeTruncatedDescriptions(
    rawPrs: GitPullRequest[],
  ): Promise<GitPullRequest[]> {
    if (!this.gitApi || !this.repoInfo) {
      return rawPrs;
    }
    // One API call per Pull Request whose description was cut adds up fast on a repository with a
    // long history, and the description of a merged or abandoned Pull Request no longer moves. The
    // cache is shared with the sfdx-hardis CLI, and keyed on the state seen right now, so a
    // reopened Pull Request is read again.
    const repositoryKey = this.pullRequestCacheRepositoryKey();
    // Bounded: a page of Pull Requests with long descriptions would otherwise fire one call each
    // at the same instant, which Azure answers with throttling
    return await mapWithConcurrency(
      rawPrs,
      async (rawPr) => {
        const listed = rawPr.description || "";
        if (
          listed.length < GitProviderAzure.LIST_DESCRIPTION_TRUNCATION_LENGTH ||
          !rawPr.pullRequestId
        ) {
          return rawPr;
        }
        const cached = getCachedPullRequestDescription(
          "azure",
          repositoryKey,
          rawPr.pullRequestId,
          rawPr.status,
        );
        if (cached !== null) {
          return { ...rawPr, description: cached };
        }
        try {
          const full = await this.gitApi!.getPullRequestById(
            rawPr.pullRequestId,
            this.repoInfo!.owner,
          );
          await this.logApiCall("gitApi.getPullRequestById", {
            caller: "completeTruncatedDescriptions",
            pullRequestId: rawPr.pullRequestId,
          });
          const fullDescription = full?.description || "";
          if (fullDescription.length > listed.length) {
            setCachedPullRequestDescription(
              "azure",
              repositoryKey,
              rawPr.pullRequestId,
              rawPr.status,
              fullDescription,
            );
            return { ...rawPr, description: fullDescription };
          }
        } catch (err) {
          Logger.log(
            `Unable to read the full description of PR #${rawPr.pullRequestId}: ${String(err)}`,
          );
        }
        return rawPr;
      },
      PROVIDER_BATCH_PROFILES.azure,
    );
  }

  // Identifies the repository the cached descriptions belong to, from the git remote of the working
  // copy: that is the identifier the sfdx-hardis CLI agrees on, so the two share one cache.
  private pullRequestCacheRepositoryKey(): string {
    return repositoryKeyFromRemoteUrl(this.repoInfo?.remoteUrl || "");
  }

  private async convertAndCollectJobsList(
    rawPrs: GitPullRequest[],
    branchName: string,
    options: { withJobs: boolean },
  ): Promise<PullRequest[]> {
    if (rawPrs.length === 0) {
      return [];
    }
    // One getBuilds call for the whole batch rather than one per Pull Request: see
    // primePullRequestBuildIndex. Whatever it could not answer falls back to a per Pull Request
    // call below, bounded so a repository with hundreds of open Pull Requests does not fire
    // hundreds of simultaneous requests at the provider.
    if (options.withJobs === true) {
      await this.primePullRequestBuildIndex(rawPrs);
    }
    return await mapWithConcurrency(
      rawPrs,
      async (rawPr) => {
        const pr = this.convertToPullRequest(rawPr, branchName);
        if (options.withJobs === true) {
          try {
            pr.jobs = await this.fetchLatestJobsForPullRequest(rawPr, pr);
            pr.jobsStatus = this.computeJobsStatus(pr.jobs);
          } catch (e) {
            Logger.log(
              `Error fetching jobs for PR #${pr.number}: ${String(e)}`,
            );
          }
        }
        return pr;
      },
      PROVIDER_BATCH_PROFILES.azure,
    );
  }

  /**
   * Azure DevOps applies its own default page size (about 100) when no $top is passed, and the
   * node API sends none unless it is given one. Every listing below was therefore silently capped
   * at that first page with no way to tell a full answer from a truncated one: on a repository
   * with thousands of Pull Requests a branch window could simply miss the ones it needed.
   *
   * These constants make the bound explicit, and listPullRequestsPaged walks the pages.
   */
  private static readonly PR_PAGE_SIZE = 200;
  // A stop so a pathological repository cannot turn one branch window into an unbounded crawl
  private static readonly PR_MAX_PAGES = 15;
  // A Pull Request closes after the commits it carries were written, but branches live long and
  // clocks drift, so the time bound is widened before it is used
  private static readonly PR_WINDOW_MARGIN_DAYS = 7;

  /**
   * Walk the pages of a Pull Request listing, up to the explicit cap. A caller that needs a
   * tighter walk than a branch window (the text search) passes its own bounds.
   */
  private async listPullRequestsPaged(
    searchCriteria: any,
    caller: string,
    bounds: { pageSize: number; maxPages: number } = {
      pageSize: GitProviderAzure.PR_PAGE_SIZE,
      maxPages: GitProviderAzure.PR_MAX_PAGES,
    },
  ): Promise<GitPullRequest[]> {
    if (!this.gitApi || !this.repoInfo) {
      return [];
    }
    const all: GitPullRequest[] = [];
    for (let page = 0; page < bounds.maxPages; page++) {
      const skip = page * bounds.pageSize;
      const prs = await this.gitApi.getPullRequests(
        this.repoInfo.repo,
        searchCriteria,
        this.repoInfo.owner,
        undefined, // maxCommentLength
        skip,
        bounds.pageSize,
      );
      await this.logApiCall("gitApi.getPullRequests", {
        caller,
        skip,
        top: bounds.pageSize,
        received: prs?.length || 0,
      });
      all.push(...(prs || []));
      // A short page is the last one
      if (!prs || prs.length < bounds.pageSize) {
        return all;
      }
    }
    Logger.log(
      `[${caller}] stopped after ${bounds.maxPages} pages (${all.length} Pull Requests): the window may be incomplete`,
    );
    return all;
  }

  /**
   * The oldest date among a set of commits, widened by a margin, or undefined when none of them
   * carries a usable date. Used to bound a Pull Request listing in time instead of walking the
   * whole history of a branch.
   */
  private oldestCommitDateWithMargin(commits: any[]): Date | undefined {
    const times = (commits || [])
      .map((commit) =>
        new Date(
          commit?.committer?.date || commit?.author?.date || "",
        ).getTime(),
      )
      .filter((time) => !isNaN(time));
    if (times.length === 0) {
      return undefined;
    }
    const oldest = Math.min(...times);
    return new Date(
      oldest - GitProviderAzure.PR_WINDOW_MARGIN_DAYS * 24 * 60 * 60 * 1000,
    );
  }

  // Set by initialize(): scopes the build listings to this repository
  private azureRepositoryId: string | null = null;

  /**
   * Fetch, in ONE call, the most recent Pull Request builds of the project and index them by the
   * Pull Request they belong to.
   *
   * Before this, every open Pull Request cost its own getBuilds call - a hundred open Pull
   * Requests meant a hundred round trips before the diagram could be drawn. Azure DevOps can
   * return the recent builds of every Pull Request at once (reasonFilter = PullRequest, ordered by
   * queue time), so one call covers the whole batch and only the Pull Requests missing from that
   * window still need a call of their own.
   *
   * The index is per instance and per refresh: a build that is still running has to be re-read.
   */
  private pullRequestBuildIndex: Map<string, any[]> | null = null;

  /**
   * The oldest creation date among a set of Pull Requests, widened by a margin. A build cannot
   * predate the Pull Request that triggered it, so this is a safe floor for a build listing.
   */
  private oldestPullRequestDateWithMargin(
    rawPrs: GitPullRequest[],
  ): Date | undefined {
    const times = (rawPrs || [])
      .map((pr) => new Date(pr?.creationDate || "").getTime())
      .filter((time) => !isNaN(time));
    if (times.length === 0) {
      return undefined;
    }
    return new Date(Math.min(...times) - 24 * 60 * 60 * 1000);
  }

  private async primePullRequestBuildIndex(
    rawPrs: GitPullRequest[],
  ): Promise<void> {
    // Truthiness, not `!== null`: the field is undefined until the first refresh primes it, and
    // an `undefined !== null` guard would skip the batch for the whole life of the provider
    if (this.pullRequestBuildIndex || !this.buildApi || !this.repoInfo) {
      return;
    }
    // Enough to cover the recent builds of a busy repository without asking for its whole history
    const BATCH_BUILDS_TOP = 500;
    const index = new Map<string, any[]>();
    this.pullRequestBuildIndex = index;
    if (rawPrs.length <= PROVIDER_BATCH_PROFILES.azure[0]) {
      // Below the fan-out ceiling the per Pull Request calls all leave in one wave, so the batch
      // would only add a serial round trip in front of them. It earns its place from the point
      // where the direct path needs a second wave.
      return;
    }
    // No build can predate the Pull Request that triggered it, so the oldest Pull Request of the
    // page is the floor. Without this the query walks the whole build history of the project.
    const minTime = this.oldestPullRequestDateWithMargin(rawPrs);
    try {
      const builds = await this.buildApi.getBuilds(
        this.repoInfo.owner, // project
        undefined, // definitions
        undefined, // queues
        undefined, // buildNumber
        minTime, // minTime
        undefined, // maxTime
        undefined, // requestedFor
        256, // reasonFilter: BuildReason.PullRequest (256)
        undefined, // statusFilter
        undefined, // resultFilter
        undefined, // tagFilters
        undefined, // properties
        BATCH_BUILDS_TOP, // top
        undefined, // continuationToken
        undefined, // maxBuildsPerDefinition
        undefined, // deletedFilter
        4, // queryOrder: QueueTimeDescending (4), so the newest build of a PR comes first
        undefined, // branchName
        undefined, // buildIds
        // A project can hold many repositories, and their builds are of no use here
        this.azureRepositoryId || undefined, // repositoryId
        this.azureRepositoryId ? "TfsGit" : undefined, // repositoryType
      );
      await this.logApiCall("buildApi.getBuilds", {
        caller: "primePullRequestBuildIndex",
        batchSize: rawPrs.length,
        top: BATCH_BUILDS_TOP,
        minTime: minTime?.toISOString(),
      });
      for (const build of builds || []) {
        for (const key of this.buildIndexKeys(build)) {
          const existing = index.get(key);
          if (existing) {
            existing.push(build);
          } else {
            index.set(key, [build]);
          }
        }
      }
    } catch (e: any) {
      // The batch is an optimization: a failure only means every Pull Request pays its own call
      Logger.log(
        `Unable to prime the Pull Request build index: ${e?.message || String(e)}`,
      );
    }
  }

  // A build is looked up by the Pull Request it was triggered by, and by the commit it built, the
  // same two ways fetchLatestJobsForPullRequest matches them
  private buildIndexKeys(build: any): string[] {
    const keys: string[] = [];
    const prId =
      build?.triggerInfo?.["pr.number"] || build?.triggerInfo?.pullRequestId;
    if (prId) {
      keys.push(`pr:${String(prId)}`);
    }
    const sourceBranch = String(build?.sourceBranch || "");
    const refMatch = sourceBranch.match(/^refs\/pull\/(\d+)\/merge$/);
    if (refMatch) {
      keys.push(`pr:${refMatch[1]}`);
    }
    if (build?.sourceVersion) {
      keys.push(`commit:${String(build.sourceVersion).toLowerCase()}`);
    }
    return [...new Set(keys)];
  }

  // The builds the batch already knows for a Pull Request, newest first, or null when the batch
  // has nothing on it and a dedicated call is still needed
  private indexedBuildsForPullRequest(
    rawPr: GitPullRequest,
    pr: PullRequest,
  ): any[] | null {
    if (!this.pullRequestBuildIndex) {
      return null;
    }
    const byPr = pr.number
      ? this.pullRequestBuildIndex.get(`pr:${pr.number}`)
      : undefined;
    if (byPr && byPr.length > 0) {
      return byPr;
    }
    const commitId = rawPr.lastMergeSourceCommit?.commitId;
    const byCommit = commitId
      ? this.pullRequestBuildIndex.get(`commit:${commitId.toLowerCase()}`)
      : undefined;
    return byCommit && byCommit.length > 0 ? byCommit : null;
  }

  /** Forget the batched builds, so the next refresh re-reads the ones still running. */
  public resetPullRequestBuildIndex(): void {
    this.pullRequestBuildIndex = null;
  }

  private async fetchLatestJobsForPullRequest(
    rawPr: GitPullRequest,
    pr: PullRequest,
  ): Promise<Job[]> {
    if (!this.connection || !this.repoInfo) {
      return [];
    }

    try {
      // Served by the one batched call of primePullRequestBuildIndex whenever it covers this Pull
      // Request; only the ones outside that window still cost a call of their own
      const indexed = this.indexedBuildsForPullRequest(rawPr, pr);
      const builds =
        indexed ?? (await this.fetchBuildsForSinglePullRequest(pr));
      return await this.jobsFromBuilds(builds, rawPr, pr);
    } catch (e: any) {
      Logger.log(
        `Error fetching jobs for PR #${pr.number}: ${e?.message || String(e)}`,
      );
      return [];
    }
  }

  /** The builds of one Pull Request, when the batched index does not cover it. */
  private async fetchBuildsForSinglePullRequest(
    pr: PullRequest,
  ): Promise<any[]> {
    if (!this.buildApi || !this.repoInfo) {
      return [];
    }
    try {
      // Get builds triggered by this specific pull request
      // For PR builds, Azure DevOps uses refs/pull/{prId}/merge as the source branch
      // Use reasonFilter to only get PR-triggered builds
      const builds = await this.buildApi!.getBuilds(
        this.repoInfo.owner, // project
        undefined, // definitions
        undefined, // queues
        undefined, // buildNumber
        undefined, // minTime
        undefined, // maxTime
        undefined, // requestedFor
        256, // reasonFilter: BuildReason.PullRequest (256)
        undefined, // statusFilter
        undefined, // resultFilter
        undefined, // tagFilters
        undefined, // properties
        5, // top: limit results
        undefined, // continuationToken
        undefined, // maxBuildsPerDefinition
        undefined, // deletedFilter
        4, // queryOrder: QueueTimeDescending (4) ensures most recently triggered build first
        pr.number ? `refs/pull/${pr.number}/merge` : undefined, // branchName: PR merge ref
      );
      await this.logApiCall("buildApi.getBuilds", {
        caller: "fetchBuildsForSinglePullRequest",
        prNumber: pr.number,
      });
      return builds || [];
    } catch (e: any) {
      Logger.log(
        `Error fetching builds for PR #${pr.number}: ${e?.message || String(e)}`,
      );
      return [];
    }
  }

  /** Turn the builds of a Pull Request into jobs, falling back on its statuses when it has none. */
  private async jobsFromBuilds(
    builds: any[],
    rawPr: GitPullRequest,
    pr: PullRequest,
  ): Promise<Job[]> {
    if (!this.repoInfo) {
      return [];
    }
    {
      // Filter builds that match this specific PR
      const matchingBuilds = (builds || []).filter((b: any) => {
        // Check if build was triggered by this PR
        const buildPrId =
          b.triggerInfo?.["pr.number"] || b.triggerInfo?.pullRequestId;
        if (buildPrId && pr.number) {
          return String(buildPrId) === String(pr.number);
        }

        // Fallback: the merge ref of the Pull Request. Azure names the source branch of a Pull
        // Request build `refs/pull/<id>/merge`, and some pipelines set no `pr.number` trigger
        // info at all: without this, their builds were dropped here and the chip showed no status
        // even though the build was right there.
        if (pr.number && b.sourceBranch === `refs/pull/${pr.number}/merge`) {
          return true;
        }

        // Fallback: match by commit ID
        const commitId = rawPr.lastMergeSourceCommit?.commitId;
        if (commitId && b.sourceVersion) {
          return b.sourceVersion.toLowerCase() === commitId.toLowerCase();
        }

        return false;
      });

      if (matchingBuilds.length === 0) {
        Logger.log(
          `No builds found for PR #${pr.number}, checking PR statuses`,
        );

        // Fallback: PR statuses (Jenkins, external CI)
        if (pr.number) {
          const prStatuses = await this.gitApi!.getPullRequestStatuses(
            this.repoInfo.repo,
            pr.number,
            this.repoInfo.owner,
          );
          await this.logApiCall("gitApi.getPullRequestStatuses", {
            caller: "fetchLatestJobsForPullRequest",
            prNumber: pr.number,
          });

          if (prStatuses && prStatuses.length > 0) {
            // Deduplicate by context name, keeping the most recent per context
            const latestByContext = new Map<string, any>();
            for (const s of prStatuses) {
              const key = s.context?.name || "external-ci";
              const existing = latestByContext.get(key);
              const existingTime = existing
                ? new Date(existing.creationDate || 0)
                : new Date(0);
              const sTime = new Date(s.creationDate || 0);
              if (sTime > existingTime) {
                latestByContext.set(key, s);
              }
            }
            return Array.from(latestByContext.values()).map((s: any) => ({
              name: s.context?.name || "external-ci",
              status: this.mapAzureGitStatusStateToJobStatus(s.state),
              webUrl: s.targetUrl || undefined,
              updatedAt: s.creationDate?.toISOString() || undefined,
              raw: s,
            }));
          }
        }

        return [];
      }

      // Return the most recent build
      const build = matchingBuilds[0];
      return [
        {
          name: build.definition?.name || String(build.id || ""),
          status: this.mapAzureBuildStatus(build),
          webUrl: build._links?.web?.href,
          updatedAt: (build.finishTime || build.queueTime)?.toISOString(),
          startedAt: (build.startTime || build.queueTime)?.toISOString(),
          raw: build,
        },
      ];
    }
  }

  /**
   * The job of the build a comment links to: .../_build/results?buildId=<id>. A build runs the
   * checks of a Pull Request as several jobs, so the one of the kind asked for is looked for.
   */
  async getJobTiming(
    jobUrl: string,
    kind?: JobKind,
  ): Promise<JobTiming | null> {
    const buildId = Number(
      /\/_build\/results\?(?:[^#]*&)?buildId=(\d+)/.exec(jobUrl || "")?.[1],
    );
    if (!this.buildApi || !this.repoInfo || !buildId) {
      return null;
    }
    const timeline = await this.buildApi.getBuildTimeline(
      this.repoInfo.owner,
      buildId,
    );
    await this.logApiCall("buildApi.getBuildTimeline", {
      caller: "getJobTiming",
      buildId,
    });
    return pickJobTiming(
      (timeline?.records || [])
        .filter((record: any) => record?.type === "Job")
        .map((record: any) => ({
          name: String(record.name || ""),
          startedAt: record.startTime?.toISOString?.(),
          finishedAt: record.finishTime?.toISOString?.(),
          // State of a timeline record: Completed is 2
          waiting: record.state !== 2,
        })),
      kind,
    );
  }

  /**
   * The jobs of a build, read from its timeline, each one with the link to its own log. Azure
   * DevOps has no page per job: the build page opens on a job with `view=logs&j=<record id>`.
   */
  async listJobsOfRun(run: Job): Promise<Job[]> {
    const buildId = Number(run.raw?.id);
    // A status of an external CI has a target URL and no build
    if (!this.buildApi || !this.repoInfo || !buildId || !run.raw?.definition) {
      return [];
    }
    const timeline = await this.buildApi.getBuildTimeline(
      this.repoInfo.owner,
      buildId,
    );
    await this.logApiCall("buildApi.getBuildTimeline", {
      caller: "listJobsOfRun",
      buildId,
    });
    const buildUrl = run.webUrl || "";
    const separator = buildUrl.includes("?") ? "&" : "?";
    return (timeline?.records || [])
      .filter((record: any) => record?.type === "Job")
      .map((record: any) => ({
        name: String(record.name || ""),
        status: this.mapAzureTimelineRecordStatus(record),
        webUrl:
          buildUrl && record.id
            ? `${buildUrl}${separator}view=logs&j=${record.id}`
            : buildUrl || undefined,
        updatedAt: (record.finishTime || record.startTime)?.toISOString?.(),
        startedAt:
          record.startTime?.toISOString?.() ||
          (run.raw.startTime || run.raw.queueTime)?.toISOString?.(),
      }));
  }

  /**
   * A record of a build timeline. State: Pending (0), InProgress (1), Completed (2).
   * Result, once completed: Succeeded (0), SucceededWithIssues (1), Failed (2), Canceled (3),
   * Skipped (4), Abandoned (5). A skipped job says nothing about the commit.
   */
  private mapAzureTimelineRecordStatus(record: any): JobStatus {
    if (record?.state === 1) {
      return "running";
    }
    if (record?.state === 0) {
      return "pending";
    }
    const result = record?.result;
    if (result === 0 || result === 1) {
      return "success";
    }
    if (result === 4) {
      return "unknown";
    }
    return "failed";
  }

  /**
   * Maps Azure DevOps build status and result to unified JobStatus
   *
   * Build Status (indicates current state):
   * - None (0), InProgress (1), Completed (2), Cancelling (4), Postponed (8), NotStarted (32), All (47)
   *
   * Build Result (indicates final outcome, only set when status is Completed):
   * - None (0), Succeeded (2), PartiallySucceeded (4), Failed (8), Canceled (32)
   *
   * Mapping logic (aggressive failure detection):
   * - InProgress → 'running'
   * - Completed + Succeeded → 'success'
   * - Completed + PartiallySucceeded → 'success' (completed with warnings)
   * - Completed + Failed → 'failed'
   * - Completed + Canceled → 'failed'
   * - Completed + (no result or unknown) → 'failed'
   * - NotStarted, Postponed → 'pending'
   * - Cancelling → 'failed'
   * - Any other combination → 'failed' (aggressive: unknown states treated as failures)
   */
  private mapAzureBuildStatus(build: any): JobStatus {
    const status = build.status;
    const result = build.result;

    // InProgress - build is running
    if (status === 1) {
      return "running";
    }

    // NotStarted or Postponed - build is queued/waiting
    if (status === 8 || status === 32) {
      return "pending";
    }

    // Completed - check result for final outcome
    if (status === 2) {
      if (result === 2) {
        // Succeeded
        return "success";
      }
      if (result === 4) {
        // PartiallySucceeded
        return "success";
      }
      // Any other result for completed builds is a failure
      // This includes: Failed (8), Canceled (32), None (0), or unknown values
      return "failed";
    }

    // Cancelling or any other status is treated as failure
    // This includes: Cancelling (4), None (0), All (47), or unknown values
    return "failed";
  }

  private mapAzureGitStatusStateToJobStatus(
    state: GitStatusState | undefined,
  ): JobStatus {
    switch (state) {
      case GitStatusState.Succeeded:
      case GitStatusState.PartiallySucceeded:
        return "success";
      case GitStatusState.Failed:
      case GitStatusState.Error:
        return "failed";
      case GitStatusState.Pending:
        return "pending";
      default:
        return "unknown";
    }
  }

  async getJobsForBranchLatestCommit(
    branchName: string,
  ): Promise<{ jobs: Job[]; jobsStatus: JobStatus } | null> {
    if (!this.connection || !this.repoInfo) {
      return null;
    }

    try {
      const builds = await this.listBranchBuilds(
        branchName,
        "getJobsForBranchLatestCommit",
      );
      const commitBuilds = pickAzureBranchDeploymentBuilds(builds);

      if (commitBuilds.length === 0) {
        // Fallback: commit statuses (Jenkins, external CI)
        try {
          const statusJobs = this.leaveOutMajorBranchChecks(
            await this.listBranchCommitStatusJobs(
              branchName,
              "getJobsForBranchLatestCommit",
            ),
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

      // A manual build of a renamed check pipeline is only known as a check by its jobs
      const build = await this.firstRunWithoutMajorBranchCheck(commitBuilds, {
        mayRunCheck: (item: any) =>
          azureBuildReasonIs(item.reason, 1, "manual"),
        toJob: (item: any) => this.buildToJob(item),
        key: (item: any) => `azure:${item.id}`,
      });
      if (!build) {
        return { jobs: [], jobsStatus: "unknown" };
      }
      const job = this.buildToJob(build);
      return { jobs: [job], jobsStatus: this.computeJobsStatus([job]) };
    } catch (e) {
      Logger.log(`Error fetching jobs for branch ${branchName}: ${String(e)}`);
      return null;
    }
  }

  /**
   * The last major branch deployment check of a branch: the newest build of the branch made by
   * the "Check Major Branch Deployment" pipeline. A pipeline renamed by the project is still found
   * by its MajorBranchDeploymentCheck job, on the newest scheduled or manual builds. A Jenkins
   * reporting a commit status named after the check is read when no build holds one.
   */
  async getMajorBranchDeploymentCheck(
    branchName: string,
  ): Promise<MajorBranchCheck | null> {
    if (!this.connection || !this.repoInfo || !this.buildApi) {
      return null;
    }
    try {
      const builds = await this.listBranchBuilds(
        branchName,
        "getMajorBranchDeploymentCheck",
      );
      const named = builds.find((build: any) =>
        isMajorBranchCheckName(build.definition?.name),
      );
      if (named) {
        return this.toMajorBranchCheck(this.buildToJob(named));
      }
      const scheduledOrManual = builds
        .filter(
          (build: any) =>
            azureBuildReasonIs(build.reason, 8, "schedule") ||
            azureBuildReasonIs(build.reason, 1, "manual"),
        )
        .slice(0, 3);
      for (const build of scheduledOrManual) {
        const jobs = await this.listJobsOfRunCached(
          this.buildToJob(build),
          `azure:${build.id}`,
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

  // The 10 most recently queued builds of a branch, newest first. The deployment arrow and the
  // deployment check of a branch share one call per refresh.
  private listBranchBuilds(branchName: string, caller: string): Promise<any[]> {
    return this.shareRecentCall(`azure:builds:${branchName}`, () =>
      this.fetchBranchBuilds(branchName, caller),
    );
  }

  private async fetchBranchBuilds(
    branchName: string,
    caller: string,
  ): Promise<any[]> {
    // Use server-side filtering with exact branch reference
    const builds = await this.buildApi!.getBuilds(
      this.repoInfo!.owner, // project
      undefined, // definitions
      undefined, // queues
      undefined, // buildNumber
      undefined, // minTime
      undefined, // maxTime
      undefined, // requestedFor
      undefined, // reasonFilter: undefined = all except PullRequest
      undefined, // statusFilter
      undefined, // resultFilter
      undefined, // tagFilters
      undefined, // properties
      10, // top: enough to reach the deployment behind the nightly checks
      undefined, // continuationToken
      undefined, // maxBuildsPerDefinition
      undefined, // deletedFilter
      4, // queryOrder: QueueTimeDescending (4) ensures most recently triggered build first
      `refs/heads/${branchName}`, // branchName: exact branch reference
    );
    await this.logApiCall("buildApi.getBuilds", {
      caller,
      branchName: `refs/heads/${branchName}`,
    });
    return builds || [];
  }

  // The statuses of the latest commit of a branch (Jenkins, external CI), as jobs. One call per
  // refresh, shared like listBranchBuilds.
  private listBranchCommitStatusJobs(
    branchName: string,
    caller: string,
  ): Promise<Job[]> {
    return this.shareRecentCall(`azure:statuses:${branchName}`, () =>
      this.fetchBranchCommitStatusJobs(branchName, caller),
    );
  }

  private async fetchBranchCommitStatusJobs(
    branchName: string,
    caller: string,
  ): Promise<Job[]> {
    const branchStats = await this.gitApi!.getBranch(
      this.repoInfo!.repo,
      branchName,
      this.repoInfo!.owner,
    );
    await this.logApiCall("gitApi.getBranch", {
      caller,
      branch: branchName,
    });
    const latestCommitId = branchStats?.commit?.commitId;
    if (!latestCommitId) {
      return [];
    }
    const statuses = await this.gitApi!.getStatuses(
      latestCommitId,
      this.repoInfo!.repo,
      this.repoInfo!.owner,
    );
    await this.logApiCall("gitApi.getStatuses", {
      caller,
      commitId: latestCommitId,
    });
    return (statuses || []).map((s: any) => ({
      name: s.context?.name || "external-ci",
      status: this.mapAzureGitStatusStateToJobStatus(s.state),
      webUrl: s.targetUrl || undefined,
      updatedAt: s.creationDate?.toISOString() || undefined,
      raw: s,
    }));
  }

  // One build as the Job the pipeline diagram displays
  private buildToJob(build: any): Job {
    return {
      name: build.definition?.name || String(build.id || ""),
      status: this.mapAzureBuildStatus(build),
      webUrl: build._links?.web?.href,
      updatedAt: (build.finishTime || build.queueTime)?.toISOString(),
      startedAt: (build.startTime || build.queueTime)?.toISOString(),
      raw: build,
    };
  }

  convertToPullRequest(pr: any, branchName: string): PullRequest {
    const prConverted: PullRequest = {
      id: pr.pullRequestId || (pr as any).id,
      number: pr.pullRequestId || (pr as any).id,
      title: pr.title || "",
      description: pr.description || "",
      state: this.mapAzureStatusToState(pr),
      authorLabel:
        pr.createdBy?.displayName || pr.createdBy?.uniqueName || "unknown",
      authorPictureUrl: azurePictureUrl(pr.createdBy),
      webUrl: this.buildPullRequestWebUrl(pr),
      sourceBranch: pr.sourceRefName
        ? pr.sourceRefName.replace(/^refs\/heads\//, "")
        : branchName,
      targetBranch: pr.targetRefName
        ? pr.targetRefName.replace(/^refs\/heads\//, "")
        : "",
      mergeDate:
        pr.status === 3 && pr.closedDate
          ? pr.closedDate.toISOString()
          : undefined,
      createdAt: pr.creationDate ? pr.creationDate.toISOString() : undefined,
      updatedAt: pr.closedDate ? pr.closedDate.toISOString() : undefined,
      jobsStatus: "unknown",
      // Azure DevOps tests the merge of active Pull Requests on its own and returns the result in
      // the Pull Request list, so reading it costs nothing
      mergeStatus:
        pr.status === PullRequestStatus.Active
          ? mapAzureMergeStatus(pr)
          : undefined,
    };
    return prConverted;
  }

  /**
   * Builds the browser URL for a pull request
   * Format: https://dev.azure.com/{org}/{project}/_git/{repo}/pullrequest/{prId}
   */
  private buildPullRequestWebUrl(pr: GitPullRequest): string {
    // First try to get the web link from the PR if available
    if (pr._links?.web?.href) {
      return pr._links.web.href;
    }

    // Construct from repoInfo if available
    if (this.repoInfo?.webUrl && pr.pullRequestId) {
      // repoInfo.webUrl format: https://dev.azure.com/org/project/_git/repo
      return `${this.repoInfo.webUrl}/pullrequest/${pr.pullRequestId}`;
    }

    // Fallback to API URL if nothing else works
    return pr.url || "";
  }

  /**
   * Maps Azure DevOps PR status to unified PullRequestStatus
   * Azure status values: NotSet (0), Active (1), Abandoned (2), Completed (3), All (4)
   * Mapping:
   * - Active (1) → 'open'
   * - Abandoned (2) → 'declined'
   * - Completed (3) → 'merged' if merge succeeded, otherwise 'closed'
   * - NotSet/other → 'open' (default)
   */
  private mapAzureStatusToState(pr: GitPullRequest): PullRequest["state"] {
    const status = pr.status;
    if (status === PullRequestStatus.Active) {
      return "open";
    }
    if (status === PullRequestStatus.Abandoned) {
      return "declined";
    }
    if (status === PullRequestStatus.Completed) {
      // Check if PR was actually merged or just closed
      // mergeStatus indicates if merge succeeded. The node client gives the enum as its number
      // (PullRequestAsyncStatus.Succeeded is 3), the REST API as its name: a comparison with
      // the name alone read every merged Pull Request fetched by its number as closed, and its
      // window then showed no journey.
      const mergeStatus: any = pr.mergeStatus;
      if (mergeStatus === 3 || mergeStatus === "succeeded") {
        return "merged";
      }
      return "closed";
    }
    // Default for NotSet or unknown
    return "open";
  }

  getCreatePullRequestUrl(
    sourceBranch: string,
    targetBranch: string,
  ): string | null {
    if (
      !this.repoInfo?.webUrl ||
      !this.repoInfo?.owner ||
      !this.repoInfo?.repo
    ) {
      return null;
    }
    // Azure DevOps: https://dev.azure.com/org/project/_git/repo/pullrequestcreate?sourceRef=source&targetRef=target&title=MAJOR:%20sourceBranch%20to%20targetBranch
    const title = `MAJOR: ${sourceBranch} to ${targetBranch}`;
    return `${this.repoInfo.webUrl}/pullrequestcreate?sourceRef=${encodeURIComponent(sourceBranch)}&targetRef=${encodeURIComponent(targetBranch)}&title=${encodeURIComponent(title)}`;
  }
}

/**
 * The builds of a branch whose result the deployment arrow of the branch shows, newest first, out
 * of the recent builds Azure DevOps lists for it.
 *
 * Pull Request builds validate a Pull Request, scheduled ones (Schedule, ScheduleForced) deploy
 * nothing, and the major branch deployment check is a simulation whatever started it (it can be
 * queued by hand): all of them are left out. The node client gives the reason as a number, the
 * REST API as its name.
 */
export function pickAzureBranchDeploymentBuilds(builds: any[]): any[] {
  return (builds || []).filter(
    (build: any) =>
      build &&
      !azureBuildReasonIs(build.reason, 256, "pullRequest") &&
      !azureBuildReasonIs(build.reason, 8, "schedule") &&
      !azureBuildReasonIs(build.reason, 16, "scheduleForced") &&
      !isMajorBranchCheckName(build.definition?.name),
  );
}

// BuildReason of a build, given as its number or as its name
function azureBuildReasonIs(
  reason: unknown,
  code: number,
  name: string,
): boolean {
  if (typeof reason === "number") {
    return reason === code;
  }
  return String(reason || "").toLowerCase() === name.toLowerCase();
}
