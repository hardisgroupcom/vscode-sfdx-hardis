/*
 * The last state of the DevOps Pipeline read from the git provider (Pull Requests and jobs of each
 * major branch, open Pull Requests), kept between sessions: the panel shows it at once, with its
 * date, while the git provider is asked again. It is never used in place of an answer.
 */
import { CacheManager } from "../cache-manager";
import type { PullRequest } from "../gitProviders/types";
import type { MajorOrg } from "../orgConfigUtils";

const LAST_KNOWN_PIPELINE_TTL_MS = 1000 * 60 * 60 * 24 * 30;

type BranchState = Pick<
  MajorOrg,
  | "jobs"
  | "jobsStatus"
  | "pullRequestsInBranchSinceLastMerge"
  | "majorBranchCheck"
>;

export interface LastKnownPipeline {
  savedAt: string;
  openPullRequests: PullRequest[];
  // By branch name
  branches: Record<string, BranchState>;
}

function cacheKey(workspaceRoot: string): string {
  return `last-known-pipeline:${workspaceRoot}`;
}

export async function saveLastKnownPipeline(
  workspaceRoot: string,
  majorOrgs: MajorOrg[],
  openPullRequests: PullRequest[],
): Promise<void> {
  const state: LastKnownPipeline = {
    savedAt: new Date().toISOString(),
    openPullRequests,
    branches: Object.fromEntries(
      majorOrgs.map((org) => [
        org.branchName,
        {
          jobs: org.jobs,
          jobsStatus: org.jobsStatus,
          pullRequestsInBranchSinceLastMerge:
            org.pullRequestsInBranchSinceLastMerge,
          majorBranchCheck: org.majorBranchCheck,
        },
      ]),
    ),
  };
  // "raw" is the whole answer of the git provider for a job: big, and never shown
  const copy = JSON.parse(
    JSON.stringify(state, (key, value) => (key === "raw" ? undefined : value)),
  );
  await CacheManager.set(
    "project",
    cacheKey(workspaceRoot),
    copy,
    LAST_KNOWN_PIPELINE_TTL_MS,
  );
}

export function readLastKnownPipeline(
  workspaceRoot: string,
): LastKnownPipeline | null {
  const state = CacheManager.get<LastKnownPipeline>(
    "project",
    cacheKey(workspaceRoot),
  );
  if (
    !state?.branches ||
    !Array.isArray(state.openPullRequests) ||
    isNaN(Date.parse(state.savedAt))
  ) {
    return null;
  }
  // A copy: the cache keeps the object it returns
  return JSON.parse(JSON.stringify(state));
}

/** When the git provider is disconnected: its Pull Requests must not be shown anymore */
export async function forgetLastKnownPipeline(
  workspaceRoot: string,
): Promise<void> {
  await CacheManager.delete("project", cacheKey(workspaceRoot));
}

/**
 * The major branches of the current configuration with what was last known of them. A branch the
 * last state does not hold stays as it is, and one removed from the configuration does not return.
 */
export function withLastKnownState(
  majorOrgs: MajorOrg[],
  lastKnown: LastKnownPipeline | null,
): MajorOrg[] {
  return majorOrgs.map((org) => ({
    ...org,
    ...(lastKnown?.branches[org.branchName] || {}),
  }));
}
