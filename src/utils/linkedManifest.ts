/*
 * Manifest of a linked sfdx-hardis plugin (sf plugins link, the contributor setup).
 *
 * Without an oclif.manifest.json, the sf CLI imports every sfdx-hardis command at each launch, about
 * 8 seconds. This module starts resources/build-linked-manifest.mjs in the background to store one
 * in the extension storage, and resources/disable-auto-transpile.mjs serves it to the sf commands the
 * extension starts, as long as no file of the plugin changed since.
 */
import { spawn } from "child_process";
import * as path from "path";
import { Logger } from "../logger";
import { resolveSfDirectLaunch } from "./sfLauncher";
import {
  detachFromDebugger,
  getLinkedManifestDir,
  getLinkedSfdxHardisRoot,
  isSfPerformanceEnhancementDisabled,
} from "./sfPerformanceUtils";

let extensionPath: string | null = null;
let isBusy: () => boolean = () => false;
let refreshTimer: ReturnType<typeof setTimeout> | null = null;
let building = false;

export function initLinkedManifest(path: string): void {
  extensionPath = path;
}

// The command runner tells when commands are running: the build never competes with them
export function setLinkedManifestBusyCheck(check: () => boolean): void {
  isBusy = check;
}

/**
 * Builds the manifest again after a delay, if the plugin changed. The delay restarts at each call, and
 * as long as a command runs.
 */
export function scheduleLinkedManifestRefresh(delayMs: number): void {
  if (!extensionPath) {
    return;
  }
  if (refreshTimer) {
    clearTimeout(refreshTimer);
  }
  refreshTimer = setTimeout(() => {
    refreshTimer = null;
    if (building || isBusy()) {
      scheduleLinkedManifestRefresh(delayMs);
      return;
    }
    void refreshLinkedManifest();
  }, delayMs);
}

export function cancelLinkedManifestRefresh(): void {
  if (refreshTimer) {
    clearTimeout(refreshTimer);
    refreshTimer = null;
  }
}

async function refreshLinkedManifest(): Promise<void> {
  const manifestDir = getLinkedManifestDir();
  const root = isSfPerformanceEnhancementDisabled()
    ? null
    : getLinkedSfdxHardisRoot();
  if (!root || !manifestDir || !extensionPath) {
    return;
  }
  building = true;
  try {
    const launch = await resolveSfDirectLaunch();
    if (!launch) {
      return;
    }
    await new Promise<void>((resolve) => {
      const child = spawn(
        launch.nodePath,
        [
          "--no-deprecation",
          path.join(extensionPath!, "resources", "build-linked-manifest.mjs"),
          root,
          launch.runJsPath,
          manifestDir,
        ],
        {
          env: detachFromDebugger({ ...process.env }),
          stdio: ["ignore", "ignore", "pipe"],
          windowsHide: true,
        },
      );
      let stderr = "";
      child.stderr?.on("data", (data) => (stderr += data));
      child.on("error", (error) => {
        Logger.log(`Linked sfdx-hardis manifest not built: ${error.message}`);
        resolve();
      });
      child.on("close", (code) => {
        if (code) {
          Logger.log(
            `Linked sfdx-hardis manifest not built (exit code ${code}): ${stderr.slice(-500)}`,
          );
        }
        resolve();
      });
    });
  } finally {
    building = false;
  }
}
