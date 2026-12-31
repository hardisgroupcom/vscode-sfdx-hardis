import { PullRequest } from "../../utils/gitProviders/types";

/** What the suites about the DevOps Pipeline diagram build it from. */

/** An open Pull Request, created on the day of its number so a list has an order */
export function buildPullRequest(
  overrides: Partial<PullRequest> & { number: number },
): PullRequest {
  return {
    id: overrides.number,
    title: `PR ${overrides.number}`,
    description: "",
    sourceBranch: `feature/story-${overrides.number}`,
    targetBranch: "integration",
    authorLabel: "Jane Doe",
    state: "open",
    webUrl: `https://git.example.com/pr/${overrides.number}`,
    jobsStatus: "success",
    createdAt: `2026-09-${String(overrides.number).padStart(2, "0")}T10:00:00Z`,
    ...overrides,
  } as PullRequest;
}

/** Major branches without any job, from [name, level, merge targets] */
export function buildMajorBranches(
  branches: Array<[string, number, string[]]>,
): any[] {
  return branches.map(([branchName, level, mergeTargets]) => ({
    branchName,
    level,
    mergeTargets,
    instanceUrl: "",
    jobs: [],
    jobsStatus: "unknown",
  }));
}
