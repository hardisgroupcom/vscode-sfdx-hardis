/*
Test run gates (sfdx-hardis testRunsPreDeploy / testRunsPostDeploy) in the DevOps Pipeline: the
Test runs tab of the Pull Request view and the statuses on the open Pull Requests and the branches.

sfdx-hardis is the engine: the gates, their results and the blocking rule all come from
sf hardis:project:test-run:list / check / run. This module only builds their command lines, keeps
their answers for a while, and saves the panel from starting the CLI in a project that declares
no gate at all.
*/
import * as fs from "fs";
import * as path from "path";
import { Logger } from "../../logger";
import { mapWithConcurrencySettled } from "../concurrency";
import { getCurrentGitBranch } from "./sfdxHardisConfig";

/** One gate list of each phase, as sfdx-hardis names them in every config file */
export const TEST_RUN_GATE_LIST_KEYS = {
  "pre-deploy": "testRunsPreDeploy",
  "post-deploy": "testRunsPostDeploy",
} as const;

export type TestRunWhen = keyof typeof TEST_RUN_GATE_LIST_KEYS;

// How long a check answer is reused: the test tools are read again after that, or when somebody
// clicks Check, Refresh, or a run of a gate ends
const TEST_RUN_CACHE_TTL_MS = 10 * 60 * 1000;
// Pull Requests and branches checked at the same time for the pipeline statuses: each one is a
// sfdx-hardis process that calls the test tools
const TEST_RUN_BADGE_CONCURRENCY = 2;
// Pull Requests and branches the pipeline asks about at most
const TEST_RUN_BADGE_MAX_PULL_REQUESTS = 20;
const TEST_RUN_BADGE_MAX_BRANCHES = 10;

// Characters a branch name may hold to be passed to a command line
const SAFE_BRANCH_NAME = /^[\w./-]+$/;
// Characters a gate id may hold to be passed to a command line
export const SAFE_TEST_RUN_GATE_ID = /^[\w.:@/+-]+$/;

const GATES_KEY_REGEX = /^\s*testRunsP(?:re|ost)Deploy\s*:/m;
const EXTENDS_KEY_REGEX = /^extends\s*:/m;

const cache = new Map<string, { at: number; value: any }>();
// Whether the project config, completed by the remote file it extends, declares gates: read once
let extendedProjectDeclaresGates: Promise<boolean> | null = null;

export function buildTestRunListCommand(prNumber: number): string {
  return `sf hardis:project:test-run:list --pr ${prNumber} --agent --skipauth`;
}

export function buildTestRunCheckCommand(
  target: { prNumber: number } | { branch: string },
): string {
  if ("branch" in target) {
    return `sf hardis:project:test-run:check --branch ${target.branch} --agent --skipauth`;
  }
  return `sf hardis:project:test-run:check --pr ${target.prNumber} --agent --skipauth`;
}

/**
 * Run in the command runner: a pre-deployment gate waits for its tests, which can take long.
 * No --agent: --pr and --gate already keep it from asking anything, and in agent mode sfdx-hardis
 * never connects to the extension, so the end of the run would never reach the Test runs tab.
 */
export function buildTestRunRunCommand(
  prNumber: number,
  gateId: string,
): string {
  return `sf hardis:project:test-run:run --pr ${prNumber} --gate ${gateId}`;
}

/** True when the text of a YAML config file declares a gate list */
export function configTextDeclaresTestRunGates(text: string): boolean {
  return GATES_KEY_REGEX.test(String(text || ""));
}

/** Gates read, check answers kept and the extends lookup are forgotten (Refresh of the pipeline) */
export function clearTestRunCache(): void {
  cache.clear();
  extendedProjectDeclaresGates = null;
}

/** A run of a gate ended: the results of every Pull Request may have changed */
export function forgetTestRunChecks(): void {
  for (const key of [...cache.keys()]) {
    if (key.startsWith("check:")) {
      cache.delete(key);
    }
  }
}

/** A gate was added, changed or deleted in the file of a Pull Request */
export function forgetTestRunGatesOf(prNumber: number): void {
  cache.delete(`list:${prNumber}`);
  cache.delete(`check:pr:${prNumber}`);
}

/**
 * Whether the project may declare test run gates: a gate list in the project config, a branch
 * config or a Pull Request file of the checked out branch, or in the remote config the project
 * config extends. A project without any is never asked for with sfdx-hardis.
 * `includePullRequestFiles` false leaves the Pull Request files out: a branch only has the gates
 * of the project and of its own config.
 */
export async function projectDeclaresTestRunGates(
  workspaceRoot: string,
  options: { includePullRequestFiles?: boolean } = {},
): Promise<boolean> {
  if (!workspaceRoot) {
    return false;
  }
  const projectFiles = [
    path.join(workspaceRoot, "config", ".sfdx-hardis.yml"),
    path.join(workspaceRoot, ".sfdx-hardis.yml"),
  ];
  const otherFiles = [
    ...(await listYamlFiles(path.join(workspaceRoot, "config", "branches"))),
    ...(options.includePullRequestFiles === false
      ? []
      : await listYamlFiles(path.join(workspaceRoot, "scripts", "actions"))),
  ];
  let extendsRemote = false;
  for (const file of [...projectFiles, ...otherFiles]) {
    const text = await readTextOrEmpty(file);
    if (configTextDeclaresTestRunGates(text)) {
      return true;
    }
    if (projectFiles.includes(file) && EXTENDS_KEY_REGEX.test(text)) {
      extendsRemote = true;
    }
  }
  if (!extendsRemote) {
    return false;
  }
  if (!extendedProjectDeclaresGates) {
    extendedProjectDeclaresGates = listGatesOfCurrentBranch().catch(
      () => false,
    );
  }
  return await extendedProjectDeclaresGates;
}

/**
 * The gates of both phases that apply to a Pull Request (sf hardis:project:test-run:list): no
 * test tool is called. Null when sfdx-hardis could not answer. `mayDeclare` is what the panel
 * knows of the Pull Request itself: its file of deployment actions, or its description, names
 * a gate list.
 */
export async function loadTestRunGatesOfPullRequest(
  prNumber: number,
  options: { workspaceRoot: string; mayDeclare: boolean; force?: boolean },
): Promise<{ preDeploy: any[]; postDeploy: any[] } | null> {
  if (!Number.isInteger(prNumber) || prNumber <= 0) {
    return { preDeploy: [], postDeploy: [] };
  }
  if (
    !options.mayDeclare &&
    !(await projectDeclaresTestRunGates(options.workspaceRoot))
  ) {
    return { preDeploy: [], postDeploy: [] };
  }
  const key = `list:${prNumber}`;
  const cached = options.force ? undefined : freshCacheValue(key);
  if (cached !== undefined) {
    return cached;
  }
  const result = await runTestRunCommand(
    buildTestRunListCommand(prNumber),
    `Test run gates of #${prNumber}`,
  );
  if (!result) {
    return null;
  }
  const gates = {
    preDeploy: Array.isArray(result.preDeploy) ? result.preDeploy : [],
    postDeploy: Array.isArray(result.postDeploy) ? result.postDeploy : [],
  };
  cache.set(key, { at: Date.now(), value: gates });
  return gates;
}

/**
 * The latest results of the gates of a Pull Request, or of a branch, read from the test tools
 * by sf hardis:project:test-run:check. Nothing is started. Null when sfdx-hardis could not answer.
 */
export async function checkTestRuns(
  target: { prNumber: number } | { branch: string },
  options: { force?: boolean } = {},
): Promise<{ value: any; checkedAt: number } | null> {
  const key =
    "branch" in target
      ? `check:branch:${target.branch}`
      : `check:pr:${target.prNumber}`;
  if (!options.force) {
    const entry = cache.get(key);
    if (entry && Date.now() - entry.at < TEST_RUN_CACHE_TTL_MS) {
      return { value: entry.value, checkedAt: entry.at };
    }
  }
  const result = await runTestRunCommand(
    buildTestRunCheckCommand(target),
    "branch" in target
      ? `Test runs of branch ${target.branch}`
      : `Test runs of #${target.prNumber}`,
  );
  if (!result) {
    return null;
  }
  const at = Date.now();
  cache.set(key, { at, value: result });
  return { value: result, checkedAt: at };
}

/**
 * The statuses of the DevOps Pipeline: the open Pull Requests and the major branches, checked a
 * few at a time once the pipeline is drawn. Each answer is sent as soon as it arrives, from the
 * cache when it is recent. Never fails.
 */
export async function loadTestRunBadges(
  data: any,
  options: {
    workspaceRoot: string;
    send: (answer: { kind: "pr" | "branch"; key: string; result: any }) => void;
  },
): Promise<void> {
  const force = data?.refresh === true;
  const hints: Record<string, boolean> =
    data?.declaredInPullRequests &&
    typeof data.declaredInPullRequests === "object"
      ? data.declaredInPullRequests
      : {};
  const projectDeclares = await projectDeclaresTestRunGates(
    options.workspaceRoot,
  );
  const prNumbers: number[] = (
    Array.isArray(data?.prNumbers) ? data.prNumbers : []
  )
    .filter((prNumber: any) => Number.isInteger(prNumber) && prNumber > 0)
    .filter(
      (prNumber: number) => projectDeclares || hints[String(prNumber)] === true,
    )
    .slice(0, TEST_RUN_BADGE_MAX_PULL_REQUESTS);
  // A branch only has the gates of the project and of its own config
  const branchesDeclare =
    projectDeclares &&
    (await projectDeclaresTestRunGates(options.workspaceRoot, {
      includePullRequestFiles: false,
    }));
  const branches: string[] = branchesDeclare
    ? (Array.isArray(data?.branches) ? data.branches : [])
        .filter(
          (branch: any) =>
            typeof branch === "string" && SAFE_BRANCH_NAME.test(branch),
        )
        .slice(0, TEST_RUN_BADGE_MAX_BRANCHES)
    : [];
  const items: ({ prNumber: number } | { branch: string })[] = [
    ...prNumbers.map((prNumber) => ({ prNumber })),
    ...branches.map((branch) => ({ branch })),
  ];
  if (items.length === 0) {
    return;
  }
  await mapWithConcurrencySettled(
    items,
    async (item) => {
      const answer = await checkTestRuns(item, { force });
      if (!answer) {
        return;
      }
      options.send(
        "branch" in item
          ? { kind: "branch", key: item.branch, result: answer.value }
          : { kind: "pr", key: String(item.prNumber), result: answer.value },
      );
    },
    TEST_RUN_BADGE_CONCURRENCY,
    (e: any) =>
      Logger.log(
        `[vscode-sfdx-hardis] Test run status not available: ${e?.message || e}`,
      ),
  );
}

function freshCacheValue(key: string): any {
  const entry = cache.get(key);
  if (entry && Date.now() - entry.at < TEST_RUN_CACHE_TTL_MS) {
    return entry.value;
  }
  return undefined;
}

async function listGatesOfCurrentBranch(): Promise<boolean> {
  const branch = String((await getCurrentGitBranch()) || "");
  const command = SAFE_BRANCH_NAME.test(branch)
    ? `sf hardis:project:test-run:list --target-branch ${branch} --agent --skipauth`
    : "sf hardis:project:test-run:list --agent --skipauth";
  const result = await runTestRunCommand(command, "Test run gates (extends)");
  return (
    (result?.preDeploy || []).length + (result?.postDeploy || []).length > 0
  );
}

async function runTestRunCommand(
  command: string,
  purpose: string,
): Promise<any | null> {
  // The git provider credentials of the extension: sfdx-hardis reads the Pull Request with them
  const { execSfdxJsonWithProviderCredentials } = await import(
    "../providerCredentials"
  );
  return await execSfdxJsonWithProviderCredentials(command, purpose);
}

async function listYamlFiles(folder: string): Promise<string[]> {
  try {
    const names = await fs.promises.readdir(folder);
    return names
      .filter((name) => /\.ya?ml$/i.test(name))
      .map((name) => path.join(folder, name));
  } catch {
    return [];
  }
}

async function readTextOrEmpty(file: string): Promise<string> {
  try {
    return await fs.promises.readFile(file, "utf8");
  } catch {
    return "";
  }
}
