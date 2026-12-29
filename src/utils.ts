import * as c from "./utils/ansiColors";
import * as childProcess from "child_process";
import * as fs from "fs";
import * as path from "path";
import { createSimpleGit } from "./utils/simpleGitInstance";

import { Worker } from "worker_threads";
import * as vscode from "vscode";
import { Logger } from "./logger";
import { CacheManager, CacheSection } from "./utils/cache-manager";
import { getConfig } from "./utils/pipeline/sfdxHardisConfig";
import { RECOMMENDED_MINIMAL_SFDX_HARDIS_VERSION } from "./constants";
import { resetSfdxHardisConfigCache } from "./utils/sfdx-hardis-config-utils";
import { getJson, postJson } from "./utils/httpUtils";
import {
  applySfPerformanceEnv,
  detachFromDebugger,
} from "./utils/sfPerformanceUtils";
import { disableProviderCliAuth } from "./utils/providerCliAuthEnv";
import { tryRunSfCommandInProcess } from "./utils/sfCoreInProcess";
import { findWorkerScript } from "./utils/executableUtils";
import { createWorker, waitForWorkerOnline } from "./utils/workerStartup";
import {
  InstalledPluginInfo,
  PluginInstallKind,
  getPluginInstallKindFromInfo,
  getPluginInstallKindFromText,
  parsePluginsData,
  parsePluginsJson,
} from "./utils/pluginsVersionUtils";
import {
  EXTENSION_ID,
  MARKETPLACE_QUERY_URL,
  OPEN_VSX_QUERY_URL,
  buildMarketplaceQueryBody,
  parseMarketplaceLatestReleaseVersion,
  parseOpenVsxLatestReleaseVersion,
} from "./utils/extensionVersionUtils";

// Cached result of isExtensionPreRelease(): the installed extension package
// can not change while VS Code is running, so it is resolved only once
let extensionPreRelease: boolean | undefined = undefined;

// Returns true if the extension is running as a pre-release version (preview: true in package.json)
export function isExtensionPreRelease(): boolean {
  if (extensionPreRelease !== undefined) {
    return extensionPreRelease;
  }
  const ext = vscode.extensions.getExtension(EXTENSION_ID);
  if (!ext) {
    // Extension not found in the registry (ex: not installed while running
    // from sources): do not cache, so a later call can still resolve it
    return false;
  }
  extensionPreRelease = ext.packageJSON?.preview === true;
  return extensionPreRelease;
}

// Set once at activation from context.extensionMode. A development host (F5)
// or a test run uses the version of the local package.json, which has nothing
// to do with what is published: the "is the extension up to date" checks are
// skipped there, so contributors are never told to upgrade their own build.
let extensionProductionMode = true;

export function setExtensionProductionMode(isProduction: boolean): void {
  extensionProductionMode = isProduction;
}

export function isExtensionProductionMode(): boolean {
  return extensionProductionMode;
}

/** Version of the installed extension, or null when it can not be resolved */
export function getInstalledExtensionVersion(): string | null {
  const ext = vscode.extensions.getExtension(EXTENSION_ID);
  return ext?.packageJSON?.version || null;
}

// How long a "latest version" stays readable from the cache, and how long it
// is considered fresh enough not to be refreshed again in the background
const VERSION_CACHE_TTL_MS = 1000 * 60 * 60 * 24 * 7;
const VERSION_FRESH_TTL_MS = 1000 * 60 * 60 * 24;

// Dedup in-flight background refreshes, keyed by the cache entry they feed
const VERSION_REFRESH_IN_FLIGHT: Map<string, Promise<void>> = new Map();

// Cache keys of the last known latest versions (their freshness markers end
// with "Fresh" and are not matched by isLatestVersionKey)
const NPM_LATEST_KEY_PREFIX = "npmLatest:";
const EXTENSION_LATEST_VERSION_KEY = "extensionLatestVersion";

/**
 * Stale-while-revalidate read of a "latest published version" value.
 *
 * Never spawns anything, never rejects: it returns whatever is cached
 * immediately (or null when nothing is cached yet) and, when the fresh marker
 * expired, kicks off a single background refresh that updates the cache and
 * refreshes the Dependencies tree when the value actually changed.
 */
async function getCachedLatestVersion(
  staleKey: string,
  freshKey: string,
  fetchLatestVersion: () => Promise<string | null>,
): Promise<string | null> {
  const staleValue = CacheManager.get<string>("app", staleKey);
  const isFresh = CacheManager.get<boolean>("app", freshKey);

  if (staleValue !== undefined) {
    if (!isFresh) {
      triggerVersionBackgroundRefresh(
        staleKey,
        freshKey,
        fetchLatestVersion,
        staleValue,
      );
    }
    return staleValue;
  }

  // Nothing cached at all: try one background fetch but return null right away
  triggerVersionBackgroundRefresh(staleKey, freshKey, fetchLatestVersion, null);
  return null;
}

function triggerVersionBackgroundRefresh(
  staleKey: string,
  freshKey: string,
  fetchLatestVersion: () => Promise<string | null>,
  previousValue: string | null,
): void {
  if (VERSION_REFRESH_IN_FLIGHT.has(staleKey)) {
    return;
  }
  const refreshPromise = (async () => {
    try {
      const version = await fetchLatestVersion();
      if (!version) {
        return;
      }
      await CacheManager.set("app", staleKey, version, VERSION_CACHE_TTL_MS);
      await CacheManager.set("app", freshKey, true, VERSION_FRESH_TTL_MS);
      // If the value changed, trigger a targeted panel refresh so users see
      // the updated decoration
      if (version !== previousValue) {
        vscode.commands.executeCommand(
          "vscode-sfdx-hardis.refreshPluginsView",
          true,
        );
      }
    } catch {
      // Network failure or timeout: leave the stale value in cache, no-op
    } finally {
      VERSION_REFRESH_IN_FLIGHT.delete(staleKey);
    }
  })();
  VERSION_REFRESH_IN_FLIGHT.set(staleKey, refreshPromise);
}

/**
 * Latest RELEASE version of the extension published on the Visual Studio
 * Marketplace, with Open VSX as a fallback (the registry of VSCodium and
 * friends, where the Marketplace is not reachable).
 *
 * Same contract as {@link getNpmLatestVersion}: never spawns anything, never
 * rejects, returns the cached value immediately (or null when nothing is
 * cached yet) and refreshes in the background.
 */
export async function getLatestExtensionVersion(): Promise<string | null> {
  return getCachedLatestVersion(
    EXTENSION_LATEST_VERSION_KEY,
    `${EXTENSION_LATEST_VERSION_KEY}Fresh`,
    fetchLatestPublishedExtensionVersion,
  );
}

async function fetchLatestPublishedExtensionVersion(): Promise<string | null> {
  try {
    const payload = await postJson(
      MARKETPLACE_QUERY_URL,
      buildMarketplaceQueryBody(),
      {
        timeoutMs: 4000,
        headers: { Accept: "application/json;api-version=3.0-preview.1" },
      },
    );
    const marketplaceVersion = parseMarketplaceLatestReleaseVersion(payload);
    if (marketplaceVersion) {
      return marketplaceVersion;
    }
  } catch (e: any) {
    Logger.log(
      "[vscode-sfdx-hardis] Could not read the extension version published on the Marketplace: " +
        (e?.message || String(e)),
    );
  }
  // Open VSX only receives the releases, which is exactly what is compared
  const openVsxPayload = await getJson(OPEN_VSX_QUERY_URL, {
    timeoutMs: 4000,
  });
  return parseOpenVsxLatestReleaseVersion(openVsxPayload);
}

/**
 * Installed plugins as reported by `sf plugins --json`, which is the
 * authoritative source: the install type (`link` for locally developed
 * plugins) and the install tag (`alpha` / `beta`) are explicit, instead of
 * being guessed from the display format of `sf plugins`.
 * Cached only a few minutes, so linking or installing a plugin is reflected
 * quickly (the plain `sf plugins` output is cached one day for display).
 */
export async function getInstalledPluginsInfo(): Promise<
  Record<string, InstalledPluginInfo>
> {
  try {
    // Cache only the trimmed plugin infos, NEVER the raw `sf plugins --json`
    // payload: it embeds the whole oclif manifest of every plugin (several MB),
    // which used to bloat globalState (4+ MB serialized on every cache write)
    // and flood the output channel, freezing the extension host at startup
    const cached = CacheManager.get<Record<string, InstalledPluginInfo>>(
      "app",
      "installedPluginsInfo",
    );
    if (cached) {
      return cached;
    }
    const res: any = await execCommand("sf plugins --json", {
      output: false,
      fail: false,
    });
    // execCommand returns the parsed JSON payload for `--json` commands; the
    // stdout string is only present on the error path
    const pluginsInfo =
      typeof res?.stdout === "string" && res.stdout
        ? parsePluginsJson(res.stdout)
        : parsePluginsData(res);
    // An empty result (CLI not installed, transient failure) is cached too,
    // with a short TTL: without it, every dependency card and menu builder
    // would re-spawn the multi-second `sf plugins --json` command in a loop
    const ttlMs =
      Object.keys(pluginsInfo).length > 0
        ? 1000 * 60 * 5 // 5 minutes
        : 1000 * 60; // 1 minute
    await CacheManager.set("app", "installedPluginsInfo", pluginsInfo, ttlMs);
    return pluginsInfo;
  } catch (e: any) {
    Logger.log("Unable to list installed plugins as JSON: " + e?.message);
    return {};
  }
}

/**
 * Kind of install of a plugin (localdev / preview / standard / missing),
 * resolved from `sf plugins --json` when available, and from the `sf plugins`
 * text output otherwise. `versionDetail` is everything displayed after the
 * plugin name, ex: "7.23.0 (link) C:\git\sfdx-hardis".
 */
export function resolvePluginInstallKind(
  pluginName: string,
  pluginsInfo: Record<string, InstalledPluginInfo>,
  versionDetail: string,
): PluginInstallKind {
  const info = pluginsInfo?.[pluginName];
  if (info) {
    return getPluginInstallKindFromInfo(info);
  }
  return getPluginInstallKindFromText(versionDetail);
}

// Returns the npm install tag to use for sfdx-hardis plugin
export function getSfdxHardisInstallTag(): string {
  if (isExtensionPreRelease()) {
    return "alpha";
  }
  if (RECOMMENDED_MINIMAL_SFDX_HARDIS_VERSION === "beta") {
    return "beta";
  }
  return "latest";
}

// Interface for execCommand and execSfdxJson options
export interface ExecCommandOptions {
  fail?: boolean;
  output?: boolean;
  debug?: boolean;
  spinner?: boolean;
  cwd?: string;
  cacheExpiration?: number;
  cacheSection?: CacheSection;
  // When true, the command is treated as low priority by the concurrency
  // limiter (runs after / yields slots to interactive panel-feature commands).
  // When omitted, it is auto-detected from the command (version / plugins
  // checks are low priority). Pass false to force normal priority.
  lowPriority?: boolean;
  // A completed result stays reusable for 20 seconds by callers issuing the same
  // command. Pass false for commands whose answer changes between two clicks
  // (ex: a Refresh button): the command runs again, in-flight runs are still shared.
  reuseRecentResult?: boolean;
  // A caller issuing a command already running waits for that run and gets its answer, even
  // with reuseRecentResult false. Pass false when the answer of a run started earlier is not
  // good enough: the environment (ex: credentials) is not part of what identifies a run, and
  // what the command reads may have changed since that run started. The command then runs on
  // its own: it joins no other run, and no other caller is given its answer.
  shareInFlightRun?: boolean;
  // Extra environment variables of the child process (ex: provider credentials).
  // Secrets go here, never on the command line
  env?: Record<string, string>;
}

let MULTITHREAD_ACTIVE: boolean | null = null;
let CACHE_IS_PRELOADED: boolean = false;
let CACHE_ORG_IS_PRELOADED: boolean = false;
let CACHE_TOOLING_IS_PRELOADED: boolean = false;
let COMMANDS_RESULTS: Record<string, any> = {};
let GIT_MENUS: any[] | null = null;

// ── Fix #4: concurrency limiter for execShell ─────────────────────────────
// On Windows, each `sf` spawn is CPU-heavy at boot time. Without a limit, a
// burst of 8-10 concurrent spawns (sf --version, sf plugins, plugin commands…)
// saturates the CPU and piles synchronous JSON.parse work on the main thread,
// stalling the extension host for seconds. Capping at 4 concurrent processes
// keeps the extension responsive while still overlapping I/O.
//
// No-deadlock guarantee: the only callers of execShell are execCommand (called
// by execSfdxJson / execCommandWithProgress) and getPythonCommand. Neither
// awaits another execShell call while holding a slot — the call chain is
// strictly linear (execSfdxJson → execCommand → execShell, one level deep).
// Two-tier priority: panel-feature commands (high priority) may use all
// MAX_CONCURRENT_SHELL slots; background/status commands (sf --version, sf
// plugins, plugin discovery…) are low priority and capped at
// MAX_CONCURRENT_LOW_PRIORITY so they never occupy every slot. This keeps
// headroom for interactive commands, which are also served first from the queue.
const MAX_CONCURRENT_SHELL = 4;
const MAX_CONCURRENT_LOW_PRIORITY = 2;
let runningShellCount = 0;
let runningLowPriorityCount = 0;
const highPriorityShellQueue: Array<() => void> = [];
const lowPriorityShellQueue: Array<() => void> = [];

function acquireShellSlot(lowPriority: boolean): Promise<void> {
  if (lowPriority) {
    if (
      runningShellCount < MAX_CONCURRENT_SHELL &&
      runningLowPriorityCount < MAX_CONCURRENT_LOW_PRIORITY
    ) {
      runningShellCount++;
      runningLowPriorityCount++;
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      lowPriorityShellQueue.push(resolve);
    });
  }
  if (runningShellCount < MAX_CONCURRENT_SHELL) {
    runningShellCount++;
    return Promise.resolve();
  }
  return new Promise<void>((resolve) => {
    highPriorityShellQueue.push(resolve);
  });
}

function releaseShellSlot(lowPriority: boolean): void {
  runningShellCount--;
  if (lowPriority) {
    runningLowPriorityCount--;
  }
  pumpShellQueues();
}

// After a slot frees, admit waiters — high priority first, then low priority
// (respecting its sub-cap). Admitted waiters are counted before resolving so
// the freed capacity is reserved for them.
function pumpShellQueues(): void {
  while (
    highPriorityShellQueue.length > 0 &&
    runningShellCount < MAX_CONCURRENT_SHELL
  ) {
    runningShellCount++;
    highPriorityShellQueue.shift()!();
  }
  while (
    lowPriorityShellQueue.length > 0 &&
    runningShellCount < MAX_CONCURRENT_SHELL &&
    runningLowPriorityCount < MAX_CONCURRENT_LOW_PRIORITY
  ) {
    runningShellCount++;
    runningLowPriorityCount++;
    lowPriorityShellQueue.shift()!();
  }
}

// Heuristic: status/dependency "infrastructure" commands are low priority vs
// panel-feature commands. Matches exact version checks, `sf plugins`, and
// per-plugin `:hardis-commands` discovery — the calls that flood on panel load.
function isLowPriorityCommand(command: string): boolean {
  const c = command.trim();
  return (
    /^(node|git|npm|yarn|sf|sfdx) --version$/.test(c) ||
    /^sf plugins( --json)?$/.test(c) ||
    /:hardis-commands\b/.test(c)
  );
}
// ─────────────────────────────────────────────────────────────────────────────

// ── Fix #2: memoize getGitParentBranch ───────────────────────────────────────
// git show-branch -a is heavy on large repos. Cache the result keyed by the
// current HEAD rev so a hard refresh (resetCache) forces recomputation.
let cachedParentBranch: string | null = null;
let cachedParentBranchRev: string | null = null;
// ─────────────────────────────────────────────────────────────────────────────

export function isMultithreadActive() {
  if (MULTITHREAD_ACTIVE !== null) {
    return MULTITHREAD_ACTIVE;
  }
  const config = vscode.workspace.getConfiguration("vsCodeSfdxHardis");
  if (
    config?.enableMultithread === true &&
    findWorkerScript(__dirname) !== null
  ) {
    MULTITHREAD_ACTIVE = true;
    return true;
  }
  MULTITHREAD_ACTIVE = false;
  return false;
}

// --- Single Worker for CLI commands, with requestId mapping ---
let sharedWorkerPromise: Promise<Worker | null> | null = null;
let sharedWorkerCallbacks: Map<
  string,
  { resolve: Function; reject: Function }
> = new Map();
let sharedWorkerRequestSeq = 0;

export async function execShell(
  cmd: string,
  execOptions: any,
  lowPriority = false,
) {
  // Acquire a concurrency slot before spawning. Released in the finally block
  // so it is freed on success, synchronous throw, worker reject, and
  // childProcess.exec error alike.
  const shellWaitT0 = Date.now();
  await acquireShellSlot(lowPriority);
  const shellWaited = Date.now() - shellWaitT0;
  const shellExecT0 = Date.now();
  try {
    const worker = isMultithreadActive() ? await getSharedWorker() : null;
    if (worker) {
      return await new Promise<any>((resolve, reject) => {
        const requestId = `req_${Date.now()}_${sharedWorkerRequestSeq++}`;
        sharedWorkerCallbacks.set(requestId, { resolve, reject });
        worker.postMessage({
          cliCommand: { cmd: cmd, execOptions: JSON.stringify(execOptions) },
          requestId,
          path: "./worker.ts",
        });
      });
    }
    // Use main process to perform CLI command
    return await new Promise<any>((resolve, reject) => {
      childProcess.exec(cmd, execOptions, (error, stdout, stderr) => {
        if (error) {
          return reject({ error: error, stdout: stdout, stderr: stderr });
        }
        return resolve({ stdout: stdout, stderr: stderr });
      });
    });
  } finally {
    releaseShellSlot(lowPriority);
    Logger.logPerf(
      `[shell-perf] ${lowPriority ? "LOW " : "HIGH"} wait=${shellWaited}ms exec=${Date.now() - shellExecT0}ms :: ${cmd.slice(0, 140)}`,
    );
  }
}

// A few read-only `sf ... --json` commands (org display, config get, org list,
// org list metadata, data query) are answered by @salesforce/core inside the
// extension host when possible (no CLI startup cost); anything else, or any
// failure, spawns the real command exactly as before.
async function execInProcessOrShell(
  cmd: string,
  execOptions: any,
  lowPriority: boolean,
): Promise<{ stdout: string; stderr: string }> {
  const inProcessResult = await tryRunSfCommandInProcess(cmd, execOptions?.cwd);
  if (inProcessResult !== null) {
    return { stdout: JSON.stringify(inProcessResult), stderr: "" };
  }
  return await execShell(cmd, execOptions, lowPriority);
}

// The worker running the CLI commands, started once. Null when it can not run:
// the commands are then started from the extension host.
function getSharedWorker(): Promise<Worker | null> {
  if (!sharedWorkerPromise) {
    sharedWorkerPromise = startSharedWorker();
  }
  return sharedWorkerPromise;
}

async function startSharedWorker(): Promise<Worker | null> {
  try {
    const worker = createWorker(findWorkerScript(__dirname) as string);
    worker.on("message", (result: any) => {
      const reqId = result && result.requestId;
      if (!reqId || !sharedWorkerCallbacks.has(reqId)) {
        return;
      }
      const cb = sharedWorkerCallbacks.get(reqId)!;
      sharedWorkerCallbacks.delete(reqId);
      if (result && result.error) {
        cb.reject(result);
      } else {
        cb.resolve({ stdout: result.stdout, stderr: result.stderr });
      }
    });
    worker.on("exit", () => {
      rejectPendingSharedWorkerCallbacks(
        new Error("Shared worker exited unexpectedly"),
      );
      sharedWorkerPromise = null;
    });
    worker.on("error", (error) => {
      rejectPendingSharedWorkerCallbacks(error);
      sharedWorkerPromise = null;
    });
    if (await waitForWorkerOnline(worker)) {
      return worker;
    }
    void worker.terminate();
  } catch (e: any) {
    Logger.log(
      `[vscode-sfdx-hardis] Could not create the worker: ${e?.message}`,
    );
  }
  MULTITHREAD_ACTIVE = false;
  Logger.log(
    "[vscode-sfdx-hardis] The worker did not start: commands are run without multithread",
  );
  return null;
}

function rejectPendingSharedWorkerCallbacks(reason: unknown) {
  const callbacks = Array.from(sharedWorkerCallbacks.values());
  sharedWorkerCallbacks.clear();
  for (const cb of callbacks) {
    cb.reject({
      error: reason,
      stdout: "",
      stderr: "Worker thread exited unexpectedly",
    });
  }
}

export function isCachePreloaded() {
  if (CACHE_IS_PRELOADED === true) {
    return true;
  }
  return false;
}

// Independent readiness of the "org" preload tier (sf org display + dev-hub
// config): the Status tree only needs these, so it unblocks without waiting
// for `sf plugins` and friends (and vice versa for the Dependencies tree).
export function isOrgCachePreloaded() {
  return CACHE_ORG_IS_PRELOADED === true || CACHE_IS_PRELOADED === true;
}

// Independent readiness of the "tooling" preload tier (node/git/sf versions +
// sf plugins), consumed by the Dependencies tree.
export function isToolingCachePreloaded() {
  return CACHE_TOOLING_IS_PRELOADED === true || CACHE_IS_PRELOADED === true;
}

export function preLoadCache() {
  console.time("sfdxHardisPreload");
  const oneDayInMs = 1000 * 60 * 60 * 24;

  // TOOLING tier: CLI tools versions + installed plugins (Dependencies tree)
  const toolingTierPromises = [];
  const cliCommands = [
    ["node --version", oneDayInMs * 30], // 30 days
    ["git --version", oneDayInMs * 30], // 30 days
    ["sf --version", oneDayInMs], // 1 day
    ["sf plugins", oneDayInMs], // 1 day
  ];
  for (const cmd of cliCommands) {
    toolingTierPromises.push(
      execCommand(String(cmd[0]), {
        cacheExpiration: Number(cmd[1]),
        cacheSection: "app",
      }),
    );
  }
  // ORG tier: default org + dev hub info (Status tree)
  const orgTierPromises = [];
  const sfdxJsonCommands = [
    ["sf org display", oneDayInMs], // 1 day
    ["sf config get target-dev-hub", oneDayInMs], // 1 day
  ];
  for (const cmd of sfdxJsonCommands) {
    orgTierPromises.push(
      execSfdxJson(String(cmd[0]), {
        cacheExpiration: Number(cmd[1]),
        cacheSection: "project",
      }),
    );
  }

  const markToolingCachePreloaded = () => {
    if (CACHE_TOOLING_IS_PRELOADED) {
      return;
    }
    CACHE_TOOLING_IS_PRELOADED = true;
    vscode.commands.executeCommand(
      "vscode-sfdx-hardis.refreshPluginsView",
      true,
    );
  };
  const markOrgCachePreloaded = () => {
    if (CACHE_ORG_IS_PRELOADED) {
      return;
    }
    CACHE_ORG_IS_PRELOADED = true;
    vscode.commands.executeCommand(
      "vscode-sfdx-hardis.refreshStatusView",
      true,
    );
  };
  const markCachePreloaded = () => {
    if (CACHE_IS_PRELOADED) {
      return;
    }
    console.timeEnd("sfdxHardisPreload");
    CACHE_IS_PRELOADED = true;
    markToolingCachePreloaded();
    markOrgCachePreloaded();
  };

  // Safety net: if any preload promise hangs (slow CLI…),
  // force-unblock the panels after 30 s so spinners never run forever.
  const preloadTimeoutId = setTimeout(() => {
    Logger.log(
      "[vscode-sfdx-hardis] Cache preload timed out after 30 s – forcing refresh",
    );
    markCachePreloaded();
  }, 30000);

  Promise.allSettled(toolingTierPromises).then(() => {
    markToolingCachePreloaded();
  });
  Promise.allSettled(orgTierPromises).then(() => {
    markOrgCachePreloaded();
  });
  Promise.allSettled([...toolingTierPromises, ...orgTierPromises]).then(() => {
    clearTimeout(preloadTimeoutId);
    markCachePreloaded();
  });

  // BACKGROUND tier: npm version lookups — fire-and-forget, do NOT block the gate
  const npmPackages = [
    "@salesforce/cli",
    "@salesforce/plugin-packaging",
    "sfdx-hardis",
    "sfdmu",
    "sfdx-git-delta",
    "sf-git-merge-driver",
    // "texei-sfdx-plugin",
  ];
  for (const npmPackage of npmPackages) {
    getNpmLatestVersion(npmPackage);
  }
  // Same tier for the version of the extension published on the Marketplace,
  // which is only compared against a production install
  if (isExtensionProductionMode()) {
    getLatestExtensionVersion();
  }
}

export async function getNpmLatestVersion(
  packageName: string,
): Promise<string | null> {
  return getCachedLatestVersion(
    `${NPM_LATEST_KEY_PREFIX}${packageName}`,
    `npmLatestFresh:${packageName}`,
    () => fetchNpmLatestVersion(packageName),
  );
}

async function fetchNpmLatestVersion(
  packageName: string,
): Promise<string | null> {
  const versionRes = await getJson<{ version: string }>(
    "https://registry.npmjs.org/" + packageName + "/latest",
    { timeoutMs: 4000 },
  );
  return versionRes?.version || null;
}

export async function resetCache() {
  // The last known latest versions are kept, their freshness markers are not:
  // the next read returns them and looks the new ones up in the background.
  // Without them, the refresh that follows an upgrade compared the installed
  // versions against nothing and showed wrong upgrade statuses.
  await CacheManager.deleteSectionExcept("app", isLatestVersionKey);
  await CacheManager.delete("project");
  COMMANDS_RESULTS = {};
  GIT_MENUS = null;
  cachedWorkspaceRoot = null;
  // Clear the getGitParentBranch memo so a hard refresh recomputes it
  cachedParentBranch = null;
  cachedParentBranchRev = null;
  resetSfdxHardisConfigCache();
  Logger.log("[vscode-sfdx-hardis] Reset cache");
}

function isLatestVersionKey(key: string): boolean {
  return (
    key.startsWith(NPM_LATEST_KEY_PREFIX) ||
    key === EXTENSION_LATEST_VERSION_KEY
  );
}

export async function execCommandWithProgress(
  command: string,
  options: ExecCommandOptions = {
    fail: false,
    output: false,
    debug: false,
    spinner: true,
  },
  progressMessage: string,
) {
  return await vscode.window.withProgress(
    {
      location: vscode.ProgressLocation.Notification,
      title: progressMessage || "Executing command...",
      cancellable: false,
    },
    async () => {
      return await execCommand(command, options);
    },
  );
}

/* jscpd:ignore-start */
export async function execSfdxJsonWithProgress(
  command: string,
  options: ExecCommandOptions = {
    fail: false,
    output: false,
    debug: false,
    spinner: true,
  },
  progressMessage: string,
) {
  return await vscode.window.withProgress(
    {
      location: vscode.ProgressLocation.Notification,
      title: progressMessage || "Executing command...",
      cancellable: false,
    },
    async () => {
      return await execSfdxJson(command, options);
    },
  );
}
/* jscpd:ignore-end */

// Execute command
export async function execCommand(
  command: string,
  options: ExecCommandOptions = {
    fail: false,
    output: false,
    debug: false,
    spinner: true,
  },
): Promise<any> {
  let commandResult: any;
  // Build a per-call env copy; set FORCE_COLOR=0 here so the child process
  // never emits ANSI codes without mutating the global process.env.
  // NO_NEW_COMMAND_TAB: everything running through execCommand is a background call a panel
  // or a tree makes to feed itself (commands the user starts go through CommandRunner), so
  // sfdx-hardis must not open a command execution tab for it. Without it, a panel that reads
  // a `sf hardis:... --json` catalog on every refresh opens a tab on every refresh.
  const execOptions: any = {
    maxBuffer: 10000 * 10000,
    cwd: options.cwd || vscode.workspace.rootPath,
    env: disableProviderCliAuth(
      applySfPerformanceEnv(
        detachFromDebugger({
          ...process.env,
          ...(options.env || {}),
          FORCE_COLOR: "0",
          NO_NEW_COMMAND_TAB: "true",
        }),
        command,
      ),
    ),
  };
  const config = vscode.workspace.getConfiguration("vsCodeSfdxHardis");
  const langSetting = config.get<string>("lang", "auto");
  if (langSetting && langSetting !== "auto") {
    execOptions.env.SFDX_HARDIS_LANG = langSetting;
  }
  if (config.get("disableTlsRejectUnauthorized") === true) {
    execOptions.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";
  }
  if (config.get("debugSfdxHardisCommands") === true) {
    execOptions.env = {
      ...execOptions.env,
      NODE_OPTIONS: "--inspect-brk",
    };
  }
  const cacheSection = options.cacheSection;
  const cacheExpiration = options.cacheExpiration;
  // Try to get from CacheManager if cacheSection is set
  if (cacheSection) {
    const cached = CacheManager.get(cacheSection, command);
    if (cached) {
      return cached;
    }
  }
  try {
    if (options.shareInFlightRun === false) {
      Logger.log("[vscode-sfdx-hardis][command] " + command);
      commandResult = await execInProcessOrShell(
        command,
        execOptions,
        options.lowPriority ?? isLowPriorityCommand(command),
      );
    } else if (
      COMMANDS_RESULTS[command] &&
      !(options.reuseRecentResult === false && COMMANDS_RESULTS[command].result)
    ) {
      // use in-flight or completed result
      Logger.log(
        `[vscode-sfdx-hardis][command] Waiting for promise already started for command ${command}`,
      );
      commandResult =
        COMMANDS_RESULTS[command].result ??
        (await COMMANDS_RESULTS[command].promise);
    } else {
      // no in-flight entry — store the unresolved promise first so concurrent
      // callers hit the dedup branch above instead of spawning a second process
      Logger.log("[vscode-sfdx-hardis][command] " + command);
      console.time(command);
      const lowPriority = options.lowPriority ?? isLowPriorityCommand(command);
      const commandResultPromise = execInProcessOrShell(
        command,
        execOptions,
        lowPriority,
      );
      COMMANDS_RESULTS[command] = { promise: commandResultPromise };
      try {
        commandResult = await commandResultPromise;
      } catch (spawnError) {
        // Remove the poisoned promise so the next caller retries cleanly
        delete COMMANDS_RESULTS[command];
        throw spawnError;
      }
      COMMANDS_RESULTS[command] = { result: commandResult };
      setTimeout(() => {
        if (COMMANDS_RESULTS[command] && COMMANDS_RESULTS[command].result) {
          delete COMMANDS_RESULTS[command];
        }
      }, 1000 * 20); // keep result in memory for 20 seconds
      console.timeEnd(command);
    }
  } catch (e: any) {
    if (options.shareInFlightRun !== false) {
      console.timeEnd(command);
    }
    // Display error in red if not json
    if (!command.includes("--json") || options.fail === true) {
      if (options.fail === true) {
        Logger.log(`ERROR: ${e.stdout}\n${e.stderr}`);
        throw e;
      }
    }
    // if --json, we should not have a crash, so return status 1 + output log
    let res: any = {
      stdout: e.stdout || "",
      stderr: e.stderr || "",
      error: e.error || e,
      status: 1,
      errorMessage: `[sfdx-hardis][ERROR] Error processing command\n$${e.stdout}\n${e.stderr}`,
    };
    try {
      const parsedResult = JSON.parse(e.stdout.toString());
      res = Object.assign(res, parsedResult);
    } catch {
      res.unableToParseJson = true;
    }
    await promptToDisableTlsIfNeeded(
      `${e?.stderr || ""}\n${e?.stdout || ""}\n${e?.message || ""}`,
    );
    return res;
  }
  // Display output if requested, for better user understanding of the logs
  // (Logger.log caps oversized outputs like the multi-MB `sf plugins --json`)
  if (options.output || options.debug) {
    Logger.log(commandResult.stdout.toString());
  }
  // Return status 0 if not --json
  if (!command.includes("--json")) {
    const resultObj = {
      status: 0,
      stdout: commandResult.stdout,
      stderr: commandResult.stderr,
    };
    if (
      cacheSection &&
      typeof cacheExpiration === "number" &&
      !CacheManager.get(cacheSection, command)
    ) {
      CacheManager.set(cacheSection, command, resultObj, cacheExpiration);
    }
    return resultObj;
  }
  // Parse command result if --json
  try {
    const parsedResult = JSON.parse(commandResult.stdout.toString());
    if (options.fail && parsedResult.status && parsedResult.status > 0) {
      throw new Error(
        c.red(`[sfdx-hardis][ERROR] Command failed: ${commandResult}`),
      );
    }
    if (commandResult.stderr && commandResult.stderr.length > 2) {
      Logger.log(
        "[sfdx-hardis][WARNING] stderr: " + c.yellow(commandResult.stderr),
      );
    }
    if (cacheSection && typeof cacheExpiration === "number") {
      CacheManager.set(cacheSection, command, parsedResult, cacheExpiration);
    }
    return parsedResult;
  } catch (e: any) {
    // Manage case when json is not parsable (e.g. warning lines printed before
    // the JSON payload). The raw stdout is returned so callers can attempt
    // their own recovery, and NOTHING is cached: caching this error object for
    // a long TTL would pin a multi-MB garbage payload and mask the next
    // successful run.
    const errorObj = {
      status: 1,
      stdout: (commandResult.stdout ?? "").toString(),
      stderr: (commandResult.stderr ?? "").toString(),
      unableToParseJson: true,
      errorMessage: c.red(
        `[sfdx-hardis][ERROR] Error parsing JSON in command result: ${e.message}\n${commandResult.stdout}\n${commandResult.stderr})`,
      ),
    };
    return errorObj;
  }
}

// Execute salesforce DX command with --json
export async function execSfdxJson(
  command: string,
  options: ExecCommandOptions = {
    fail: false,
    output: false,
    debug: false,
  },
): Promise<any> {
  if (!command.includes("--json")) {
    command += " --json";
  }
  return await execCommand(command, options);
}

let cachedWorkspaceRoot: string | null = null;
export function getWorkspaceRoot() {
  if (cachedWorkspaceRoot !== null) {
    return cachedWorkspaceRoot;
  }
  let currentWorkspaceFolderUri = ".";
  if ((vscode.workspace.workspaceFolders?.length || 0) > 0) {
    currentWorkspaceFolderUri = (vscode.workspace.workspaceFolders || [])[0].uri
      .path;
  }
  if (
    process.platform === "win32" &&
    currentWorkspaceFolderUri.startsWith("/")
  ) {
    currentWorkspaceFolderUri = currentWorkspaceFolderUri.substr(1);
  }
  cachedWorkspaceRoot = currentWorkspaceFolderUri;
  return cachedWorkspaceRoot;
}

let sfdxProjectJsonFound: boolean | null = null;
export function hasSfdxProjectJson(
  options: { recalc: boolean } = { recalc: false },
) {
  if (sfdxProjectJsonFound === null || options.recalc === true) {
    sfdxProjectJsonFound = fs.existsSync(
      path.join(getWorkspaceRoot(), "sfdx-project.json"),
    );
  }
  return sfdxProjectJsonFound;
}

export function getSfdxProjectJson() {
  if (hasSfdxProjectJson()) {
    return JSON.parse(
      fs
        .readFileSync(path.join(getWorkspaceRoot(), "sfdx-project.json"))
        .toString(),
    );
  }
  return {};
}

// Cache org info so it can be reused later with better perfs
export function setOrgCache(newOrgInfo: any) {
  const orgKey = `${newOrgInfo.username}||${newOrgInfo.instanceUrl}`;
  if (!CacheManager.get("orgs", orgKey)) {
    CacheManager.set("orgs", orgKey, newOrgInfo, 1000 * 60 * 60 * 24 * 30); // 30 days
  }
  const instanceUrlKey = `username-instanceUrl:${newOrgInfo.username}`;
  if (!CacheManager.get("orgs", instanceUrlKey)) {
    CacheManager.set(
      "orgs",
      instanceUrlKey,
      newOrgInfo.instanceUrl,
      1000 * 60 * 60 * 24 * 90,
    ); // 90 days
  }
}

// Get from org cache
export function findInOrgCache(orgCriteria: any) {
  const orgKeys = [
    `${orgCriteria.username}||${orgCriteria.instanceUrl}`,
    `${orgCriteria.username}||${orgCriteria.instanceUrl}/`,
  ];
  for (const orgKey of orgKeys) {
    const cached = CacheManager.get("orgs", orgKey);
    if (cached) {
      return cached;
    }
  }
  return null;
}

export function listLocalSfConfigFilePaths(): string[] {
  return [".sf/config.json", ".sfdx/sfdx-config.json"];
}

export async function listLocalSfConfigFiles(): Promise<string[]> {
  const configFiles = listLocalSfConfigFilePaths();
  const workspaceRoot = getWorkspaceRoot();
  const foundFiles: string[] = [];
  for (const configFile of configFiles) {
    const fullPath = path.join(workspaceRoot, configFile);
    if (fs.existsSync(fullPath)) {
      foundFiles.push(fullPath);
    }
  }
  return foundFiles;
}

export async function listLocalSfConfigFilesContent(): Promise<any[]> {
  const configFilePaths = await listLocalSfConfigFiles();
  const configFilesContent: any[] = [];
  for (const configFilePath of configFilePaths) {
    try {
      const fileContent = fs.readFileSync(configFilePath).toString();
      const parsedContent = JSON.parse(fileContent);
      configFilesContent.push(parsedContent);
    } catch {
      // ignore parse errors
    }
  }
  return configFilesContent;
}

export async function getDefaultTargetOrgUsername(): Promise<string | null> {
  const sfdxConfigs = await listLocalSfConfigFilesContent();
  for (const sfdxConfig of sfdxConfigs) {
    if (sfdxConfig["target-org"]) {
      return sfdxConfig["target-org"];
    } else if (sfdxConfig["defaultusername"]) {
      return sfdxConfig["defaultusername"];
    }
  }
  return null;
}

export async function getUsernameInstanceUrl(
  username: string,
  options: { lowPriority?: boolean } = {},
): Promise<string | null> {
  // Normalize: strip any surrounding quotes a caller may pass, so the cache key
  // and command string stay consistent with getOrgItems / setOrgCache (and never
  // produce a malformed `--target-org ""x""`).
  const cleanUsername = String(username).replace(/^["']+|["']+$/g, "");
  const cacheValue = CacheManager.get(
    "orgs",
    `username-instanceUrl:${cleanUsername}`,
  );
  if (cacheValue) {
    return cacheValue as string;
  }
  // request org. Identical command string to getOrgItems lets the in-flight
  // dedup + "orgs" cache collapse them into a single `sf org display` call.
  const orgInfoResult = await execSfdxJson(
    `sf org display --target-org "${cleanUsername}"`,
    {
      fail: false,
      output: false,
      cacheExpiration: 1000 * 60 * 60 * 24, // 1 day (milliseconds)
      cacheSection: "orgs",
      // Callers doing background work (e.g. org-color detection) pass true so
      // this never blocks an interactive panel command.
      lowPriority: options.lowPriority ?? false,
    },
  );
  if (orgInfoResult.result) {
    const orgInfo = orgInfoResult.result || orgInfoResult;
    if (orgInfo.instanceUrl) {
      setOrgCache(orgInfo);
      return orgInfo.instanceUrl;
    }
  }
  return null;
}

export function isGitMenusItemsLoaded(): boolean {
  if (GIT_MENUS) {
    return true;
  }
  return false;
}

export function getGitMenusItems(): any[] | null {
  return GIT_MENUS;
}

export function setGitMenusItems(menuItems: any): void {
  GIT_MENUS = menuItems;
}

export async function getGitParentBranch() {
  try {
    // The workspace root must be explicit: without it git runs in the process working
    // directory, which is not the opened project (e.g. in the Extension Development Host)
    const git = createSimpleGit(getWorkspaceRoot(), { trimmed: true });
    // Resolve current HEAD rev first so we can skip the expensive show-branch
    // call when the branch has not changed since the last invocation.
    const rev = await git.raw("rev-parse", "--abbrev-ref", "HEAD");
    if (rev === cachedParentBranchRev && cachedParentBranch !== null) {
      return cachedParentBranch;
    }
    const outputFromGit = (await git.raw("show-branch", "-a")).split("\n");
    const allLinesNormalized = outputFromGit.map((line) =>
      line.trim().replace(/\].*/, ""),
    );
    const indexOfCurrentBranch = allLinesNormalized.indexOf(`* [${rev}`);
    if (indexOfCurrentBranch > -1) {
      const parentBranch = allLinesNormalized[indexOfCurrentBranch + 1].replace(
        /^.*\[/,
        "",
      );
      cachedParentBranchRev = rev;
      cachedParentBranch = parentBranch;
      return parentBranch;
    }
  } catch {
    return null;
  }
  return null;
}

// Single implementation, shared with the modules that can not import vscode
export function stripAnsi(str: string) {
  return c.stripAnsiCodes(str);
}

let IS_WEB_VSCODE: boolean | null = null;
export function isWebVsCode() {
  if (IS_WEB_VSCODE === null) {
    IS_WEB_VSCODE = vscode.env.uiKind === vscode.UIKind.Web;
  }
  return IS_WEB_VSCODE;
}

let gitBashPath: string | null | undefined = undefined;
export function getGitBashPath() {
  if (gitBashPath !== undefined) {
    return gitBashPath;
  }
  // Common install paths for Git Bash on Windows
  const candidates = [
    "C:\\Program Files\\Git\\bin\\bash.exe",
    "C:\\Program Files (x86)\\Git\\bin\\bash.exe",
    "C:\\Program Files\\Git\\usr\\bin\\bash.exe",
    "C:\\Program Files (x86)\\Git\\usr\\bin\\bash.exe",
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      gitBashPath = candidate;
      return candidate;
    }
  }
  gitBashPath = null;
  return null;
}

let pythonCommand: string | null = null;
export async function getPythonCommand() {
  if (pythonCommand !== null) {
    return pythonCommand;
  }
  const candidates = ["python", "python3", "py", "py3"];
  for (const candidate of candidates) {
    try {
      const result = await execShell(
        `${candidate} --version`,
        {
          maxBuffer: 10000 * 10000,
        },
        true, // background probe — low priority
      );
      if (
        result &&
        result.stdout &&
        result.stdout.toString().includes("Python")
      ) {
        pythonCommand = candidate;
        return candidate;
      }
    } catch {
      console.log(`Python not found with command: ${candidate}`);
    }
  }
  return null;
}

const certificateErrorPatterns: RegExp[] = [
  /self[-\s]?signed certificate/i,
  /unable to get local issuer certificate/i,
  /unable to verify the first certificate/i,
  /certificate verify failed/i,
  /certificate has expired/i,
  /cert_has_expired/i,
  /depth_zero_self_signed_cert/i,
  /unable_to_get_issuer_cert_locally/i,
  /unable_to_verify_leaf_signature/i,
  /err_tls_cert_altname_invalid/i,
];

function stringifyCertificateMessage(message?: unknown): string {
  if (!message) {
    return "";
  }
  if (typeof message === "string") {
    return message;
  }
  if (Buffer.isBuffer(message)) {
    return message.toString();
  }
  if (message instanceof Error) {
    return `${message.name}: ${message.message}`;
  }
  return String(message);
}

export function containsCertificateIssue(message?: unknown): boolean {
  const content = stringifyCertificateMessage(message);
  if (!content) {
    return false;
  }
  return certificateErrorPatterns.some((pattern) => pattern.test(content));
}

let tlsPromptInProgress = false;

export async function promptToDisableTlsIfNeeded(
  message?: unknown,
): Promise<boolean> {
  if (!containsCertificateIssue(message)) {
    return false;
  }
  const config = vscode.workspace.getConfiguration("vsCodeSfdxHardis");
  if (config.get("disableTlsRejectUnauthorized") === true) {
    return false;
  }
  if (tlsPromptInProgress) {
    return false;
  }
  tlsPromptInProgress = true;
  try {
    const enableLabel = "Enable TLS override";
    const selection = await vscode.window.showWarningMessage(
      "Certificate issues were detected while running an SFDX Hardis command. Do you want to enable the setting 'vsCodeSfdxHardis.disableTlsRejectUnauthorized' to ignore TLS errors? (this is not very secured, but may be required in some corporate environments with self-signed certificates)",
      enableLabel,
      "Cancel",
    );
    if (selection === enableLabel) {
      await config.update(
        "disableTlsRejectUnauthorized",
        true,
        vscode.ConfigurationTarget.Global,
      );
      vscode.window.showInformationMessage(
        "TLS certificate validation is now disabled for SFDX Hardis commands. Re-run the command to continue. (you might need to restart VS Code for this change to take effect)",
      );
      return true;
    }
    return false;
  } finally {
    tlsPromptInProgress = false;
  }
}

export function openFolderInExplorer(folderPath: string) {
  const platform = process.platform;
  // Normalize to platform-specific separators: Windows Explorer only accepts
  // backslashes and silently falls back to the Documents folder otherwise.
  const normalizedPath = path.normalize(folderPath);
  if (platform === "win32") {
    childProcess.exec(`explorer "${normalizedPath}"`);
  } else if (platform === "darwin") {
    childProcess.exec(`open "${normalizedPath}"`);
  } else if (platform === "linux") {
    childProcess.exec(`xdg-open "${normalizedPath}"`);
  } else {
    vscode.window.showErrorMessage(`Unsupported platform ${platform}`);
  }
}

export async function getReportDirectory() {
  const configProject = await getConfig("project");
  const workspaceRoot = getWorkspaceRoot();
  const defaultReportDir = path.join(
    workspaceRoot || process.cwd(),
    "hardis-report",
  );
  const reportDir = configProject.reportDirectory || defaultReportDir;
  await fs.promises.mkdir(reportDir, { recursive: true });
  return reportDir;
}

export async function listSfdxProjectPackageDirectories() {
  let packageDirs: string[] = [];
  const workspaceRoot = getWorkspaceRoot();
  try {
    const sfdxProjectPath = path.join(workspaceRoot, "sfdx-project.json");
    try {
      const txt = await fs.promises.readFile(sfdxProjectPath, "utf8");
      const pj = JSON.parse(txt || "{}");
      if (
        pj &&
        Array.isArray(pj.packageDirectories) &&
        pj.packageDirectories.length > 0
      ) {
        packageDirs = pj.packageDirectories
          .map((d: any) => (d && d.path ? d.path.toString() : null))
          .filter(Boolean);
      }
    } catch {
      packageDirs = [];
    }
  } catch {
    packageDirs = [];
  }
  return packageDirs;
}
