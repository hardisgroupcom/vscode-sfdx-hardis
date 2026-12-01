import { PrePostCommand } from "../prePostCommandsUtils";
import { Ticket } from "../ticketProviders/types";

export type ProviderName =
  | "gitlab"
  | "github"
  | "azure"
  | "bitbucket"
  | "gitea";

/**
 * An access token the user can create on a git provider to authenticate the extension.
 * Providers may offer several kinds of token (e.g. Bitbucket repository access token vs
 * Atlassian account API token), so credential prompts expose a list of these options.
 */
export type CreateTokenOption = {
  id: string; // stable identifier, e.g. "pat", "repoToken", "atlassianApiToken"
  label: string; // translated label shown to the user in the choice
  url: string; // provider page where the token can be created
  scopesHint?: string; // technical scopes/permissions to select when creating the token (not translated)
  creationHint?: string; // translated note shown when creating the token (e.g. which repositories to grant access to, or which token type/scopes to pick)
};

export type ProviderDescription = {
  providerLabel: string; // e.g. 'GitLab', 'GitHub', 'Azure DevOps', 'Bitbucket'
  pullRequestLabel: string; // e.g. 'Merge Request' (GitLab), 'Pull Request' (GitHub, Azure, Bitbucket)
  pullRequestsWebUrl: string; //  URL to the PR list page in the provider web UI
};

/**
 * Aggregated PR/MR statuses used by the extension. Keep this small so callers
 * can switch on a predictable set of values. The provider mapping below
 * explains how common provider statuses map to these aggregated values.
 *
 * Aggregated values:
 * - 'open'    : active/open PRs
 * - 'closed'  : closed PRs (not merged)
 * - 'merged'  : merged PRs
 * - 'declined': explicitly declined/abandoned PRs
 * - string    : fallback for unknown/provider-specific values
 *
 * Provider correspondence examples:
 * - GitHub:      'open' -> 'open', 'closed' -> 'closed' (use 'merged' if merged flag true)
 * - GitLab:      'opened' -> 'open', 'closed' -> 'closed', 'merged' -> 'merged', 'locked' -> 'closed'
 * - Azure DevOps:'active' -> 'open', 'completed' -> 'merged' (or 'closed' if not merged), 'abandoned' -> 'declined'
 * - Bitbucket:   'OPEN' -> 'open', 'MERGED' -> 'merged', 'DECLINED' -> 'declined'
 */
export type PullRequestStatus = "open" | "closed" | "merged" | "declined";

/**
 * Whether an open Pull Request can be merged into its target branch as it stands.
 * Providers compute this in the background, so "unknown" is a normal answer: it means
 * "not computed yet", or "this provider does not tell", never "no conflict".
 *
 * Provider correspondence:
 * - GitHub:      GraphQL mergeable CONFLICTING / MERGEABLE / UNKNOWN (the REST list does not carry it)
 * - Gitea:       mergeable boolean of the Pull Request list
 * - GitLab:      detailed_merge_status conflict|broken_status, else merge_status cannot_be_merged
 * - Azure DevOps: mergeStatus conflicts (2) / succeeded (3)
 * - Bitbucket:   not exposed by the API, always unknown
 */
export type PullRequestMergeStatus = "mergeable" | "conflicts" | "unknown";

// Job run status for CI workflows associated with a pull request commit
export type JobStatus =
  | "running"
  | "success"
  | "failed"
  | "pending"
  | "unknown";

// What a CI job does for a Pull Request, told from its name: see utils/pipeline/jobKindUtils.ts
export type JobKind = "validation" | "codeQuality" | "deployment" | "other";

export type Job = {
  // job identifier/name (e.g. workflow name or job name)
  name: string;
  // job status as returned by provider/CI
  status: JobStatus;
  // url to view job or workflow run
  webUrl?: string;
  // timestamp when the job was last updated (ISO string)
  updatedAt?: string;
  // timestamp when the job started, or was queued when it has not started yet (ISO string)
  startedAt?: string;
  // Filled on the jobs sent to the Pull Request view
  kind?: JobKind;
  // Name of the pipeline, build or workflow run the job is part of, when it was read out of one
  parentName?: string;
  // When the run the job is part of was created: a job can wait for a runner long after that
  queuedAt?: string;
  // optional provider raw payload
  raw?: any;
};

/**
 * Unified PullRequest / MergeRequest shape used across git providers
 * (GitLab, GitHub, Azure DevOps, Bitbucket).
 *
 * Field mapping notes (provider-specific correspondence):
 * - gitlab MergeRequest: id, iid, title, description, state, web_url, references.short (or web_url), author.username, source_branch, target_branch, created_at, updated_at
 * - github PullRequest: id (node_id or number), number, title, body (description), state, html_url (web_url), user.login (author), head.ref (source_branch), base.ref (target_branch), created_at, updated_at
 * - azure DevOps PR: pullRequestId (id), title, description, status (state), url (web_url), createdBy.displayName or uniqueName (author), sourceRefName (refs/heads/...), targetRefName, creationDate, closedDate
 * - bitbucket PR: id, title, description, state, links.html.href (web_url), author.username, source.branch.name, destination.branch.name, created_on, updated_on
 *
 * Notes:
 * - Use `id` as a canonical unique identifier (provider numeric id or string). `number` is the provider-native numeric PR id when available (GitHub PR number, GitLab iid).
 * - `webUrl` is the canonical URL to view the PR/MR in the remote provider UI.
 * - `author` is a small shape with `name` and optional `username` and `email` when available.
 * - `state` normalised values: 'open' | 'closed' | 'merged' | 'declined' | provider-specific strings may appear; callers should treat unknown values as-is.
 */
export type PullRequest = {
  // canonical identifiers
  id: string | number; // provider-global id (string for node_id or numeric id)
  number?: number; // provider-native numeric id (GitHub PR number, GitLab iid)

  // Title and textual fields
  title: string;
  // Provider payloads sometimes use `null` for missing descriptions (GitLab). Accept string | null.
  description?: string | null; // body / description

  // Branches
  sourceBranch?: string; // head / source
  targetBranch?: string; // base / target

  // Author information (may be partial depending on provider)
  author?: {
    name?: string; // display name (Azure, GitLab, GitHub)
    username?: string; // login or username
    email?: string; // when available
  };

  authorLabel: string; // computed label for author (username or name)

  // Status & timestamps
  // `PullRequestStatus` lists known provider-specific state values.
  state?: PullRequestStatus;
  mergeDate?: string; // ISO date string
  createdAt?: string; // ISO date string
  updatedAt?: string; // ISO date string

  // URLs
  webUrl?: string; // canonical UI url

  // Optional provider metadata bag to keep raw provider payload when needed
  provider?: {
    name?: ProviderName; // 'gitlab' | 'github' | 'azure' | 'bitbucket'
    raw?: any; // raw provider response object
  };
  // Jobs for the latest commit of the Pull Request (CI/workflow runs)
  jobs?: Job[];

  // Aggregated jobs status for the latest commit. Computed from `jobs`.
  // - 'running' : at least one job is running
  // - 'pending' : at least one job is pending/not yet finished
  // - 'success' : all jobs succeeded
  // - 'failed'  : at least one job failed
  // - 'unknown' : no jobs or unknown statuses
  jobsStatus: "running" | "pending" | "success" | "failed" | "unknown";

  relatedTickets?: Ticket[]; // tickets associated with the PR (from title/description/branches)

  deploymentActions?: PrePostCommand[]; // pre/post deployment commands associated with the PR

  // Where the actions and test classes were read: the checked out branch ("workingTree", the only
  // one that can be edited), another branch read with git ("branch"), or nowhere because the
  // branch of the Pull Request is not in the local repository ("unreadable")
  deploymentActionsSource?: "workingTree" | "branch" | "unreadable";
  // The branch they were read from, when it is not the checked out one
  deploymentActionsBranch?: string;

  // Optional list of Apex Test Classes to run during deployments (stored in scripts/actions/.sfdx-hardis.<PR>.yml)
  deploymentApexTestClasses?: string[];

  // True when that same file declares external tests (externalTestsPreDeploy / externalTestsPostDeploy): the
  // DevOps Pipeline then asks sfdx-hardis for the gates of the Pull Request
  declaresExternalTestGates?: boolean;

  // Promotion branches (sfdx-hardis enablePromotionBranches), see utils/pipeline/promotionBranchUtils.ts
  // True when this Pull Request comes from a promotion branch and declares the stories it carries
  isPromotion?: boolean;
  // Numbers declared with promotionPullRequests in the description of a promotion Pull Request
  promotionPullRequests?: number[];
  // Declared numbers that could not be loaded from the git provider (deleted, other repository...)
  unresolvedPromotionPullRequests?: number[];
  // Set on a story brought into a window by the promotion Pull Request that declares it
  carriedByPullRequest?: {
    number: number;
    sourceBranch: string;
    webUrl: string;
  };
  // Merged promotion Pull Requests that already shipped this story to their target branch
  alreadyDeployedVia?: Array<{
    number: number;
    sourceBranch: string;
    targetBranch: string;
    webUrl: string;
    mergeDate: string;
  }>;
  // True when a promotion assembled from the branch of this window carried the story away: it is
  // listed in the branch it reached instead, so a Pull Request number appears once in the pipeline
  promotedAway?: boolean;
  // sfdx-hardis detectManualCherryPicks: the story reached targetBranch through a cherry-pick made
  // by hand, not a promotion branch. Set on the copy listed in the target window (and on the one
  // hidden in the source window). releasePullRequest names the squashed Pull Request that held
  // the cherry-pick, when that is how it was found.
  manualCherryPick?: {
    targetBranch: string;
    signal: string;
    targetCommit: string;
    releasePullRequest?: string;
    releaseBranch?: string;
    releaseUrl?: string;
  };
  // Some of the commits of the story were cherry-picked by hand into targetBranch: it stays in
  // its window, flagged
  partiallyCherryPicked?: {
    targetBranch: string;
    foundCommits: number;
    totalCommits: number;
    targetCommit: string;
  };
  // Set on the row detectManualCherryPicks added to the window the story reached: it is not a
  // row of that branch, the next promotion carries it through its carrier (releasePullRequest)
  manualCherryPickCopy?: boolean;
  // This Pull Request carried stories cherry-picked by hand into its target branch (a squashed
  // release branch): like a promotion, it moves other stories rather than carrying work of its own
  carriesManualCherryPicks?: boolean;
  // A commit of targetBranch has the same title as the story: it stays in its window, flagged
  probablyCherryPicked?: {
    targetBranch: string;
    targetCommit: string;
    subject: string;
  };
  // Whether the Pull Request still merges cleanly into its target branch. Filled for open Pull
  // Requests only, from data the provider already computes: see PullRequestMergeStatus.
  mergeStatus?: PullRequestMergeStatus;
};

// Result of a text search of Pull Requests on the git provider
export type PullRequestSearchResult = {
  pullRequests: PullRequest[];
  // True when the provider could only search part of the repository (Azure DevOps paging bound)
  truncated: boolean;
};

/**
 * Compute aggregated jobs status from a list of jobs. Preference order:
 *  - if any job.status === 'running' => 'running'
 *  - else if any job.status === 'failed' => 'failed'
 *  - else if all jobs are 'success' (or jobs empty/undefined) => 'success'
 *  - fallback: return 'failed' if any unknown negative status found, or 'running' if ambiguous
 */
// computeJobsStatus moved to GitProvider class implementation; keep types file pure types-only.

/**
 * A "go live": a single merge ("promotion") into a top branch (e.g. main/prod).
 * Used to populate the go-lives selector of the pipeline branch modal. It is
 * intentionally lightweight (no PR contents): the contents of a given go live
 * are fetched lazily via listPullRequestsInGoLive(branch, children, id).
 */
export type GoLive = {
  id: string; // merge commit id/sha/hash — the invalidation/lookup key
  prNumber?: number; // provider-native id of the promotion PR, when available
  title?: string; // promotion PR title, when available
  mergeDate?: string; // ISO date string of the merge
  webUrl?: string; // canonical UI url of the promotion PR
};

/**
 * The last run of the scheduled job that simulates the deployment of a major branch into its own
 * org (sfdx-hardis enableMajorBranchDeploymentCheck). A canceled run is failed, as everywhere else.
 */
export type MajorBranchCheck = {
  status: JobStatus;
  name: string; // name of the job (or of the pipeline when no job can be told apart)
  webUrl: string; // page of the job
  startedAt?: string; // ISO date string
  finishedAt?: string; // ISO date string, absent while the job is not over
};

/** When a CI job ran, read back from its link: what the time it took is computed from. */
export type JobTiming = {
  // True for a job that is queued or running: the run is not over, whatever its other jobs say
  waiting?: boolean;
  startedAt?: string; // ISO date string
  finishedAt?: string; // ISO date string, absent while the job is not over
};

export type RepoInfo = {
  providerName: ProviderName;
  host: string; // e.g. 'gitlab.com', 'github.com', 'dev.azure.com', 'bitbucket.org'
  owner: string; // e.g. user or org name
  repo: string; // repository name
  remoteUrl: string; // Git remote URL
  webUrl: string; // Base web URL to the repository in the provider UI, when available
};
