import * as vscode from "vscode";
import { t } from "../i18n/i18n";
import { Logger } from "../logger";
import {
  findAllExecutables,
  findExecutable,
  resolveRealPath,
} from "./executableUtils";

/*
 * How the Salesforce CLI is installed (npm or native installer), the command
 * that upgrades it, and the check that tells the user when an upgrade did not
 * change its version.
 */

// Folders of the node version managers whose `sf` is a shim (a script or a link
// to the manager's own binary), so its real path never shows node_modules
const NODE_VERSION_MANAGER_SEGMENTS = [".volta", ".asdf", "mise"];

// Commands the extension runs to upgrade the Salesforce CLI, alone or chained
// after other steps with &&
const SF_CLI_UPGRADE_COMMAND =
  /(^|&&\s*)(sf\s+update\b|npm\s+install\s+@salesforce\/cli\b)/;

// Session state of the upgrade check
let lastKnownSfCliVersion: string | null = null;
// finished: the upgrade ended, so a read of the same version means it did nothing
let pendingSfCliUpgrade: {
  fromVersion: string;
  command: string;
  finished: boolean;
} | null = null;

/**
 * Returns true when the `sf` binary looks like a native installer (Windows MSI,
 * macOS pkg, Linux tarball). Returns false when it lives in an npm/node/nvm/fnm
 * tree or behind a node version manager shim, or when it cannot be located.
 *
 * Both the PATH entry and the file it links to are checked: npm installs `sf`
 * as a link into node_modules (`/opt/homebrew/bin/sf` ->
 * `../lib/node_modules/@salesforce/cli/bin/run.js`), and the macOS pkg links
 * `/usr/local/bin/sf` to `/usr/local/sf/bin/sf`. `realPath` is resolved from
 * the disk when not given.
 */
export function isNativeSfCliInstall(
  sfdxPath: string | null | undefined,
  realPath?: string | null,
): boolean {
  if (!sfdxPath || sfdxPath === "missing") {
    return false;
  }
  const resolved = realPath ?? resolveRealPath(sfdxPath);
  return ![sfdxPath, resolved].some((candidate) => isNpmSfPath(candidate));
}

/**
 * Builds the shell command that upgrades the Salesforce CLI to {@link recommended}.
 * - Native installer (Windows MSI / macOS pkg / Linux tarball): `sf update`
 * - npm/node/nvm/fnm/version manager install: `npm install @salesforce/cli@<recommended> -g`
 *
 * When a recommended version is known, it is pinned on BOTH paths: the version
 * check compares the installed version against it, so letting either path
 * resolve a different version keeps the CLI flagged as outdated forever (and
 * makes the auto-update loop, see runPluginsDetailPass).
 */
export function buildSfCliUpgradeCommand(
  sfdxPath: string | null | undefined,
  recommended?: string | null,
): string {
  return isNativeSfCliInstall(sfdxPath)
    ? buildNativeSfCliUpgradeCommand(recommended)
    : buildNpmSfCliUpgradeCommand(recommended);
}

/**
 * The upgrade command of the other kind of install than the one detected:
 * what to run when the detected one did not change the version.
 */
export function buildSfCliAlternativeUpgradeCommand(
  sfdxPath: string | null | undefined,
  recommended?: string | null,
): string {
  return isNativeSfCliInstall(sfdxPath)
    ? buildNpmSfCliUpgradeCommand(recommended)
    : buildNativeSfCliUpgradeCommand(recommended);
}

/**
 * Reads the version out of `sf --version`: `@salesforce/cli/2.162.7 ...`, or
 * `sfdx-cli/7.x ...` for the deprecated CLI (legacy = true).
 */
export function parseSfCliVersion(stdout: string | null | undefined): {
  version: string | null;
  legacy: boolean;
} {
  const text = stdout || "";
  const legacyMatch = /sfdx-cli\/(\S+)/.exec(text);
  if (legacyMatch) {
    return { version: legacyMatch[1], legacy: true };
  }
  const match = /@salesforce\/cli\/(\S+)/.exec(text);
  return { version: match ? match[1] : null, legacy: false };
}

/**
 * Resolves the `sf` binary path via `which`, swallowing the error and returning
 * the sentinel `"missing"` if it cannot be located.
 */
export async function resolveSfCliPath(): Promise<string> {
  try {
    return await findExecutable("sf");
  } catch {
    return "missing";
  }
}

/**
 * The text that warns about several Salesforce CLI installs in the PATH, or
 * null when there is at most one.
 */
export async function getSeveralSfCliInstallsMessage(): Promise<string | null> {
  const installs = await findAllExecutables("sf");
  return installs.length > 1
    ? t("sfCliSeveralInstalls", { paths: installs.join(", ") })
    : null;
}

/**
 * True when the command upgrades the Salesforce CLI, alone or chained after
 * other steps.
 */
export function isSfCliUpgradeCommand(command: string): boolean {
  return SF_CLI_UPGRADE_COMMAND.test(command.trim());
}

/**
 * Remembers a fresh read of `sf --version`, the reference an upgrade started
 * afterwards is compared with.
 */
export function recordSfCliVersion(version: string | null): void {
  if (version) {
    lastKnownSfCliVersion = version;
  }
}

/**
 * Called when the extension starts a Salesforce CLI upgrade. Does nothing when
 * the command is not one, or when no version was read yet (nothing to compare).
 */
export function rememberSfCliUpgrade(command: string): void {
  if (!isSfCliUpgradeCommand(command) || !lastKnownSfCliVersion) {
    return;
  }
  pendingSfCliUpgrade = {
    fromVersion: lastKnownSfCliVersion,
    command,
    finished: false,
  };
}

/**
 * Called when a Salesforce CLI upgrade started by the extension ends. A failed
 * one is forgotten: its error is already shown, and the command of the other
 * kind of install would not fix it. A successful one arms the check of the next
 * version read.
 */
export function finishSfCliUpgrade(succeeded: boolean): void {
  if (!pendingSfCliUpgrade) {
    return;
  }
  if (succeeded) {
    pendingSfCliUpgrade.finished = true;
  } else {
    pendingSfCliUpgrade = null;
  }
}

/**
 * Called with the version read after an upgrade. When the version did not
 * change, warns the user once, with the command of the other kind of install to
 * run instead. `sf update` on an npm install, for example, prints "not
 * updatable" and still exits successfully.
 */
export async function checkSfCliUpgradeResult(
  version: string | null,
  recommended?: string | null,
): Promise<void> {
  recordSfCliVersion(version);
  const pending = pendingSfCliUpgrade;
  if (!pending || !version) {
    return;
  }
  if (version !== pending.fromVersion) {
    pendingSfCliUpgrade = null;
    return;
  }
  // A read taken while the upgrade still runs shows the old version: keep
  // waiting for the read that follows its end
  if (!pending.finished) {
    return;
  }
  pendingSfCliUpgrade = null;
  const sfPath = await resolveSfCliPath();
  const command = buildSfCliAlternativeUpgradeCommand(sfPath, recommended);
  Logger.log(
    `[vscode-sfdx-hardis] the Salesforce CLI is still ${version} after "${pending.command}" (sf: ${sfPath} -> ${resolveRealPath(sfPath)})`,
  );
  let message = t("sfCliUpgradeHadNoEffect", {
    version,
    path: sfPath,
    command,
  });
  const severalInstalls = await getSeveralSfCliInstallsMessage();
  if (severalInstalls) {
    message += " " + severalInstalls;
  }
  const copyLabel = t("copyCommand");
  const selection = await vscode.window.showWarningMessage(message, copyLabel);
  if (selection === copyLabel) {
    await vscode.env.clipboard.writeText(command);
  }
}

/**
 * Resets the session state of the upgrade check. For tests.
 */
export function resetSfCliUpgradeCheck(): void {
  lastKnownSfCliVersion = null;
  pendingSfCliUpgrade = null;
}

function isNpmSfPath(sfPath: string): boolean {
  if (
    sfPath.includes("npm") ||
    sfPath.includes("node") ||
    sfPath.includes("nvm") ||
    sfPath.includes("fnm") ||
    sfPath.includes("/home/codebuilder/")
  ) {
    return true;
  }
  // Whole folder names only: a user folder named "promise" is not mise
  const segments = sfPath.split(/[\\/]/);
  return NODE_VERSION_MANAGER_SEGMENTS.some((segment) =>
    segments.includes(segment),
  );
}

function buildNativeSfCliUpgradeCommand(recommended?: string | null): string {
  return recommended ? `sf update --version ${recommended}` : "sf update";
}

function buildNpmSfCliUpgradeCommand(recommended?: string | null): string {
  return `npm install @salesforce/cli@${recommended || "latest"} -g`;
}
