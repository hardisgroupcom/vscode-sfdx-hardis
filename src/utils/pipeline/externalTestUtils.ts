/*
External tests (sfdx-hardis externalTestsPreDeploy / externalTestsPostDeploy) in the DevOps Pipeline: the
External tests tab of the Pull Request view and the statuses on the open Pull Requests and the branches.

sfdx-hardis is the engine: the gates, their results and the blocking rule all come from
sf hardis:project:external-test:list / check / run. This module only builds their command lines, keeps
their answers for a while, and saves the panel from starting the CLI in a project that declares
no gate at all.

The test tools the gates may use are declared in externalTestProviders of the project config: whether
each one is connected comes from sf hardis:project:connection:check --type external-tests, never called
when the project declares none.
*/
import * as fs from "fs";
import * as path from "path";
import { Logger } from "../../logger";
import { mapWithConcurrencySettled } from "../concurrency";
import { getCurrentGitBranch } from "./sfdxHardisConfig";
import { repositorySecretName } from "../scratchOrgPoolUtils";

/** One gate list of each phase, as sfdx-hardis names them in every config file */
export const EXTERNAL_TEST_GATE_LIST_KEYS = {
  "pre-deploy": "externalTestsPreDeploy",
  "post-deploy": "externalTestsPostDeploy",
} as const;

export type ExternalTestWhen = keyof typeof EXTERNAL_TEST_GATE_LIST_KEYS;

// How long a check answer is reused: the test tools are read again after that, or when somebody
// clicks Check, Refresh, or a run of a gate ends
const EXTERNAL_TEST_CACHE_TTL_MS = 10 * 60 * 1000;
// Pull Requests and branches checked at the same time for the pipeline statuses: each one is a
// sfdx-hardis process that calls the test tools
const EXTERNAL_TEST_BADGE_CONCURRENCY = 2;
// Pull Requests and branches the pipeline asks about at most
const EXTERNAL_TEST_BADGE_MAX_PULL_REQUESTS = 20;
const EXTERNAL_TEST_BADGE_MAX_BRANCHES = 10;

// Characters a branch name may hold to be passed to a command line
export const SAFE_BRANCH_NAME = /^[\w./-]+$/;
// Characters a gate id may hold to be passed to a command line
export const SAFE_EXTERNAL_TEST_GATE_ID = /^[\w.:@/+-]+$/;

const GATES_KEY_REGEX = /^\s*externalTestsP(?:re|ost)Deploy\s*:/m;
const EXTENDS_KEY_REGEX = /^extends\s*:/m;

const cache = new Map<string, { at: number; value: any }>();
// Connection of the declared test tools: kept until the Refresh of the pipeline or a save of the
// Pipeline Settings, for the declarations it was read with
let providerStatuses: {
  signature: string;
  promise: Promise<any[] | null>;
} | null = null;
// Whether the project config, completed by the remote file it extends, declares gates: read once
let extendedProjectDeclaresGates: Promise<boolean> | null = null;

/** A test tool of externalTestProviders, as sfdx-hardis reads it */
export type DeclaredExternalTestProvider = {
  provider: string;
  label: string;
  [setting: string]: any;
};

export function buildExternalTestListCommand(prNumber: number): string {
  return `sf hardis:project:external-test:list --pr ${prNumber} --agent --skipauth`;
}

export function buildExternalTestCheckCommand(
  target: { prNumber: number } | { branch: string },
): string {
  if ("branch" in target) {
    return `sf hardis:project:external-test:check --branch ${target.branch} --agent --skipauth`;
  }
  return `sf hardis:project:external-test:check --pr ${target.prNumber} --agent --skipauth`;
}

/**
 * Run in the command runner: a pre-deployment gate waits for its tests, which can take long.
 * No --agent: --pr and --id already keep it from asking anything, and in agent mode sfdx-hardis
 * never connects to the extension, so the end of the run would never reach the External tests tab.
 */
export function buildExternalTestRunCommand(
  target: { prNumber: number } | { branch: string },
  gateId: string,
): string {
  // A branch runs the pre-deployment tests that need its sources only (it must be checked out)
  if ("branch" in target) {
    return `sf hardis:project:external-test:run --branch ${target.branch} --id ${gateId}`;
  }
  return `sf hardis:project:external-test:run --pr ${target.prNumber} --id ${gateId}`;
}

export function buildExternalTestProvidersCheckCommand(): string {
  return "sf hardis:project:connection:check --type external-tests --agent --skipauth";
}

/**
 * Name of the secret of a test tool kept in the VS Code secret storage, one per repository: the
 * tools of two projects may use two accounts. `variable` is the name sfdx-hardis reads it from
 * (TESTZEUS_TOKEN...), as the connection check gives it.
 */
export function externalTestSecretName(
  repository: string,
  variable: string,
): string {
  return repositorySecretName(`EXTERNAL_TEST_SECRET_${variable}`, repository);
}

/** Name of the list of the variables whose secret is kept for the repository */
export function externalTestSecretListName(repository: string): string {
  return repositorySecretName("EXTERNAL_TEST_SECRETS", repository);
}

/** A variable name sfdx-hardis may read a secret from: never anything else is passed to a command */
export function isExternalTestSecretVariable(variable: unknown): boolean {
  return (
    typeof variable === "string" && /^[A-Z][A-Z0-9_]{0,99}$/.test(variable)
  );
}

/** One way to sign in to a test tool, as the connection check gives it: names and labels only */
export type ExternalTestCredentialMethod = {
  id: string;
  label: string;
  credentials: Array<{ variable: string; label: string; secret: boolean }>;
};

/**
 * The ways to sign in to a declared test tool (a token, or an email and a password), from its line
 * of the connection check. A method with a variable sfdx-hardis could not read is refused.
 */
export function externalTestCredentialMethodsOf(
  status: any,
): ExternalTestCredentialMethod[] {
  return (
    Array.isArray(status?.credentialMethods) ? status.credentialMethods : []
  )
    .filter(
      (method: any) =>
        Array.isArray(method?.credentials) &&
        method.credentials.length > 0 &&
        method.credentials.every((credential: any) =>
          isExternalTestSecretVariable(credential?.variable),
        ),
    )
    .map((method: any) => ({
      id: String(method.id || ""),
      label: String(method.label || method.id || ""),
      credentials: method.credentials.map((credential: any) => ({
        variable: credential.variable,
        label: String(credential.label || credential.variable),
        secret: credential.secret !== false,
      })),
    }));
}

/** Every variable a test tool may read its secrets from, whatever the way to sign in */
export function externalTestCredentialVariables(
  methods: ExternalTestCredentialMethod[],
): string[] {
  return [
    ...new Set(
      methods.flatMap((method) =>
        method.credentials.map((credential) => credential.variable),
      ),
    ),
  ];
}

/**
 * In VS Code, a test tool whose secrets the extension can ask for says to click its logo, instead
 * of the CI/CD variables sfdx-hardis names: with no secret given, the hint replaces the detail;
 * with a secret refused, it follows it.
 */
export function withExternalTestConnectHints(
  statuses: any[],
  translate: (key: string, vars?: Record<string, unknown>) => string,
): any[] {
  return statuses.map((status) => {
    if (
      status?.connected ||
      externalTestCredentialMethodsOf(status).length === 0
    ) {
      return status;
    }
    const label = String(status.label || status.provider || "");
    if (!status.tokenSource) {
      return {
        ...status,
        detail: translate("externalTestProviderEnterSecrets", { label }),
      };
    }
    return {
      ...status,
      detail: [
        String(status.detail || "").trim(),
        translate("externalTestProviderEnterOtherSecrets", { label }),
      ]
        .filter(Boolean)
        .join(" "),
    };
  });
}

/**
 * The connection of one declared test tool, as the header shows it: read again when `force` is
 * true. Null when the project does not declare it, or sfdx-hardis could not answer.
 */
export async function readExternalTestProviderStatus(
  provider: string,
  options: { force?: boolean } = {},
): Promise<any | null> {
  let statuses: any[] | null = null;
  await loadExternalTestProviderStatuses(options, (answer) => {
    if (!answer.checking) {
      statuses = answer.statuses;
    }
  });
  const key = String(provider || "")
    .trim()
    .toLowerCase();
  return (
    (statuses || ([] as any[])).find(
      (status: any) => String(status?.provider || "").toLowerCase() === key,
    ) || null
  );
}

/** True when the text of a YAML config file declares a gate list */
export function configTextDeclaresExternalTestGates(text: string): boolean {
  return GATES_KEY_REGEX.test(String(text || ""));
}

/** Gates read, check answers kept and the extends lookup are forgotten (Refresh of the pipeline) */
export function clearExternalTestCache(): void {
  cache.clear();
  extendedProjectDeclaresGates = null;
  providerStatuses = null;
}

/** The Pipeline Settings were saved: the test tools declared may have changed */
export function forgetExternalTestProviderStatuses(): void {
  providerStatuses = null;
}

/** A run of a gate ended: the results of every Pull Request may have changed */
export function forgetExternalTestChecks(): void {
  for (const key of [...cache.keys()]) {
    if (key.startsWith("check:")) {
      cache.delete(key);
    }
  }
}

/** A gate was added, changed or deleted in the file of a Pull Request */
export function forgetExternalTestGatesOf(prNumber: number): void {
  cache.delete(`list:${prNumber}`);
  cache.delete(`check:pr:${prNumber}`);
}

/**
 * Whether the project may declare external tests: a gate list in the project config, a branch
 * config or a Pull Request file of the checked out branch, or in the remote config the project
 * config extends. A project without any is never asked for with sfdx-hardis.
 * `includePullRequestFiles` false leaves the Pull Request files out: a branch only has the gates
 * of the project and of its own config.
 */
export async function projectDeclaresExternalTestGates(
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
    if (configTextDeclaresExternalTestGates(text)) {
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
 * The gates of both phases that apply to a Pull Request (sf hardis:project:external-test:list): no
 * test tool is called, with the test tools the project declares. Null when sfdx-hardis could not
 * answer. `mayDeclare` is what the panel
 * knows of the Pull Request itself: its file of deployment actions, or its description, names
 * a gate list.
 */
export async function loadExternalTestGatesOfPullRequest(
  prNumber: number,
  options: { workspaceRoot: string; mayDeclare: boolean; force?: boolean },
): Promise<{
  preDeploy: any[];
  postDeploy: any[];
  providers?: any[];
} | null> {
  if (!Number.isInteger(prNumber) || prNumber <= 0) {
    return { preDeploy: [], postDeploy: [] };
  }
  if (
    !options.mayDeclare &&
    !(await projectDeclaresExternalTestGates(options.workspaceRoot))
  ) {
    return { preDeploy: [], postDeploy: [] };
  }
  const key = `list:${prNumber}`;
  const cached = options.force ? undefined : freshCacheValue(key);
  if (cached !== undefined) {
    return cached;
  }
  const result = await runExternalTestCommand(
    buildExternalTestListCommand(prNumber),
    `External tests of #${prNumber}`,
  );
  if (!result) {
    return null;
  }
  const gates = {
    preDeploy: Array.isArray(result.preDeploy) ? result.preDeploy : [],
    postDeploy: Array.isArray(result.postDeploy) ? result.postDeploy : [],
    // The test tools declared in the project config (sfdx-hardis 8.29.0 and later): absent
    // before, when the editor then offers every tool
    ...(Array.isArray(result.providers) ? { providers: result.providers } : {}),
  };
  cache.set(key, { at: Date.now(), value: gates });
  return gates;
}

/**
 * The latest results of the gates of a Pull Request, or of a branch, read from the test tools
 * by sf hardis:project:external-test:check. Nothing is started. Null when sfdx-hardis could not answer.
 */
export async function checkExternalTests(
  target: { prNumber: number } | { branch: string },
  options: { force?: boolean } = {},
): Promise<{ value: any; checkedAt: number } | null> {
  const key =
    "branch" in target
      ? `check:branch:${target.branch}`
      : `check:pr:${target.prNumber}`;
  if (!options.force) {
    const entry = cache.get(key);
    if (entry && Date.now() - entry.at < EXTERNAL_TEST_CACHE_TTL_MS) {
      return { value: entry.value, checkedAt: entry.at };
    }
  }
  const result = await runExternalTestCommand(
    buildExternalTestCheckCommand(target),
    "branch" in target
      ? `External tests of branch ${target.branch}`
      : `External tests of #${target.prNumber}`,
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
export async function loadExternalTestBadges(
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
  const projectDeclares = await projectDeclaresExternalTestGates(
    options.workspaceRoot,
  );
  const prNumbers: number[] = (
    Array.isArray(data?.prNumbers) ? data.prNumbers : []
  )
    .filter((prNumber: any) => Number.isInteger(prNumber) && prNumber > 0)
    .filter(
      (prNumber: number) => projectDeclares || hints[String(prNumber)] === true,
    )
    .slice(0, EXTERNAL_TEST_BADGE_MAX_PULL_REQUESTS);
  // A branch only has the gates of the project and of its own config
  const branchesDeclare =
    projectDeclares &&
    (await projectDeclaresExternalTestGates(options.workspaceRoot, {
      includePullRequestFiles: false,
    }));
  const branches: string[] = branchesDeclare
    ? (Array.isArray(data?.branches) ? data.branches : [])
        .filter(
          (branch: any) =>
            typeof branch === "string" && SAFE_BRANCH_NAME.test(branch),
        )
        .slice(0, EXTERNAL_TEST_BADGE_MAX_BRANCHES)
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
      const answer = await checkExternalTests(item, { force });
      if (!answer) {
        return;
      }
      options.send(
        "branch" in item
          ? { kind: "branch", key: item.branch, result: answer.value }
          : { kind: "pr", key: String(item.prNumber), result: answer.value },
      );
    },
    EXTERNAL_TEST_BADGE_CONCURRENCY,
    (e: any) =>
      Logger.log(
        `[vscode-sfdx-hardis] Test run status not available: ${e?.message || e}`,
      ),
  );
}

/**
 * The test tools a project config declares in externalTestProviders, the way sfdx-hardis reads them:
 * an entry without provider is left out, the key is in lower case. The name shown is the label of
 * the entry (a generic command names the tool it runs), else `labels` (enumNames of the schema),
 * else the key.
 */
export function declaredExternalTestProvidersOf(
  config: any,
  labels: Record<string, string> = {},
): DeclaredExternalTestProvider[] {
  const declared = config?.externalTestProviders;
  if (!Array.isArray(declared)) {
    return [];
  }
  return declared
    .filter(
      (entry: any) =>
        entry &&
        typeof entry === "object" &&
        String(entry.provider || "").trim() !== "",
    )
    .map((entry: any) => {
      const provider = String(entry.provider).trim().toLowerCase();
      const label =
        String(entry.label || "").trim() || labels[provider] || provider;
      return { ...entry, provider, label };
    });
}

/**
 * The test tools of the project config, then whether each one is connected. `send` is called
 * twice when the project declares some: at once with the declared tools (statuses null, checking
 * true), then with the answer of sf hardis:project:connection:check --type external-tests (statuses
 * null when sfdx-hardis could not answer). Once only, with an empty list, when the project
 * declares none: sfdx-hardis is then never started. Never fails.
 */
export async function loadExternalTestProviderStatuses(
  options: { force?: boolean },
  send: (answer: {
    declared: DeclaredExternalTestProvider[];
    statuses: any[] | null;
    checking: boolean;
  }) => void,
): Promise<void> {
  let declared: DeclaredExternalTestProvider[] = [];
  try {
    const { readSfdxHardisConfig } = await import(
      "../sfdx-hardis-config-utils"
    );
    declared = declaredExternalTestProvidersOf(
      await readSfdxHardisConfig(),
      await externalTestProviderLabels(),
    );
  } catch (e: any) {
    Logger.log(
      `[vscode-sfdx-hardis] Test tools of the project not read: ${e?.message || e}`,
    );
  }
  if (declared.length === 0) {
    send({ declared, statuses: [], checking: false });
    return;
  }
  send({ declared, statuses: null, checking: true });
  const signature = JSON.stringify(declared);
  let current = providerStatuses;
  if (options.force || !current || current.signature !== signature) {
    const entry = {
      signature,
      promise: runExternalTestCommand(
        buildExternalTestProvidersCheckCommand(),
        "Connection of the test tools",
      ).then((result) =>
        Array.isArray(result?.providers)
          ? result.providers.filter(
              (status: any) => status?.type === "external-tests",
            )
          : null,
      ),
    };
    providerStatuses = entry;
    current = entry;
    // A failure is not kept: the next opening asks again
    void entry.promise.then((statuses) => {
      if (statuses === null && providerStatuses === entry) {
        providerStatuses = null;
      }
    });
  }
  let statuses = await current.promise;
  if (statuses) {
    const { t } = await import("../../i18n/i18n");
    statuses = withExternalTestConnectHints(statuses, t);
  }
  send({ declared, statuses, checking: false });
}

function freshCacheValue(key: string): any {
  const entry = cache.get(key);
  if (entry && Date.now() - entry.at < EXTERNAL_TEST_CACHE_TTL_MS) {
    return entry.value;
  }
  return undefined;
}

async function listGatesOfCurrentBranch(): Promise<boolean> {
  const branch = String((await getCurrentGitBranch()) || "");
  const command = SAFE_BRANCH_NAME.test(branch)
    ? `sf hardis:project:external-test:list --target-branch ${branch} --agent --skipauth`
    : "sf hardis:project:external-test:list --agent --skipauth";
  const result = await runExternalTestCommand(
    command,
    "External tests (extends)",
  );
  return (
    (result?.preDeploy || []).length + (result?.postDeploy || []).length > 0
  );
}

// Names of the test tools, from the enumNames of the provider of externalTestProviders in the schema
async function externalTestProviderLabels(): Promise<Record<string, string>> {
  try {
    const configHelper = await import("./sfdxHardisConfigHelper");
    const provider = (
      await configHelper.SfdxHardisConfigHelper.getArrayItemSchema(
        "externalTestProviders",
      )
    )?.properties?.provider;
    const keys: any[] = Array.isArray(provider?.enum) ? provider.enum : [];
    const names: any[] = Array.isArray(provider?.enumNames)
      ? provider.enumNames
      : [];
    return Object.fromEntries(
      keys.map((key, index) => [String(key), String(names[index] || key)]),
    );
  } catch {
    return {};
  }
}

async function runExternalTestCommand(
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
