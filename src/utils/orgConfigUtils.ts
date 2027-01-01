import * as fs from "fs";
import path from "path";
import { glob } from "glob";
import * as yaml from "js-yaml";
import { sortArray } from "./sortUtils";
import { getWorkspaceRoot } from "../utils";
import {
  Job,
  JobStatus,
  MajorBranchCheck,
  PullRequest,
} from "./gitProviders/types";
import { isMajorBranchCheckEnabled } from "./pipeline/majorBranchCheckUtils";
import { GitProvider } from "./gitProviders/gitProvider";
import { getConfig, getCurrentGitBranch } from "./pipeline/sfdxHardisConfig";
import {
  annotateAlreadyPromoted,
  applyManualCherryPicks,
  buildPromotionIndex,
  enforceSinglePlacePerPullRequest,
  expandPullRequestsWithPromotions,
  getPromotionBranchConfig,
  isMergedPullRequest,
  isPromotionPullRequest,
  ManualCherryPickStepResult,
  parsePromotionBranchName,
  PromotionBranchConfig,
  PromotionIndex,
} from "./pipeline/promotionBranchUtils";
import {
  listMovesStillInTargetWindow,
  loadManualCherryPicks,
} from "./pipeline/manualCherryPickUtils";
import { Logger } from "../logger";

export interface MajorOrg {
  branchName: string;
  orgType: "prod" | "preprod" | "uat" | "uatrun" | "integration" | "other";
  alias?: string;
  mergeTargets: string[];
  level: number;
  instanceUrl: string;
  warnings: string[];
  jobs: Job[];
  jobsStatus: JobStatus;
  pullRequestsInBranchSinceLastMerge?: PullRequest[];
  // Promotion branches switch, when set at branch level (see promotionBranchUtils.ts)
  enablePromotionBranches?: boolean;
  // Last major branch deployment check of the branch, read only when the project enables
  // enableMajorBranchDeploymentCheck (see majorBranchCheckUtils.ts). Null when none was found.
  majorBranchCheck?: MajorBranchCheck | null;
  // The branch config declares releaseVersioning: true (see releaseVersionUtils.ts)
  releaseVersioning?: boolean;
}

export async function listMajorOrgs(
  options: { browseGitProvider: boolean } = { browseGitProvider: false },
): Promise<MajorOrg[]> {
  const workspaceRoot = getWorkspaceRoot();
  // Branch config files live only in <workspaceRoot>/config/branches/. Anchor the
  // pattern there (no leading "**/") so glob reads a single directory instead of
  // walking the entire working tree (node_modules, .git, force-app…), which on a
  // large repo took 25s+ cold and was the dominant pipeline-load cost.
  const branchConfigPattern = "config/branches/.sfdx-hardis.*.yml";
  const configFiles = await glob(branchConfigPattern, { cwd: workspaceRoot });
  const majorOrgs: MajorOrg[] = [];
  const projectConfig = await getConfig("project");
  const orgAuthenticationMode: string =
    projectConfig?.orgAuthenticationMode || "encryptedCert";
  // No call at all to the git provider for it when the project did not enable it
  const readMajorBranchCheck = isMajorBranchCheckEnabled(projectConfig);

  // Process all config files in parallel
  const configFileResults = await Promise.allSettled(
    configFiles.map((configFile) =>
      processOrgSfdxHardisConfigFile(
        configFile,
        configFiles,
        workspaceRoot,
        orgAuthenticationMode,
      ),
    ),
  );
  for (const result of configFileResults) {
    if (result.status === "fulfilled" && result.value !== null) {
      majorOrgs.push(result.value);
    }
  }

  // Sort by level (desc), then branchName (asc)
  const majorOrgsSorted = sortArray(majorOrgs, {
    by: ["level", "branchName"],
    order: ["desc", "asc"],
  });

  if (options.browseGitProvider) {
    const gitProvider = await GitProvider.getInstance();
    if (gitProvider?.isActive) {
      gitProvider.forgetRecentCalls();
      // Read once for every window: each one would ask git again
      const currentBranchRead = getCurrentGitBranch().catch(() => null);
      const jobsRead = Promise.allSettled(
        majorOrgsSorted.map((org) =>
          completeMajorOrgWithJobs(org, gitProvider, readMajorBranchCheck),
        ),
      );
      // Complete with list of Pull Requests merged in each branch, using listPullRequestsInBranchSinceLastMerge
      // Parallelize calls for better performance, at the same time as the jobs
      await Promise.allSettled(
        majorOrgsSorted.map(async (org) => {
          // Get child branches names, then recursively child branches names of child branches
          const childBranchesNames = recursiveGetChildBranches(
            org.branchName,
            majorOrgsSorted,
          );
          let prs =
            org.mergeTargets.length === 0
              ? // Top branch (e.g. main/prod): no merge target of its own, so
                // show the PRs carried by the latest "go live" merge into it
                await gitProvider.listPullRequestsInLatestMerge(
                  org.branchName,
                  [...childBranchesNames],
                )
              : await gitProvider.listPullRequestsInBranchSinceLastMerge(
                  org.branchName,
                  org.mergeTargets[0], // use first merge target as target branch
                  [...childBranchesNames],
                );
          // Sort PRs by mergeDate date desc
          prs = sortPullRequestsByMergeDateDesc(prs);
          org.pullRequestsInBranchSinceLastMerge = prs;
          // Tickets: only their ids, read from the title, the description and the branch name.
          // Their subject, status and assignee cost one call to the ticketing tool per ticket,
          // for every Pull Request of every branch: the panel asks for them when a window shows
          // its Tickets tab (loadTicketDetails), never to draw the diagram
          await gitProvider.completePullRequestsWithTickets(prs, {
            fetchDetails: false,
          });
          await gitProvider.completePullRequestsWithPrePostCommands(prs, {
            currentBranch: await currentBranchRead,
          });
        }),
      );
      await jobsRead;
      try {
        await completeMajorOrgsWithPromotionBranches(
          majorOrgsSorted,
          gitProvider,
          projectConfig,
        );
      } catch (e) {
        Logger.log(
          `Error completing pipeline with promotion branches: ${String(e)}`,
        );
      }
    }
  }

  return majorOrgsSorted;
}

// The orgs the CI/CD of the opened project deploys to, with their branch: what
// the org colors and the Orgs Manager need. Only the instanceUrl of each branch
// config is read: no project config (whose remote "extends" can be slow or
// unreachable) and no git provider, so opening the Orgs Manager and changing
// the default org never wait on them. The branch configs are the ones of the
// DevOps Pipeline (config/branches), plus the ones some projects keep at the
// root of the workspace. Empty when no sfdx-hardis project is open.
export async function listMajorOrgInstanceUrls(): Promise<
  { branch: string; instanceUrl: string; level: number }[]
> {
  const workspaceRoot = getWorkspaceRoot();
  if (!workspaceRoot) {
    return [];
  }
  try {
    // Two directories only, never a walk of the working tree
    const configFiles = await glob(
      ["config/branches/.sfdx-hardis.*.yml", ".sfdx-hardis.*.yml"],
      { cwd: workspaceRoot, dot: true },
    );
    const majorOrgs: { branch: string; instanceUrl: string; level: number }[] =
      [];
    const branchNames = branchNamesOfConfigFiles(configFiles);
    for (const configFile of configFiles.sort()) {
      const branch = /\.sfdx-hardis\.(.*)\.yml$/i.exec(configFile)?.[1];
      if (!branch) {
        continue;
      }
      try {
        const props = (yaml.load(
          await fs.promises.readFile(
            path.join(workspaceRoot, configFile),
            "utf-8",
          ),
        ) || {}) as any;
        if (typeof props.instanceUrl === "string" && props.instanceUrl) {
          majorOrgs.push({
            branch: branch,
            instanceUrl: props.instanceUrl,
            level: majorBranchTypeAndLevel(branch, branchNames).level,
          });
        }
      } catch (error) {
        Logger.log(`Could not read ${configFile}: ${String(error)}`);
      }
    }
    return majorOrgs;
  } catch (error) {
    Logger.log(`Could not list the major orgs: ${String(error)}`);
    return [];
  }
}

// The type of a major branch and its level in the pipeline (production 100,
// preprod 90, uat run 80, uat 70, integration 50, other 40), from its name and
// the names of the other branches: when a branch is named exactly "uat" or
// "recette", the other uat-like branches are demoted to "other".
export function majorBranchTypeAndLevel(
  branchName: string,
  allBranchNames: string[],
): { orgType: MajorOrg["orgType"]; level: number } {
  // The canonical uat branch is named exactly "uat" or "recette"
  const isCanonicalUatBranch =
    branchName.toLowerCase() === "uat" ||
    branchName.toLowerCase() === "recette";
  // If a canonical "uat" or "recette" branch exists, other non-uatRun branches are demoted to "other"
  const hasCanonicalUatBranch = allBranchNames.some(
    (b) =>
      b !== branchName &&
      (b.toLowerCase() === "uat" || b.toLowerCase() === "recette"),
  );
  if (isProduction(branchName)) {
    return { orgType: "prod", level: 100 };
  }
  if (isPreprod(branchName)) {
    return { orgType: "preprod", level: 90 };
  }
  if (isUatRun(branchName)) {
    return { orgType: "uatrun", level: 80 };
  }
  if (isUat(branchName) && (isCanonicalUatBranch || !hasCanonicalUatBranch)) {
    return { orgType: "uat", level: 70 };
  }
  if (isIntegration(branchName)) {
    return { orgType: "integration", level: 50 };
  }
  return { orgType: "other", level: 40 };
}

function branchNamesOfConfigFiles(configFiles: string[]): string[] {
  return configFiles
    .map((file) => /\.sfdx-hardis\.(.*)\.yml$/i.exec(file)?.[1])
    .filter((name): name is string => !!name);
}

async function processOrgSfdxHardisConfigFile(
  configFile: string,
  configFiles: string[],
  workspaceRoot: string,
  orgAuthenticationMode: string = "encryptedCert",
): Promise<MajorOrg | null> {
  // `configFile` is workspace-relative (glob ran with cwd: workspaceRoot), so it
  // must be resolved against workspaceRoot rather than process.cwd() — the two
  // differ when the workspace was not opened from its own directory (e.g. the
  // Extension Development Host), which otherwise makes every read fail and the
  // pipeline wrongly appear as "not configured".
  const props = (yaml.load(
    fs.readFileSync(path.join(workspaceRoot, configFile), "utf-8"),
  ) || {}) as any;
  const branchNameRegex = /\.sfdx-hardis\.(.*)\.yml/gi;
  const m = branchNameRegex.exec(configFile);
  if (!m) {
    return null;
  }
  const branchName = m[1];

  const { orgType, level } = majorBranchTypeAndLevel(
    branchName,
    branchNamesOfConfigFiles(configFiles),
  );
  const mergeTargets = Array.isArray(props.mergeTargets)
    ? props.mergeTargets
    : guessMatchingMergeTargets(
        branchName,
        orgType,
        configFiles.map((f) => f.replace(/^.*\.sfdx-hardis\.|\.yml$/g, "")),
      );

  const warnings: string[] = [];
  // An explicit `mergeTargets: []` is an answer, not a missing setting: it says
  // this branch is the end of the pipeline. Only an absent key is worth a
  // warning, otherwise a project whose top branch is not production has no way
  // of ever silencing it.
  if (
    !Array.isArray(props.mergeTargets) &&
    orgType !== "prod" &&
    !branchName.includes("training")
  ) {
    const exampleMergeTarget =
      mergeTargets.length > 0 ? mergeTargets[0] : "preprod";
    warnings.push(
      `No merge target defined for branch ${branchName}. Consider adding one in Pipeline Settings -> select ${branchName} and set merge target in 'Deployment' tab. (Ex: ${exampleMergeTarget})`,
    );
  }

  // Check if there is an encrypted certificate key file for the branch
  // Skip check when orgAuthenticationMode is 'secretsOnly' (uses CI/CD env secrets instead)
  if (orgAuthenticationMode !== "secretsOnly") {
    const certKeyFile = `config/branches/.jwt/${branchName}.key`;
    if (!fs.existsSync(path.join(workspaceRoot, certKeyFile))) {
      warnings.push(
        `No encrypted certificate key file found for branch '${branchName}' (expected: ${certKeyFile}). You should configure the org authentication again (use "Add new org")`,
      );
    }
  }

  return {
    branchName,
    orgType,
    alias: props.alias,
    mergeTargets,
    level,
    instanceUrl: props.instanceUrl,
    warnings: warnings,
    jobs: [],
    jobsStatus: "unknown",
    enablePromotionBranches: props.enablePromotionBranches,
    ...(props.releaseVersioning === true ? { releaseVersioning: true } : {}),
  };
}

// The deployment job of the branch and, when the project enables it, its last deployment check
async function completeMajorOrgWithJobs(
  org: MajorOrg,
  gitProvider: GitProvider,
  readMajorBranchCheck: boolean,
): Promise<void> {
  // The git provider knows the branch by its git name: a config file name writes each / as __
  // (.sfdx-hardis.release__uat.yml is the branch release/uat)
  const gitBranchName = org.branchName.replace(/__/g, "/");
  const [jobsRes, check] = await Promise.all([
    gitProvider.getJobsForBranchLatestCommit(gitBranchName),
    readMajorBranchCheck
      ? gitProvider.getMajorBranchDeploymentCheck(gitBranchName).catch((e) => {
          Logger.log(
            `Error reading the deployment check of branch ${org.branchName}: ${String(e)}`,
          );
          return null;
        })
      : Promise.resolve(undefined),
  ]);
  if (jobsRes) {
    org.jobsStatus = jobsRes.jobsStatus;
    org.jobs = jobsRes.jobs || [];
  }
  if (check !== undefined) {
    org.majorBranchCheck = check;
  }
}

/**
 * Promotion branches switch of the pipeline: the project config, or any branch config
 * (the CLI reads the merged config of the target branch, so enabling it in
 * .sfdx-hardis.preprod.yml only is a supported layout).
 */
export function getPipelinePromotionBranchConfig(
  projectConfig: any,
  majorOrgs: MajorOrg[],
): PromotionBranchConfig {
  // Deliberately the project config only. sfdx-hardis reads getConfig("branch"), which merges the
  // project config with the config of the branch a job runs on, so a switch set in a single branch
  // file is invisible to hardis:project:promotion:create (run from another branch) and to the jobs
  // of every other branch. Enabling the pipeline from one branch file would promise a behavior the
  // CLI does not deliver.
  void majorOrgs;
  return getPromotionBranchConfig([projectConfig]);
}

/**
 * Once every window is loaded: expand the promotion Pull Requests found in them with
 * the stories they declare (looked up in the other windows first, then fetched), and
 * flag the stories that a merged promotion Pull Request already shipped.
 * Nothing happens unless enablePromotionBranches is set.
 */
async function completeMajorOrgsWithPromotionBranches(
  majorOrgs: MajorOrg[],
  gitProvider: GitProvider,
  projectConfig: any,
): Promise<void> {
  const config = getPipelinePromotionBranchConfig(projectConfig, majorOrgs);
  if (!config.enabled) {
    return;
  }
  const known = new Map<number, PullRequest>();
  for (const org of majorOrgs) {
    for (const pr of org.pullRequestsInBranchSinceLastMerge || []) {
      if (typeof pr.number === "number" && !known.has(pr.number)) {
        known.set(pr.number, pr);
      }
    }
  }
  const fetchByNumber = async (number: number) =>
    await gitProvider.getPullRequestByNumber(number);
  for (const org of majorOrgs) {
    const window = org.pullRequestsInBranchSinceLastMerge || [];
    if (window.length === 0) {
      continue;
    }
    const { all, added } = await expandPullRequestsWithPromotions(
      window,
      config,
      known,
      fetchByNumber,
    );
    if (added.length > 0) {
      await gitProvider.completePullRequestsWithTickets(added, {
        fetchDetails: false,
      });
      await gitProvider.completePullRequestsWithPrePostCommands(added);
      for (const story of added) {
        if (typeof story.number === "number" && !known.has(story.number)) {
          known.set(story.number, story);
        }
      }
    }
    // expandPullRequestsWithPromotions appends the carried stories, and listMajorOrgs had sorted
    // each window by merge date: without this the newest promoted stories sink to the bottom of
    // the table, under the row cutoff of the VS Code datatable
    org.pullRequestsInBranchSinceLastMerge =
      sortPullRequestsByMergeDateDesc(all);
  }
  // A story is "already deployed" when a merged promotion Pull Request, wherever it was
  // merged, declares it. The descriptions are parsed once into an index: a pipeline with a
  // thousand Pull Requests would otherwise re-parse the same YAML blocks for every story.
  const promotions: PullRequest[] = [];
  for (const org of majorOrgs) {
    for (const pr of org.pullRequestsInBranchSinceLastMerge || []) {
      if (isPromotionPullRequest(pr, config) && isMergedPullRequest(pr)) {
        promotions.push(pr);
      }
    }
  }
  // The windows are not enough: a promotion merged into preprod leaves the preprod window as
  // soon as preprod goes live, while the stories it carried stay in the uat window until uat is
  // merged into preprod directly, which a project using promotions may never do again. The
  // provider is asked for the merged promotions of every step, whatever window they left.
  // Stories cherry-picked by hand (detectManualCherryPicks) are asked to the CLI at the same time:
  // nothing is run unless the project enables it
  const [mergedPromotionsOfSteps, manualCherryPicks] = await Promise.all([
    listMergedPromotionsOfSteps(
      majorOrgs,
      (targetBranch, updatedAfter) =>
        gitProvider.listMergedPullRequestsIntoBranch(
          targetBranch,
          updatedAfter,
        ),
      config,
      known,
    ),
    loadManualCherryPicks(majorOrgs, projectConfig, config),
  ]);
  promotions.push(...mergedPromotionsOfSteps);
  if (promotions.length === 0 && manualCherryPicks.length === 0) {
    return;
  }
  const index = buildPromotionIndex(promotions, config);
  for (const org of majorOrgs) {
    annotateAlreadyPromoted(
      org.pullRequestsInBranchSinceLastMerge || [],
      org.branchName,
      index,
      config,
    );
  }
  // After annotateAlreadyPromoted, which resets promotedAway from the promotion index
  if (manualCherryPicks.length > 0) {
    await placeManualCherryPicks(majorOrgs, manualCherryPicks, index, config);
  }
  enforceInvariant(majorOrgs, config);
}

/**
 * A story the CLI found cherry-picked by hand into the next branch is placed like a promoted one:
 * hidden from the window it left, listed in the window of the branch where it is waiting: the one
 * it reached, or a branch further down that was merged from it since.
 */
async function placeManualCherryPicks(
  majorOrgs: MajorOrg[],
  results: ManualCherryPickStepResult[],
  index: PromotionIndex,
  config: PromotionBranchConfig,
): Promise<void> {
  const listed = await listMovesStillInTargetWindow(results, majorOrgs);
  const sizesBefore = new Map<string, number>();
  const windows = majorOrgs.map((org) => {
    org.pullRequestsInBranchSinceLastMerge =
      org.pullRequestsInBranchSinceLastMerge || [];
    sizesBefore.set(
      org.branchName,
      org.pullRequestsInBranchSinceLastMerge.length,
    );
    return {
      branchName: org.branchName,
      pullRequests: org.pullRequestsInBranchSinceLastMerge,
    };
  });
  applyManualCherryPicks(
    windows,
    results,
    index,
    config,
    (_result, move) => listed.get(move) || false,
  );
  // Same reason as after expandPullRequestsWithPromotions: the stories added to a window must not
  // sink under the row cutoff of the table
  for (const org of majorOrgs) {
    const window = org.pullRequestsInBranchSinceLastMerge || [];
    if (window.length !== sizesBefore.get(org.branchName)) {
      org.pullRequestsInBranchSinceLastMerge =
        sortPullRequestsByMergeDateDesc(window);
    }
  }
}

/**
 * The merged promotion Pull Requests of every step of the pipeline (a branch and one of its merge
 * targets), read from the provider instead of the loaded windows. The ones a window already holds
 * are left out, since the caller has them.
 *
 * A promotion carrying a story of a window cannot have been updated before the oldest Pull
 * Request of that window was created, which bounds each provider call: without the bound, every
 * refresh of the pipeline would page through the whole merged history of every major branch. A
 * target branch reached from several sources is read once, down to the oldest of their bounds, and
 * a source window without a readable date leaves the call unbounded rather than missing a
 * promotion. A step whose source window is empty has nothing to subtract and is skipped.
 */
export async function listMergedPromotionsOfSteps(
  majorOrgs: Array<
    Pick<
      MajorOrg,
      "branchName" | "mergeTargets" | "pullRequestsInBranchSinceLastMerge"
    >
  >,
  listMergedInto: (
    targetBranch: string,
    updatedAfter?: Date,
  ) => Promise<PullRequest[]>,
  config: PromotionBranchConfig,
  known: Map<number, PullRequest> = new Map(),
): Promise<PullRequest[]> {
  if (!config.enabled) {
    return [];
  }
  // target branch -> the source branches promoting into it, and the oldest bound among them
  const steps = new Map<
    string,
    { sources: Set<string>; updatedAfter: Date | undefined; unbounded: boolean }
  >();
  for (const org of majorOrgs) {
    const window = org.pullRequestsInBranchSinceLastMerge || [];
    if (window.length === 0) {
      continue;
    }
    const oldest = oldestPullRequestDate(window);
    for (const target of org.mergeTargets || []) {
      const step = steps.get(target) || {
        sources: new Set<string>(),
        updatedAfter: undefined,
        unbounded: false,
      };
      step.sources.add((org.branchName || "").toLowerCase());
      if (!oldest) {
        step.unbounded = true;
      } else if (!step.updatedAfter || oldest < step.updatedAfter) {
        step.updatedAfter = oldest;
      }
      steps.set(target, step);
    }
  }
  const found: PullRequest[] = [];
  const seen = new Set<number>();
  const results = await Promise.all(
    [...steps.entries()].map(async ([target, step]) => {
      try {
        return {
          target,
          step,
          merged: await listMergedInto(
            target,
            step.unbounded ? undefined : step.updatedAfter,
          ),
        };
      } catch (e) {
        Logger.log(
          `Error listing the merged promotions into ${target}: ${String(e)}`,
        );
        return { target, step, merged: [] as PullRequest[] };
      }
    }),
  );
  for (const { target, step, merged } of results) {
    for (const pr of merged) {
      if (!isPromotionPullRequest(pr, config) || !isMergedPullRequest(pr)) {
        continue;
      }
      // Only a promotion of this very step counts: one named for other branches, or retargeted by
      // hand, proves nothing about what left the source branch (same rule as the CLI)
      const parts = parsePromotionBranchName(pr.sourceBranch);
      if (
        !parts ||
        !step.sources.has(parts.sourceBranch.toLowerCase()) ||
        parts.targetBranch.toLowerCase() !== target.toLowerCase()
      ) {
        continue;
      }
      const number = typeof pr.number === "number" ? pr.number : Number(pr.id);
      if (!number || seen.has(number) || known.has(number)) {
        continue;
      }
      seen.add(number);
      found.push(pr);
    }
  }
  return found;
}

/**
 * Oldest creation (else merge) date of a set of Pull Requests, to bound a provider query. Null
 * when none of them carries a readable date.
 */
function oldestPullRequestDate(pullRequests: PullRequest[]): Date | null {
  const times = pullRequests
    .map((pr) => new Date(pr.createdAt || pr.mergeDate || "").getTime())
    .filter((time) => !isNaN(time));
  return times.length > 0 ? new Date(Math.min(...times)) : null;
}

/**
 * The index knows the promotions still inside a loaded window and the merged ones the provider
 * returned for each step, but a provider that answers nothing (no token, an API error) would leave
 * a story in two branches once a go-live resets the window the promotion was merged into. The
 * windows themselves always know, so the invariant is enforced on them directly as well.
 */
function enforceInvariant(
  majorOrgs: MajorOrg[],
  config: PromotionBranchConfig,
): void {
  enforceSinglePlacePerPullRequest(
    orderWindowsUpstreamFirst(majorOrgs).map((org) => ({
      branchName: org.branchName,
      pullRequests: org.pullRequestsInBranchSinceLastMerge || [],
    })),
    config,
  );
}

/**
 * The branch windows ordered upstream first (integration, uat, preprod, main), which is what
 * enforceSinglePlacePerPullRequest needs: of two windows holding the same number, the one that
 * comes last wins, so the story is listed in the branch it reached.
 *
 * listMajorOrgs sorts by level DESCENDING, so it hands them over downstream first. Passing that
 * order straight through made the UPSTREAM window win: a story a promotion had just carried into
 * uat was marked promotedAway in uat, while annotateAlreadyPromoted had already marked it in
 * integration, so it vanished from both windows and from both counters.
 */
export function orderWindowsUpstreamFirst<
  T extends { level: number; branchName: string },
>(majorOrgs: T[]): T[] {
  return [...majorOrgs].sort(
    (a, b) =>
      (a.level ?? 0) - (b.level ?? 0) ||
      (a.branchName || "").localeCompare(b.branchName || ""),
  );
}

function sortPullRequestsByMergeDateDesc(
  pullRequests: PullRequest[],
): PullRequest[] {
  return [...pullRequests].sort((a, b) => {
    const dateA = a.mergeDate ? new Date(a.mergeDate).getTime() : 0;
    const dateB = b.mergeDate ? new Date(b.mergeDate).getTime() : 0;
    return dateB - dateA;
  });
}

/**
 * Returns the recursive list of child branch names for a given branch (branches
 * that merge into it, then their children, etc.). Reads only branch config files
 * (no git provider call), so it is cheap enough to call from message handlers
 * that need the child branches of a branch (e.g. go-lives lazy loading).
 */
export async function getChildBranchNames(
  branchName: string,
): Promise<string[]> {
  const majorOrgs = await listMajorOrgs({ browseGitProvider: false });
  return [...recursiveGetChildBranches(branchName, majorOrgs)];
}

function recursiveGetChildBranches(
  branchName: string,
  majorOrgs: MajorOrg[],
  collected: Set<string> = new Set(),
): Set<string> {
  const directChildren = majorOrgs
    .filter((o) => o.mergeTargets.includes(branchName))
    .map((o) => o.branchName);
  for (const child of directChildren) {
    if (!collected.has(child)) {
      collected.add(child);
      recursiveGetChildBranches(child, majorOrgs, collected);
    }
  }
  return collected;
}

function guessMatchingMergeTargets(
  branchName: string,
  orgType: string,
  allBranchNames: string[],
): string[] {
  if (orgType === "prod") {
    return [];
  } else if (orgType === "preprod") {
    return allBranchNames.filter(isProduction);
  } else if (orgType === "uat" || orgType === "uatrun") {
    return allBranchNames.filter(isPreprod);
  } else if (orgType === "integration") {
    return allBranchNames.filter(isUat);
  }
  // fallback: no guess
  return [];
}

export function isProduction(branchName: string) {
  return (
    branchName.toLowerCase().startsWith("prod") ||
    branchName.toLowerCase().startsWith("main")
  );
}

export function isPreprod(branchName: string) {
  return (
    branchName.toLowerCase().startsWith("preprod") ||
    branchName.toLowerCase().startsWith("staging")
  );
}

export function isUat(branchName: string) {
  return (
    (branchName.toLowerCase().startsWith("uat") ||
      branchName.toLowerCase().startsWith("recette")) &&
    !branchName.toLowerCase().includes("run")
  );
}

export function isIntegration(branchName: string) {
  return branchName.toLowerCase().startsWith("integ");
}

export function isUatRun(branchName: string) {
  return (
    (branchName.toLowerCase().startsWith("uat") ||
      branchName.toLowerCase().startsWith("recette")) &&
    branchName.toLowerCase().includes("run")
  );
}

export function isMajorBranch(branchName: string, allBranches: any[]): boolean {
  const branchesWithBranchNameAsTarget = allBranches.filter((b) =>
    Array.isArray(b.mergeTargets) ? b.mergeTargets.includes(branchName) : false,
  );
  if (branchesWithBranchNameAsTarget.length > 0) {
    return true;
  }
  return (
    isProduction(branchName) ||
    isPreprod(branchName) ||
    isUat(branchName) ||
    isUatRun(branchName) ||
    isIntegration(branchName)
  );
}
