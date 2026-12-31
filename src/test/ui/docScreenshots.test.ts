// cspell:ignore IHDR ZQSD AZERTY
import * as assert from "assert";
import {
  CdpWindow,
  CAPTURE_WIDTH,
  inFramedPage,
  inWebview,
  inWorkbench,
  webviewBoxInWindow,
} from "./cdpWindow";
import { cropPng } from "./pngCrop";
import { execFileSync, execSync, spawnSync } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import * as vscode from "vscode";
import {
  activateExtension,
  readMockLog,
  resetProviders,
  runCommandAndWaitForPanel,
  waitFor,
} from "./uiTestUtils";
import { CacheManager } from "../../utils/cache-manager";
import { devOrgsCacheKey } from "../../utils/pipeline/devOrgsUtils";
import { getWorkspaceRoot } from "../../utils";
import { SfdxHardisConfigHelper } from "../../utils/pipeline/sfdxHardisConfigHelper";
import { t } from "../../i18n/i18n";

/**
 * Documentation screenshot harness.
 *
 * Opens every LWC panel of the extension in a real Extension Development Host
 * (light theme, English, realistic fixture data served by the mocked sf CLI)
 * and saves a PNG of the VS Code window for each one, so the screenshots used
 * by the sfdx-hardis and vscode-sfdx-hardis documentation can be regenerated
 * in one command instead of being taken by hand.
 *
 * Run it with:
 *   yarn dev && yarn compile && yarn screenshots
 *
 * Environment:
 *   SFDX_HARDIS_DOC_SCREENSHOTS      "true" enables the suite (else it skips)
 *   SFDX_HARDIS_DOC_SCREENSHOTS_DIR  output folder for the PNGs
 *   SFDX_HARDIS_DOC_SCREENSHOTS_ONLY comma separated list of shot names to take
 *   SF_MOCK_DEPS_STATE               "ok" | "missing" (Setup panel state)
 *
 * Captures and clicks go through the Chrome DevTools Protocol
 * (src/test/ui/cdpWindow.ts): nothing touches the desktop, the real pointer or
 * the focus, and the window can be covered. It has only been run on Windows.
 */

const ENABLED = process.env.SFDX_HARDIS_DOC_SCREENSHOTS === "true";
const OUT_DIR =
  process.env.SFDX_HARDIS_DOC_SCREENSHOTS_DIR ||
  path.join(process.cwd(), "doc-screenshots");
const ONLY = (process.env.SFDX_HARDIS_DOC_SCREENSHOTS_ONLY || "")
  .split(",")
  .map((name) => name.trim())
  .filter((name) => name.length > 0);

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

// The gate the running test was let through by. Every capture records it in
// <OUT_DIR>/.shot-gates.json, so a caller that needs one image again (the
// training course) knows which name to pass instead of taking everything.
let currentGate = "";

function shouldTake(name: string): boolean {
  const take = ONLY.length === 0 || ONLY.includes(name);
  if (take) {
    currentGate = name;
  }
  return take;
}

function recordGate(name: string): void {
  if (!currentGate || currentGate.startsWith("rec-")) {
    return;
  }
  const file = path.join(OUT_DIR, ".shot-gates.json");
  let gates: Record<string, { gate: string; state?: string }> = {};
  try {
    gates = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    // First capture into this folder
  }
  const entry: { gate: string; state?: string } = { gate: currentGate };
  if (process.env.SF_MOCK_PIPELINE_STATE) {
    entry.state = process.env.SF_MOCK_PIPELINE_STATE;
  }
  gates[name] = entry;
  const sorted = Object.fromEntries(
    Object.keys(gates)
      .sort()
      .map((key) => [key, gates[key]]),
  );
  fs.writeFileSync(file, `${JSON.stringify(sorted, null, 2)}\n`);
}

/**
 * Saves the VS Code window as <OUT_DIR>/<name>.png.
 */
// The Extension Development Host prefixes its window title with
// "[Extension Development Host]", which has no place in a documentation
// screenshot: the title bar is cropped out of every capture.
const TITLE_BAR_HEIGHT = 38;
// Width of the activity bar + side bar in a capture: recordings crop it out
// (must match SIDE_BAR_WIDTH in scripts/build-doc-images.py)
const SIDE_BAR_WIDTH = 435;
// SFDX_HARDIS_SCREENSHOTS_NARROW=1000: after each capture, the horizontal scrollbar check also
// runs with the panel narrowed to that many CSS pixels, as on a laptop screen
const NARROW_WIDTH = Number(process.env.SFDX_HARDIS_SCREENSHOTS_NARROW || 0);

// The window of the run, driven through its debugging port (src/test/ui/cdpWindow.ts): no real
// mouse, no foreground window, the same pixels on every machine
let cdpWindow: CdpWindow | null = null;
function windowDriver(): CdpWindow | null {
  if (!cdpWindow) {
    const port = CdpWindow.portFromEnv();
    cdpWindow = port ? new CdpWindow(port) : null;
  }
  return cdpWindow;
}

async function capture(
  name: string,
  options: { crop?: { top?: number; bottom?: number } } = {},
): Promise<void> {
  const driver = windowDriver();
  if (!driver) {
    console.log(`      [shot] ${name}: skipped (no debugging port)`);
    return;
  }
  const file = path.join(OUT_DIR, `${name}.png`);
  try {
    const size = await driver.capture(file, {
      top: options.crop?.top ?? TITLE_BAR_HEIGHT,
      bottom: options.crop?.bottom,
    });
    console.log(`      [shot] ${file} ${size.width}x${size.height}`);
    recordGate(name);
    await recordHorizontalScrollbars(name);
  } catch (error: any) {
    console.log(`      [shot] ${name}: FAILED ${error?.message || error}`);
  }
}

// Captures showing a horizontal scrollbar, by capture name. A panel never opens with one: the
// last test of the suite fails when any capture of the run had one
const horizontalScrollbars = new Map<string, string[]>();

/**
 * Records the visible elements of the panel shown that scroll horizontally (a table wider than
 * its box, a page wider than the panel). The last capture of a name decides.
 */
async function recordHorizontalScrollbars(name: string): Promise<void> {
  await recordHorizontalScrollbarsAt(name, 0);
  if (NARROW_WIDTH > 0) {
    await recordHorizontalScrollbarsAt(
      `${name} @${NARROW_WIDTH}px`,
      NARROW_WIDTH,
    );
  }
}

async function recordHorizontalScrollbarsAt(
  name: string,
  width: number,
): Promise<void> {
  if (width > 0) {
    try {
      await inWebview(
        `panelDocument.body.style.maxWidth = "${width}px"; return true;`,
      );
    } catch {
      return;
    }
    // Tables measure their box again on resize
    await sleep(1500);
  }
  let offenders: string[] | null = null;
  try {
    offenders = await inWebview(`
      // A webview kept in a background tab still answers, with the size of its hidden frame
      const view = panelDocument.defaultView;
      if (panelDocument.visibilityState === "hidden" || !view || view.innerWidth < 400) {
        return null;
      }
      const found = [];
      const describe = (element) => {
        const owner = element.closest("[data-id], lightning-datatable, s-hardis-datatable") || element;
        const label = owner.tagName.toLowerCase() + (owner.className ? "." + String(owner.className).split(" ").filter(Boolean).slice(0, 2).join(".") : "");
        return label;
      };
      for (const element of deepAll(panelDocument, "*")) {
        const overflowX = getComputedStyle(element).overflowX;
        if (overflowX !== "auto" && overflowX !== "scroll") {
          continue;
        }
        const rect = element.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) {
          continue;
        }
        if (element.scrollWidth > element.clientWidth + 1) {
          found.push(describe(element) + " (" + element.scrollWidth + "px in " + element.clientWidth + "px)");
        }
      }
      const page = panelDocument.scrollingElement;
      if (page && page.scrollWidth > page.clientWidth + 1) {
        found.push("page (" + page.scrollWidth + "px in " + page.clientWidth + "px)");
      }
      return found;
    `);
  } catch {
    // No webview shown (a capture of the side bar or of an editor)
  }
  if (width > 0) {
    try {
      await inWebview(`panelDocument.body.style.maxWidth = ""; return true;`);
    } catch {
      // The panel was closed meanwhile
    }
    await sleep(800);
  }
  if (offenders && offenders.length > 0) {
    horizontalScrollbars.set(name, offenders);
    console.log(
      `      [shot] ${name}: HORIZONTAL SCROLLBAR ${offenders.join(", ")}`,
    );
  } else {
    horizontalScrollbars.delete(name);
  }
}

/**
 * Opens the window of a major branch from the diagram. The node is found by its
 * id: where mermaid puts it depends on the branches of the fixture.
 */
async function clickBranchNode(branch: string): Promise<void> {
  await pointAt(
    `deepAll(panelDocument, "g.node").filter((element) => (element.id || "").includes("flowchart-${branch}Branch-"))`,
  );
  const clicked = await inWebview(`
    const node = deepAll(panelDocument, "g.node").find((element) =>
      (element.id || "").includes("flowchart-${branch}Branch-"),
    );
    if (!node) {
      return null;
    }
    const shape = node.querySelector("rect, path, polygon") || node;
    shape.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    return true;
  `);
  assert.ok(clicked, `${branch} is in the diagram`);
}

/** The row of a Pull Request in the lists of the diagram, as an expression for panelBox */
function listedPullRequest(number: number): string {
  return `deepAll(panelDocument, '[data-list-action="pullRequest"]').filter((element) => element.textContent.includes("#${number}"))`;
}

/** Opens a Pull Request from the lists of the diagram */
async function clickListedPullRequest(number: number): Promise<void> {
  await pageAction(listedPullRequest(number));
}

/**
 * The part of a capture (x, y, width, height) that holds the elements of the
 * panel an expression returns, with `margin` pixels around them. The captions
 * of a recording use it for what mermaid places, which moves with the branches.
 */
async function panelBox(
  elements: string,
  margin = 6,
): Promise<[number, number, number, number]> {
  const box = await inWebview(`
    const rects = (${elements})
      .map((element) => element.getBoundingClientRect())
      .filter((rect) => rect.width > 0);
    if (rects.length === 0) {
      return null;
    }
    return {
      left: Math.min(...rects.map((rect) => rect.left)),
      top: Math.min(...rects.map((rect) => rect.top)),
      right: Math.max(...rects.map((rect) => rect.right)),
      bottom: Math.max(...rects.map((rect) => rect.bottom)),
    };
  `);
  const webview = await webviewBoxInWindow();
  assert.ok(box && webview, `${elements} is in the panel`);
  // Captures are in device pixels, the boxes in CSS pixels of the window
  const scale = CAPTURE_WIDTH / webview.windowWidth;
  return [
    Math.round((webview.x + box.left) * scale) - margin,
    Math.round((webview.y + box.top) * scale) - TITLE_BAR_HEIGHT - margin,
    Math.round((box.right - box.left) * scale) + margin * 2,
    Math.round((box.bottom - box.top) * scale) + margin * 2,
  ];
}

/**
 * Clicks the first of `elements` in a scripted recording: the pointer goes there, then the page
 * receives the click.
 */
async function pageAction(elements: string): Promise<void> {
  await pointAt(`(${elements}).slice(0, 1)`);
  await sleep(500);
  const clicked = await inWebview(`
    const [element] = ${elements};
    if (!element) {
      return null;
    }
    element.click();
    return true;
  `);
  assert.ok(clicked, `${elements} is in the panel`);
}

/**
 * Moves the pointer of a scripted recording to the middle of an element that
 * the scenario clicks by itself, without the mouse.
 */
async function pointAt(elements: string): Promise<void> {
  if (!timeline) {
    return;
  }
  const [x, y, width, height] = await panelBox(elements, 0);
  timelineEvent({
    type: "click",
    x: x + Math.round(width / 2) - SIDE_BAR_WIDTH,
    y: y + Math.round(height / 2),
  });
}

/**
 * Captures the window once the panel stopped changing.
 *
 * Panels finish rendering asynchronously (the pipeline builds its mermaid
 * diagram, tables paint their rows), and a fixed wait either captures a
 * spinner or wastes time. Capturing twice and comparing the bytes is what
 * tells that the panel is actually done.
 */
async function captureStable(
  name: string,
  options: { attempts?: number; intervalMs?: number } = {},
): Promise<void> {
  const attempts = options.attempts ?? 8;
  const intervalMs = options.intervalMs ?? 1200;
  const file = path.join(OUT_DIR, `${name}.png`);
  let previous: Buffer | null = null;
  for (let attempt = 0; attempt < attempts; attempt++) {
    await capture(name);
    if (!fs.existsSync(file)) {
      return;
    }
    const current = fs.readFileSync(file);
    if (previous && current.equals(previous)) {
      return;
    }
    previous = current;
    await sleep(intervalMs);
  }
  console.log(`      [shot] ${name}: still animating after ${attempts} tries`);
}

/**
 * Clicks inside the webview, in the coordinate system of the captured PNG.
 * Some panel states (selected workspace, active tab, expanded section) live in
 * the LWC and can only be reached with a real click.
 */
async function click(
  x: number,
  y: number,
  options: { scroll?: number } = {},
): Promise<void> {
  const driver = windowDriver();
  if (!driver) {
    return;
  }
  // A recording draws the pointer and the click at assembly time: its frames
  // have the side bar cropped out
  timelineEvent({
    type: options.scroll ? "scroll" : "click",
    x: x - SIDE_BAR_WIDTH,
    y,
  });
  try {
    await driver.click(x, y, {
      scroll: options.scroll,
      cropTop: TITLE_BAR_HEIGHT,
    });
  } catch (error: any) {
    console.log(
      `      [shot] click(${x},${y}) FAILED ${error?.message || error}`,
    );
  }
  await sleep(900);
}

// Catalog of the documentation screenshots of the Browser action type: the settings the
// fixture actions use, as `sf browserforce plugins list` describes them. densitySettings is
// written here, with the docUrl of Browserforce 7.1.0 so the Documentation button shows;
// userAccessPolicies and picklists are copied from a Browserforce catalog
// (test/fixtures/doc-screenshots-browserforce-settings.json)
const DOC_BROWSERFORCE_CATALOG = {
  formatVersion: 1,
  browserforceVersion: "7.2.0",
  deprecatedSettings: [],
  plugins: [
    {
      key: "densitySettings",
      title: "Density Settings",
      docUrl:
        "https://amtrack.github.io/sfdx-browserforce-plugin/settings/densitySettings/",
      groups: [],
      fields: [
        {
          path: "density",
          type: "string",
          title: "Density",
          description: "Choose the default display setting for your org",
          required: false,
          enum: ["Comfy", "Compact"],
          isPassword: false,
          isIrreversible: false,
        },
      ],
      examples: [{ density: "Compact" }, { density: "Comfy" }],
      warnings: {
        irreversibleFields: [],
        userInterface: null,
        prerequisites: [],
      },
    },
    ...JSON.parse(
      fs.readFileSync(
        path.join(
          __dirname,
          "..",
          "..",
          "..",
          "test",
          "fixtures",
          "doc-screenshots-browserforce-settings.json",
        ),
        "utf8",
      ),
    ),
  ],
};

/**
 * Serves a Browserforce catalog to the editor of a Browser action without the plugin: an
 * installed Browserforce 7.2.0 in a temporary sf data folder, and the cache file of its catalog
 * (read by src/utils/browserforceCatalogUtils.ts). Returns what puts everything back.
 */
function installFakeBrowserforce(catalog: any): () => void {
  const version = "7.2.0";
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bf-shots-"));
  const dataDir = path.join(root, "sf-data");
  const pluginDir = path.join(
    dataDir,
    "node_modules",
    "sfdx-browserforce-plugin",
  );
  const cacheDir = path.join(root, "cache");
  fs.mkdirSync(pluginDir, { recursive: true });
  fs.mkdirSync(cacheDir, { recursive: true });
  fs.writeFileSync(
    path.join(dataDir, "package.json"),
    JSON.stringify({
      oclif: { plugins: [{ name: "sfdx-browserforce-plugin", type: "user" }] },
    }),
  );
  fs.writeFileSync(
    path.join(pluginDir, "package.json"),
    JSON.stringify({ name: "sfdx-browserforce-plugin", version }),
  );
  fs.writeFileSync(
    path.join(cacheDir, `catalog-${version}.json`),
    JSON.stringify({ ...catalog, browserforceVersion: version }),
  );
  const previous = {
    SF_DATA_DIR: process.env.SF_DATA_DIR,
    SFDX_HARDIS_BROWSERFORCE_CACHE_DIR:
      process.env.SFDX_HARDIS_BROWSERFORCE_CACHE_DIR,
  };
  process.env.SF_DATA_DIR = dataDir;
  process.env.SFDX_HARDIS_BROWSERFORCE_CACHE_DIR = cacheDir;
  return () => {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) {
        delete process.env[name];
      } else {
        process.env[name] = value;
      }
    }
    fs.rmSync(root, { recursive: true, force: true });
  };
}

/**
 * Opens a panel through its VS Code command, waits for the webview to be ready
 * and for its data to arrive, then captures the window.
 */
async function shootPanel(
  panelManager: any,
  options: {
    name: string;
    command: string;
    lwcId: string;
    /** Extra settle time (ms) for panels that load their data asynchronously */
    settleMs?: number;
    /** Predicate on the panel initialization data, polled before capturing */
    ready?: (initData: any) => boolean;
    /** Clicks to perform inside the webview before capturing */
    clicks?: Array<{ x: number; y: number; scroll?: number }>;
    /** Open and capture even when the name is not in the ONLY filter (used by
     * the recording tests, whose pre-shot must not depend on the filter) */
    force?: boolean;
    /** Argument passed to the VS Code command (ex: a pipeline deep link).
     * An array is spread, for the commands taking several arguments. */
    commandArgs?: any;
  },
): Promise<any> {
  if (!options.force && !shouldTake(options.name)) {
    return null;
  }
  // One tab per screenshot: a crowded tab bar hides the panel title and pushes
  // the earlier tabs out of view
  await vscode.commands.executeCommand("workbench.action.closeAllEditors");
  await sleep(400);
  if (Array.isArray(options.commandArgs)) {
    await vscode.commands.executeCommand(
      options.command,
      ...options.commandArgs,
    );
  } else if (options.commandArgs !== undefined) {
    await vscode.commands.executeCommand(options.command, options.commandArgs);
  } else {
    await vscode.commands.executeCommand(options.command);
  }
  const panel = await waitFor(
    () => panelManager.getPanel(options.lwcId),
    20000,
    `${options.lwcId} panel to open`,
  );
  if (options.ready) {
    try {
      await waitFor(
        () => options.ready!(panel.getInitializationData() || {}),
        25000,
        `${options.lwcId} panel data`,
      );
    } catch (error) {
      console.log(`      [shot] ${options.name}: ${(error as Error).message}`);
    }
  }
  panel.reveal();
  await sleep(options.settleMs ?? 2500);
  await cleanChrome();
  for (const step of options.clicks || []) {
    await click(step.x, step.y, { scroll: step.scroll });
  }
  if (options.clicks?.length) {
    await cleanChrome();
  }
  await captureStable(options.name);
  return panel;
}

/**
 * Switches the git branch of the test workspace. The "My Pull Request" card
 * and its modal show the pull request of the current branch: the workspace is
 * on `integration` (whose pull request is the promotion to uat), and the
 * deployment actions of the documentation are declared on a feature pull
 * request, so the modal shots check out its branch first.
 */
function checkoutWorkspaceBranch(branchName: string): void {
  const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  if (!workspaceRoot) {
    throw new Error("No workspace folder to check out a branch in");
  }
  // A fresh pipeline has no feature branch at all: the learner of Level 1 has
  // just made their first one, with no Pull Request yet, so it is made here
  const fresh = (process.env.SF_MOCK_PIPELINE_STATE || "").startsWith("fresh");
  const branchExists =
    spawnSync("git", ["rev-parse", "--verify", "-q", branchName], {
      cwd: workspaceRoot,
      stdio: "pipe",
    }).status === 0;
  execFileSync(
    "git",
    ["checkout", "-q", ...(fresh && !branchExists ? ["-b"] : []), branchName],
    {
      cwd: workspaceRoot,
      stdio: "pipe",
    },
  );
}

/**
 * Where the major branch node sits in the diagram, for the click that opens its
 * window. Mermaid lays the node out from the branches the fixture carries, so
 * each universe names its own point.
 */
function universeSetting(key: string): string | null {
  const dir = process.env.SF_MOCK_UNIVERSE_DIR;
  if (!dir) {
    return null;
  }
  try {
    const universe = JSON.parse(
      fs.readFileSync(path.join(dir, "universe.json"), "utf8"),
    );
    const value = universe?.[key];
    return typeof value === "string" ? value : null;
  } catch {
    return null;
  }
}

/** "x,y" from a universe setting, with a fallback when it says nothing usable */
function parsePoint(
  raw: string | null,
  fallbackX: number,
  fallbackY: number,
): { x: number; y: number } {
  // Number("") is 0, not NaN, so a missing setting would silently click the
  // left edge of the window instead of falling back to the point below
  const [x, y] = (raw || "").split(",").map((part) => {
    const text = part.trim();
    return text === "" ? Number.NaN : Number(text);
  });
  return {
    x: Number.isFinite(x) ? x : fallbackX,
    y: Number.isFinite(y) ? y : fallbackY,
  };
}

/** Major branch whose window the branch modal captures open */
const MODAL_BRANCH =
  process.env.SFDX_HARDIS_DOC_SCREENSHOTS_BRANCH_NODE || "integration";

/**
 * Feature branch the contribution cards and the deployment action editors are
 * captured from. It belongs to the fixture universe, so an alternate universe
 * (SF_MOCK_UNIVERSE) names its own through SFDX_HARDIS_DOC_SCREENSHOTS_BRANCH.
 */
const FEATURE_BRANCH =
  process.env.SFDX_HARDIS_DOC_SCREENSHOTS_BRANCH ||
  universeSetting("featureBranch") ||
  "feature/CRM-1042-account-hierarchy";
/**
 * Promotion branches variant of the run (SFDX_HARDIS_DOC_SCREENSHOTS_PROMOTION):
 * enablePromotionBranches is on in the workspace config and the git provider
 * fixture holds the uat window and the open promotion to preprod. The feature is
 * off by default, so its shots are taken apart rather than
 * changing every pipeline screenshot of the documentation.
 */
const PROMOTION_VARIANT =
  process.env.SFDX_HARDIS_DOC_SCREENSHOTS_PROMOTION === "true";
/** Promotion branch of the fixture, source of the open promotion it carries */
const PROMOTION_BRANCH =
  universeSetting("promotionBranch") || "promotion/uat/preprod/2026-08-20-0930";
/**
 * Checkboxes of the approved User Stories of the uat window (#115 and #113 in
 * the base fixture): the same ones the promotion of the fixture carries, so the
 * branch window and the promotion Pull Request screenshots tell one story. A
 * universe with a different number of rows names its own through
 * `promotionRows`, as "x,y;x,y".
 */
const PROMOTION_TICKED_ROWS = (
  universeSetting("promotionRows") || "531,433;531,593"
)
  .split(";")
  .map((pair) => parsePoint(pair, 531, 433));
const PROMOTION_MODAL_CLOSE = { x: 1843, y: 78 };
/**
 * Major branch deployment check variant of the run
 * (SFDX_HARDIS_DOC_SCREENSHOTS_MAJOR_BRANCH_CHECK): enableMajorBranchDeploymentCheck
 * is on and every major branch of the fixture has a check. Off by default, so
 * its shots are taken apart from the ordinary pipeline screenshots.
 */
const MAJOR_BRANCH_CHECK_VARIANT =
  process.env.SFDX_HARDIS_DOC_SCREENSHOTS_MAJOR_BRANCH_CHECK === "true";
/**
 * Development orgs variant of the run (SFDX_HARDIS_DOC_SCREENSHOTS_DEV_ORGS): the
 * mocked CLI answers a list of development orgs. The base fixture has none, so
 * the ordinary pipeline screenshots keep their diagram.
 */
const DEV_ORGS_VARIANT =
  process.env.SFDX_HARDIS_DOC_SCREENSHOTS_DEV_ORGS === "true";
/**
 * Action recovery variant of the run (SFDX_HARDIS_DOC_SCREENSHOTS_ACTION_RECOVERY):
 * a Pull Request merged into integration whose first post-deployment action
 * failed and stopped the two others, and the open fix Pull Request moving one of
 * them. Training Lab 3.3 part 3. The row menu of the failed action and the label
 * of the moved action are clicked at points the universe names, as "x,y".
 */
const ACTION_RECOVERY_VARIANT =
  process.env.SFDX_HARDIS_DOC_SCREENSHOTS_ACTION_RECOVERY === "true";
const ACTION_RECOVERY_MENU = parsePoint(
  process.env.SFDX_HARDIS_DOC_SCREENSHOTS_ACTION_MENU || "",
  0,
  0,
);
const ACTION_RECOVERY_MOVED_LABEL = parsePoint(
  process.env.SFDX_HARDIS_DOC_SCREENSHOTS_MOVED_ACTION || "",
  0,
  0,
);
const PIPELINE_ACTIONS_DEEP_LINK = { focus: "deploymentActions" };
// Showcase recording of the DevOps Pipeline: the button closing the details of
// a deployment action, and the row of Pull Request #130 in the integration window
const SHOWCASE_ACTION_CLOSE = { x: 1606, y: 806 };
const SHOWCASE_MERGED_ROW = { x: 712, y: 352 };
// A Pull Request opened from a branch window has a line more in its header
// (where it was opened from): everything under it sits lower
const SHOWCASE_FROM_WINDOW_OFFSET = 27;
/**
 * The commits the selection prompt of hardis:project:promotion:create is
 * answered with: the ones of the stories the scenario says the panel ticked,
 * read from the universe overlay when it carries the scenario, else the two of
 * the base universe (PR 113 and PR 115 of the promotion documentation).
 */
function promotionSelectedCommits(): string[] {
  const dir = process.env.SF_MOCK_UNIVERSE_DIR;
  if (dir) {
    try {
      const overlay = JSON.parse(
        fs.readFileSync(path.join(dir, "sf-mock-overlay.json"), "utf8"),
      );
      const scenario = overlay?.scenario?.promotionCreate;
      if (scenario?.candidates && scenario?.selected) {
        return scenario.candidates
          .filter((c: any) => scenario.selected.includes(c.number))
          .map((c: any) => c.commit);
      }
    } catch {
      // No overlay, or an unreadable one: the base universe's answer below
    }
  }
  return ["7c41ab9", "2f90d34"];
}
/**
 * A layout as hardis:project:promotion:create commits it when a cherry-pick
 * conflicts and the answer is to keep the markers: the target side is empty,
 * the story side brings its own item with the one it was written under. The
 * base universe's stand-in for the conflict editor shot; a universe ships its
 * own files under promotion-conflict/.
 *
 * Cut where git cuts it, not on an element boundary: the <layoutItems> and
 * <behavior> lines that open the first incoming row also open the row that
 * follows on the target, so git keeps them above the markers, and the incoming
 * side runs from the first field to the opening lines of the row after the
 * last one. Proven on a real promotion on 2026-09-24.
 */
const DEFAULT_CONFLICT_SAMPLE = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  '<Layout xmlns="http://soap.sforce.com/2006/04/metadata">',
  "    <layoutSections>",
  "        <customLabel>false</customLabel>",
  "        <detailHeading>false</detailHeading>",
  "        <editHeading>true</editHeading>",
  "        <label>Information</label>",
  "        <layoutColumns>",
  "            <layoutItems>",
  "                <behavior>Required</behavior>",
  "                <field>Name</field>",
  "            </layoutItems>",
  "            <layoutItems>",
  "                <behavior>Edit</behavior>",
  "                <field>StartDate</field>",
  "            </layoutItems>",
  "            <layoutItems>",
  "                <behavior>Edit</behavior>",
  "<<<<<<< HEAD",
  "=======",
  "                <field>Pricing_Rule__c</field>",
  "            </layoutItems>",
  "            <layoutItems>",
  "                <behavior>Edit</behavior>",
  "                <field>Appointment_Slot__c</field>",
  "            </layoutItems>",
  "            <layoutItems>",
  "                <behavior>Edit</behavior>",
  ">>>>>>> 2f90d34 (CRM-1012 Service appointment scheduler (#115))",
  "                <field>ContractTerm</field>",
  "            </layoutItems>",
  "        </layoutColumns>",
  "        <layoutColumns/>",
  "        <style>TwoColumnsTopToBottom</style>",
  "    </layoutSections>",
  "</Layout>",
  "",
].join("\n");

/**
 * What happens during the recording in progress, for the assembler
 * (scripts/build-doc-images.py): the clicks, so it can draw a pointer, the
 * captions, the ranges to cut out and the stills to insert in their place.
 * Times are milliseconds since the first frame.
 */
interface RecordingTimeline {
  outDir: string;
  startedAt: number;
  paused: boolean;
  events: Array<Record<string, unknown>>;
}
let timeline: RecordingTimeline | null = null;
/** Longest time between two frames of a scripted recording */
const SCRIPTED_MAX_GAP_MS = 330;

function timelineEvent(event: Record<string, unknown>): void {
  if (timeline && !timeline.paused) {
    event.t = Date.now() - timeline.startedAt;
    timeline.events.push(event);
  }
}

/**
 * Text shown in a bubble over the frames of a recording, until the next
 * caption. `box` is the part of the capture it is about (x, y, width, height):
 * a frame is drawn around it, and the bubble goes on the given side of it.
 */
function caption(
  text: string,
  box?: [number, number, number, number],
  side: "above" | "below" | "left" | "right" = "below",
  /** Where the bubble sits along that side: at its start, its middle or its end */
  align: "start" | "center" | "end" = "center",
): void {
  timelineEvent({
    type: "caption",
    text,
    ...(box
      ? { box: [box[0] - SIDE_BAR_WIDTH, box[1], box[2], box[3]], side, align }
      : {}),
  });
}

/**
 * Runs a part of a scenario that the recording must not show: a fixture that
 * changes, a panel that loads again. Its frames are not taken, and the
 * assembler joins what comes before with what comes after. `stillsDir` names
 * a folder of stills (with their timeline.json) shown in its place.
 */
async function cut(
  hidden: () => Promise<void>,
  stillsDir?: string,
): Promise<void> {
  if (!timeline) {
    await hidden();
    return;
  }
  const event: Record<string, unknown> = { type: "cut" };
  if (stillsDir) {
    // Copied next to the frames: a recording folder is all the assembler reads
    const folder = path.basename(stillsDir);
    fs.cpSync(stillsDir, path.join(timeline.outDir, folder), {
      recursive: true,
    });
    event.stills = folder;
  }
  timelineEvent(event);
  const current = timeline;
  current.paused = true;
  try {
    await hidden();
  } finally {
    current.paused = false;
    event.until = Date.now() - current.startedAt;
  }
}

/**
 * Records the window while `scenario` drives the UI, into
 * <OUT_DIR>/recordings/<name>/frame-NNNN.png. The animated GIFs of the
 * documentation are recorded by hand (see docs/animated-gifs.md); these frames
 * are only raw material for them.
 *
 * `seconds` is the length of the recording, or its longest length with
 * `untilScenarioEnds`: the recording then stops with the scenario.
 */
async function record(
  name: string,
  seconds: number,
  scenario: () => Promise<void>,
  fps = 5,
  options: {
    /** Keep the timeline of the scenario, for a GIF with captions and a pointer */
    scripted?: boolean;
    untilScenarioEnds?: boolean;
    cards?: unknown;
  } = {},
): Promise<void> {
  const driver = windowDriver();
  if (!driver) {
    await scenario();
    return;
  }
  const outDir = path.join(OUT_DIR, "recordings", name);
  // Purge frames of a previous run: a shorter new recording must not leave
  // stale trailing frames that would end up in the assembled GIF
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });
  // The assembler (scripts/build-doc-images.py) needs the frame rate to time
  // the GIF frames: recordings may use a higher rate than the default
  const recorded: RecordingTimeline = {
    outDir,
    startedAt: Date.now(),
    paused: false,
    events: [],
  };
  const writeMeta = (frames: Array<{ file: string; t: number }>) =>
    fs.writeFileSync(
      path.join(outDir, "recording.json"),
      JSON.stringify(
        {
          fps,
          crop: { left: SIDE_BAR_WIDTH, top: TITLE_BAR_HEIGHT },
          ...(options.cards ? { cards: options.cards } : {}),
          ...(recorded.events.length ? { events: recorded.events } : {}),
          frames,
        },
        null,
        2,
      ),
    );
  writeMeta([]);
  let scenarioEnded = false;
  const frameTimes: Array<{ file: string; t: number }> = [];
  // The other recordings are assembled from their frames alone
  timeline = options.scripted ? recorded : null;
  // The frames are taken from here while the scenario drives the UI: a frame is asked every
  // 1/fps second, one at a time. A capture slower than the interval skips the ones it made
  // late: each frame carries the time it was taken at, and the GIF is timed from it. The
  // documentation GIFs show the panel only: the activity bar and the side bar are cropped out
  // when the GIF is assembled, cropping here takes longer than a frame lasts.
  const frameCount = Math.round(seconds * fps);
  const intervalMs = 1000 / fps;
  let recorderOutput = "";
  const recording = (async () => {
    const startedAt = recorded.startedAt;
    for (let frame = 1; frame <= frameCount; frame++) {
      const due = startedAt + (frame - 1) * intervalMs;
      const wait = due - Date.now();
      if (wait > 0) {
        await sleep(wait);
      } else if (-wait > intervalMs) {
        continue;
      }
      if (options.untilScenarioEnds && scenarioEnded) {
        break;
      }
      // Nothing is taken of what a cut hides
      if (recorded.paused) {
        continue;
      }
      const file = `frame-${String(frame).padStart(4, "0")}.png`;
      try {
        const takenAt = Date.now() - startedAt;
        await driver.captureRaw(path.join(outDir, file));
        frameTimes.push({ file, t: takenAt });
      } catch (error: any) {
        recorderOutput = `(frame ${frame}: ${error?.message || error})`;
      }
    }
  })();
  const finished = recording;
  // Toasts (extension activation warnings, upgrade prompts) can pop up in the
  // middle of a scenario: keep dismissing them while recording
  const toastCleaner = setInterval(() => {
    void vscode.commands.executeCommand("notifications.clearAll");
  }, 1200);
  await sleep(1200); // let the recorder take its first frames before the first action
  try {
    await scenario();
    scenarioEnded = true;
    await finished;
  } finally {
    scenarioEnded = true;
    timeline = null;
    clearInterval(toastCleaner);
  }
  writeMeta(frameTimes);
  const frames = fs.readdirSync(outDir).filter((f) => f.endsWith(".png"));
  console.log(
    `      [rec] ${name}: ${frames.length} frames ${recorderOutput.trim()}`,
  );
  // A busy machine takes its frames late. Too late, the running links of the
  // pipeline (18px/s over a 14px dash period, see "recording: devops pipeline")
  // would be seen going backward: such a recording is to take again.
  const gaps = frameTimes
    .map((frame, index) => frame.t - (frameTimes[index - 1]?.t ?? frame.t))
    .filter((gap) => gap > 0 && gap < 2000)
    .sort((x, y) => x - y);
  const medianGap = gaps[Math.floor(gaps.length / 2)] || 0;
  if (options.scripted && medianGap > SCRIPTED_MAX_GAP_MS) {
    console.log(
      `      [rec] ${name}: TOO SLOW, a frame every ${medianGap} ms instead of ${SCRIPTED_MAX_GAP_MS} at most: take it again on a quieter machine`,
    );
  }
}

/**
 * Writes the versions served by the mocked CLI into the npm "latest version"
 * cache, and marks them fresh so no background refresh overwrites them.
 */
async function seedNpmVersionCache(): Promise<void> {
  const versionsFile = process.env.SF_MOCK_VERSIONS_FILE || "";
  if (!versionsFile || !fs.existsSync(versionsFile)) {
    return;
  }
  const versions = JSON.parse(fs.readFileSync(versionsFile, "utf8"));
  const ONE_DAY_MS = 1000 * 60 * 60 * 24;
  try {
    for (const [packageName, version] of Object.entries(versions)) {
      if (packageName === "node") {
        continue;
      }
      await CacheManager.set(
        "app",
        `npmLatest:${packageName}`,
        version,
        ONE_DAY_MS * 7,
      );
      await CacheManager.set(
        "app",
        `npmLatestFresh:${packageName}`,
        true,
        ONE_DAY_MS,
      );
    }
  } catch (error) {
    // Only possible when out/extension.js is the webpack bundle, which owns
    // its own copy of CacheManager. Outbound HTTP is blocked anyway, so the
    // panels simply show no "latest version" instead of a wrong one.
    console.log(
      `      [shot] npm version cache not seeded: ${(error as Error).message}`,
    );
  }
}

/**
 * Removes everything that must not appear in a documentation screenshot:
 * toast notifications (upgrade prompts, warnings) and the auxiliary side bar.
 */
/** Scrolls the panel to its bottom (the result of a run), then captures the window */
async function captureBottomOfPage(name: string): Promise<void> {
  await sleep(3000);
  await cleanChrome();
  for (let step = 0; step < 6; step++) {
    await click(1100, 500, { scroll: -30 });
  }
  await sleep(1500);
  await captureStable(name);
}

async function cleanChrome(): Promise<void> {
  await vscode.commands.executeCommand("notifications.clearAll");
  await vscode.commands.executeCommand("workbench.action.closeAuxiliaryBar");
  await sleep(600);
}

/**
 * Moves the pointer out of the side bar. A tree row left under the cursor shows
 * its tooltip, which covers the two rows below it, so every side bar capture
 * moves the pointer away first. Setting Cursor.Position is not enough: Electron
 * only drops the hover when it receives a real move, so this clicks the empty
 * editor background, which has nothing to activate.
 */
async function parkPointer(x = 1200, y = 500): Promise<void> {
  await click(x, y);
  await sleep(500);
}

/**
 * Returns a predicate telling whether the mocked CLI asked a given prompt
 * since the moment this tracker was created (see promptAsked entries logged
 * by test/fixtures/sf-shim/sf-mock.js).
 */
/**
 * The DevOps Pipeline renders twice: first without pull requests (short
 * diagram), then with them once the git provider answered (taller diagram,
 * cards pushed down). Clicking before the second render hits the wrong card,
 * so every pipeline capture waits for the final payload.
 */
function pipelineFullyLoaded(data: any): boolean {
  return (
    data.prLoading === false &&
    Array.isArray(data.openPullRequests) &&
    data.openPullRequests.length > 0
  );
}

/**
 * Showcase recording of the DevOps Pipeline (sfdx-hardis-pipeline-view.gif): one
 * Pull Request with deployment actions, followed from review to deployed. It is
 * not part of the base fixtures, which every other capture relies on: it is
 * added to copies of them, in the three states the recording goes through, and
 * the providers are pointed at the copy of the moment.
 */
/** The dev sandbox of the recordings: it misses Pull Requests of integration */
const DEV_ORG_NODE = "org00D5f0000012XycEAEDevOrg";
const DEV_ORG_ROW = `deepAll(panelDocument, '[data-list-action="devOrg"]').filter((row) => row.dataset.listKey === "${DEV_ORG_NODE}")`;
/** Its chip: the number of Pull Requests to backpromote */
const DEV_ORG_CHIP = `deepAll(panelDocument, ".hardis-chip-backpromote").filter((chip) => chip.dataset.listKey === "${DEV_ORG_NODE}")`;

/**
 * The dev orgs the pipeline shows while it is recorded, and the plan the mocked
 * `hardis:work:backpromote` answers for the dev sandbox: both are about the same Pull Requests.
 * `latest` puts one more Pull
 * Request on top of them, with what it brings. The Backpromote panel wants a git provider token
 * too, that the mocked CLI never uses.
 */
async function serveDevOrgsAndBackpromote(latest?: {
  pullRequest: any;
  items: any[];
  comparison: any[];
}): Promise<{ restore: () => Promise<void> }> {
  const plan = JSON.parse(
    fs.readFileSync(
      path.join(
        SHOWCASE_DIR,
        "..",
        "..",
        "backpromote",
        "backpromote-plan-dev.json",
      ),
      "utf8",
    ),
  );
  if (latest) {
    plan.pullRequests.unshift(latest.pullRequest);
    plan.items.unshift(...latest.items);
    plan.comparison.unshift(...latest.comparison);
    plan.window.toCommit = latest.pullRequest.commit;
  }
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "sfh-backpromote-"));
  const planFile = path.join(tempDir, "backpromote-plan.json");
  fs.writeFileSync(planFile, JSON.stringify(plan, null, 2));
  const tokenBefore = process.env.GITHUB_TOKEN;
  const devOrgsBefore = process.env.SF_MOCK_DEV_ORGS_FILE;
  process.env.SF_MOCK_DEV_ORGS_FILE =
    process.env.SFDX_HARDIS_DOC_SCREENSHOTS_RECORDED_DEV_ORGS_FILE;
  process.env.SF_MOCK_BACKPROMOTE_PLAN_FILE = planFile;
  process.env.GITHUB_TOKEN = tokenBefore || "ghp_mock_token";
  // The list the captures before this recording read, or the one it leaves to the next ones
  const forgetDevOrgs = () =>
    CacheManager.delete("project", devOrgsCacheKey(getWorkspaceRoot()));
  await forgetDevOrgs();
  return {
    restore: async () => {
      await forgetDevOrgs();
      delete process.env.SF_MOCK_BACKPROMOTE_PLAN_FILE;
      if (devOrgsBefore === undefined) {
        delete process.env.SF_MOCK_DEV_ORGS_FILE;
      } else {
        process.env.SF_MOCK_DEV_ORGS_FILE = devOrgsBefore;
      }
      if (tokenBefore === undefined) {
        delete process.env.GITHUB_TOKEN;
      }
      fs.rmSync(tempDir, { recursive: true, force: true });
    },
  };
}

/** Its row in the list, with its chip */
const DEV_ORG_LINE = `[...${DEV_ORG_ROW}, ...${DEV_ORG_CHIP}]`;
/** The Pull Requests a backpromote brings, in its panel: the ones the sandbox does not have yet */
const BACKPROMOTE_WINDOW = `deepAll(panelDocument, "[role='radio'][data-number]").filter((row) => !row.textContent.includes("Backpromoted on"))`;
/** The choice offered for an item that differs in the sandbox (the pipeline has segments too) */
const BACKPROMOTE_DECISION = `deepAll(panelDocument, ".bp-rows .hardis-segmented").slice(0, 1)`;

/** Shows the dev orgs next to the major branches of the pipeline */
async function showDevOrgsView(): Promise<void> {
  await pageAction(
    `deepAll(panelDocument, ".pipeline-view-switch button").slice(2, 3)`,
  );
  await waitFor(
    () => inWebview(`return ${DEV_ORG_ROW}.length > 0 || null;`),
    30000,
    "the dev orgs to be drawn",
  );
}

/**
 * Opens the backpromote of the dev sandbox from its chip in the pipeline. The recording cuts the
 * time the plan takes.
 */
async function openBackpromoteOfDevOrg(panelManager: any): Promise<any> {
  await pageAction(DEV_ORG_CHIP);
  let backpromote: any;
  await cut(async () => {
    backpromote = await waitFor(
      () => panelManager.getPanel("s-backpromote"),
      20000,
      "the Backpromote panel to open",
    );
    await waitFor(
      () => {
        const state = backpromote.getInitializationData();
        return (state?.loading === false && state.plan) || null;
      },
      40000,
      "the plan of the backpromote",
    );
    await sleep(3000);
    await cleanChrome();
  });
  return backpromote;
}

/** Scrolls a panel until an element is in the middle of it, the way a user would */
async function scrollPanelTo(elements: string): Promise<void> {
  const found = await inWebview(`
    const [element] = ${elements};
    if (!element) {
      return null;
    }
    element.scrollIntoView({ behavior: "smooth", block: "center" });
    return true;
  `);
  assert.ok(found, `${elements} is in the panel`);
  await sleep(1300);
}

type ShowcaseState = "open" | "deploying" | "deployed";
const SHOWCASE_DIR = path.join(
  __dirname,
  "..",
  "..",
  "..",
  "test",
  "fixtures",
  "screenshot",
  "showcase",
);

function showcaseData(): any {
  return JSON.parse(
    fs.readFileSync(path.join(SHOWCASE_DIR, "showcase.json"), "utf8"),
  );
}

async function prepareShowcase(): Promise<{
  cards: unknown;
  stillsDir: string;
  setState: (state: ShowcaseState) => Promise<void>;
  restore: () => Promise<void>;
}> {
  const showcase = showcaseData();
  const envBefore = {
    git: process.env.SFDX_HARDIS_MOCK_GIT_PROVIDER_FILE,
    ticket: process.env.SFDX_HARDIS_MOCK_TICKET_PROVIDER_FILE,
    showcase: process.env.SF_MOCK_SHOWCASE_FILE,
    devOrgs: process.env.SF_MOCK_DEV_ORGS_FILE,
  };
  const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  if (!workspaceRoot || !envBefore.git || !envBefore.ticket) {
    throw new Error("The showcase recording needs the screenshot fixtures");
  }
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "sfh-showcase-"));
  const pullRequest = showcase.pullRequest;
  const prKey = String(pullRequest.number);

  // The actions of the Pull Request, as its branch would hold them
  const actionsFile = path.join(
    workspaceRoot,
    "scripts",
    "actions",
    `.sfdx-hardis.${pullRequest.number}.yml`,
  );
  fs.mkdirSync(path.dirname(actionsFile), { recursive: true });
  fs.copyFileSync(
    path.join(SHOWCASE_DIR, `.sfdx-hardis.${pullRequest.number}.yml`),
    actionsFile,
  );

  const tickets = JSON.parse(fs.readFileSync(envBefore.ticket, "utf8"));
  tickets.tickets[showcase.ticket.id] = showcase.ticket;
  const ticketFile = path.join(tempDir, "ticket-provider-mock.json");
  fs.writeFileSync(ticketFile, JSON.stringify(tickets, null, 2));

  // Once merged, the Pull Request is missing in the dev orgs that target its branch
  const devOrgsFile = path.join(tempDir, "dev-orgs-mock.json");
  if (envBefore.devOrgs) {
    const devOrgs = JSON.parse(fs.readFileSync(envBefore.devOrgs, "utf8"));
    for (const org of devOrgs.orgs) {
      if (org.targetBranch === pullRequest.targetBranch && org.behind) {
        org.behind.count += 1;
        org.behind.pullRequests.unshift({
          number: pullRequest.number,
          title: pullRequest.title,
          url: pullRequest.webUrl,
          mergedAt: org.behind.computedAt,
          sourceBranch: pullRequest.sourceBranch,
          vehicle: false,
          carried: null,
        });
      }
    }
    fs.writeFileSync(devOrgsFile, JSON.stringify(devOrgs, null, 2));
  }

  const gitFile = (state: ShowcaseState) =>
    path.join(tempDir, `git-provider-mock-${state}.json`);
  const stateFile = path.join(tempDir, "showcase-state.json");
  const writeState = (state: ShowcaseState) => {
    const fixture = JSON.parse(fs.readFileSync(envBefore.git!, "utf8"));
    if (state === "open") {
      fixture.openPullRequests = [pullRequest, ...fixture.openPullRequests];
    } else {
      const merged = { ...pullRequest };
      delete merged.jobs;
      fixture.mergedPullRequestsByBranch.integration = [
        { ...merged, state: "merged", mergeDate: showcase.mergeDate },
        ...(fixture.mergedPullRequestsByBranch.integration || []),
      ];
      fixture.branchJobs.integration =
        showcase.deploymentJobs[state === "deploying" ? "running" : "success"];
    }
    fs.writeFileSync(gitFile(state), JSON.stringify(fixture, null, 2));
    // What the mocked CLI answers for the Pull Request: its comments, and the
    // status of its actions in integration once they ran there
    const deployed = state === "deployed";
    fs.writeFileSync(
      stateFile,
      JSON.stringify(
        {
          markedDoneNote: showcase.markedDoneNote,
          workflows: {
            [prKey]: [
              showcase.workflows.validation,
              showcase.workflows.megalinter,
              ...(deployed ? [showcase.workflows.deployment] : []),
            ],
          },
          actionStatuses: {
            [prKey]: deployed
              ? showcase.actionStatuses.map((entry: any) => ({
                  orgBranch: "integration",
                  date: showcase.workflows.deployment.date,
                  jobUrl: showcase.workflows.deployment.jobUrl,
                  movedTo: null,
                  blockedBy: null,
                  stoppedActions: [],
                  ...entry,
                }))
              : [],
          },
        },
        null,
        2,
      ),
    );
  };

  return {
    cards: showcase.cards,
    stillsDir: path.join(SHOWCASE_DIR, "github"),
    setState: async (state: ShowcaseState) => {
      writeState(state);
      process.env.SFDX_HARDIS_MOCK_GIT_PROVIDER_FILE = gitFile(state);
      process.env.SFDX_HARDIS_MOCK_TICKET_PROVIDER_FILE = ticketFile;
      process.env.SF_MOCK_SHOWCASE_FILE = stateFile;
      if (envBefore.devOrgs && state !== "open") {
        process.env.SF_MOCK_DEV_ORGS_FILE = devOrgsFile;
      }
      await resetProviders();
    },
    restore: async () => {
      for (const [key, value] of [
        ["SFDX_HARDIS_MOCK_GIT_PROVIDER_FILE", envBefore.git],
        ["SFDX_HARDIS_MOCK_TICKET_PROVIDER_FILE", envBefore.ticket],
        ["SF_MOCK_SHOWCASE_FILE", envBefore.showcase],
        ["SF_MOCK_DEV_ORGS_FILE", envBefore.devOrgs],
      ] as const) {
        if (value === undefined) {
          delete process.env[key];
        } else {
          process.env[key] = value;
        }
      }
      fs.rmSync(actionsFile, { force: true });
      fs.rmSync(tempDir, { recursive: true, force: true });
      await resetProviders();
    },
  };
}

function trackAskedPrompts(): (promptName: string) => boolean {
  const mockLogStart = readMockLog().length;
  return (promptName: string) =>
    readMockLog()
      .slice(mockLogStart)
      .some(
        (entry) =>
          entry.event === "promptAsked" && entry.promptName === promptName,
      );
}

/**
 * Saves the part of an earlier capture of the webview shown that holds a box of that webview
 * (CSS pixels of the panel), as <OUT_DIR>/<name>.png: a closer look at one detail of a panel.
 */
async function saveWebviewCrop(
  fromName: string,
  name: string,
  box: { left: number; top: number; right: number; bottom: number },
): Promise<void> {
  const source = path.join(OUT_DIR, `${fromName}.png`);
  const webview = await webviewBoxInWindow();
  if (!webview || !fs.existsSync(source)) {
    console.log(`      [shot] ${name}: skipped (no capture or no webview)`);
    return;
  }
  // Captures are in device pixels, the boxes in CSS pixels of the window. The width of a
  // capture is the big-endian integer after the IHDR chunk header
  const png = fs.readFileSync(source);
  const scale = png.readUInt32BE(16) / webview.windowWidth;
  const left = Math.round((webview.x + box.left) * scale);
  const top = Math.round((webview.y + box.top) * scale) - TITLE_BAR_HEIGHT;
  const file = path.join(OUT_DIR, `${name}.png`);
  fs.writeFileSync(
    file,
    cropPng(png, {
      left,
      top,
      width: Math.round((box.right - box.left) * scale),
      height: Math.round((box.bottom - box.top) * scale),
    }),
  );
  console.log(`      [shot] ${file}`);
}

/** The tabs of the Guinea Run panel (src/webviews/guineaRunPanel.ts) */
function guineaRunTabs(): vscode.Tab[] {
  return vscode.window.tabGroups.all
    .flatMap((group) => group.tabs)
    .filter(
      (tab) =>
        tab.input instanceof vscode.TabInputWebview &&
        tab.label === "Guinea Run",
    );
}

/**
 * The state the Guinea Run panel writes on its body ("loading", "ready" or "offline") when it
 * is one of `states`, else null.
 */
async function guineaRunState(states: string[]): Promise<string | null> {
  const state = await inWebview(`
    if (!panelDocument.getElementById("game")) {
      return null;
    }
    return panelDocument.body.dataset.game || "loading";
  `);
  return states.includes(state) ? state : null;
}

suite("Documentation screenshots", function () {
  this.timeout(600000);
  let panelManager: any;
  let commandsProvider: any;
  let commandsTreeView: any;

  suiteSetup(async function () {
    if (!ENABLED) {
      this.skip();
    }
    const api = await activateExtension();
    panelManager = api.getLwcPanelManager();
    commandsProvider = api.hardisCommandsProvider;
    commandsTreeView = api.hardisCommandsTreeView;

    // Show the SFDX Hardis activity bar view: it is part of most screenshots
    await vscode.commands.executeCommand(
      "workbench.view.extension.sfdx-hardis-explorer",
    );
    // Let the trees, the status bar and the CLI probes settle
    await sleep(6000);

    // Make the "latest published version" of every dependency equal to the
    // version the mocked CLI reports as installed: nothing shows up as
    // "upgrade available". Seeding happens after the startup probes so a late
    // answer cannot overwrite it, and the trees are refreshed afterwards.
    await seedNpmVersionCache();
    await vscode.commands.executeCommand(
      "vscode-sfdx-hardis.refreshPluginsView",
      true,
    );
    await sleep(5000);
    fs.mkdirSync(OUT_DIR, { recursive: true });
    console.log(`      [shot] writing screenshots to ${OUT_DIR}`);
  });

  test("sidebar: commands, status and dependencies trees", async function () {
    if (!shouldTake("sidebar")) {
      this.skip();
    }
    // No editor open: the sidebar is the subject of this shot
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    await vscode.commands.executeCommand(
      "workbench.view.extension.sfdx-hardis-explorer",
    );
    await sleep(3000);
    await cleanChrome();
    await captureStable("sidebar");
  });

  // There is deliberately no capture of the Extensions view here. This VS Code
  // has no access to the marketplace, so the view renders "Error while fetching
  // extensions", and the test also left the side bar on Extensions, which leaked
  // into every capture that followed it. The training uses a screenshot taken on
  // a real machine instead: labs/_assets/vscode/extensions-install.png in the
  // sfdx-hardis-training repository, which nothing here may overwrite.

  // The CI/CD guides illustrate their steps with a crop of a single menu entry
  // (docs/assets/images/btn-*.jpg). Those crops are cut out of these captures
  // by scripts/crop-doc-screenshots.js.
  test("welcome page", async function () {
    await shootPanel(panelManager, {
      name: "welcome",
      command: "vscode-sfdx-hardis.showWelcome",
      lwcId: "s-welcome",
      settleMs: 3500,
    });
  });

  // The custom menus a project declares, opened on the Welcome page. Clicking a
  // card replaces the page with that menu's commands, and for a reader who does
  // not live in the side bar that page is the menu. The training has one menu
  // per level and walks all three, so all three are captured; a project with no
  // customCommands has no cards here and these come out as the plain Welcome
  // page, which is harmless.
  test("welcome page: the custom menus, opened", async function () {
    const cards = [
      { name: "welcome-custom-menu", x: 715 },
      { name: "welcome-custom-menu-2", x: 1167 },
      { name: "welcome-custom-menu-3", x: 1620 },
    ];
    // Only as many captures as the project declares menus. Without this the
    // product fixture, which declares none, would write three copies of the
    // plain Welcome page into the documentation folder.
    await vscode.commands.executeCommand("vscode-sfdx-hardis.showWelcome");
    const welcome = await waitFor(
      () => panelManager.getPanel("s-welcome"),
      20000,
      "s-welcome panel to open",
    );
    const menus = (welcome.getInitializationData() || {}).customMenus || [];
    for (const card of cards.slice(0, menus.length)) {
      await shootPanel(panelManager, {
        name: card.name,
        command: "vscode-sfdx-hardis.showWelcome",
        lwcId: "s-welcome",
        settleMs: 3500,
        // The CUSTOM MENUS row, first band of cards under the getting started
        // strip. One click opens the menu, and the panel is reopened between
        // captures so each starts from the same page.
        clicks: [{ x: card.x, y: 470 }],
      });
    }
  });

  // Guinea Run, the game hidden in the training site, opened from the guinea pig
  // of the Welcome page and from the Konami code. Taken only when asked for by
  // name: it is an easter egg, not documentation, and the game loads from the
  // training site, or from the local copy that SFDX_HARDIS_GUINEA_RUN_SITE names
  // (ex: http://127.0.0.1:8765).
  test("guinea run: the guinea pig and the game panel", async function () {
    if (!ONLY.includes("guinea-run") || !shouldTake("guinea-run")) {
      this.skip();
    }
    await shootPanel(panelManager, {
      name: "guinea-run-welcome",
      command: "vscode-sfdx-hardis.showWelcome",
      lwcId: "s-welcome",
      settleMs: 3500,
      force: true,
    });
    const layout = await inWebview(`
      const egg = deepAll(panelDocument, "button.guinea-egg")[0];
      if (!egg) {
        return null;
      }
      const friends = egg.nextElementSibling;
      const tagline = egg.parentElement.getBoundingClientRect();
      const eggBox = egg.getBoundingClientRect();
      const friendsBox = friends.getBoundingClientRect();
      return {
        title: egg.title,
        next: friends.tagName + " " + friends.textContent.trim(),
        imageLoaded: egg.querySelector("img").naturalWidth > 0,
        egg: { left: eggBox.left, right: eggBox.right, top: eggBox.top, bottom: eggBox.bottom },
        friends: { left: friendsBox.left, top: friendsBox.top, bottom: friendsBox.bottom },
        tagline: { left: tagline.left, top: tagline.top, right: tagline.right, bottom: tagline.bottom },
      };
    `);
    console.log(`      [guinea-run] welcome layout ${JSON.stringify(layout)}`);
    assert.ok(layout, "no guinea pig on the Welcome page");
    assert.strictEqual(layout.next, "A friends");
    assert.strictEqual(layout.title, "Psst. Five times.");
    assert.ok(layout.imageLoaded, "the guinea pig picture did not load");
    // On the line of the tagline, just left of "friends"
    assert.ok(layout.egg.right <= layout.friends.left + 1);
    assert.ok(layout.friends.left - layout.egg.right < 12);
    assert.ok(layout.egg.top < layout.friends.bottom);
    assert.ok(layout.egg.bottom > layout.friends.top);
    await saveWebviewCrop("guinea-run-welcome", "guinea-run-tagline", {
      left: layout.tagline.left - 16,
      top: layout.tagline.top - 16,
      right: layout.egg.right + 120,
      bottom: layout.tagline.bottom + 16,
    });

    // The harness sends every outbound call to a dead proxy (runUiTest.ts). The game
    // loads Three.js from its CDN, as it does for everyone, so that host goes direct
    const httpSettings = vscode.workspace.getConfiguration("http");
    await httpSettings.update(
      "noProxy",
      ["localhost", "127.0.0.1", "cdn.jsdelivr.net"],
      vscode.ConfigurationTarget.Global,
    );

    // Five clicks within three seconds open the game
    await inWebview(`
      const egg = deepAll(panelDocument, "button.guinea-egg")[0];
      if (!egg) {
        return null;
      }
      for (let i = 0; i < 5; i++) {
        egg.click();
      }
      return true;
    `);
    await waitFor(() => guineaRunTabs().length === 1, 15000, "the game panel");
    const state = await waitFor(
      () => guineaRunState(["ready", "offline"]),
      30000,
      "the game to start",
      500,
    );
    assert.strictEqual(state, "ready", "the game did not say it was ready");
    // Its first frames
    await sleep(4000);
    await capture("guinea-run-panel");

    // A second open shows the same panel
    await vscode.commands.executeCommand("vscode-sfdx-hardis.openGuineaRun");
    await sleep(1000);
    assert.strictEqual(guineaRunTabs().length, 1);

    // The game says "exit": the panel closes
    const exitSent = await inFramedPage(
      "guinea-run/play.html",
      `window.parent.postMessage({ source: "guinea-run", type: "exit" }, "*"); return true;`,
    );
    assert.ok(exitSent, "no debugging target for the framed game page");
    await waitFor(
      () => guineaRunTabs().length === 0,
      10000,
      "the panel to close",
    );

    // The Konami code on the Welcome page, on ZQSD as an AZERTY keyboard types it
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    await vscode.commands.executeCommand("vscode-sfdx-hardis.showWelcome");
    await sleep(3000);
    const typed = await inWebview(`
      if (deepAll(panelDocument, "button.guinea-egg").length === 0) {
        return null;
      }
      const keys = [["KeyW", "z"], ["KeyW", "z"], ["KeyS", "s"], ["KeyS", "s"], ["KeyA", "q"],
        ["KeyD", "d"], ["KeyA", "q"], ["KeyD", "d"], ["KeyB", "b"], ["KeyQ", "a"]];
      for (const [code, key] of keys) {
        panelDocument.dispatchEvent(new KeyboardEvent("keydown", { code, key, bubbles: true }));
      }
      return true;
    `);
    assert.ok(typed, "the Welcome page did not get the keys");
    await waitFor(() => guineaRunTabs().length === 1, 15000, "the game panel");

    // No ready message: the panel says the game needs an internet connection
    await vscode.window.tabGroups.close(guineaRunTabs());
    const site = process.env.SFDX_HARDIS_GUINEA_RUN_SITE;
    // A site that never answers: Chromium refuses to load the discard port
    process.env.SFDX_HARDIS_GUINEA_RUN_SITE = "http://127.0.0.1:9";
    try {
      await vscode.commands.executeCommand("vscode-sfdx-hardis.openGuineaRun");
      const offline = await waitFor(
        () => guineaRunState(["offline"]),
        30000,
        "the offline message",
        500,
      );
      assert.strictEqual(offline, "offline");
      await sleep(800);
      await capture("guinea-run-offline");
    } finally {
      if (site === undefined) {
        delete process.env.SFDX_HARDIS_GUINEA_RUN_SITE;
      } else {
        process.env.SFDX_HARDIS_GUINEA_RUN_SITE = site;
      }
      await vscode.window.tabGroups.close(guineaRunTabs());
      await httpSettings.update(
        "noProxy",
        undefined,
        vscode.ConfigurationTarget.Global,
      );
    }
  });

  test("setup / install dependencies", async function () {
    await shootPanel(panelManager, {
      name: "setup",
      command: "vscode-sfdx-hardis.showSetup",
      lwcId: "s-setup",
      // The panel checks every dependency one by one after mounting
      settleMs: 9000,
    });
  });

  // The Orgs Manager captures list a second customer (acme) next to the
  // opened MyCompany project, so they show the difference: the project group
  // tagged and first, orange major orgs and green sandboxes in it, grey
  // sandboxes in the other one. The sf mock adds it while this is set.
  async function withSecondProject<T>(run: () => Promise<T>): Promise<T> {
    process.env.SF_MOCK_EXTRA_PROJECT = "acme";
    try {
      return await run();
    } finally {
      delete process.env.SF_MOCK_EXTRA_PROJECT;
    }
  }

  test("orgs manager", async function () {
    await withSecondProject(() =>
      shootPanel(panelManager, {
        name: "orgs-manager",
        command: "vscode-sfdx-hardis.openOrgsManager",
        lwcId: "s-org-manager",
        settleMs: 3500,
        ready: (data) => Array.isArray(data.orgs) && data.orgs.length > 0,
      }),
    );
  });

  // The org groups of the Orgs Manager: the automatic group of the mycompany
  // My Domain renamed "MyCompany CRM", a group made by hand, the second customer
  // folded, and Ungrouped. The groups are seeded in globalState, then removed so
  // every other orgs-manager capture shows the automatic grouping alone.
  test("orgs manager: org groups", async function () {
    await CacheManager.setPreference("orgGroups", {
      version: 1,
      groups: [
        { name: "MyCompany CRM", collapsed: false, domain: "mycompany" },
        { name: "Integrations", collapsed: false },
        // The second customer, folded: the Ungrouped section stays in sight
        { name: "acme", collapsed: true, domain: "acme" },
      ],
      assignments: {
        "deploy.user@mycompany.com": "MyCompany CRM",
        "deploy.user@mycompany.com.preprod": "MyCompany CRM",
        "deploy.user@mycompany.com.uat": "MyCompany CRM",
        "deploy.user@mycompany.com.integ": "MyCompany CRM",
        "integration.bot@mycompany.com": "Integrations",
        "admin@acme-corp.com": "acme",
        "admin@acme-corp.com.uat": "acme",
        "admin@acme-corp.com.dev": "acme",
      },
    });
    try {
      await withSecondProject(() =>
        shootPanel(panelManager, {
          name: "orgs-manager-groups",
          command: "vscode-sfdx-hardis.openOrgsManager",
          lwcId: "s-org-manager",
          settleMs: 3500,
          ready: (data) => Array.isArray(data.orgs) && data.orgs.length > 0,
        }),
      );
    } finally {
      await CacheManager.setPreference("orgGroups", undefined);
    }
  });

  // The row menu of the orgs table, open on the development org. Every lab that
  // says "open your org" means this menu, and the table alone does not show it:
  // the actions column is a chevron, and what it holds is the whole point.
  test("orgs manager: the actions of one org", async function () {
    await withSecondProject(() =>
      shootPanel(panelManager, {
        name: "orgs-manager-actions",
        command: "vscode-sfdx-hardis.openOrgsManager",
        lwcId: "s-org-manager",
        settleMs: 3500,
        // The rows are drawn again once every org is probed, which closes an open
        // menu: the click waits for the probed rows
        ready: (data) =>
          Array.isArray(data.orgs) &&
          data.orgs.length > 0 &&
          data.orgs.every((org: any) => !org.connectionStatusPending),
        // The chevron at the end of the first row, which is the dev org, under
        // the header of its automatic group
        clicks: [{ x: 1800, y: 315 }],
      }),
    );
  });

  test("devops pipeline", async function () {
    await shootPanel(panelManager, {
      name: "devops-pipeline",
      command: "vscode-sfdx-hardis.showPipeline",
      lwcId: "s-pipeline",
      ready: pipelineFullyLoaded,
      // The mermaid bundle is loaded and the diagram built after the panel
      // opens: captureStable() then waits for the SVG to actually be painted
      settleMs: 9000,
    });
  });

  test("devops pipeline: legend", async function () {
    if (!shouldTake("pipeline-legend")) {
      this.skip();
    }
    await shootPanel(panelManager, {
      name: "devops-pipeline",
      command: "vscode-sfdx-hardis.showPipeline",
      lwcId: "s-pipeline",
      ready: pipelineFullyLoaded,
      settleMs: 9000,
      force: true,
    });
    await inWebview(`
      deepAll(panelDocument, "button[aria-expanded]")
        .find((button) => button.textContent.trim() === "Legend")
        .click();
      return true;
    `);
    await sleep(800);
    await captureStable("pipeline-legend");
  });

  // The two menus of the DevOps Pipeline header, opened, then the package
  // viewer each entry of the second one opens. The course sends learners to
  // manifest/package.xml through this viewer, never through the Explorer, and
  // adds a type to package-no-overwrite.xml from it. In the training fixture the
  // list is the sfdx-hardis default minus RemoteSiteSetting, which Lab 3.5 adds.
  test("pipeline: header menus and package viewer", async function () {
    if (!shouldTake("pipeline-menus")) {
      this.skip();
    }
    await shootPanel(panelManager, {
      name: "devops-pipeline",
      command: "vscode-sfdx-hardis.showPipeline",
      lwcId: "s-pipeline",
      ready: pipelineFullyLoaded,
      settleMs: 9000,
      force: true,
    });
    await click(1622, 104); // gear menu of the header
    await sleep(2500);
    await captureStable("pipeline-settings-menu");
    // A click elsewhere does not close a lightning menu: the panel is opened again
    await shootPanel(panelManager, {
      name: "devops-pipeline",
      command: "vscode-sfdx-hardis.showPipeline",
      lwcId: "s-pipeline",
      ready: pipelineFullyLoaded,
      settleMs: 9000,
      force: true,
    });
    await click(1675, 104); // "Deployment packages" menu
    await sleep(2500);
    await captureStable("pipeline-packages-menu");
    await shootPanel(panelManager, {
      name: "package-xml",
      command: "vscode-sfdx-hardis.showPackageXml",
      commandArgs: {
        packageType: "deploy",
        filePath: "manifest/package.xml",
        title: "Package XML - All Deployable Elements",
      },
      lwcId: "s-package-xml",
      settleMs: 2500,
      force: true,
    });
    await shootPanel(panelManager, {
      name: "package-no-overwrite",
      command: "vscode-sfdx-hardis.showPackageXml",
      commandArgs: {
        packageType: "no-overwrite",
        filePath: "manifest/package-no-overwrite.xml",
        fallbackFilePath: "manifest/packageDeployOnce.xml",
        title: "No Overwrite Package - Protected Metadata",
      },
      lwcId: "s-package-xml",
      settleMs: 2500,
      force: true,
    });
    // Edit mode, then the Add type window: how the training creates the list
    // without typing XML. Nothing is added: the window is cancelled
    await click(1582, 87); // "Edit mode" toggle
    await sleep(1200);
    await captureStable("package-no-overwrite-edit");
    await click(1830, 316); // "Add type", where Expand all was
    await sleep(1200);
    await captureStable("package-no-overwrite-add-type");
    // Cancelled first: the window would stay open over the next viewer
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    await shootPanel(panelManager, {
      name: "package-deploy-on-change-only",
      command: "vscode-sfdx-hardis.showPackageXml",
      commandArgs: {
        packageType: "deploy-on-change",
        filePath: "manifest/package-deploy-on-change-only.xml",
        fallbackFilePath: "manifest/packageDeployOnChange.xml",
        title: "Deploy On Change Only Package",
      },
      lwcId: "s-package-xml",
      settleMs: 2500,
      force: true,
    });
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
  });

  // Training Labs 2.2 and 2.4: the package viewer filtered the way Lab 2.2 step 4
  // filters it, then a retrieved field and a data workspace CSV opened in the
  // editor, with the Explorer showing where each file sits. Only the training
  // universe names these files, so the product documentation run skips it.
  test("training: package filter and project files", async function () {
    if (!shouldTake("training-files")) {
      this.skip();
    }
    const filterText = universeSetting("packageXmlFilter");
    const fieldFile = universeSetting("labFieldFile");
    const csvFile = universeSetting("labCsvFile");
    const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    if (!filterText || !fieldFile || !csvFile || !workspaceRoot) {
      this.skip();
    }
    await shootPanel(panelManager, {
      name: "package-xml-filtered",
      command: "vscode-sfdx-hardis.showPackageXml",
      commandArgs: {
        packageType: "deploy",
        filePath: "manifest/package.xml",
        title: "Package XML - All Deployable Elements",
        filterText,
      },
      lwcId: "s-package-xml",
      settleMs: 2500,
      // The one row the filter leaves, opened so the flow it carries shows
      clicks: [{ x: 1862, y: 471 }],
      force: true,
    });
    try {
      for (const [name, file] of [
        ["editor-field-file", fieldFile],
        ["editor-crew-capacity-csv", csvFile],
      ]) {
        await vscode.commands.executeCommand(
          "workbench.action.closeAllEditors",
        );
        await sleep(400);
        const uri = vscode.Uri.file(path.join(workspaceRoot, file as string));
        const document = await vscode.workspace.openTextDocument(uri);
        await vscode.window.showTextDocument(document, { preview: false });
        await vscode.commands.executeCommand("revealInExplorer", uri);
        await sleep(2500);
        await cleanChrome();
        await captureStable(name as string);
      }
    } finally {
      // Every later capture shows the side bar: give it back to sfdx-hardis
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      await vscode.commands.executeCommand(
        "workbench.view.extension.sfdx-hardis-explorer",
      );
      await sleep(800);
    }
  });

  test("pipeline: contribution cards and branch modal", async function () {
    if (!shouldTake("pipeline-modals")) {
      this.skip();
    }
    // The "My Pull Request" card must show a feature pull request (#128, with
    // the deployment actions fixture), not the integration -> uat promotion
    checkoutWorkspaceBranch(FEATURE_BRANCH);
    // Zoom the window out one level so the second row of contribution cards
    // (with the "My Pull Request" card) fits in the capture
    await vscode.commands.executeCommand("workbench.action.zoomOut");
    await vscode.commands.executeCommand("workbench.action.zoomOut");
    await sleep(800);
    try {
      await shootPanel(panelManager, {
        name: "pipeline-workflow-cards",
        command: "vscode-sfdx-hardis.showPipeline",
        lwcId: "s-pipeline",
        ready: pipelineFullyLoaded,
        settleMs: 9000,
        force: true,
      });
      // Single-PR modal of the current branch: Deployment Actions tab, then the
      // Add New Action editor (still zoomed out; the published image is a crop
      // of the modal, so the zoom only affects its resolution)
      await click(1500, 779); // "My Pull Request" card
      await sleep(2500);
      await cleanChrome();
      await captureStable("pipeline-pr-modal");
      // "Deployment Actions" tab of the PR modal, by its value: the search bar above the tabs
      // moves them, and a point would land on it
      await inWebview(`
        const tab = deepAll(
          panelDocument,
          'a[role="tab"][data-tab-value="actions"]',
        )[0];
        if (!tab) {
          return null;
        }
        tab.click();
        return true;
      `);
      await sleep(1200);
      await captureStable("pipeline-pr-actions-empty");
      await click(420, 290); // "Add New Action"
      await sleep(1500);
      await captureStable("pipeline-edit-action");
      // Close the editor and the PR modal before the branch-modal shots
      await click(1355, 675); // Cancel button of the action editor
      await sleep(800);
      await click(1863, 54); // close cross of the PR modal
      await sleep(800);
    } finally {
      // Always restore the zoom: a leaked zoom level would skew every
      // following capture of the run
      await vscode.commands.executeCommand("workbench.action.zoomIn");
      await vscode.commands.executeCommand("workbench.action.zoomIn");
      await sleep(800);
    }
    // Deployment Actions tab of the feature pull request modal, opened through
    // the deep link used by hardis:work:save, so no coordinate is involved.
    // Feeds screenshot-pr-deployment-actions-list.jpg. One zoom level out, so
    // that the nine actions of the fixture all fit in the modal: at two levels
    // out the lightning-datatable leaves a grey gap right of the table.
    await vscode.commands.executeCommand("workbench.action.zoomOut");
    await sleep(800);
    try {
      await shootPanel(panelManager, {
        name: "pipeline-pr-actions-list",
        command: "vscode-sfdx-hardis.showPipeline",
        lwcId: "s-pipeline",
        ready: pipelineFullyLoaded,
        settleMs: 9000,
        force: true,
        commandArgs: PIPELINE_ACTIONS_DEEP_LINK,
      });
    } finally {
      await vscode.commands.executeCommand("workbench.action.zoomIn");
      await sleep(800);
      checkoutWorkspaceBranch("integration");
    }
    // Branch modal: click the "integration" branch node of the mermaid, then
    // its Deployment Actions tab
    await shootPanel(panelManager, {
      name: "pipeline-branch-modal-base",
      command: "vscode-sfdx-hardis.showPipeline",
      lwcId: "s-pipeline",
      ready: pipelineFullyLoaded,
      settleMs: 9000,
      force: true,
    });
    await sleep(1000);
    await clickBranchNode(MODAL_BRANCH);
    await sleep(2500);
    await cleanChrome();
    await captureStable("pipeline-branch-modal");
    await click(958, 227); // "Deployment Actions" tab of the modal
    await sleep(1500);
    await captureStable("pipeline-branch-modal-actions");
  });

  // The files of a job, in the Pull Request view: the Validation tab of a Pull Request, then
  // its Files button opened. SFDX_HARDIS_DOC_SCREENSHOTS_PR names the Pull Request of another
  // universe. The click goes through the webview itself, so no coordinate is involved.
  test("pipeline: files of a job in the pull request view", async function () {
    if (!shouldTake("pipeline-pr-files")) {
      this.skip();
    }
    const prNumber = Number(process.env.SFDX_HARDIS_DOC_SCREENSHOTS_PR || 128);
    // A Pull Request of somebody else is reviewed from the major branch, which is also the
    // one that holds the pipeline configuration of the state captured
    if (!process.env.SFDX_HARDIS_DOC_SCREENSHOTS_EXTRA_PRS) {
      checkoutWorkspaceBranch(FEATURE_BRANCH);
    }
    try {
      // The pipeline the Pull Request is opened from: its number sits next to its branch
      await shootPanel(panelManager, {
        name: "pipeline-pr-files-pipeline",
        command: "vscode-sfdx-hardis.showPipeline",
        lwcId: "s-pipeline",
        ready: pipelineFullyLoaded,
        settleMs: 9000,
        force: true,
      });
      await shootPanel(panelManager, {
        name: "pipeline-pr-files-row",
        command: "vscode-sfdx-hardis.showPipeline",
        lwcId: "s-pipeline",
        ready: pipelineFullyLoaded,
        settleMs: 9000,
        force: true,
        commandArgs: { focus: "pullRequest", prNumber, tab: "validation" },
      });
      const clicked = await inWebview(`
        const button = deepAll(panelDocument, "button.run-files-button").find(
          (candidate) => candidate.offsetParent !== null,
        );
        if (!button) { return null; }
        button.click();
        return true;
      `);
      if (clicked !== true) {
        throw new Error("No Files button on the validation run");
      }
      await waitFor(
        async () =>
          (await inWebview(`
            return deepAll(panelDocument, ".run-file-name").filter(
              (name) => name.offsetParent !== null,
            ).length || null;
          `)) > 0,
        30000,
        "the files under the validation run",
      );
      await sleep(800);
      await cleanChrome();
      await captureStable("pipeline-pr-files-list");
    } finally {
      checkoutWorkspaceBranch("integration");
    }
  });

  // Jobs still running, in the Pull Request view: the checks of an open Pull Request in its
  // Validation and Code Quality tabs, then the deployment a merge started in the Deployment tab
  // of the merged story. The fixture of the run is copied with those jobs going on.
  // SFDX_HARDIS_DOC_SCREENSHOTS_PR names the open Pull Request of another fixture, which has
  // no merged story to show: only its two checks are captured.
  test("pipeline: running jobs in the pull request view", async function () {
    if (!shouldTake("pipeline-pr-running")) {
      this.skip();
    }
    const gitBefore = process.env.SFDX_HARDIS_MOCK_GIT_PROVIDER_FILE;
    if (!gitBefore) {
      throw new Error(
        "The running jobs captures need the git provider fixture",
      );
    }
    const ownPr = Number(process.env.SFDX_HARDIS_DOC_SCREENSHOTS_PR || 0);
    const openNumber = ownPr || 128;
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "sfh-running-"));
    const fixture = JSON.parse(fs.readFileSync(gitBefore, "utf8"));
    const repoUrl = fixture.repoInfo?.webUrl || "";
    const open = fixture.openPullRequests.find(
      (pr: any) => pr.number === openNumber,
    );
    if (!open) {
      throw new Error(`No open Pull Request #${openNumber} in the fixture`);
    }
    // Started a moment ago: the row says for how long the job has been going on
    const startedAt = new Date(Date.now() - 95000).toISOString();
    open.jobsStatus = "running";
    open.jobs = [
      {
        name: "Simulate Deployment (sfdx-hardis)",
        status: "running",
        webUrl: `${repoUrl}/actions/runs/1131`,
        startedAt,
      },
      {
        name: "Mega-Linter",
        status: "pending",
        webUrl: `${repoUrl}/actions/runs/1132`,
        startedAt,
      },
    ];
    // The merge of #124 started the deployment of integration, which is not over. The story
    // was merged on a fixed date: a deployment started after it, and still going on
    const mergedStartedAt = new Date(Date.now() - 215000).toISOString();
    fixture.branchJobs = fixture.branchJobs || {};
    fixture.branchJobs.integration = {
      jobs: [
        {
          name: "Process Deployment (sfdx-hardis)",
          status: "running",
          webUrl: `${repoUrl}/actions/runs/1133`,
          startedAt: mergedStartedAt,
        },
      ],
      jobsStatus: "running",
    };
    const gitFile = path.join(tempDir, "git-provider-mock.json");
    fs.writeFileSync(gitFile, JSON.stringify(fixture, null, 2));
    process.env.SFDX_HARDIS_MOCK_GIT_PROVIDER_FILE = gitFile;
    await resetProviders();
    checkoutWorkspaceBranch(FEATURE_BRANCH);
    try {
      const shots: [string, number, string][] = [
        ["pipeline-pr-running-validation", openNumber, "validation"],
        ["pipeline-pr-running-megalinter", openNumber, "megalinter"],
      ];
      if (!ownPr) {
        shots.push(["pipeline-pr-running-deployment", 124, "deployment"]);
      }
      for (const [name, prNumber, tab] of shots) {
        await shootPanel(panelManager, {
          name,
          command: "vscode-sfdx-hardis.showPipeline",
          lwcId: "s-pipeline",
          ready: pipelineFullyLoaded,
          settleMs: 9000,
          force: true,
          commandArgs: { focus: "pullRequest", prNumber, tab },
        });
      }
    } finally {
      checkoutWorkspaceBranch("integration");
      process.env.SFDX_HARDIS_MOCK_GIT_PROVIDER_FILE = gitBefore;
      fs.rmSync(tempDir, { recursive: true, force: true });
      await resetProviders();
    }
  });

  // Pull Request view and Pull Requests explorer (sfdx-hardis#2273): opened by deep links,
  // so no coordinate is involved. One capture per tab that shows a comment or the description.
  test("pipeline: pull request view and explorer", async function () {
    if (!shouldTake("pipeline-pr-view")) {
      this.skip();
    }
    checkoutWorkspaceBranch(FEATURE_BRANCH);
    try {
      for (const tab of ["general", "tickets", "validation", "megalinter"]) {
        await shootPanel(panelManager, {
          name: `pipeline-pr-view-${tab}`,
          command: "vscode-sfdx-hardis.showPipeline",
          lwcId: "s-pipeline",
          ready: pipelineFullyLoaded,
          settleMs: 9000,
          force: true,
          commandArgs: { focus: "pullRequest", prNumber: 128, tab },
        });
      }
      // A merged story opened by its number: journey through the major branches
      await shootPanel(panelManager, {
        name: "pipeline-pr-view-merged",
        command: "vscode-sfdx-hardis.showPipeline",
        lwcId: "s-pipeline",
        ready: pipelineFullyLoaded,
        settleMs: 9000,
        force: true,
        commandArgs: { focus: "pullRequest", prNumber: 124 },
      });
      // A vehicle: the open Pull Request from integration to uat, on the list of what it carries
      await shootPanel(panelManager, {
        name: "pipeline-pr-view-carried",
        command: "vscode-sfdx-hardis.showPipeline",
        lwcId: "s-pipeline",
        ready: pipelineFullyLoaded,
        settleMs: 9000,
        force: true,
        commandArgs: { focus: "pullRequest", prNumber: 125, tab: "carried" },
      });
      // Its description, with the quoted warning a promotion carries when conflicts are left
      await shootPanel(panelManager, {
        name: "pipeline-pr-view-quote",
        command: "vscode-sfdx-hardis.showPipeline",
        lwcId: "s-pipeline",
        ready: pipelineFullyLoaded,
        settleMs: 9000,
        force: true,
        commandArgs: { focus: "pullRequest", prNumber: 125 },
      });
      await shootPanel(panelManager, {
        name: "pipeline-pr-explorer",
        command: "vscode-sfdx-hardis.showPipeline",
        lwcId: "s-pipeline",
        ready: pipelineFullyLoaded,
        settleMs: 6000,
        force: true,
        commandArgs: { focus: "explorer" },
      });
      // The results of a search, under the field: the list a reader picks a Pull Request from
      await click(1160, 200); // search field of the explorer
      await windowDriver()?.type("12");
      await sleep(2500);
      await captureStable("pipeline-pr-explorer-search");
    } finally {
      checkoutWorkspaceBranch("integration");
    }
  });

  // Search of the Pull Request window, in the real webview: Ctrl+F reaches its search bar and
  // not the find bar of VS Code, a match in a collapsed section opens it, Enter goes through
  // every tab and the matches counted are the ones highlighted, the filter empties a tab without
  // match, Escape clears, and once the window is closed Ctrl+F opens the find bar of VS Code.
  test("pipeline: pull request search", async function () {
    if (!shouldTake("pipeline-pr-view-search")) {
      this.skip();
    }
    const driver = windowDriver();
    if (!driver) {
      this.skip();
      return;
    }
    const ctrlF = {
      key: "f",
      code: "KeyF",
      keyCode: 70,
      modifiers: process.platform === "darwin" ? 4 : 2,
    };
    const enter = { key: "Enter", code: "Enter", keyCode: 13 };
    const escape = { key: "Escape", code: "Escape", keyCode: 27 };
    // A real click on an element of the panel, so the keys go to the webview
    const clickInPanel = async (selector: string): Promise<void> => {
      const rect = await inWebview(`
        const element = deepAll(panelDocument, ${JSON.stringify(selector)}).find(
          (candidate) => candidate.offsetParent !== null,
        );
        if (!element) { return null; }
        const box = element.getBoundingClientRect();
        return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
      `);
      const webview = await webviewBoxInWindow();
      const ratio = await inWorkbench(`return window.devicePixelRatio;`);
      assert.ok(rect && webview && ratio, `${selector} is on screen`);
      await click(
        Math.round((webview!.x + rect.x) * ratio),
        Math.round((webview!.y + rect.y) * ratio) - TITLE_BAR_HEIGHT,
      );
    };
    // What the search shows: the bar, the highlights, the sections, the tabs
    const searchState = (): Promise<any> =>
      inWebview(`
        const host = deepAll(panelDocument, "lightning-input.pr-search-input")[0];
        let focused = panelDocument.activeElement;
        while (focused && focused.shadowRoot && focused.shadowRoot.activeElement) {
          focused = focused.shadowRoot.activeElement;
        }
        const marks = deepAll(panelDocument, "mark.hardis-search-hit");
        const shown = marks.filter((mark) => mark.offsetParent !== null);
        const active = marks.filter((mark) => mark.classList.contains("active"));
        const sections = deepAll(panelDocument, "s-markdown-view").flatMap((view) =>
          deepAll(view.shadowRoot || view, "details"),
        );
        const position = deepAll(panelDocument, ".pr-search-position")[0];
        // The bar stays inside the visible part of the window, whatever was scrolled
        const bar = deepAll(panelDocument, ".pr-search-bar")[0];
        const content = deepAll(panelDocument, ".slds-modal__content")[0];
        const barBox = bar ? bar.getBoundingClientRect() : null;
        const contentBox = content ? content.getBoundingClientRect() : null;
        return {
          inputFocused: !!focused && focused.tagName === "INPUT" && focused.type === "search",
          position: position ? position.textContent.trim() : "",
          marks: marks.length,
          shownMarks: shown.length,
          activeText: active.length === 1 ? active[0].textContent : null,
          activeShown: active.length === 1 && active[0].offsetParent !== null,
          closedAroundMatch: marks.filter((mark) => {
            const section = mark.closest("details");
            return section && !section.open;
          }).length,
          openSections: sections.filter((section) => section.open).length,
          tabs: deepAll(panelDocument, 'a[role="tab"]').map((tab) => tab.textContent.trim()),
          noMatchInTab: deepAll(panelDocument, "p").some(
            (p) => p.offsetParent !== null && p.textContent.trim() === ${JSON.stringify(t("prSearchNoMatchInTab"))},
          ),
          modalOpen: deepAll(panelDocument, "section.slds-modal").length > 0,
          barOpen: !!host,
          toggleShown: deepAll(panelDocument, ".modal-search-toggle").length > 0,
          barShown:
            !!barBox &&
            !!contentBox &&
            barBox.top >= contentBox.top - 1 &&
            barBox.bottom <= contentBox.bottom + 1,
        };
      `);
    const findBarShown = (): Promise<boolean> =>
      inWorkbench(`
        return Array.from(
          document.querySelectorAll(".simple-find-part-wrapper.visible, .simple-find-part.visible"),
        ).some((element) => element.getBoundingClientRect().height > 0);
      `);

    checkoutWorkspaceBranch(FEATURE_BRANCH);
    try {
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      await vscode.commands.executeCommand("vscode-sfdx-hardis.showPipeline", {
        focus: "pullRequest",
        prNumber: 128,
        tab: "validation",
      });
      const panel = await waitFor(
        () => panelManager.getPanel("s-pipeline"),
        20000,
        "pipeline panel to open",
      );
      await waitFor(
        () => pipelineFullyLoaded(panel.getInitializationData() || {}),
        25000,
        "pipeline data",
      );
      panel.reveal();
      await waitFor(
        async () => (await searchState())?.modalOpen === true,
        30000,
        "the Pull Request window and its search bar",
      );
      await sleep(3000);
      const before = await searchState();
      // The bar takes room: closed, with the search button of the header to open it
      assert.strictEqual(before.barOpen, false, "the search bar starts closed");
      assert.strictEqual(
        before.toggleShown,
        true,
        "the header has a search button",
      );

      // Ctrl+F in the window: its search bar, and no find bar of VS Code over it
      await clickInPanel(".slds-modal__title");
      await driver.press(ctrlF);
      await sleep(600);
      const opened = await searchState();
      assert.strictEqual(opened.barOpen, true);
      assert.strictEqual(opened.inputFocused, true);
      assert.strictEqual(await findBarShown(), false);

      // Typed: highlighted on the tab shown, in the collapsed list of test classes too
      await driver.type("account");
      await sleep(1200);
      const typed = await searchState();
      // The current match is the first one of the tab shown: General comes before it
      const countOf = (label: string): number => {
        const tab = typed.tabs.find((text: string) => text.startsWith(label));
        const count = tab ? /\((\d+)\)$/.exec(tab) : null;
        return count ? Number(count[1]) : 0;
      };
      const position = /^(\d+) \/ (\d+)$/.exec(typed.position);
      assert.ok(position, `position of the current match: "${typed.position}"`);
      const start = Number(position![1]);
      const total = Number(position![2]);
      assert.strictEqual(start, countOf(t("prGeneralTab")) + 1);
      assert.ok(total >= 4, `several matches: ${total}`);
      assert.strictEqual(
        countOf(t("prGeneralTab")) + countOf(t("journeyValidation")),
        total,
        `the tabs count every match: ${typed.tabs.join(" | ")}`,
      );
      assert.ok(
        typed.shownMarks >= 4,
        `highlights on screen: ${typed.shownMarks}`,
      );
      assert.strictEqual(typed.activeShown, true);
      assert.strictEqual(
        typed.barShown,
        true,
        "the search bar stays on screen",
      );
      assert.strictEqual(typed.closedAroundMatch, 0);
      assert.ok(typed.openSections > before.openSections, "a section opened");
      assert.ok(
        typed.tabs.some(
          (tab: string) =>
            /\(\d+\)$/.test(tab) && tab.startsWith(t("journeyValidation")),
        ),
        `the Validation tab counts its matches: ${typed.tabs.join(" | ")}`,
      );
      // The picture of the documentation: the window back at its top, so the tabs show their
      // number of matches above the highlights
      await inWebview(`
        const content = deepAll(panelDocument, ".slds-modal__content")[0];
        if (!content) { return null; }
        content.scrollTop = 0;
        return true;
      `);
      await sleep(600);
      await cleanChrome();
      await captureStable("pipeline-pr-view-search");

      // Enter goes through every tab, and comes back to the first match: each match counted
      // was highlighted once its tab was shown
      await driver.press(enter);
      await sleep(600);
      assert.strictEqual(
        (await searchState()).position,
        `${(start % total) + 1} / ${total}`,
      );
      for (let step = 1; step < total; step++) {
        await driver.press(enter);
        await sleep(500);
      }
      const round = await searchState();
      assert.strictEqual(round.position, `${start} / ${total}`);
      // Scrolling to each match never took the bar off the screen
      assert.strictEqual(
        round.barShown,
        true,
        "the search bar stays on screen",
      );
      assert.strictEqual(round.marks, total);

      // The filter: the Code Quality tab has no match, and says so
      const filtered = await inWebview(`
        const toggle = deepAll(panelDocument, "lightning-button-icon-stateful.pr-search-filter")[0];
        const tab = deepAll(panelDocument, 'a[role="tab"][data-tab-value="megalinter"]')[0];
        if (!toggle || !tab) { return null; }
        deepAll(toggle.shadowRoot || toggle, "button")[0].click();
        tab.click();
        return true;
      `);
      assert.strictEqual(filtered, true);
      await sleep(1000);
      assert.strictEqual((await searchState()).noMatchInTab, true);

      // Escape: nothing highlighted, the sections the search opened closed again
      await clickInPanel(".slds-modal__title");
      await driver.press(ctrlF);
      await sleep(400);
      await driver.press(escape);
      await sleep(800);
      const cleared = await searchState();
      assert.strictEqual(cleared.barOpen, false, "Escape closes the bar");
      assert.strictEqual(cleared.marks, 0);
      assert.strictEqual(cleared.openSections, before.openSections);
      assert.strictEqual(cleared.modalOpen, true);

      // The search button of the header opens the bar, its close button closes it
      const clickIn = (selector: string): Promise<any> =>
        inWebview(`
          const host = deepAll(panelDocument, ${JSON.stringify(selector)})[0];
          const button = host && deepAll(host.shadowRoot || host, "button")[0];
          if (!button) { return null; }
          button.click();
          return true;
        `);
      assert.strictEqual(await clickIn(".modal-search-toggle"), true);
      await sleep(600);
      assert.strictEqual(
        (await searchState()).barOpen,
        true,
        "the search button opens the bar",
      );
      assert.strictEqual(
        await clickIn("lightning-button-icon.pr-search-close"),
        true,
      );
      await sleep(600);
      assert.strictEqual(
        (await searchState()).barOpen,
        false,
        "the close button closes the bar",
      );

      // The window closed: Ctrl+F is the find bar of VS Code again
      await inWebview(`
        const close = deepAll(panelDocument, "button.slds-modal__close")[0];
        if (!close) { return null; }
        close.click();
        return true;
      `);
      await sleep(1000);
      await clickInPanel(".hardis-page-title");
      await driver.press(ctrlF);
      await sleep(800);
      assert.strictEqual(await findBarShown(), true);
      await driver.press(escape);
    } finally {
      checkoutWorkspaceBranch("integration");
    }
  });

  // A post-deployment action failed after a merge (training Lab 3.3 part 3):
  // the Deployment Actions tab with the status of each action and the menu of
  // a failed one, Retry as its command runs (Mark as done runs in the
  // background, with no panel to capture), and the editor
  // of an action moved to a fix Pull Request. Only in the action recovery
  // variant of the run.
  test("action recovery", async function () {
    if (!ACTION_RECOVERY_VARIANT || !shouldTake("action-recovery")) {
      this.skip();
    }
    checkoutWorkspaceBranch("integration");
    await shootPanel(panelManager, {
      name: "action-recovery-pipeline",
      command: "vscode-sfdx-hardis.showPipeline",
      lwcId: "s-pipeline",
      ready: pipelineFullyLoaded,
      settleMs: 9000,
      force: true,
    });
    await sleep(1000);
    await clickBranchNode(MODAL_BRANCH);
    await sleep(2500);
    await click(958, 227); // "Deployment Actions" tab of the modal
    // The statuses come from the mocked CLI after the tab is filled
    await sleep(6000);
    await cleanChrome();
    await captureStable("pipeline-branch-modal-actions-failed");
    if (ACTION_RECOVERY_MENU.x > 0) {
      await click(ACTION_RECOVERY_MENU.x, ACTION_RECOVERY_MENU.y);
      await sleep(1200);
      await captureStable("pipeline-branch-modal-actions-failed-menu");
    }

    // Retry, as the row menu runs it
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    await sleep(400);
    const asked = trackAskedPrompts();
    const runPanelId = await runCommandAndWaitForPanel(
      panelManager,
      "sf hardis:project:action:run --pr 71 --action-id 7d1e4b90-3c2a-4f5e-8a6b-062000000001 --org-branch integration",
    );
    const runPanel = panelManager.getPanel(runPanelId);
    await waitFor(() => asked("value"), 30000, "next actions prompt");
    await sleep(1500);
    runPanel.simulateWebviewMessage({ type: "submit", data: { value: "one" } });
    await sleep(3500);
    await cleanChrome();
    await capture("action-run-prompts");

    // The fix Pull Request: its Deployment Actions tab, then the editor of the
    // moved action, which says where it comes from
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    await sleep(400);
    checkoutWorkspaceBranch("training/mate-us-062-crew-leads-fix");
    try {
      await shootPanel(panelManager, {
        name: "pipeline-pr-actions-moved",
        command: "vscode-sfdx-hardis.showPipeline",
        lwcId: "s-pipeline",
        ready: pipelineFullyLoaded,
        settleMs: 9000,
        force: true,
        commandArgs: PIPELINE_ACTIONS_DEEP_LINK,
      });
      if (ACTION_RECOVERY_MOVED_LABEL.x > 0) {
        await click(
          ACTION_RECOVERY_MOVED_LABEL.x,
          ACTION_RECOVERY_MOVED_LABEL.y,
        );
        await sleep(1500);
        await captureStable("pipeline-edit-action-moved");
      }
    } finally {
      checkoutWorkspaceBranch("integration");
    }
  });

  // Promotion branches, for
  // docs/salesforce-devops-promotion-branches.md. Only in the promotion variant
  // of the run:
  //   SFDX_HARDIS_DOC_SCREENSHOTS_PROMOTION=true \
  //   SFDX_HARDIS_DOC_SCREENSHOTS_DIR=doc-screenshots/promotion \
  //   yarn screenshots promotion
  test("promotion branches", async function () {
    if (!PROMOTION_VARIANT || !shouldTake("promotion")) {
      this.skip();
    }
    // The diagram, with the open promotion drawn on the uat -> preprod arrow
    await shootPanel(panelManager, {
      name: "promotion-pipeline",
      command: "vscode-sfdx-hardis.showPipeline",
      lwcId: "s-pipeline",
      ready: pipelineFullyLoaded,
      settleMs: 9000,
      force: true,
    });
    // Window of uat: the User Stories waiting there, with the checkbox column
    // and the "Create promotion" button the release manager uses
    await sleep(1000);
    await clickBranchNode("uat");
    await sleep(2500);
    await cleanChrome();
    for (const row of PROMOTION_TICKED_ROWS) {
      await click(row.x, row.y);
    }
    await sleep(1200);
    await captureStable("promotion-branch-modal");
    await click(PROMOTION_MODAL_CLOSE.x, PROMOTION_MODAL_CLOSE.y);
    await sleep(1500);
    // Modal of the promotion Pull Request itself, on its Deployment Actions
    // tab: the actions declared on the User Stories it carries, read-only.
    // Opened from the promotion branch through the deep link of
    // hardis:work:save, so no coordinate is involved.
    checkoutWorkspaceBranch(PROMOTION_BRANCH);
    try {
      await shootPanel(panelManager, {
        name: "promotion-pr-modal",
        command: "vscode-sfdx-hardis.showPipeline",
        lwcId: "s-pipeline",
        ready: pipelineFullyLoaded,
        settleMs: 9000,
        force: true,
        commandArgs: PIPELINE_ACTIONS_DEEP_LINK,
      });
    } finally {
      checkoutWorkspaceBranch("integration");
    }
    // Danger Zone of the Pipeline Settings, where the two project settings of
    // the feature are switched on
    await shootPanel(panelManager, {
      name: "promotion-settings",
      command: "vscode-sfdx-hardis.showPipelineConfig",
      commandArgs: [null, "Danger Zone"],
      lwcId: "s-pipeline-config",
      settleMs: 3500,
      force: true,
    });
    // The same tab scrolled to Allowed promotion steps: Detect manual
    // cherry-picks sits between the two settings, so one capture cannot show
    // the tab text, the first setting and the row of the second one
    await shootPanel(panelManager, {
      name: "promotion-settings-2",
      command: "vscode-sfdx-hardis.showPipelineConfig",
      commandArgs: [null, "Danger Zone"],
      lwcId: "s-pipeline-config",
      settleMs: 3500,
      clicks: [{ x: 1100, y: 500, scroll: -4 }],
      force: true,
    });
  });

  // Major branch deployment check, for
  // docs/salesforce-devops-setup-major-branch-check.md. Only in the major
  // branch check variant of the run, which gives each major branch a check in
  // another state (majorBranchCheckFixture in src/test/runUiTest.ts):
  //   SFDX_HARDIS_DOC_SCREENSHOTS_MAJOR_BRANCH_CHECK=true \
  //   SFDX_HARDIS_DOC_SCREENSHOTS_DIR=doc-screenshots/major-branch-check \
  //   yarn screenshots major-branch-check
  test("major branch deployment check", async function () {
    if (!MAJOR_BRANCH_CHECK_VARIANT || !shouldTake("major-branch-check")) {
      this.skip();
    }
    // The diagram: the five states of a branch node, and the legend line
    await shootPanel(panelManager, {
      name: "major-branch-check-pipeline",
      command: "vscode-sfdx-hardis.showPipeline",
      lwcId: "s-pipeline",
      ready: pipelineFullyLoaded,
      settleMs: 9000,
      force: true,
    });
    // Window of preprod: its last check failed and is older than the validity.
    await sleep(1000);
    await clickBranchNode("preprod");
    await sleep(2500);
    // The check is the last tab of the window (the last role="tab" element is
    // the overflow menu of the tab bar, so the tab is found by its value)
    await inWebview(`
      const tab = deepAll(
        panelDocument,
        'a[role="tab"][data-tab-value="majorBranchCheck"]',
      )[0];
      if (!tab) {
        return null;
      }
      tab.click();
      return true;
    `);
    await sleep(1000);
    await cleanChrome();
    await captureStable("major-branch-check-modal");
    await click(PROMOTION_MODAL_CLOSE.x, PROMOTION_MODAL_CLOSE.y);
    await sleep(1000);
    // Deployment section of the Pipeline Settings, where the two settings of
    // the feature live
    await shootPanel(panelManager, {
      name: "major-branch-check-settings",
      command: "vscode-sfdx-hardis.showPipelineConfig",
      commandArgs: [null, "Deployment"],
      lwcId: "s-pipeline-config",
      settleMs: 3500,
      force: true,
    });
    // They come last in the section: brought into view, then captured again
    const scrolled = await inWebview(`
      const label = deepAll(panelDocument, ".hardis-field-label").find((element) =>
        /major branch deployment check/i.test(element.textContent || ""),
      );
      if (!label) {
        return null;
      }
      label.scrollIntoView({ block: "center" });
      return true;
    `);
    if (scrolled) {
      await sleep(800);
      await captureStable("major-branch-check-settings");
    }
  });

  // Development orgs list, for docs/salesforce-devops-dev-orgs.md. Only in the
  // dev orgs variant of the run, whose mocked CLI answers four development orgs
  // (devOrgsFixture in src/test/runUiTest.ts):
  //   SFDX_HARDIS_DOC_SCREENSHOTS_DEV_ORGS=true \
  //   SFDX_HARDIS_DOC_SCREENSHOTS_DIR=doc-screenshots/dev-orgs \
  //   yarn screenshots dev-orgs
  test("development orgs", async function () {
    if (!DEV_ORGS_VARIANT || !shouldTake("dev-orgs")) {
      this.skip();
    }
    // The pipeline opens on the feature branches: the switch of the header
    // shows the major branches with every development org instead
    await shootPanel(panelManager, {
      name: "dev-orgs-feature-branches",
      command: "vscode-sfdx-hardis.showPipeline",
      lwcId: "s-pipeline",
      ready: (data: any) =>
        // The list is read in the background, after the first draw: wait for the orgs (the
        // empty list variant waits out the timeout and captures its empty lists)
        pipelineFullyLoaded(data) &&
        (data?.pipelineData?.devOrgs || []).length > 0,
      settleMs: 9000,
      force: true,
    });
    const switched = await inWebview(`
      const button = deepAll(
        panelDocument,
        ".pipeline-view-switch button",
      )[2];
      if (!button) {
        return null;
      }
      button.click();
      return true;
    `);
    if (!switched) {
      console.log("      [shot] dev-orgs-pipeline: view switch not found");
      return;
    }
    await sleep(3000);
    // The list arrives in the background after the first draw: unless the run
    // serves an empty list, wait until the webview has drawn an org (not only empty lists)
    const expectsOrgs =
      process.env.SFDX_HARDIS_DOC_SCREENSHOTS_DEV_ORGS_EMPTY !== "true";
    for (let attempt = 0; expectsOrgs && attempt < 90; attempt++) {
      const drawn = await inWebview(`
        return (
          deepAll(panelDocument, '[data-list-action="devOrg"]').length > 0
        );
      `);
      if (drawn) {
        break;
      }
      await sleep(1000);
    }
    await cleanChrome();
    await captureStable("dev-orgs-pipeline");
    // Details window of the sandbox missing three Pull Requests. Its row is
    // found by the id of the org, since the order depends on the fixture
    const opened = await inWebview(`
      const row = deepAll(
        panelDocument,
        '[data-list-action="devOrg"]',
      ).find((element) => element.dataset.listKey === "${DEV_ORG_NODE}");
      if (!row) {
        return null;
      }
      row.click();
      return true;
    `);
    if (opened) {
      await sleep(2500);
      await cleanChrome();
      await captureStable("dev-orgs-details");
      // Its Edit form: the owner, the users, the tags of the project and the default org
      const editing = await inWebview(`
        const button = deepAll(panelDocument, "s-dev-org-details lightning-button")
          .concat(deepAll(panelDocument, "lightning-button"))
          .find((element) => element.iconName === "utility:edit");
        if (!button) {
          return null;
        }
        button.click();
        return true;
      `);
      if (editing) {
        await sleep(1200);
        await captureStable("dev-orgs-edit");
        // The same form registers an org, from the + of a list
        await inWebview(`
          deepAll(panelDocument, ".slds-modal__close")[0].click();
          return true;
        `);
        await sleep(800);
        await inWebview(`
          deepAll(panelDocument, '[data-list-action="addDevOrg"]').pop().dispatchEvent(
            new MouseEvent("click", { bubbles: true }));
          return true;
        `);
        await sleep(4000);
        await captureStable("dev-orgs-register");
      } else {
        console.log("      [shot] dev-orgs-edit: Edit button not found");
      }
    } else {
      console.log("      [shot] dev-orgs-details: dev org node not found");
    }
    // The chip of the Pull Requests an org misses opens its backpromote. What
    // a pointer reaches at the center of the chip is clicked, so a label that
    // does not take pointer events fails here rather than for a user.
    await inWebview(`
      const close = deepAll(panelDocument, ".slds-modal__close")[0];
      if (close) {
        close.click();
      }
      return true;
    `);
    await sleep(1000);
    const chipClick = await inWebview(`
      const chip = deepAll(panelDocument, ".hardis-chip-backpromote")[0];
      if (!chip) {
        return "no chip";
      }
      const box = chip.getBoundingClientRect();
      // elementFromPoint stops at a shadow host: walk down the shadow roots
      const x = box.left + box.width / 2;
      const y = box.top + box.height / 2;
      let hit = panelDocument.elementFromPoint(x, y);
      while (hit && hit.shadowRoot) {
        const inner = hit.shadowRoot.elementFromPoint(x, y);
        if (!inner || inner === hit) {
          break;
        }
        hit = inner;
      }
      if (!hit || !hit.closest(".hardis-chip-backpromote")) {
        return "chip not reachable: " + (hit ? hit.tagName : "nothing");
      }
      hit.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      return "clicked";
    `);
    console.log(`      [shot] dev-orgs chip: ${chipClick}`);
    try {
      await waitFor(
        () => panelManager.getPanel("s-backpromote"),
        20000,
        "backpromote panel",
      );
      console.log("      [shot] dev-orgs chip: Backpromote panel opened");
    } catch (error) {
      console.log(`      [shot] dev-orgs chip: ${(error as Error).message}`);
    }
  });

  // The command the Create promotion button runs, captured at the conflict
  // question and at the end of the run: the scenario comes from the mocked CLI
  // (DOCS_SCENARIOS in test/fixtures/sf-shim/sf-mock.js) and names the stories
  // of the current fixture universe. A lab compares the questions with the ones
  // it gets, so the panel has to replay the real command, never a stand-in.
  test("command runner (promotion create)", async function () {
    if (!PROMOTION_VARIANT || !shouldTake("promotion-create")) {
      this.skip();
    }
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    await sleep(400);
    const asked = trackAskedPrompts();
    const panelId = await runCommandAndWaitForPanel(
      panelManager,
      universeSetting("promotionCreateCommand") ||
        "sf hardis:project:promotion:create --source-branch uat --target-branch preprod --pull-requests 113,115",
    );
    const panel = panelManager.getPanel(panelId);
    // The panel passed the ticked stories, the command asks to confirm them:
    // what the prompt pre-fills is what the button ticked, and the answer is
    // the commits of those stories, read from the scenario the mock replays
    await waitFor(() => asked("pullRequests"), 30000, "selection prompt");
    await sleep(1500);
    await cleanChrome();
    await capture("promotion-create-select");
    panel.simulateWebviewMessage({
      type: "submit",
      data: { pullRequests: promotionSelectedCommits() },
    });
    // One cherry-pick conflicts: the four answers, the recommended one first
    await waitFor(() => asked("conflict"), 30000, "conflict prompt");
    await sleep(1500);
    await cleanChrome();
    // A long candidate list leaves the panel scrolled up, and the four answers
    // below the fold: turn the wheel down to the question, then park the
    // pointer on the header so that no answer is drawn hovered
    for (let step = 0; step < 6; step++) {
      await click(1100, 500, { scroll: -30 });
    }
    await click(1100, 70, { scroll: -1 });
    // Seven answers make the list of answers scroll on its own, and the wheel
    // above lands on it: bring it back to its top, where the recommended
    // answer the lab asks for is
    // null from a webview without the list, so the command panel is asked too
    await inWebview(`
      const lists = deepAll(panelDocument, ".hardis-option-list");
      for (const list of lists) {
        list.scrollTop = 0;
      }
      return lists.length > 0 ? true : null;
    `);
    await sleep(1000);
    await capture("promotion-create-conflict");
    panel.simulateWebviewMessage({
      type: "submit",
      data: { conflict: "commit-with-markers-all" },
    });
    await waitFor(
      () => panelManager.getPanel(panelId)?.commandStatus === "completed",
      60000,
      "promotion create to complete",
    );
    await captureBottomOfPage("promotion-create-completed");
  });

  // A file the promotion committed with its conflict markers, open in the
  // editor: the built-in merge-conflict extension draws the Accept Current /
  // Accept Incoming / Accept Both code lenses over each block, which is the
  // by-hand route of solving a promotion conflict. The files come from the
  // universe fixture (promotion-conflict/ next to its universe.json), committed
  // on the promotion branch of the workspace for the shot and gone with it.
  test("promotion conflict editor", async function () {
    if (!PROMOTION_VARIANT || !shouldTake("promotion-conflict")) {
      this.skip();
    }
    const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    if (!workspaceRoot) {
      throw new Error("No workspace folder to write the conflicted file in");
    }
    const conflictFile =
      universeSetting("promotionConflictFile") ||
      "force-app/main/default/layouts/Contract-Contract Layout.layout-meta.xml";
    const sampleDir = process.env.SF_MOCK_UNIVERSE_DIR
      ? path.join(process.env.SF_MOCK_UNIVERSE_DIR, "promotion-conflict")
      : "";
    const gitIn = (args: string[]) =>
      execFileSync("git", args, { cwd: workspaceRoot, stdio: "pipe" });
    checkoutWorkspaceBranch(PROMOTION_BRANCH);
    try {
      const target = path.join(workspaceRoot, conflictFile);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      if (sampleDir && fs.existsSync(sampleDir)) {
        fs.cpSync(sampleDir, workspaceRoot, { recursive: true });
      } else {
        // The base universe: the same shape on a MyCompany-CRM layout
        fs.writeFileSync(target, DEFAULT_CONFLICT_SAMPLE, "utf8");
      }
      gitIn(["add", "-A"]);
      gitIn([
        "commit",
        "-q",
        "--no-gpg-sign",
        "-m",
        "CRM-1012 Service appointment scheduler (#115)",
      ]);
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      await sleep(400);
      const document = await vscode.workspace.openTextDocument(target);
      const editor = await vscode.window.showTextDocument(document, {
        preview: false,
      });
      // The first conflict block in the middle of the editor, its code lenses
      // in view
      const firstMarker = document
        .getText()
        .split("\n")
        .findIndex((line) => line.startsWith("<<<<<<< "));
      const anchor = Math.max(0, firstMarker);
      editor.revealRange(
        new vscode.Range(anchor, 0, anchor + 14, 0),
        vscode.TextEditorRevealType.InCenter,
      );
      await sleep(3500);
      await cleanChrome();
      await captureStable("promotion-conflict-editor");
    } finally {
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      await sleep(300);
      checkoutWorkspaceBranch("integration");
    }
  });

  // One screenshot of the "Edit Deployment Action" editor per action type,
  // pre-filled from the PR #128 fixture actions
  // (test/fixtures/doc-screenshots-project/scripts/actions/.sfdx-hardis.128.yml).
  // Feeds the docs images screenshot-deployment-action-<type>.jpg of
  // salesforce-devops-work-on-user-story-deployment-actions.md.
  // "pipeline-action-editors" takes them all. A single editor is taken by its
  // own name (ex: "pipeline-edit-action-run-batch"), which is much shorter.
  test("pipeline: deployment action editors", async function () {
    const requestedEditors = ONLY.filter((name) =>
      name.startsWith("pipeline-edit-action-"),
    );
    const takeAllEditors = shouldTake("pipeline-action-editors");
    if (!takeAllEditors && requestedEditors.length === 0) {
      this.skip();
    }
    // Rows of the Deployment Actions tab of the PR modal, in display order
    // editY: y of the Edit button of the read-only details view, which
    // depends on the height of the modal (one height per action type)
    // scrollToText: the editor of a long setting is scrolled until the first text that starts
    // with it is at the top of the modal, so the image shows the fields of its first item
    const ACTION_EDITOR_SHOTS: Array<{
      name: string;
      row: number;
      editY: number;
      scrollToText?: string;
    }> = [
      { name: "pipeline-edit-action-command", row: 0, editY: 672 },
      { name: "pipeline-edit-action-data", row: 1, editY: 671 },
      {
        name: "pipeline-edit-action-remove-packagexml-items",
        row: 2,
        editY: 696,
      },
      { name: "pipeline-edit-action-apex", row: 3, editY: 671 },
      { name: "pipeline-edit-action-schedule-batch", row: 4, editY: 740 },
      { name: "pipeline-edit-action-publish-community", row: 5, editY: 671 },
      { name: "pipeline-edit-action-manual", row: 6, editY: 714 },
      // The two last actions of the fixture restrict their target orgs, so
      // their editor also shows the branch selector (taller modal)
      { name: "pipeline-edit-action-target-orgs-include", row: 7, editY: 796 },
      { name: "pipeline-edit-action-target-orgs-exclude", row: 8, editY: 796 },
      // A custom function type: the form below the common fields is built from
      // the inputs the function declares, so the modal is taller again
      { name: "pipeline-edit-action-custom-function", row: 9, editY: 796 },
      // Appended last in the fixture, so that the rows above keep their position
      { name: "pipeline-edit-action-run-batch", row: 10, editY: 714 },
      // A Browserforce setting, appended after it, with the catalog of DOC_BROWSERFORCE_CATALOG
      // served as an installed Browserforce. editY 0: the Edit button is clicked by its text
      { name: "pipeline-edit-action-browser", row: 11, editY: 0 },
      // Appended after it: the User Access Policies type, then two more Browser actions, the
      // userAccessPolicies setting (run a policy on new users only) and the picklists setting
      // (change the API name of a picklist value)
      { name: "pipeline-edit-action-user-access-policy", row: 12, editY: 0 },
      {
        name: "pipeline-edit-action-browser-user-access-policies",
        row: 13,
        editY: 0,
        scrollToText: "Cannot be undone",
      },
      {
        name: "pipeline-edit-action-browser-picklists",
        row: 14,
        editY: 0,
        scrollToText: "Item 1",
      },
    ];
    // A universe whose Pull Request declares its actions in another order says
    // so, because these shots are taken by row position. The names are the shot
    // names without their "pipeline-edit-action-" prefix.
    const declaredOrder = (universeSetting("actionEditorOrder") || "")
      .split(",")
      .map((name) => name.trim())
      .filter(Boolean);
    const rowOf = (shot: { name: string; row: number }) => {
      if (declaredOrder.length === 0) {
        return shot.row;
      }
      const index = declaredOrder.indexOf(
        shot.name.replace("pipeline-edit-action-", ""),
      );
      return index === -1 ? shot.row : index;
    };
    // Label of the first action, and the height of a row, two zoom levels out. The window
    // shows the first nine rows: the last ones are reached by scrolling the list to its end,
    // where the last row sits at LAST_ROW_SCROLLED_Y
    const FIRST_ROW_CENTER_Y = 299;
    const ROW_STEP = 53.8;
    const VISIBLE_ROWS = 9;
    const LAST_ROW_INDEX = 14;
    const LAST_ROW_SCROLLED_Y = 805;
    // Clicking the action label opens its editor
    const EDIT_BUTTON_X = 520;
    // The actions belong to the feature pull request of the fixture branch
    checkoutWorkspaceBranch(FEATURE_BRANCH);
    // Zoomed out two levels, like the other modal shots: the editors of every
    // type fit in the window and the published images are crops of the modal
    await vscode.commands.executeCommand("workbench.action.zoomOut");
    await vscode.commands.executeCommand("workbench.action.zoomOut");
    await sleep(800);
    const uninstallBrowserforce = installFakeBrowserforce(
      DOC_BROWSERFORCE_CATALOG,
    );
    try {
      const editorShots = takeAllEditors
        ? ACTION_EDITOR_SHOTS
        : ACTION_EDITOR_SHOTS.filter((shot) =>
            requestedEditors.includes(shot.name),
          );
      for (const shot of editorShots) {
        if (!takeAllEditors) {
          // Recorded as the gate of this image, so it can be asked for alone again
          currentGate = shot.name;
        }
        // Reload the panel for each editor, straight on the Deployment Actions
        // tab of the pull request modal (deep link of hardis:work:save):
        // closing all editors resets every modal state, which is more robust
        // than clicking per-type Cancel buttons whose position depends on the
        // editor height
        await shootPanel(panelManager, {
          name: "pipeline-action-editors-base",
          command: "vscode-sfdx-hardis.showPipeline",
          lwcId: "s-pipeline",
          ready: pipelineFullyLoaded,
          settleMs: 8000,
          force: true,
          commandArgs: PIPELINE_ACTIONS_DEEP_LINK,
        });
        const row = rowOf(shot);
        if (row < VISIBLE_ROWS) {
          await click(
            EDIT_BUTTON_X,
            Math.round(FIRST_ROW_CENTER_Y + row * ROW_STEP),
          );
        } else {
          await click(1100, 600, { scroll: -30 });
          await sleep(800);
          await click(
            EDIT_BUTTON_X,
            Math.round(LAST_ROW_SCROLLED_Y - (LAST_ROW_INDEX - row) * ROW_STEP),
          );
        }
        await sleep(1800);
        // Switch the read-only details view to the editable form: the published
        // screenshots must show the values inside editable fields
        if (shot.editY > 0) {
          await click(1360, shot.editY); // "Edit" button of the details view
        } else {
          await inWebview(`
            const action = deepAll(panelDocument, "s-deployment-action")[0];
            const edit = action && deepAll(action.shadowRoot || action, "button").find(
              (button) => (button.textContent || "").trim() === "Edit" && button.offsetParent !== null,
            );
            if (!edit) { return null; }
            edit.click();
            return true;
          `);
        }
        await sleep(1500);
        if (shot.scrollToText) {
          await inWebview(`
            const action = deepAll(panelDocument, "s-deployment-action")[0];
            if (!action) { return null; }
            const target = deepAll(action.shadowRoot || action, "*").find(
              (element) =>
                element.children.length === 0 &&
                element.offsetParent !== null &&
                (element.textContent || "").trim().startsWith(${JSON.stringify(shot.scrollToText)}),
            );
            if (!target) { return null; }
            target.scrollIntoView({ block: "start" });
            return true;
          `);
          await sleep(800);
        }
        await captureStable(shot.name);
      }
    } finally {
      uninstallBrowserforce();
      await vscode.commands.executeCommand("workbench.action.zoomIn");
      await vscode.commands.executeCommand("workbench.action.zoomIn");
      await sleep(800);
      checkoutWorkspaceBranch("integration");
    }
  });

  // The editor of a Browser deployment action over every setting of a real Browserforce catalog,
  // to look at each form: never part of a run without names, as it takes many images. The
  // catalog is the JSON of `sf browserforce plugins list --json` (or its result), named by
  // SFDX_HARDIS_DOC_SCREENSHOTS_BROWSERFORCE_CATALOG; the run serves it as the cache of an
  // installed Browserforce 7.0.0, so the editor finds it without the plugin:
  //   SFDX_HARDIS_DOC_SCREENSHOTS_BROWSERFORCE_CATALOG=/tmp/catalog.json \
  //   SFDX_HARDIS_DOC_SCREENSHOTS_DIR=/tmp/browserforce-shots \
  //   yarn screenshots browserforce-settings
  // SFDX_HARDIS_DOC_SCREENSHOTS_BROWSERFORCE_ONLY=key1,key2 limits the settings captured, and
  // SFDX_HARDIS_DOC_SCREENSHOTS_THEME=dark takes them in the dark theme.
  test("browserforce settings", async function () {
    if (!ONLY.includes("browserforce-settings")) {
      this.skip();
    }
    currentGate = "browserforce-settings";
    const catalogFile =
      process.env.SFDX_HARDIS_DOC_SCREENSHOTS_BROWSERFORCE_CATALOG || "";
    if (!catalogFile || !fs.existsSync(catalogFile)) {
      console.log(
        "      [shot] browserforce-settings: set SFDX_HARDIS_DOC_SCREENSHOTS_BROWSERFORCE_CATALOG",
      );
      this.skip();
    }
    const raw = JSON.parse(fs.readFileSync(catalogFile, "utf8"));
    const catalog = raw.result || raw;
    const onlySettings = (
      process.env.SFDX_HARDIS_DOC_SCREENSHOTS_BROWSERFORCE_ONLY || ""
    )
      .split(",")
      .map((key) => key.trim())
      .filter(Boolean);
    const deprecatedKeys = (catalog.deprecatedSettings || []).map(
      (setting: any) => setting.path,
    );
    const settingKeys: string[] = (catalog.plugins || [])
      .map((plugin: any) => plugin.key)
      .filter((key: string) => !deprecatedKeys.includes(key))
      .filter(
        (key: string) =>
          onlySettings.length === 0 || onlySettings.includes(key),
      );
    const uninstallBrowserforce = installFakeBrowserforce(catalog);

    // Runs in the webview, with `editor` the setting editor shown
    const inEditor = (body: string) =>
      inWebview(`
        const editor = deepAll(panelDocument, "s-browserforce-setting-editor").find(
          (element) => element.offsetParent !== null || element.getClientRects().length > 0,
        );
        if (!editor) { return null; }
        const inside = (selector) => deepAll(editor.shadowRoot || editor, selector);
        ${body}
      `);
    // The scrolling body of the modal: the first ancestor of the editor that scrolls
    const FIND_SCROLLER = `
      let scroller = editor;
      while (scroller && !/(auto|scroll)/.test(getComputedStyle(scroller).overflowY)) {
        scroller = scroller.parentElement || (scroller.getRootNode && scroller.getRootNode().host) || null;
      }
    `;
    const scrollTo = (selector: string) =>
      inEditor(`
        const target = inside(${JSON.stringify(selector)})[0];
        if (!target) { return null; }
        target.scrollIntoView({ block: "start" });
        return true;
      `);
    const scrollDown = () =>
      inEditor(`
        ${FIND_SCROLLER}
        if (!scroller) { return null; }
        const before = scroller.scrollTop;
        scroller.scrollTop = before + Math.round(scroller.clientHeight * 0.85);
        return scroller.scrollTop > before + 2;
      `);
    const clickInEditor = (selector: string, text = "", nth = 0) =>
      inEditor(`
        const target = inside(${JSON.stringify(selector)}).filter(
          (element) => ${JSON.stringify(text)} === "" || (element.textContent || "").trim() === ${JSON.stringify(text)},
        )[${nth}];
        if (!target) { return null; }
        target.scrollIntoView({ block: "center" });
        target.click();
        return true;
      `);
    // Types into the n-th visible native input matching the selector, as a user does
    const typeInEditor = (selector: string, index: number, value: string) =>
      inEditor(`
        const inputs = inside(${JSON.stringify(selector)}).filter((element) => element.offsetParent !== null);
        const input = inputs[${index}];
        if (!input) { return null; }
        input.scrollIntoView({ block: "center" });
        input.focus();
        input.value = ${JSON.stringify(value)};
        input.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
        input.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
        return true;
      `);
    const selectSetting = (key: string) =>
      inEditor(`
        const picker = inside("s-typeahead")[0];
        if (!picker) { return null; }
        picker.dispatchEvent(new CustomEvent("change", { detail: { value: ${JSON.stringify(key)} } }));
        return true;
      `);
    // The details of the Browser action of the fixture, in view mode
    const openBrowserDetails = async () => {
      await shootPanel(panelManager, {
        name: "browserforce-settings-base",
        command: "vscode-sfdx-hardis.showPipeline",
        lwcId: "s-pipeline",
        ready: pipelineFullyLoaded,
        settleMs: 8000,
        force: true,
        commandArgs: PIPELINE_ACTIONS_DEEP_LINK,
      });
      const opened = await inWebview(`
        const label = deepAll(panelDocument, "button.da-label").find((button) =>
          /compact density/i.test(button.textContent || ""),
        );
        if (!label) { return null; }
        label.scrollIntoView({ block: "center" });
        label.click();
        return true;
      `);
      if (!opened) {
        throw new Error("No Browser action in the Deployment Actions tab");
      }
      await sleep(1500);
    };
    const openBrowserEditor = async () => {
      await openBrowserDetails();
      const edited = await inWebview(`
        const action = deepAll(panelDocument, "s-deployment-action")[0];
        if (!action) { return null; }
        const edit = deepAll(action.shadowRoot || action, "button").find(
          (button) => (button.textContent || "").trim() === "Edit" && button.offsetParent !== null,
        );
        if (!edit) { return null; }
        edit.click();
        return true;
      `);
      if (!edited) {
        throw new Error("No Edit button in the details of the Browser action");
      }
      await waitFor(
        async () =>
          (await inEditor(
            `return inside("s-typeahead").length > 0 && !inside("s-typeahead")[0].disabled ? true : null;`,
          )) === true,
        30000,
        "the Browserforce catalog in the editor",
      );
      await sleep(800);
    };
    // Every page of the form of the setting shown, from its title down
    const captureForm = async (name: string) => {
      await scrollTo(".bfe-setting-head");
      await sleep(400);
      await captureStable(`${name}-1`, { attempts: 3, intervalMs: 500 });
      for (let page = 2; page <= 15; page++) {
        if ((await scrollDown()) !== true) {
          break;
        }
        await sleep(400);
        await captureStable(`${name}-${page}`, {
          attempts: 3,
          intervalMs: 500,
        });
      }
    };

    checkoutWorkspaceBranch(FEATURE_BRANCH);
    await vscode.commands.executeCommand("workbench.action.zoomOut");
    await vscode.commands.executeCommand("workbench.action.zoomOut");
    await sleep(800);
    try {
      // View mode: the fields of the setting, read-only, the JSON on demand, and the line that
      // says the settings are loading
      await openBrowserDetails();
      await waitFor(
        async () =>
          (await inEditor(
            `return inside(".bfe-setting-head").length > 0 ? true : null;`,
          )) === true,
        30000,
        "the Browserforce setting in view mode",
      );
      await sleep(800);
      await scrollTo(".bfe-setting-head");
      await sleep(400);
      await captureStable("bf-view-1-form", { attempts: 3, intervalMs: 500 });
      await inEditor(`
        const toggle = inside("input[type=checkbox]").find((input) => input.offsetParent !== null && !input.disabled);
        if (!toggle) { return null; }
        toggle.click();
        return true;
      `);
      await sleep(600);
      await scrollTo(".bfe-setting-head");
      await captureStable("bf-view-2-json", { attempts: 3, intervalMs: 500 });
      await inEditor(`
        editor.catalogState = null;
        editor.catalogLoading = true;
        return true;
      `);
      await sleep(600);
      await captureStable("bf-view-3-loading", {
        attempts: 3,
        intervalMs: 500,
      });

      await openBrowserEditor();
      // The loading state of the Setting picker, as the editor shows it while the catalog loads
      await inEditor(`
        editor.catalogState = null;
        editor.catalogLoading = true;
        return true;
      `);
      await sleep(600);
      await captureStable("bf-00-loading", { attempts: 3, intervalMs: 500 });

      // Every setting of the catalog
      await openBrowserEditor();
      for (const [index, key] of settingKeys.entries()) {
        await selectSetting(key);
        await sleep(900);
        await captureForm(`bf-${String(index + 1).padStart(2, "0")}-${key}`);
      }

      // A field read from an ENV variable, then a name refused inline
      await selectSetting("companyInformation");
      await sleep(800);
      await clickInEditor("button.bfe-variable-switch");
      await sleep(600);
      await scrollTo(".bfe-setting-head");
      await captureStable("bf-zz-env-variable", {
        attempts: 3,
        intervalMs: 500,
      });
      await typeInEditor("input[type=text]", 1, "1bad name");
      await sleep(600);
      await captureStable("bf-zz-validation-error", {
        attempts: 3,
        intervalMs: 500,
      });

      // A record group with a new entry: its password starts from the suggested variable name
      await selectSetting("authProviders");
      await sleep(800);
      await clickInEditor("button", "Add");
      await sleep(600);
      await typeInEditor("input[type=text]", 4, "Partner_Portal");
      await sleep(600);
      await captureForm("bf-zz-record-entry-added");

      // Array groups with a new item each
      await selectSetting("security");
      await sleep(800);
      for (const nth of [0, 1, 2]) {
        await clickInEditor("button", "Add", nth);
        await sleep(600);
      }
      await captureForm("bf-zz-array-item-added");

      // The JSON mode
      await selectSetting("densitySettings");
      await sleep(800);
      await inEditor(`
        const toggle = inside("input[type=checkbox]").find((input) => input.offsetParent !== null);
        if (!toggle) { return null; }
        toggle.click();
        return true;
      `);
      await sleep(600);
      await scrollTo(".bfe-setting-head");
      await captureStable("bf-zz-json-mode", { attempts: 3, intervalMs: 500 });
      await inEditor(`
        const toggle = inside("input[type=checkbox]").find((input) => input.offsetParent !== null);
        if (toggle) { toggle.click(); }
        return true;
      `);
      await sleep(600);

      // The check: the button spins while Browserforce answers (the mocked check takes 6 s)
      await clickInEditor("button.bfe-check-button");
      await sleep(1200);
      await captureStable("bf-zz-checking", { attempts: 1 });
      await sleep(7000);
      await captureStable("bf-zz-check-valid", {
        attempts: 3,
        intervalMs: 500,
      });

      // Save checks the value with Browserforce first: the Save button spins and says so
      await inWebview(`
        const action = deepAll(panelDocument, "s-deployment-action")[0];
        if (!action) { return null; }
        const save = deepAll(action.shadowRoot || action, "button.da-save-button")[0];
        if (!save) { return null; }
        save.click();
        return true;
      `);
      await sleep(1200);
      await captureStable("bf-zz-saving", { attempts: 1 });
      await sleep(7000);
    } finally {
      uninstallBrowserforce();
      await vscode.commands.executeCommand("workbench.action.zoomIn");
      await vscode.commands.executeCommand("workbench.action.zoomIn");
      await sleep(800);
      checkoutWorkspaceBranch("integration");
    }
  });

  // The Backpromote panel, with the plan of test/fixtures/backpromote/backpromote-plan.json
  // served by the mocked CLI: the plan and its default selection, the same plan once Merge all
  // prepared every differing item (with the notification of the copied prompt), then the result
  // of a run. The side bar, the activity bar and the status bar are hidden: the panel fills the
  // window, so the images need no side crop. Feeds salesforce-devops-backpromote.md and the README
  // of the extension.
  test("backpromote panel", async function () {
    if (!shouldTake("backpromote")) {
      this.skip();
    }
    const lwcId = "s-backpromote";
    const planReady = (data: any) => data.loading === false && !!data.plan;
    // The default org of the documentation workspace is the integration org, which a
    // backpromote refuses: the developer sandbox is chosen the way the picker does
    const openWithSandbox = async (): Promise<any> => {
      panelManager.disposePanel(lwcId);
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      await sleep(400);
      await vscode.commands.executeCommand(
        "vscode-sfdx-hardis.showBackpromote",
      );
      const opened = await waitFor(
        () => panelManager.getPanel(lwcId),
        20000,
        "backpromote panel to open",
      );
      const setup = await waitFor(
        () => opened.getInitializationData()?.setup,
        30000,
        "the backpromote setup",
      );
      const allowedOrgs = (setup.orgs || []).filter(
        (org: any) => !org.disabledReason,
      );
      const sandbox =
        allowedOrgs.find((org: any) => /\.dev\d*$/.test(org.username)) ||
        allowedOrgs[0];
      if (sandbox && !opened.getInitializationData()?.plan) {
        opened.simulateWebviewMessage({
          type: "changeTargetOrg",
          data: {
            targetOrg: sandbox.username,
            parentBranch: setup.defaultParentBranch || "integration",
          },
        });
      }
      await waitFor(
        () => {
          const current = opened.getInitializationData();
          return current && planReady(current) ? current : null;
        },
        40000,
        "the backpromote plan",
      );
      opened.reveal();
      return opened;
    };
    // The panel asks for a git provider token first: the mocked CLI never calls GitHub
    const tokenBefore = process.env.GITHUB_TOKEN;
    // Without a git provider connection first: the panel sends to the DevOps Pipeline
    if (!tokenBefore) {
      panelManager.disposePanel(lwcId);
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      await vscode.commands.executeCommand(
        "vscode-sfdx-hardis.showBackpromote",
      );
      const noToken = await waitFor(
        () => panelManager.getPanel(lwcId),
        20000,
        "backpromote panel without token",
      );
      await waitFor(
        () => noToken.getInitializationData()?.tokenMissing === true,
        30000,
        "the git provider token state",
      );
      await sleep(2500);
      await cleanChrome();
      await captureStable("backpromote-token-missing");
      panelManager.disposePanel(lwcId);
    }
    process.env.GITHUB_TOKEN = tokenBefore || "ghp_mock_token";
    const workbench = vscode.workspace.getConfiguration("workbench");
    // Workspace level: the settings of the documentation workspace pin the activity bar
    const activityBarBefore = workbench.inspect(
      "activityBar.location",
    )?.workspaceValue;
    const statusBarBefore =
      workbench.inspect("statusBar.visible")?.workspaceValue;
    try {
      await workbench.update(
        "activityBar.location",
        "hidden",
        vscode.ConfigurationTarget.Workspace,
      );
      await workbench.update(
        "statusBar.visible",
        false,
        vscode.ConfigurationTarget.Workspace,
      );
    } catch (error: any) {
      console.log(
        `      [shot] backpromote: layout settings not written: ${error?.message}`,
      );
    }
    const layout = vscode.workspace.getConfiguration("workbench");
    console.log(
      `      [shot] backpromote layout: activityBar=${layout.get("activityBar.location")} statusBar=${layout.get("statusBar.visible")}`,
    );
    await vscode.commands.executeCommand("workbench.action.closeSidebar");
    await vscode.commands.executeCommand("workbench.action.closePanel");
    await sleep(1200);
    try {
      // The plan while it is computed: the steps done, then the one in progress with its spinner
      process.env.SF_MOCK_BACKPROMOTE_STEP_DELAY_MS = "3000";
      const loading = openWithSandbox();
      await sleep(10000);
      await vscode.commands.executeCommand(
        "workbench.action.closeAuxiliaryBar",
      );
      await capture("backpromote-loading");
      await loading;
      delete process.env.SF_MOCK_BACKPROMOTE_STEP_DELAY_MS;
      const panel = await openWithSandbox();
      await sleep(3500);
      await cleanChrome();
      await captureStable("backpromote");
      // Lower in the What block: the package-no-overwrite.xml item, the deletion, the actions
      await click(1100, 650, { scroll: -6 });
      await sleep(800);
      await captureStable("backpromote-what");
      await click(1100, 650, { scroll: 12 });
      await sleep(800);
      const initData = panel.getInitializationData();
      // A slower mocked CLI keeps the preparing modal on screen long enough to capture it
      // (its spinner never stops moving, so the capture is taken once)
      process.env.SF_MOCK_BOOT_DELAY_MS = "10000";
      panel.simulateWebviewMessage({
        type: "mergeAll",
        data: { selection: initData.selection, revision: 900 },
      });
      await sleep(3500);
      await capture("backpromote-preparing");
      delete process.env.SF_MOCK_BOOT_DELAY_MS;
      // Not every fixture universe has an item that differs on both sides, and
      // when none does, Merge all has nothing to prepare. That is not a reason
      // to lose the captures that come after it.
      try {
        await waitFor(
          () => {
            const current = panel.getInitializationData();
            return current?.plan?.comparison?.some(
              (entry: any) => entry.prepared,
            )
              ? current
              : null;
          },
          30000,
          "Merge all to prepare the differing items",
        );
        // The notification of the copied prompt is part of this shot: only the
        // auxiliary bar is closed
        await sleep(3000);
        await vscode.commands.executeCommand(
          "workbench.action.closeAuxiliaryBar",
        );
        await captureStable("backpromote-merge-all");
      } catch (error: any) {
        console.log(`      [shot] backpromote-merge-all: ${error?.message}`);
      }

      // A fresh panel for the run: the prepared merges above would block it
      await vscode.commands.executeCommand("notifications.clearAll");
      const runPanel = await openWithSandbox();
      const runData = runPanel.getInitializationData();
      runPanel.simulateWebviewMessage({
        type: "runBackpromote",
        data: { selection: runData.selection, revision: 901, dirtyTree: null },
      });
      await waitFor(
        () => runPanel.getInitializationData()?.runResult,
        40000,
        "the backpromote run to finish",
      );
      runPanel.reveal();
      // The result sits under the Go block, at the bottom of the page
      await captureBottomOfPage("backpromote-result");

      // A run in progress (its modal), then a failed deployment with the components in error
      process.env.SF_MOCK_BACKPROMOTE_CLI = "deployFailed";
      const failPanel = await openWithSandbox();
      process.env.SF_MOCK_BACKPROMOTE_STEP_DELAY_MS = "3000";
      failPanel.simulateWebviewMessage({
        type: "runBackpromote",
        data: {
          selection: failPanel.getInitializationData().selection,
          revision: 902,
          dirtyTree: null,
        },
      });
      await sleep(5000);
      await vscode.commands.executeCommand(
        "workbench.action.closeAuxiliaryBar",
      );
      await capture("backpromote-running");
      await waitFor(
        () => failPanel.getInitializationData()?.runError,
        40000,
        "the failed backpromote run",
      );
      delete process.env.SF_MOCK_BACKPROMOTE_STEP_DELAY_MS;
      delete process.env.SF_MOCK_BACKPROMOTE_CLI;
      await captureBottomOfPage("backpromote-deploy-failed");

      // Opened again on the backpromote branch: the panel resumes the backpromote left above, with
      // its selection and its deployment errors, and offers to start it again
      const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
      const previousBranch = workspaceRoot
        ? execFileSync("git", ["branch", "--show-current"], {
            cwd: workspaceRoot,
            encoding: "utf8",
          }).trim()
        : "";
      if (workspaceRoot) {
        execFileSync(
          "git",
          ["checkout", "-q", "-B", "backpromote/integration/dev1"],
          { cwd: workspaceRoot, stdio: "pipe" },
        );
      }
      try {
        panelManager.disposePanel(lwcId);
        await vscode.commands.executeCommand(
          "workbench.action.closeAllEditors",
        );
        await sleep(400);
        await vscode.commands.executeCommand(
          "vscode-sfdx-hardis.showBackpromote",
        );
        const resumed = await waitFor(
          () => panelManager.getPanel(lwcId),
          20000,
          "backpromote panel to open on the backpromote branch",
        );
        await waitFor(
          () => {
            const current = resumed.getInitializationData();
            return current && planReady(current) ? current : null;
          },
          40000,
          "the resumed backpromote plan",
        );
        resumed.reveal();
        await sleep(3500);
        await cleanChrome();
        await captureStable("backpromote-resumed");
      } finally {
        if (previousBranch) {
          checkoutWorkspaceBranch(previousBranch);
        }
      }
    } finally {
      delete process.env.SF_MOCK_BACKPROMOTE_STEP_DELAY_MS;
      delete process.env.SF_MOCK_BACKPROMOTE_CLI;
      await workbench.update(
        "activityBar.location",
        activityBarBefore,
        vscode.ConfigurationTarget.Workspace,
      );
      await workbench.update(
        "statusBar.visible",
        statusBarBefore,
        vscode.ConfigurationTarget.Workspace,
      );
      await vscode.commands.executeCommand(
        "workbench.view.extension.sfdx-hardis-explorer",
      );
      await sleep(800);
      panelManager.disposePanel(lwcId);
      if (tokenBefore === undefined) {
        delete process.env.GITHUB_TOKEN;
      } else {
        process.env.GITHUB_TOKEN = tokenBefore;
      }
    }
  });

  test("pipeline configuration", async function () {
    await shootPanel(panelManager, {
      name: "pipeline-config",
      command: "vscode-sfdx-hardis.showPipelineConfig",
      lwcId: "s-pipeline-config",
      settleMs: 3500,
    });
  });

  // Custom Functions tab of the same panel: the catalog of functions the project
  // declares, then the editor of one of them. The tab only exists on the project
  // scope, since a function id is a deployment action type.
  // Feeds screenshot-custom-functions-tab.jpg and screenshot-custom-function-editor.jpg
  // of salesforce-devops-work-on-user-story-custom-functions.md.
  test("pipeline configuration (custom functions)", async function () {
    if (!shouldTake("pipeline-config-custom-functions")) {
      this.skip();
    }
    // Edit button of the first function card. The two cards sit side by side in
    // the card grid, so this is the left one.
    const FIRST_CARD_EDIT_X = 772;
    const FIRST_CARD_EDIT_Y = 350;
    await vscode.commands.executeCommand("workbench.action.zoomOut");
    await vscode.commands.executeCommand("workbench.action.zoomOut");
    await sleep(800);
    try {
      await shootPanel(panelManager, {
        name: "pipeline-config-custom-functions",
        command: "vscode-sfdx-hardis.showPipelineConfig",
        commandArgs: [null, "Custom Functions"],
        lwcId: "s-pipeline-config",
        settleMs: 3500,
        force: true,
      });
      // The editor of the first function, so the form shows a filled contract
      // (runtime, script, and the inputs and outputs it declares) rather than
      // the empty form the Add button opens
      await click(FIRST_CARD_EDIT_X, FIRST_CARD_EDIT_Y);
      await sleep(1500);
      await captureStable("pipeline-config-custom-function-editor");
    } finally {
      await vscode.commands.executeCommand("workbench.action.zoomIn");
      await vscode.commands.executeCommand("workbench.action.zoomIn");
      await sleep(800);
    }
  });

  // Deployment tab of the same panel, zoomed out so the whole section fits in
  // one capture. The training needs the Org Authentication Mode row, which sits
  // below the fold at 100%.
  test("pipeline configuration (deployment tab)", async function () {
    if (!shouldTake("pipeline-config-deployment")) {
      this.skip();
    }
    await vscode.commands.executeCommand("workbench.action.zoomOut");
    await vscode.commands.executeCommand("workbench.action.zoomOut");
    await sleep(800);
    try {
      await shootPanel(panelManager, {
        name: "pipeline-config-deployment",
        command: "vscode-sfdx-hardis.showPipelineConfig",
        commandArgs: [null, "Deployment"],
        lwcId: "s-pipeline-config",
        settleMs: 3500,
        force: true,
      });
    } finally {
      await vscode.commands.executeCommand("workbench.action.zoomIn");
      await vscode.commands.executeCommand("workbench.action.zoomIn");
      await sleep(800);
    }
  });

  // Every tab of Pipeline Settings, on the project scope then on a branch scope, for the
  // reference page of sfdx-hardis (docs/vscode-extension-pipeline-settings.md). A tab taller
  // than the window is captured in several parts. Next to the images, the test writes
  // pipeline-settings-reference.json: the rows of each capture and where each one sits, which
  // is what scripts/build-pipeline-settings-doc.mjs of sfdx-hardis numbers the pills from.
  test("pipeline settings reference", async function () {
    if (!shouldTake("pipeline-settings-reference")) {
      this.skip();
    }
    // The setting rows of the tab shown, in display order, and the element that scrolls them
    const ROWS = `
      const view = panelDocument.defaultView;
      const labels = deepAll(panelDocument, ".hardis-field-label").filter((element) => {
        const rect = element.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      });
      let scroller = panelDocument.scrollingElement;
      let node = labels[0] || null;
      while (node) {
        const parent = node.parentElement || (node.getRootNode && node.getRootNode().host) || null;
        if (!parent) {
          break;
        }
        const style = parent instanceof view.Element || parent.nodeType === 1 ? view.getComputedStyle(parent) : null;
        if (style && /(auto|scroll)/.test(style.overflowY) && parent.scrollHeight > parent.clientHeight + 4) {
          scroller = parent;
          break;
        }
        node = parent;
      }
    `;
    const readRows = async (): Promise<any> => {
      const raw = await inWebview(`
        ${ROWS}
        if (labels.length === 0 && deepAll(panelDocument, ".pipeline-config-tab-body").length === 0) {
          return null;
        }
        return JSON.stringify({
          scrollTop: scroller ? scroller.scrollTop : 0,
          rows: labels.map((element) => {
            const rect = element.getBoundingClientRect();
            const span = element.querySelector("span");
            return {
              label: ((span && span.textContent) || element.textContent || "").trim(),
              fx: rect.left / view.innerWidth,
              fy: (rect.top + rect.height / 2) / view.innerHeight,
            };
          }),
        });
      `);
      return raw ? JSON.parse(raw) : { scrollTop: 0, rows: [] };
    };
    const scrollBy = async (pixels: number): Promise<void> => {
      await inWebview(`
        ${ROWS}
        if (scroller) {
          scroller.scrollTop = scroller.scrollTop + ${Math.round(pixels)};
        }
        return true;
      `);
      await sleep(900);
    };
    const slug = (label: string) =>
      label
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "");
    const reference: any = {
      titleBar: TITLE_BAR_HEIGHT,
      sideBar: SIDE_BAR_WIDTH,
      tabs: [],
    };
    const scopes = [
      { scope: "global", branch: null as string | null },
      { scope: "branch", branch: "integration" as string | null },
    ];
    for (const { scope, branch } of scopes) {
      const sections = SfdxHardisConfigHelper.SECTIONS.filter((section) =>
        section.keys.some((key) =>
          SfdxHardisConfigHelper.CONFIGURABLE_FIELDS.find(
            (field) => field.name === key && field.scopes.includes(scope),
          ),
        ),
      );
      for (const section of sections) {
        const tabLabel = t(section.label);
        const baseName = `pipeline-settings-ref-${scope}-${slug(tabLabel)}`;
        await vscode.commands.executeCommand(
          "workbench.action.closeAllEditors",
        );
        await sleep(400);
        await vscode.commands.executeCommand(
          "vscode-sfdx-hardis.showPipelineConfig",
          branch,
          tabLabel,
        );
        await waitFor(
          () => panelManager.getPanel("s-pipeline-config"),
          20000,
          "s-pipeline-config panel to open",
        );
        await sleep(4000);
        await cleanChrome();
        const tab: any = {
          scope,
          branch,
          section: section.label,
          tab: tabLabel,
          // Every key the tab can show on this scope: some rows only appear once another
          // setting is filled (the ticketing provider decides which ticketing rows exist)
          keys: section.keys.filter((key) =>
            SfdxHardisConfigHelper.CONFIGURABLE_FIELDS.find(
              (field) => field.name === key && field.scopes.includes(scope),
            ),
          ),
          shots: [],
        };
        const all = (await readRows()).rows.map((row: any) => row.label);
        let done = 0;
        for (let part = 1; part <= 5; part++) {
          const name = part === 1 ? baseName : `${baseName}-${part}`;
          // Read once the capture is stable: the panel can still shift by a few pixels right
          // after it opens, and a pill placed from an earlier read lands beside its row
          await captureStable(name);
          const state = await readRows();
          // Rows fully inside the capture. Every one of them gets its pill, including those
          // an earlier part already showed: a row without a number in the middle of numbered
          // ones reads as a row the page forgot.
          const inside = state.rows
            .map((row: any, index: number) => ({ ...row, n: index + 1 }))
            .filter((row: any) => row.fy > 0.04 && row.fy < 0.93);
          const visible = inside.filter((row: any) => row.n > done);
          tab.shots.push({
            name,
            box: await webviewBoxInWindow(),
            rows: inside,
          });
          if (visible.length > 0) {
            done = visible[visible.length - 1].n;
          }
          if (done >= all.length || visible.length === 0) {
            break;
          }
          // Bring the first row not numbered yet near the top of the next part
          const next = state.rows[done];
          const box = await webviewBoxInWindow();
          await scrollBy((next.fy - 0.08) * (box ? box.height : 800));
        }
        tab.rows = all;
        reference.tabs.push(tab);
        console.log(
          `      [settings] ${scope} / ${tabLabel}: ${all.length} row(s), ${tab.shots.length} capture(s)`,
        );
      }
    }
    fs.writeFileSync(
      path.join(OUT_DIR, "pipeline-settings-reference.json"),
      JSON.stringify(reference, null, 2),
    );
    recordGate("pipeline-settings-reference");
  });

  // Security & Privacy tab of the same panel: the anonymization editor, opened
  // through the section deep link of the command (2nd argument = section label)
  test("pipeline configuration (anonymization)", async function () {
    if (!shouldTake("anonymization-config")) {
      this.skip();
    }
    // Two zoom levels out, so the three levels, the local runs toggle and the
    // four channels all fit in one capture
    await vscode.commands.executeCommand("workbench.action.zoomOut");
    await vscode.commands.executeCommand("workbench.action.zoomOut");
    await sleep(800);
    try {
      await shootPanel(panelManager, {
        name: "anonymization-config",
        command: "vscode-sfdx-hardis.showPipelineConfig",
        commandArgs: [null, "Security & Privacy"],
        lwcId: "s-pipeline-config",
        settleMs: 3500,
        force: true,
      });
      // Same editor in edit mode: the published screenshot must show the
      // controls the user operates, not the read-only summary
      await click(1869, 72); // "Edit" button of the panel header
      await sleep(1800);
      await cleanChrome();
      await captureStable("anonymization-config-edit");
    } finally {
      await vscode.commands.executeCommand("workbench.action.zoomIn");
      await vscode.commands.executeCommand("workbench.action.zoomIn");
      await sleep(800);
    }
  });

  test("metadata retriever", async function () {
    await shootPanel(panelManager, {
      name: "metadata-retriever",
      command: "vscode-sfdx-hardis.showMetadataRetriever",
      lwcId: "s-metadata-retriever",
      settleMs: 5000,
      // "Search Metadata": the panel opens on an empty state
      clicks: [{ x: 571, y: 301 }],
    });
  });

  // Metadata Dependencies panel opened from the Metadata Retriever row menu:
  // what uses the Invoice__c object of the fixture org
  test("metadata dependencies", async function () {
    await shootPanel(panelManager, {
      name: "metadata-dependencies",
      command: "vscode-sfdx-hardis.showMetadataDependencies",
      lwcId: "s-metadata-dependencies",
      settleMs: 5000,
      commandArgs: { type: "CustomObject", name: "Invoice__c" },
    });
  });

  // Same panel in the other direction: what InvoiceService uses
  test("metadata dependencies: uses", async function () {
    if (!shouldTake("metadata-dependencies-uses")) {
      this.skip();
    }
    await shootPanel(panelManager, {
      name: "metadata-dependencies-uses",
      command: "vscode-sfdx-hardis.showMetadataDependencies",
      lwcId: "s-metadata-dependencies",
      settleMs: 5000,
      force: true,
      commandArgs: {
        type: "ApexClass",
        name: "InvoiceService",
        direction: "uses",
      },
    });
  });

  // DORA metrics panel, from the report the mocked sf CLI answers: the overview of the four
  // major branches, the tab of a branch that needs attention, and the contributors. The tab
  // is a deep link of the command, so no click is needed.
  test("DORA metrics", async function () {
    if (!shouldTake("dora-metrics")) {
      this.skip();
    }
    // A universe names the branch whose tab it shows: the base one shows the branch that
    // needs attention
    const shots: { name: string; tab: string; waiting?: string }[] = [
      { name: "dora-metrics", tab: "overview" },
      // The overview with the changes waiting in a branch of the pipeline flow listed
      {
        name: "dora-metrics-waiting",
        tab: "overview",
        waiting: universeSetting("doraWaitingBranch") || "preprod",
      },
      {
        name: "dora-metrics-branch",
        tab: universeSetting("doraBranchTab") || "preprod",
      },
      { name: "dora-metrics-contributors", tab: "contributors" },
    ];
    for (const shot of shots) {
      await shootPanel(panelManager, {
        name: shot.name,
        command: "vscode-sfdx-hardis.showDoraMetrics",
        lwcId: "s-dora-metrics",
        commandArgs: { period: 90, tab: shot.tab, waiting: shot.waiting },
        ready: (initData) => initData.loading === false && !!initData.report,
        settleMs: 3000,
        force: true,
      });
    }
    // The Export menu open, for a universe that shows the click: it names the point of the
    // button ("x,y" in its universe.json). The base universe takes no such shot.
    const exportMenu = universeSetting("doraExportMenu");
    if (exportMenu) {
      const point = parsePoint(exportMenu, 0, 0);
      if (point.x > 0 && point.y > 0) {
        await shootPanel(panelManager, {
          name: "dora-metrics",
          command: "vscode-sfdx-hardis.showDoraMetrics",
          lwcId: "s-dora-metrics",
          commandArgs: { period: 90, tab: "overview" },
          ready: (initData) => initData.loading === false && !!initData.report,
          settleMs: 3000,
          force: true,
        });
        await click(point.x, point.y);
        await sleep(2500);
        await captureStable("dora-metrics-export-menu");
      }
    }
    // The whole tab of a branch, down to its lists: two zoom levels out
    await vscode.commands.executeCommand("workbench.action.zoomOut");
    await vscode.commands.executeCommand("workbench.action.zoomOut");
    await sleep(800);
    try {
      await shootPanel(panelManager, {
        name: "dora-metrics-branch-full",
        command: "vscode-sfdx-hardis.showDoraMetrics",
        lwcId: "s-dora-metrics",
        commandArgs: { period: 90, tab: "uat" },
        ready: (initData) => initData.loading === false && !!initData.report,
        settleMs: 3000,
        force: true,
      });
    } finally {
      await vscode.commands.executeCommand("workbench.action.zoomIn");
      await vscode.commands.executeCommand("workbench.action.zoomIn");
      await sleep(800);
    }
  });

  // The Metadata Retriever doing the job it exists for: "what did I just change
  // in my org, and which of it belongs to my User Story". The training walks a
  // beginner through it before every publish, so it needs the results list and
  // the selection, not just the empty search form.
  test("metadata retriever: recent changes and selection", async function () {
    if (!shouldTake("metadata-retriever-recent-changes")) {
      this.skip();
    }
    await shootPanel(panelManager, {
      name: "metadata-retriever-recent-changes",
      command: "vscode-sfdx-hardis.showMetadataRetriever",
      lwcId: "s-metadata-retriever",
      settleMs: 5000,
      force: true,
      // "Search Metadata": the panel opens on an empty state
      clicks: [{ x: 571, y: 301 }],
    });
    // A universe can sort the list first, the way its readers are told to:
    // "x,y" points separated by ";", clicked in order (a column header twice
    // sorts it descending)
    for (const point of (universeSetting("retrieverSortClicks") || "")
      .split(";")
      .map((part) => part.split(",").map((v) => Number(v.trim())))
      .filter((xy) => xy.length === 2 && xy.every((v) => Number.isFinite(v)))) {
      await click(point[0], point[1]);
      await sleep(900);
    }
    // The rows of US-014, in the order the panel shows them. Where they sit
    // depends on what else the fixture lists, so a universe names its own rows
    const rows = (universeSetting("retrieverRows") || "561,712,763")
      .split(",")
      .map((part) => Number(part.trim()))
      .filter((y) => Number.isFinite(y));
    for (const y of rows) {
      await click(496, y);
      await sleep(600);
    }
    await sleep(1200);
    await cleanChrome();
    await captureStable("metadata-retriever-selected");
  });

  // The Source Control view with retrieved metadata waiting in it. Committing
  // is plain VS Code rather than the extension, and it is the step a beginner
  // has never done, so the training shows it like any other click.
  test("source control: retrieved metadata waiting to be committed", async function () {
    if (!shouldTake("source-control-retrieved")) {
      this.skip();
    }
    const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    if (!workspaceRoot) {
      this.skip();
    }
    // What a retrieve of the US-014 components leaves behind. A universe names
    // its own files, comma separated, when its story retrieves something else
    const written = (
      universeSetting("retrievedFiles") ||
      [
        "force-app/main/default/objects/Installation__c/fields/Panels_Required__c.field-meta.xml",
        "force-app/main/default/layouts/Installation__c-Installation Layout.layout-meta.xml",
        "force-app/main/default/permissionsets/Helios_Delivery_Crew.permissionset-meta.xml",
      ].join(",")
    )
      .split(",")
      .map((relative) => relative.trim())
      .filter(Boolean);
    for (const relative of written) {
      const file = path.join(workspaceRoot!, relative);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(
        file,
        [
          '<?xml version="1.0" encoding="UTF-8"?>',
          '<Metadata xmlns="http://soap.sforce.com/2006/04/metadata"/>',
          "",
        ].join("\n"),
      );
    }
    // The harness writes .vscode/settings.json after the initial commit, so it
    // shows up as a change of its own. Hide it: it is harness plumbing, and a
    // reader counting the files would count one more than the story retrieved.
    const excludeFile = path.join(workspaceRoot!, ".git", "info", "exclude");
    fs.mkdirSync(path.dirname(excludeFile), { recursive: true });
    // The prompt file an earlier backpromote capture leaves is plumbing too
    fs.appendFileSync(excludeFile, ".vscode/\nbackpromote-*\n");
    try {
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      await vscode.commands.executeCommand("workbench.view.scm");
      await sleep(3000);
      await cleanChrome();
      await captureStable("source-control-retrieved");
    } finally {
      for (const relative of written) {
        fs.rmSync(path.join(workspaceRoot!, relative), { force: true });
      }
      await vscode.commands.executeCommand(
        "workbench.view.extension.sfdx-hardis-explorer",
      );
      await sleep(800);
    }
  });

  // A merge of integration into a story branch that conflicts on a permission
  // set, as the training's Lab 2.7 has it: the Source Control menu, the branch
  // picker, the conflicting file under Merge Changes, and the merge editor. The
  // branches are built for the shot in the test workspace, then removed.
  test("git: merge a branch and resolve the conflict", async function () {
    if (!shouldTake("git-merge")) {
      this.skip();
    }
    const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    if (!workspaceRoot) {
      this.skip();
    }
    const git = (args: string) =>
      execSync(`git ${args}`, { cwd: workspaceRoot, stdio: "pipe" })
        .toString()
        .trim();
    const relative =
      "force-app/main/default/permissionsets/Helios_Delivery_Manager.permissionset-meta.xml";
    const file = path.join(workspaceRoot!, relative);
    // Each side adds a whole block between the two the base already has, as on
    // the real Helios file: the merge editor then shows a block added on each
    // side, and taking both gives two complete blocks
    const permissionSet = (added?: string) =>
      [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<PermissionSet xmlns="http://soap.sforce.com/2006/04/metadata">',
        ...[
          "Installation__c.Account__c",
          ...(added ? [added] : []),
          "Installation__c.Crew_Size__c",
        ].flatMap((field) => [
          "    <fieldPermissions>",
          "        <editable>true</editable>",
          `        <field>${field}</field>`,
          "        <readable>true</readable>",
          "    </fieldPermissions>",
        ]),
        "    <hasActivationRequired>false</hasActivationRequired>",
        "    <label>Helios Delivery Manager</label>",
        "</PermissionSet>",
        "",
      ].join("\n");
    const startBranch = git("rev-parse --abbrev-ref HEAD");
    const otherBranches = git(
      "for-each-ref --format=%(refname:short)=%(objectname) refs/heads",
    )
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => line.split("="))
      .filter(([name]) => name !== "features/US-034-crew-override");
    const story = "features/US-034-crew-override";
    // The fixture may already carry the story branch, for the pipeline diagram:
    // it is put back where it was afterwards
    let storyWas: string;
    try {
      storyWas = git(`rev-parse --verify --quiet refs/heads/${story}`);
    } catch {
      storyWas = "";
    }
    const excludeFile = path.join(workspaceRoot!, ".git", "info", "exclude");
    fs.mkdirSync(path.dirname(excludeFile), { recursive: true });
    fs.appendFileSync(excludeFile, ".vscode/\n");
    git("stash push --include-untracked --message screenshot-git-merge");
    // Nothing open behind the pickers: an editor left by an earlier test is noise
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    // The "..." of a view only shows while the mouse is over it: keep it visible
    const workbench = vscode.workspace.getConfiguration("workbench");
    await workbench.update(
      "view.alwaysShowHeaderActions",
      true,
      vscode.ConfigurationTarget.Global,
    );
    try {
      // Detached, so that no helper branch shows in the branch picker
      git("checkout -q --detach");
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, permissionSet());
      git(`add "${relative}"`);
      git('commit -q -m "base"');
      // What Mariia merged into integration
      fs.writeFileSync(
        file,
        permissionSet("Installation__c.Crew_Capacity_Cap__c"),
      );
      git(
        `commit -q -a -m "US-018 Cap the crew size" --author "Mariia Pyvovarchuk <mariia@helios-training.invalid>"`,
      );
      git("update-ref refs/remotes/origin/integration HEAD");
      // Your story, branched before she merged
      git(`checkout -q -B ${story} HEAD~1`);
      fs.writeFileSync(file, permissionSet("Installation__c.Crew_Notes__c"));
      git('commit -q -a -m "US-034 Crew override"');
      await vscode.commands.executeCommand("git.refresh");
      await vscode.commands.executeCommand("workbench.view.scm");
      await sleep(3000);
      await cleanChrome();
      // The Command Palette, filtered on the git commands a reader runs. The
      // "..." menu of the view cannot be taken: activating the window for the
      // capture closes any workbench menu
      void vscode.commands.executeCommand(
        "workbench.action.quickOpen",
        ">Git: Fetch",
      );
      await sleep(2000);
      await captureStable("git-palette-fetch");
      await vscode.commands.executeCommand("workbench.action.closeQuickOpen");
      void vscode.commands.executeCommand(
        "workbench.action.quickOpen",
        ">Git: Merge",
      );
      await sleep(2000);
      await captureStable("git-palette-merge");
      await vscode.commands.executeCommand("workbench.action.closeQuickOpen");
      await sleep(600);
      // Only the story branch stays local while the picker is open, so that
      // origin/integration is in view: the others are put back afterwards
      for (const [name] of otherBranches) {
        git(`branch -D "${name}"`);
      }
      await vscode.commands.executeCommand("git.refresh");
      await sleep(1500);
      // The branch picker of Merge..., not awaited: it waits for a choice
      void vscode.commands.executeCommand("git.merge");
      await sleep(2500);
      await captureStable("git-merge-pick");
      await vscode.commands.executeCommand("workbench.action.closeQuickOpen");
      await sleep(600);
      // The merge itself, as the picker would have run it
      try {
        git("merge origin/integration");
      } catch {
        // A conflict exits with 1: that is the point of the shot
      }
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      await vscode.commands.executeCommand("git.refresh");
      await sleep(3000);
      await captureStable("git-merge-conflicts");
      await vscode.commands.executeCommand(
        "git.openMergeEditor",
        vscode.Uri.file(file),
      );
      await sleep(4000);
      await captureStable("git-merge-editor");
      // Both sides accepted, Incoming first as the lab clicks them: the result
      // holds the two blocks. Commands rather than clicks, since the
      // Accept buttons move with the file
      await vscode.commands.executeCommand("merge.acceptAllInput1");
      await sleep(1200);
      await vscode.commands.executeCommand("merge.acceptAllInput2");
      await sleep(1500);
      await captureStable("git-merge-editor-accepted");
    } finally {
      await vscode.commands.executeCommand(
        "workbench.action.revertAndCloseActiveEditor",
      );
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      await workbench.update(
        "view.alwaysShowHeaderActions",
        undefined,
        vscode.ConfigurationTarget.Global,
      );
      try {
        git("merge --abort");
      } catch {
        // Nothing to abort when the merge did not start
      }
      for (const [name, sha] of otherBranches) {
        try {
          git(`branch -f "${name}" ${sha}`);
        } catch {
          // Still there: it was never deleted
        }
      }
      git(`checkout -q -f ${startBranch}`);
      git(storyWas ? `branch -f ${story} ${storyWas}` : `branch -D ${story}`);
      git("update-ref -d refs/remotes/origin/integration");
      try {
        git("stash pop");
      } catch {
        // Nothing was stashed
      }
      await vscode.commands.executeCommand("git.refresh");
      await vscode.commands.executeCommand(
        "workbench.view.extension.sfdx-hardis-explorer",
      );
      await sleep(800);
    }
  });

  /* jscpd:ignore-start */
  // Deliberately the same shape as the git-merge test above: both build a tiny
  // history in the workspace, capture one picker, and put it all back.
  // The branch picker of Git: Merge..., on a retrofit branch, where the answer is
  // origin/main and not the local main: Lab 3.7 of the training turns on that
  // click, so it gets its own shot rather than reusing the origin/integration one.
  test("git: pick origin/main on a retrofit branch", async function () {
    if (!shouldTake("git-retrofit")) {
      this.skip();
    }
    const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    if (!workspaceRoot) {
      this.skip();
    }
    const git = (args: string) =>
      execSync(`git ${args}`, { cwd: workspaceRoot, stdio: "pipe" })
        .toString()
        .trim();
    const relative =
      "force-app/main/default/objects/Installation__c/validationRules/Installation_Date_Not_Past.validationRule-meta.xml";
    const file = path.join(workspaceRoot!, relative);
    const rule = (cancelled: boolean) =>
      [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<ValidationRule xmlns="http://soap.sforce.com/2006/04/metadata">',
        "    <fullName>Installation_Date_Not_Past</fullName>",
        "    <active>true</active>",
        "    <errorConditionFormula>AND(",
        "  ISCHANGED(Install_Date__c),",
        "  Install_Date__c &lt; TODAY(),",
        "  NOT(ISPICKVAL(Status__c, &quot;Completed&quot;))" +
          (cancelled ? "," : ""),
        ...(cancelled
          ? ["  NOT(ISPICKVAL(Status__c, &quot;Cancelled&quot;))"]
          : []),
        ")</errorConditionFormula>",
        "    <errorDisplayField>Install_Date__c</errorDisplayField>",
        "    <errorMessage>The install date cannot be moved into the past.</errorMessage>",
        "</ValidationRule>",
        "",
      ].join("\n");
    const startBranch = git("rev-parse --abbrev-ref HEAD");
    const retrofit = "retrofit/US-045-retrofit";
    const otherBranches = git(
      "for-each-ref --format=%(refname:short)=%(objectname) refs/heads",
    )
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => line.split("="))
      .filter(([name]) => name !== retrofit);
    const excludeFile = path.join(workspaceRoot!, ".git", "info", "exclude");
    fs.mkdirSync(path.dirname(excludeFile), { recursive: true });
    fs.appendFileSync(excludeFile, ".vscode/\n");
    git("stash push --include-untracked --message screenshot-git-retrofit");
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    const workbench = vscode.workspace.getConfiguration("workbench");
    await workbench.update(
      "view.alwaysShowHeaderActions",
      true,
      vscode.ConfigurationTarget.Global,
    );
    try {
      git("checkout -q --detach");
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, rule(false));
      git(`add "${relative}"`);
      git('commit -q -m "base"');
      // What the hotfix put into production
      fs.writeFileSync(file, rule(true));
      git(
        'commit -q -a -m "US-045 Hotfix: cancelled installations can be back-dated again" --author "Romain Panda <romain@helios-training.invalid>"',
      );
      git("update-ref refs/remotes/origin/main HEAD");
      // The retrofit branch, cut from integration before the hotfix
      git(`checkout -q -B ${retrofit} HEAD~1`);
      await vscode.commands.executeCommand("git.refresh");
      await vscode.commands.executeCommand("workbench.view.scm");
      await sleep(3000);
      await cleanChrome();
      // Only the retrofit branch stays local while the picker is open, so that
      // origin/main is what the list shows: the others are put back afterwards
      for (const [name] of otherBranches) {
        git(`branch -D "${name}"`);
      }
      await vscode.commands.executeCommand("git.refresh");
      await sleep(1500);
      void vscode.commands.executeCommand("git.merge");
      await sleep(2500);
      await captureStable("git-retrofit-pick");
      await vscode.commands.executeCommand("workbench.action.closeQuickOpen");
      await sleep(600);
    } finally {
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      await workbench.update(
        "view.alwaysShowHeaderActions",
        undefined,
        vscode.ConfigurationTarget.Global,
      );
      for (const [name, sha] of otherBranches) {
        try {
          git(`branch -f "${name}" ${sha}`);
        } catch {
          // Still there: it was never deleted
        }
      }
      git(`checkout -q -f ${startBranch}`);
      try {
        git(`branch -D ${retrofit}`);
      } catch {
        // Already gone
      }
      git("update-ref -d refs/remotes/origin/main");
      try {
        git("stash pop");
      } catch {
        // Nothing was stashed
      }
      await vscode.commands.executeCommand("git.refresh");
      await vscode.commands.executeCommand(
        "workbench.view.extension.sfdx-hardis-explorer",
      );
      await sleep(800);
    }
  });
  /* jscpd:ignore-end */

  test("data workbench", async function () {
    await shootPanel(panelManager, {
      name: "data-workbench",
      command: "vscode-sfdx-hardis.showDataWorkbench",
      lwcId: "s-data-workbench",
      settleMs: 3500,
      // Select the first SFDMU workspace, else the panel shows its empty state
      clicks: [{ x: 625, y: 272 }],
    });
  });

  test("files workbench", async function () {
    await shootPanel(panelManager, {
      name: "files-workbench",
      command: "vscode-sfdx-hardis.showFilesWorkbench",
      lwcId: "s-files-workbench",
      settleMs: 3500,
      // Select the first files workspace, else the panel shows its empty state
      clicks: [{ x: 625, y: 272 }],
    });
  });

  test("documentation workbench", async function () {
    await shootPanel(panelManager, {
      name: "documentation-workbench",
      command: "vscode-sfdx-hardis.showDocumentationWorkbench",
      lwcId: "s-documentation-workbench",
      settleMs: 3500,
    });
  });

  test("org monitoring", async function () {
    await shootPanel(panelManager, {
      name: "org-monitoring",
      command: "vscode-sfdx-hardis.showOrgMonitoring",
      lwcId: "s-org-monitoring",
      settleMs: 3500,
    });
  });

  test("monitoring configuration", async function () {
    await shootPanel(panelManager, {
      name: "monitoring-config",
      command: "vscode-sfdx-hardis.showMonitoringConfig",
      lwcId: "s-monitoring-config",
      settleMs: 3500,
    });
  });

  test("installed packages", async function () {
    await shootPanel(panelManager, {
      name: "installed-packages",
      command: "vscode-sfdx-hardis.showInstalledPackages",
      lwcId: "s-installed-packages",
      settleMs: 4000,
    });
  });

  test("org initialization", async function () {
    await shootPanel(panelManager, {
      name: "org-initialization",
      command: "vscode-sfdx-hardis.showOrgInit",
      lwcId: "s-org-init",
      settleMs: 4000,
    });
  });

  // Replacement Rules panel, from the rules the mocked sf CLI lists (project, uat branch file
  // and issue #128, built-in rules), on its Rules tab. One zoom level out, so the columns of
  // the rules table are wide enough to read and every rule fits in the capture
  test("replacement rules", async function () {
    await vscode.commands.executeCommand("workbench.action.zoomOut");
    await sleep(800);
    try {
      await shootPanel(panelManager, {
        name: "replacement-rules",
        command: "vscode-sfdx-hardis.showReplacementRules",
        lwcId: "s-replacement-rules",
        ready: (initData: any) => initData.loading === false && !!initData.data,
        settleMs: 3000,
      });
    } finally {
      await vscode.commands.executeCommand("workbench.action.zoomIn");
      await sleep(800);
    }
  });

  // Other tabs of the Replacement Rules panel, and the rule editor open on a rule of each type.
  // Built-in rules and Preview are taken at the usual zoom, with the coordinates of the 1920x982
  // capture of the "replacement rules" shot. Values per org is one zoom level out, like the Rules
  // tab, so the values of each org are readable. The editors are two zoom levels out, so the whole
  // form fits without scrolling.
  test("replacement rules tabs and editor", async function () {
    if (!shouldTake("replacement-rules-tabs")) {
      this.skip();
    }
    const panel = {
      command: "vscode-sfdx-hardis.showReplacementRules",
      lwcId: "s-replacement-rules",
      ready: (initData: any) => initData.loading === false && !!initData.data,
      settleMs: 3000,
      force: true,
    };
    await shootPanel(panelManager, {
      ...panel,
      name: "replacement-rules-builtin",
      clicks: [{ x: 895, y: 245 }],
    });
    await shootPanel(panelManager, {
      ...panel,
      name: "replacement-rules-preview",
      settleMs: 5000,
      clicks: [
        { x: 1050, y: 245 },
        { x: 630, y: 346 },
        { x: 534, y: 526 },
        { x: 886, y: 347 },
      ],
    });
    // The first click after a zoom change lands before the window has its new zoom: wait for it
    await vscode.commands.executeCommand("workbench.action.zoomOut");
    await sleep(2500);
    try {
      await shootPanel(panelManager, {
        ...panel,
        name: "replacement-rules-values",
        clicks: [{ x: 603, y: 209 }],
      });
      await vscode.commands.executeCommand("workbench.action.zoomOut");
      await sleep(2500);
      try {
        // Row menu of a rule, then its Edit item. The menu opens below the button, except for
        // the rows near the bottom of the table, where it opens above
        await shootPanel(panelManager, {
          ...panel,
          name: "replacement-rules-editor-xml-value",
          clicks: [
            { x: 1868, y: 330 },
            { x: 1810, y: 357 },
          ],
        });
        await shootPanel(panelManager, {
          ...panel,
          name: "replacement-rules-editor",
          clicks: [
            { x: 1868, y: 295 },
            { x: 1810, y: 324 },
          ],
        });
        await shootPanel(panelManager, {
          ...panel,
          name: "replacement-rules-editor-text",
          clicks: [
            { x: 1868, y: 448 },
            { x: 1810, y: 367 },
          ],
        });
      } finally {
        await vscode.commands.executeCommand("workbench.action.zoomIn");
      }
    } finally {
      await vscode.commands.executeCommand("workbench.action.zoomIn");
      await sleep(800);
    }
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
  });

  // ---------------------------------------------------------------------
  // VS Code user guides (sfdx-hardis docs/vscode-extension-*.md): the panel
  // states a guide walks through that no other capture shows, mostly an open
  // menu or dialog. `yarn screenshots guides` takes them all. Each state starts
  // from a freshly opened panel, because a click elsewhere does not close a
  // lightning menu or modal.
  // ---------------------------------------------------------------------
  test("user guides: menus and dialogs of the panels", async function () {
    if (!shouldTake("guides")) {
      this.skip();
    }
    const states: Array<{
      name: string;
      command: string;
      lwcId: string;
      clicks: Array<{ x: number; y: number }>;
      commandArgs?: any;
      settleMs?: number;
    }> = [
      {
        name: "welcome-language-menu",
        command: "vscode-sfdx-hardis.showWelcome",
        lwcId: "s-welcome",
        clicks: [{ x: 1733, y: 73 }], // language flag of the toolbar
      },
      {
        name: "orgs-manager-row-menu",
        command: "vscode-sfdx-hardis.openOrgsManager",
        lwcId: "s-org-manager",
        // The rows are drawn twice: once listed, then again once the
        // connection of every org is probed, which closes an open menu
        settleMs: 12000,
        clicks: [{ x: 1800, y: 315 }], // row menu of the default org
      },
      {
        name: "org-monitoring-packages-menu",
        command: "vscode-sfdx-hardis.showOrgMonitoring",
        lwcId: "s-org-monitoring",
        clicks: [{ x: 1450, y: 218 }], // "Packages" menu
      },
      {
        name: "metadata-retriever-row-menu",
        command: "vscode-sfdx-hardis.showMetadataRetriever",
        lwcId: "s-metadata-retriever",
        // "Search Metadata", then the row menu of the first result
        clicks: [
          { x: 578, y: 294 },
          { x: 1823, y: 459 },
        ],
      },
      {
        name: "metadata-retriever-presets",
        command: "vscode-sfdx-hardis.showMetadataRetriever",
        lwcId: "s-metadata-retriever",
        clicks: [{ x: 1155, y: 294 }], // "Manage Presets"
      },
      {
        name: "metadata-dependencies-row-menu",
        command: "vscode-sfdx-hardis.showMetadataDependencies",
        lwcId: "s-metadata-dependencies",
        commandArgs: { type: "CustomObject", name: "Invoice__c" },
        clicks: [{ x: 1833, y: 465 }], // row menu of the first component
      },
      {
        name: "data-workbench-create",
        command: "vscode-sfdx-hardis.showDataWorkbench",
        lwcId: "s-data-workbench",
        clicks: [{ x: 1720, y: 88 }], // "Create Workspace"
      },
      {
        name: "data-workbench-object-editor",
        command: "vscode-sfdx-hardis.showDataWorkbench",
        lwcId: "s-data-workbench",
        // First workspace, then "Edit object" on its first object
        clicks: [
          { x: 625, y: 272 },
          { x: 1607, y: 595 },
        ],
      },
      {
        name: "data-workbench-global-settings",
        command: "vscode-sfdx-hardis.showDataWorkbench",
        lwcId: "s-data-workbench",
        clicks: [
          { x: 625, y: 272 },
          { x: 1780, y: 411 }, // "Edit Global Settings"
        ],
      },
      {
        name: "files-workbench-create",
        command: "vscode-sfdx-hardis.showFilesWorkbench",
        lwcId: "s-files-workbench",
        clicks: [{ x: 1740, y: 88 }], // "Create Workspace"
      },
      {
        name: "files-workbench-edit",
        command: "vscode-sfdx-hardis.showFilesWorkbench",
        lwcId: "s-files-workbench",
        clicks: [
          { x: 625, y: 272 },
          { x: 1673, y: 294 }, // "Edit" of the configuration summary
        ],
      },
    ];
    // capture() is what maximizes the window, and click() coordinates are
    // relative to the captured image: the first click of a filtered run would
    // aim at a window that is still its default size. Its own name, so the
    // "welcome" capture keeps its "welcome" gate in .shot-gates.json
    await shootPanel(panelManager, {
      name: "welcome-for-guides",
      command: "vscode-sfdx-hardis.showWelcome",
      lwcId: "s-welcome",
      settleMs: 3500,
      force: true,
    });
    for (const state of states) {
      const shoot = () =>
        shootPanel(panelManager, {
          settleMs: 4000,
          ...state,
          force: true,
        });
      await (state.lwcId === "s-org-manager"
        ? withSecondProject(shoot)
        : shoot());
    }
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
  });

  test("command runner (showcase run)", async function () {
    if (!shouldTake("command-runner")) {
      this.skip();
    }
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    await sleep(400);
    const asked = trackAskedPrompts();
    const panelId = await runCommandAndWaitForPanel(
      panelManager,
      "sf hardis:org:mock-showcase",
    );
    const panel = panelManager.getPanel(panelId);

    // 1. Sections, sub-command, warning, table and the first question
    await waitFor(() => asked("setDefault"), 30000, "first prompt");
    await sleep(1500);
    await cleanChrome();
    await capture("command-runner-question");
    panel.simulateWebviewMessage({
      type: "submit",
      data: { setDefault: "yes" },
    });

    // 2. Multiselect prompt: the most representative state of the panel
    await waitFor(() => asked("customSettings"), 30000, "multiselect prompt");
    await sleep(1500);
    await cleanChrome();
    await capture("command-runner-multiselect");
    panel.simulateWebviewMessage({
      type: "submit",
      data: { customSettings: ["APITalenDev__c", "Languages__c"] },
    });

    await waitFor(() => asked("auditDays"), 30000, "list prompt");
    await sleep(1200);
    panel.simulateWebviewMessage({ type: "submit", data: { auditDays: 30 } });

    // 3. Completed run, with its report files bar
    await waitFor(
      () => panelManager.getPanel(panelId)?.commandStatus === "completed",
      60000,
      "command panel to complete",
    );
    await sleep(1500);
    await cleanChrome();
    await capture("command-runner-completed");
  });

  // CI authentication of a major branch (DevOps Pipeline gear menu >
  // Add/Configure Org), from the mocked sf hardis:project:configure:auth: the
  // branch question, the stop where it prints the two secrets and waits for
  // them to be stored, and the finished run.
  test("command runner (configure auth)", async function () {
    if (!shouldTake("configure-auth")) {
      this.skip();
    }
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    await sleep(400);
    const asked = trackAskedPrompts();
    const panelId = await runCommandAndWaitForPanel(
      panelManager,
      "sf hardis:project:configure:auth",
    );
    const panel = panelManager.getPanel(panelId);
    const answer = async (name: string, value: any) => {
      await waitFor(() => asked(name), 30000, `${name} prompt`);
      await sleep(900);
      panel.simulateWebviewMessage({ type: "submit", data: { [name]: value } });
    };
    await answer("org", "configuredOrg");
    await waitFor(() => asked("branchName"), 30000, "branch prompt");
    await sleep(1500);
    await cleanChrome();
    await capture("configure-auth-branch");
    panel.simulateWebviewMessage({
      type: "submit",
      data: { branchName: "integration" },
    });
    await answer("instanceUrl", "https://test.salesforce.com");
    await answer("mergeTargets", ["uat"]);
    await answer("username", "ci");
    await answer("certSource", "selfSigned");
    await answer("createApp", true);
    await answer("certStorage", "file");

    await waitFor(() => asked("variablesSet"), 30000, "variables prompt");
    await sleep(1800);
    await cleanChrome();
    await capture("configure-auth-variables");
    panel.simulateWebviewMessage({
      type: "submit",
      data: { variablesSet: true },
    });
    await answer("appName", "sfdxhardisintegration");
    await answer("contactEmail", "ci");
    await answer("profile", "System Administrator");

    await waitFor(
      () => panelManager.getPanel(panelId)?.commandStatus === "completed",
      60000,
      "configure auth to complete",
    );
    await sleep(1500);
    await cleanChrome();
    await capture("configure-auth-completed");
  });

  // The two commands a contributor runs every day, captured at the question
  // they ask. The training walks a beginner through both click by click, so
  // each prompt needs a picture of the panel that asks it. The scenarios come
  // from the mocked CLI (DOCS_SCENARIOS in test/fixtures/sf-shim/sf-mock.js)
  // and name the story of the current fixture universe.
  test("command runner (new user story)", async function () {
    if (!shouldTake("work-new")) {
      this.skip();
    }
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    await sleep(400);
    const asked = trackAskedPrompts();
    const panelId = await runCommandAndWaitForPanel(
      panelManager,
      "sf hardis:work:new",
    );
    const panel = panelManager.getPanel(panelId);

    // 1. Which branch this story will be merged into. A project that allows a
    //    single target branch is not asked: the command names it and goes on
    await waitFor(
      () => asked("targetBranch") || asked("storyType"),
      30000,
      "target branch or story type prompt",
    );
    if (asked("targetBranch")) {
      await sleep(1500);
      await cleanChrome();
      await capture("work-new-target-branch");
      panel.simulateWebviewMessage({
        type: "submit",
        data: { targetBranch: "integration" },
      });
    }

    // 2. Feature or fix, which decides the branch prefix
    await waitFor(() => asked("storyType"), 30000, "story type prompt");
    await sleep(1500);
    await cleanChrome();
    await capture("work-new-story-type");
    panel.simulateWebviewMessage({
      type: "submit",
      data: { storyType: "feature" },
    });

    // 2. The name, which becomes the branch name
    await waitFor(() => asked("storyName"), 30000, "story name prompt");
    await sleep(1500);
    await cleanChrome();
    await capture("work-new-story-name");
    panel.simulateWebviewMessage({
      type: "submit",
      // The name has to be one the project's branch pattern accepts, because
      // the completed screen shows it next to the branch it produced
      data: { storyName: "US-014-panels-required" },
    });

    // 4. Which kind of org the work happens in
    await waitFor(() => asked("orgType"), 30000, "org type prompt");
    await sleep(1500);
    await cleanChrome();
    await capture("work-new-org-type");
    panel.simulateWebviewMessage({
      type: "submit",
      data: { orgType: "sandbox" },
    });

    // 3. The org the work happens in: a sandbox in the product universe, one of
    //    the scratch orgs in the training one, which asks nothing more after it
    await waitFor(
      () => asked("sandboxOrg") || asked("scratchOrg"),
      30000,
      "org prompt",
    );
    await sleep(1500);
    await cleanChrome();
    await capture("work-new-org");
    if (asked("scratchOrg")) {
      panel.simulateWebviewMessage({
        type: "submit",
        data: { scratchOrg: "helios-dev" },
      });
    } else {
      panel.simulateWebviewMessage({
        type: "submit",
        data: { sandboxOrg: "helios-dev" },
      });

      await waitFor(() => asked("openOrg"), 30000, "open org prompt");
      await sleep(1000);
      panel.simulateWebviewMessage({ type: "submit", data: { openOrg: "no" } });
    }

    await waitFor(
      () => panelManager.getPanel(panelId)?.commandStatus === "completed",
      60000,
      "new user story to complete",
    );
    await sleep(1500);
    await cleanChrome();
    await capture("work-new-completed");
  });

  test("command runner (save and publish)", async function () {
    if (!shouldTake("work-save")) {
      this.skip();
    }
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    await sleep(400);
    const asked = trackAskedPrompts();
    const panelId = await runCommandAndWaitForPanel(
      panelManager,
      "sf hardis:work:save",
    );
    const panel = panelManager.getPanel(panelId);

    // 1. The question that trips up every beginner: commit first
    await waitFor(() => asked("commitReady"), 30000, "commit ready prompt");
    await sleep(1500);
    await cleanChrome();
    await capture("work-save-commit-ready");
    panel.simulateWebviewMessage({
      type: "submit",
      data: { commitReady: "commitReady" },
    });

    // 2. After the delta package.xml and the cleanings, the push question,
    //    with the generated manifest in the report bar
    await waitFor(() => asked("pushCommits"), 60000, "push prompt");
    await sleep(1800);
    await cleanChrome();
    await capture("work-save-package-xml");
    panel.simulateWebviewMessage({
      type: "submit",
      data: { pushCommits: "yes" },
    });

    await waitFor(
      () => panelManager.getPanel(panelId)?.commandStatus === "completed",
      60000,
      "save to complete",
    );
    await sleep(1500);
    await cleanChrome();
    await capture("work-save-completed");
  });

  // The contribution cards of the DevOps Pipeline: New User Story, Save /
  // Publish, Commit changes, Backpromote. They sit under the diagram, so a
  // fixture with several feature branches pushes them below the fold and the
  // panel capture shows only the diagram. This one scrolls to them first.
  test("pipeline contribution cards", async function () {
    if (!shouldTake("pipeline-cards")) {
      this.skip();
    }
    checkoutWorkspaceBranch(FEATURE_BRANCH);
    await shootPanel(panelManager, {
      name: "pipeline-cards-before",
      command: "vscode-sfdx-hardis.showPipeline",
      lwcId: "s-pipeline",
      ready: pipelineFullyLoaded,
      settleMs: 9000,
      force: true,
    });
    // The cards sit under the diagram, and neither zooming the window nor a
    // wheel event brings them up: the window zoom scales the diagram with the
    // page, and a posted wheel never reaches the webview's scroller. The Major
    // branches view of the switch above the diagram is what actually shrinks
    // it, and it is a real control a reader can find.
    const pickView = (index: number) =>
      inWebview(`
        const button = deepAll(panelDocument, ".pipeline-view-switch button")[${index}];
        if (!button) {
          return null;
        }
        button.click();
        return true;
      `);
    await pickView(0);
    await sleep(2500);
    // Two levels out on top of that, so the whole row of cards fits rather than
    // being cut off at the bottom edge
    await vscode.commands.executeCommand("workbench.action.zoomOut");
    await vscode.commands.executeCommand("workbench.action.zoomOut");
    await sleep(1500);
    // The pipeline panel fills the editor area here, so the usual parking spot
    // is the diagram: a click there can open a branch window over the cards.
    // The header strip of the panel activates nothing.
    await parkPointer(1200, 60);
    await cleanChrome();
    await captureStable("pipeline-cards");
    await vscode.commands.executeCommand("workbench.action.zoomIn");
    await vscode.commands.executeCommand("workbench.action.zoomIn");
    await sleep(1200);
    // Back to the feature branches for the captures that follow
    await pickView(1);
    await sleep(1500);
  });

  // Pipeline settings scoped to a major branch: the screen where a contributor
  // declares which org the branch deploys to (targetUsername, instanceUrl).
  // The command takes the branch as its first argument, so no click is needed.
  test("pipeline configuration (branch)", async function () {
    await shootPanel(panelManager, {
      name: "pipeline-config-branch",
      command: "vscode-sfdx-hardis.showPipelineConfig",
      lwcId: "s-pipeline-config",
      settleMs: 3500,
      commandArgs: "integration",
    });
  });

  // The same panel with its fields unlocked. Lab 1 of the training has the
  // reader type the org username and the instance URL, and the read-only card
  // shows the values without showing where they are typed.
  test("pipeline configuration (branch, editing)", async function () {
    if (!shouldTake("pipeline-config-branch-edit")) {
      this.skip();
    }
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    await vscode.commands.executeCommand(
      "vscode-sfdx-hardis.showPipelineConfig",
      "integration",
    );
    await sleep(4500);
    // Edit, at the top right of the panel next to the scope selector.
    // Coordinates are relative to the captured PNG, which already drops the
    // title bar, so this is the button's position in the image.
    // capture() is what maximizes the window, and click() coordinates are
    // relative to the captured image: clicking before the first capture of a
    // filtered run aims at a window that is still its default size.
    await capture("pipeline-config-branch-edit");
    await sleep(600);
    await click(1848, 104);
    await sleep(3000);
    await cleanChrome();
    await captureStable("pipeline-config-branch-edit");
  });

  // The Deployment tab of a branch, unlocked: where a major branch is told which branch it
  // merges into. Lab 3.1 of the training gives uat its merge target to preprod there, so the
  // branch comes from the run (SFDX_HARDIS_DOC_SCREENSHOTS_SETTINGS_BRANCH) and defaults to
  // the branch the other branch captures use.
  test("pipeline configuration (branch, merge target)", async function () {
    if (!shouldTake("pipeline-config-branch-merge-target")) {
      this.skip();
    }
    const branch =
      process.env.SFDX_HARDIS_DOC_SCREENSHOTS_SETTINGS_BRANCH || "integration";
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    await vscode.commands.executeCommand(
      "vscode-sfdx-hardis.showPipelineConfig",
      branch,
      "Deployment",
    );
    await sleep(4500);
    // capture() is what maximizes the window: the click below aims at the captured image
    await capture("pipeline-config-branch-merge-target");
    await sleep(600);
    // Edit, same place as on the branch panel above
    await click(1848, 104);
    await sleep(3000);
    await cleanChrome();
    await captureStable("pipeline-config-branch-merge-target");
  });

  // The User Stories tab, unlocked and scrolled to the two lists a contributor
  // picks a target branch from. Lab 3.1 of the training adds a line to each of
  // them, and the pairing is by position, which only a picture makes obvious.
  test("pipeline configuration (User Stories, editing)", async function () {
    if (!shouldTake("pipeline-config-user-stories")) {
      this.skip();
    }
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    await vscode.commands.executeCommand(
      "vscode-sfdx-hardis.showPipelineConfig",
      null,
      "User Stories",
    );
    await sleep(4500);
    await capture("pipeline-config-user-stories");
    await sleep(600);
    // Edit, same place as on the branch panel above
    await click(1848, 104);
    await sleep(3000);
    await cleanChrome();
    // The two target branch fields sit below the fold once the tab is unlocked
    await captureStable("pipeline-config-user-stories-top");
    await click(1100, 500, { scroll: -6 });
    await sleep(1200);
    await captureStable("pipeline-config-user-stories-mid");
    await click(1100, 500, { scroll: -6 });
    await sleep(1200);
    await captureStable("pipeline-config-user-stories");
  });

  // Connecting an org, stopped on the question that names it. The training's
  // first lab connects two orgs and has to show that the suggested name, taken
  // from the org address, is not the one to keep.
  test("command runner (name the org you connect)", async function () {
    if (!shouldTake("org-select-alias")) {
      this.skip();
    }
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    await sleep(400);
    const asked = trackAskedPrompts();
    const panelId = await runCommandAndWaitForPanel(
      panelManager,
      "sf hardis:org:select",
    );
    const panel = panelManager.getPanel(panelId);

    await waitFor(() => asked("orgSelect"), 30000, "org list prompt");
    await sleep(1000);
    panel.simulateWebviewMessage({
      type: "submit",
      data: { orgSelect: "connectOrg" },
    });

    await waitFor(() => asked("alias"), 30000, "alias prompt");
    await sleep(1500);
    await cleanChrome();
    await captureStable("org-select-alias");
  });

  // Productivity command example: reactivation of the sandbox users whose
  // email was suffixed with .invalid by a refresh. Its multiselect question is
  // the docs image ProductivityCommands.png.
  test("command runner (activate invalid users)", async function () {
    if (!shouldTake("user-activateinvalid")) {
      this.skip();
    }
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    await sleep(400);
    const asked = trackAskedPrompts();
    const panelId = await runCommandAndWaitForPanel(
      panelManager,
      "sf hardis:org:user:activateinvalid",
    );
    const panel = panelManager.getPanel(panelId);

    await waitFor(() => asked("confirmSelect"), 30000, "confirm prompt");
    await sleep(1200);
    panel.simulateWebviewMessage({
      type: "submit",
      data: { confirmSelect: "select" },
    });

    // The users multiselect: the most representative state of the command
    await waitFor(() => asked("selectUsers"), 30000, "users multiselect");
    await sleep(1500);
    await cleanChrome();
    await capture("user-activateinvalid-multiselect");
    panel.simulateWebviewMessage({
      type: "submit",
      data: {
        selectUsers: [
          "alex.martin@mycompany.com",
          "amelia.clark@mycompany.com",
          "bruno.keller@mycompany.com",
          "carla.mendes@mycompany.com",
          "david.osei@mycompany.com",
          "elena.petrova@mycompany.com",
          "farid.haddad@mycompany.com",
        ],
      },
    });

    await waitFor(
      () => panelManager.getPanel(panelId)?.commandStatus === "completed",
      60000,
      "activateinvalid to complete",
    );
    await sleep(1500);
    await cleanChrome();
    await capture("user-activateinvalid-completed");
  });

  // Full package installation journey, recorded for
  // docs/assets/images/animation-install-packages.gif: Manage Packages card of
  // the DevOps Pipeline -> Installed Packages workbench -> Install new package
  // -> hardis:package:install run -> back to the workbench where the newly
  // installed package appears after a refresh.
  test("recording: install packages", async function () {
    if (!shouldTake("rec-install-packages")) {
      this.skip();
    }
    await shootPanel(panelManager, {
      name: "pipeline-for-recording",
      command: "vscode-sfdx-hardis.showPipeline",
      lwcId: "s-pipeline",
      ready: (data: any) =>
        pipelineFullyLoaded(data) &&
        (data?.pipelineData?.devOrgs || []).length > 0,
      settleMs: 9000,
      force: true,
    });
    const asked = trackAskedPrompts();
    const scenario = async () => {
      await sleep(1500);
      await click(1630, 850); // "Manage Packages" contribution card
      await waitFor(
        () => panelManager.getPanel("s-installed-packages"),
        20000,
        "installed packages panel to open",
      );
      await sleep(3000);
      const knownPanels = new Set<string>(panelManager.getActivePanelIds());
      await click(1636, 109); // "Install new package"
      const commandPanelId = await waitFor(
        () =>
          panelManager
            .getActivePanelIds()
            .find(
              (id: string) =>
                id.startsWith("s-command-execution-") && !knownPanels.has(id),
            ),
        20000,
        "package install command panel to open",
      );
      const commandPanel = panelManager.getPanel(commandPanelId);
      const answers: Array<{ prompt: string; data: any }> = [
        { prompt: "selectPackage", data: { selectPackage: "other" } },
        {
          prompt: "packageVersionId",
          data: { packageVersionId: "04t5p000001BlVPAA0" },
        },
        { prompt: "installationKey", data: { installationKey: "" } },
        { prompt: "packagesToConfig", data: { packagesToConfig: ["dlrs"] } },
        { prompt: "installConfig", data: { installConfig: "scratch-deploy" } },
      ];
      for (const answer of answers) {
        await waitFor(() => asked(answer.prompt), 30000, answer.prompt);
        await sleep(1800); // the question must be readable in the recording
        commandPanel.simulateWebviewMessage({
          type: "submit",
          data: answer.data,
        });
      }
      await waitFor(
        () =>
          panelManager.getPanel(commandPanelId)?.commandStatus === "completed",
        40000,
        "package install to complete",
      );
      await sleep(2500);
      // Back to the Installed Packages workbench: the new package appears
      // after a refresh (the mocked CLI registered it in .sfdx-hardis.yml)
      panelManager.getPanel("s-installed-packages").reveal();
      await sleep(1500);
      await click(1815, 109); // "Refresh"
      await sleep(3500);
    };
    await record("install-packages", 180, scenario, 5, {
      untilScenarioEnds: true,
    });
  });

  // ---------------------------------------------------------------------
  // Animated recordings: the documentation illustrates several panels with a
  // GIF. Each scenario drives the panel while the screen is recorded.
  // ---------------------------------------------------------------------

  test("recording: orgs manager", async function () {
    if (!shouldTake("rec-orgs-manager")) {
      this.skip();
    }
    await withSecondProject(async () => {
      await shootPanel(panelManager, {
        name: "orgs-manager-for-recording",
        force: true,
        command: "vscode-sfdx-hardis.openOrgsManager",
        lwcId: "s-org-manager",
        settleMs: 2500,
        ready: (data) => Array.isArray(data.orgs) && data.orgs.length > 0,
      });
      await record("orgs-manager", 15, async () => {
        await click(1268, 107); // "View all orgs" toggle
        await sleep(2500);
        await click(1800, 315); // row actions of the default org, under its group header
        await sleep(2500);
        await click(1268, 107); // back to the recommended orgs
        await sleep(2000);
      });
    });
  });

  // docs/assets/images/sfdx-hardis-pipeline-view.gif, the showcase of the
  // documentation home pages: one Pull Request with pre-deployment and
  // post-deployment actions, from the diagram to merged, deployed, and its last
  // manual action marked as done. See prepareShowcase() for its fixtures, and
  // scripts/capture-github-merge.js for the GitHub stills shown at the merge.
  //
  // Click points are pixels of a capture: after a change of the Pull Request
  // view, look at the frames around each click before trusting a green run.
  // backpromote.gif: from the dev orgs of the pipeline to an up to date sandbox
  test("recording: backpromote", async function () {
    if (!shouldTake("rec-backpromote")) {
      this.skip();
    }
    const served = await serveDevOrgsAndBackpromote();
    try {
      await shootPanel(panelManager, {
        name: "backpromote-for-recording",
        force: true,
        command: "vscode-sfdx-hardis.showPipeline",
        lwcId: "s-pipeline",
        ready: (data: any) =>
          pipelineFullyLoaded(data) &&
          (data?.pipelineData?.devOrgs || []).length > 0,
        settleMs: 9000,
      });
      await showDevOrgsView();
      await sleep(1500);
      await record(
        "backpromote",
        180,
        async () => {
          // The opening is laid over the first seconds
          await sleep(3800);
          caption(
            "Your sandbox misses 3 merged Pull Requests",
            await panelBox(DEV_ORG_LINE),
          );
          await sleep(3200);
          const panel = await openBackpromoteOfDevOrg(panelManager);
          caption(
            "Your sandbox, and the branch it follows",
            await panelBox(`deepAll(panelDocument, ".bp-where-line")`),
          );
          await sleep(3200);
          caption(
            "Everything merged since your last backpromote",
            await panelBox(BACKPROMOTE_WINDOW),
          );
          await sleep(3400);
          caption("");
          await scrollPanelTo(BACKPROMOTE_DECISION);
          caption(
            "Metadata to deploy: untick what you do not want now",
            await panelBox(`deepAll(panelDocument, ".bp-group").slice(0, 3)`),
          );
          await sleep(3400);
          caption(
            "Changed on both sides: overwrite, keep your version, or merge",
            await panelBox(BACKPROMOTE_DECISION),
          );
          await sleep(2600);
          await pageAction(
            `deepAll(panelDocument, ".bp-rows [data-choice='org']")`,
          );
          await sleep(1800);
          caption("");
          const runButton = `deepAll(panelDocument, ".bp-go-line lightning-button")`;
          await scrollPanelTo(runButton);
          caption(
            "Their deployment actions run in your sandbox too",
            await panelBox(`deepAll(panelDocument, ".bp-group").slice(-1)`),
            "above",
          );
          await sleep(3400);
          caption("One click to deploy it all", await panelBox(runButton));
          await sleep(2200);
          process.env.SF_MOCK_BACKPROMOTE_STEP_DELAY_MS = "900";
          await pageAction(runButton);
          caption("");
          await waitFor(
            () => panel.getInitializationData()?.runResult,
            60000,
            "the backpromote run to finish",
          );
          await sleep(900);
          const result = `deepAll(panelDocument, ".bp-result")`;
          await scrollPanelTo(result);
          caption(
            "Done, and recorded on the Pull Requests",
            await panelBox(result),
            "above",
          );
          await sleep(3800);
          caption(
            "Then back to your User Story",
            await panelBox(`deepAll(panelDocument, ".bp-back")`),
            "above",
          );
          await sleep(3000);
        },
        10,
        {
          scripted: true,
          untilScenarioEnds: true,
          cards: JSON.parse(
            fs.readFileSync(
              path.join(SHOWCASE_DIR, "backpromote-cards.json"),
              "utf8",
            ),
          ),
        },
      );
    } finally {
      delete process.env.SF_MOCK_BACKPROMOTE_STEP_DELAY_MS;
      await served.restore();
      panelManager.disposePanel("s-backpromote");
    }
  });

  test("recording: devops pipeline", async function () {
    if (!shouldTake("rec-pipeline")) {
      this.skip();
    }
    const served = await serveDevOrgsAndBackpromote(showcaseData().backpromote);
    const showcase = await prepareShowcase();
    // The banners of the comments are images of GitHub: the harness sends every
    // outbound call to a dead proxy (runUiTest.ts), so that host goes direct
    const httpSettings = vscode.workspace.getConfiguration("http");
    await httpSettings.update(
      "noProxy",
      [
        "localhost",
        "127.0.0.1",
        "raw.githubusercontent.com",
        // The picture of the author, the one of the GitHub stills
        "avatars.githubusercontent.com",
      ],
      vscode.ConfigurationTarget.Global,
    );
    const openPipeline = async () => {
      await shootPanel(panelManager, {
        name: "pipeline-for-recording",
        force: true,
        command: "vscode-sfdx-hardis.showPipeline",
        lwcId: "s-pipeline",
        ready: pipelineFullyLoaded,
        settleMs: 9000,
      });
      // The dashes of a running link move 45px/s over a 14px period: they would
      // appear to flow backward in the GIF when a busy machine takes less than
      // 7 frames per second. Slowed down, 4 frames per second are enough.
      await inWebview(`
        if (!panelDocument.querySelector("s-pipeline, [class*='pipeline']")) {
          return null;
        }
        const style = panelDocument.createElement("style");
        style.textContent = "svg path.edge-animation-fast, svg path.edge-animation-slow { animation-duration: 50s !important; }";
        panelDocument.head.appendChild(style);
        return true;
      `);
    };
    // The line of a results table about the deployment actions
    const actionsResult = `deepAll(panelDocument, "tr").filter((element) => element.textContent.includes("Deployment actions"))`;
    const TAB_Y = 312;
    const TABS = {
      tickets: 725,
      actions: 910,
      validation: 1105,
      codeQuality: 1260,
      deployment: 1420,
    };
    const CONTENT = { x: 1160, y: 620 }; // middle of a tab, to scroll it
    try {
      await showcase.setState("open");
      await openPipeline();
      // 10 fps: the running edges and the pointer move smoothly
      await record(
        "devops-pipeline",
        300,
        async () => {
          // A click waits 0.9 s for the panel before going on: each pause below
          // is what is added to it. A caption stays about three seconds, the
          // time to read it and to look at what it frames. The first seconds
          // are the opening, laid over the diagram and its running links
          // (cards.intro of showcase.json).
          await sleep(3800);
          caption(
            "Open any Pull Request from the pipeline",
            await panelBox(listedPullRequest(130)),
          );
          await sleep(3000);
          caption(
            "Where it stands in the pipeline",
            [501, 228, 1334, 48],
            "above",
          );
          await clickListedPullRequest(130);
          await sleep(2300);
          caption("Its tickets", [505, 350, 1326, 56]);
          await click(TABS.tickets, TAB_Y);
          await sleep(1700);
          caption(
            "Deployment actions: manual steps, CLI commands, Apex batches, community publishing...",
            [505, 407, 1326, 386],
          );
          await click(TABS.actions, TAB_Y);
          await sleep(4200);
          caption(
            "Manual steps come with their instructions",
            [688, 403, 941, 250],
          );
          await click(672, 430); // "Activate Agentforce in Setup"
          await sleep(3000);
          caption("");
          await click(SHOWCASE_ACTION_CLOSE.x, SHOWCASE_ACTION_CLOSE.y);
          caption(
            "Deployment simulated before the merge",
            [505, 352, 1306, 76],
            "below",
            "end",
          );
          await click(TABS.validation, TAB_Y);
          await sleep(2200);
          caption("");
          await click(CONTENT.x, CONTENT.y, { scroll: -4 });
          caption("Every action is checked too", await panelBox(actionsResult));
          await sleep(3000);
          caption("");
          // The tabs scroll with what they show: back to the top to reach them
          await click(CONTENT.x, CONTENT.y, { scroll: 8 });
          caption("Code quality checked by MegaLinter", [505, 352, 1326, 420]);
          await click(TABS.codeQuality, TAB_Y);
          await sleep(2400);

          // Merged on GitHub: the stills take the place of the panel loading
          // the merged Pull Request and its running deployment. They bring
          // their own captions.
          await cut(async () => {
            await showcase.setState("deploying");
            await openPipeline();
          }, showcase.stillsDir);
          const deployment = `deepAll(panelDocument, 'g.edgePaths path[id*="L_integrationBranch_integrationOrg_"], g.node[id*="flowchart-integrationOrg-"]')`;
          caption(
            "Deployed by your own CI/CD pipeline",
            await panelBox(deployment),
          );
          await sleep(4000);
          await cut(async () => {
            await showcase.setState("deployed");
            await openPipeline();
          });
          caption("Deployment successful", await panelBox(deployment));
          await sleep(2800);

          caption(
            "Every branch lists what it received",
            [505, 330, 1326, 82],
            "below",
            "end",
          );
          await clickBranchNode("integration");
          await sleep(2300);
          caption("");
          await click(SHOWCASE_MERGED_ROW.x, SHOWCASE_MERGED_ROW.y);
          await sleep(200);
          const offset = SHOWCASE_FROM_WINDOW_OFFSET;
          const tabY = TAB_Y + offset;
          caption(
            "What was deployed",
            [505, 352 + offset, 1306, 76],
            "below",
            "end",
          );
          await click(TABS.deployment, tabY);
          await sleep(2000);
          caption("");
          await click(CONTENT.x, CONTENT.y, { scroll: -4 });
          caption("The result of every action", await panelBox(actionsResult));
          await sleep(3000);
          caption("");
          await click(CONTENT.x, CONTENT.y, { scroll: 8 });
          // Rows of the actions list: 77 pixels each, the first one at 407
          const row = (index: number): number => 407 + offset + 77 * index;
          caption(
            "Automated actions ran with the deployment",
            [505, row(1), 1306, 231],
            "above",
            "end",
          );
          await click(TABS.actions, tabY);
          await sleep(2600);
          const lastAction: [number, number, number, number] = [
            505,
            row(4),
            1306,
            78,
          ];
          caption("One manual step left: mark it as done", lastAction);
          await sleep(3000);
          await click(1658, 753 + offset); // "Mark as done in integration"
          await sleep(1300);
          caption("Done, and tracked for everyone", lastAction);
          await sleep(3000);

          // The dev orgs, which now miss what was merged, then the backpromote of one of them
          caption("");
          // Closing the Pull Request shows the window of the branch it was opened from again
          await pageAction(`deepAll(panelDocument, ".slds-modal__close")`);
          await sleep(900);
          await pageAction(`deepAll(panelDocument, ".slds-modal__close")`);
          await sleep(900);
          await showDevOrgsView();
          await sleep(900);
          caption(
            "Dev orgs: every sandbox and scratch org of the team",
            await panelBox(`deepAll(panelDocument, ".hardis-dlist.orgs")`),
            "right",
          );
          await sleep(3400);
          caption(
            "This one misses what the team merged: backpromote it",
            await panelBox(DEV_ORG_LINE),
          );
          await sleep(3200);
          await openBackpromoteOfDevOrg(panelManager);
          caption(
            "Backpromote: get the Pull Requests of your teammates",
            await panelBox(BACKPROMOTE_WINDOW),
          );
          await sleep(3400);
          caption("");
          await scrollPanelTo(BACKPROMOTE_DECISION);
          caption(
            "What differs in your sandbox: overwrite, keep or merge",
            await panelBox(BACKPROMOTE_DECISION),
          );
          await sleep(3600);
        },
        10,
        {
          scripted: true,
          untilScenarioEnds: true,
          cards: showcase.cards,
        },
      );
    } finally {
      await showcase.restore();
      await served.restore();
      panelManager.disposePanel("s-backpromote");
      await httpSettings.update(
        "noProxy",
        undefined,
        vscode.ConfigurationTarget.Global,
      );
    }
  });

  test("recording: metadata retriever", async function () {
    if (!shouldTake("rec-metadata-retriever")) {
      this.skip();
    }
    await shootPanel(panelManager, {
      name: "metadata-retriever-for-recording",
      force: true,
      command: "vscode-sfdx-hardis.showMetadataRetriever",
      lwcId: "s-metadata-retriever",
      settleMs: 4000,
    });
    await record("metadata-retriever", 18, async () => {
      await click(571, 301); // Search Metadata
      await sleep(3000);
      await click(476, 428); // select the first result
      await sleep(1200);
      await click(476, 479); // and the second one
      await sleep(1500);
      for (let i = 0; i < 3; i++) {
        await click(1170, 700, { scroll: -2 });
      }
      await sleep(2000);
    });
  });

  test("recording: monitoring configuration", async function () {
    if (!shouldTake("rec-monitoring-config")) {
      this.skip();
    }
    await shootPanel(panelManager, {
      name: "monitoring-config-for-recording",
      force: true,
      command: "vscode-sfdx-hardis.showMonitoringConfig",
      lwcId: "s-monitoring-config",
      settleMs: 3000,
    });
    await record("monitoring-config", 18, async () => {
      await sleep(1500);
      await click(1230, 291); // open a frequency picker
      await sleep(2500);
      await click(1230, 291); // close it
      await sleep(1000);
      for (let i = 0; i < 6; i++) {
        await click(1170, 600, { scroll: -3 });
      }
      await sleep(2000);
    });
  });

  test("recording: documentation workbench", async function () {
    if (!shouldTake("rec-documentation-workbench")) {
      this.skip();
    }
    await shootPanel(panelManager, {
      name: "documentation-workbench-for-recording",
      force: true,
      command: "vscode-sfdx-hardis.showDocumentationWorkbench",
      lwcId: "s-documentation-workbench",
      settleMs: 3000,
    });
    await record("documentation-workbench", 15, async () => {
      await sleep(1500);
      for (let i = 0; i < 6; i++) {
        await click(1170, 600, { scroll: -3 });
      }
      await sleep(2000);
      for (let i = 0; i < 6; i++) {
        await click(1170, 600, { scroll: 3 });
      }
      await sleep(1500);
    });
  });

  /**
   * Runs one of the CI/CD workflow commands and records it, answering each
   * question after a pause long enough for the prompt to be visible in the GIF.
   * It starts on the first question, and ends a few seconds after the card that
   * says how the command ended. `seconds` is its longest length.
   */
  async function recordWorkflowCommand(
    name: string,
    command: string,
    seconds: number,
    answers: Array<{ prompt: string; data: any }>,
  ): Promise<void> {
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    await sleep(400);
    const asked = trackAskedPrompts();
    const panelId = await runCommandAndWaitForPanel(panelManager, command);
    const panel = panelManager.getPanel(panelId);
    await waitFor(
      () => asked(answers[0].prompt),
      30000,
      `prompt ${answers[0].prompt}`,
    );
    const scenario = async () => {
      for (const answer of answers) {
        await waitFor(
          () => asked(answer.prompt),
          30000,
          `prompt ${answer.prompt}`,
        );
        await sleep(1800); // the question must be readable in the recording
        panel.simulateWebviewMessage({ type: "submit", data: answer.data });
      }
      await waitFor(
        () => panelManager.getPanel(panelId)?.commandStatus === "completed",
        40000,
        `${command} to complete`,
      );
      await sleep(5000);
    };
    // 10 frames per second: the confetti of a success falls for two seconds
    await record(name, seconds, scenario, 10, { untilScenarioEnds: true });
  }

  test("recording: new user story", async function () {
    if (!shouldTake("rec-work-new")) {
      this.skip();
    }
    await recordWorkflowCommand("work-new", "sf hardis:work:new", 120, [
      { prompt: "targetBranch", data: { targetBranch: "integration" } },
      { prompt: "storyType", data: { storyType: "feature" } },
      {
        prompt: "storyName",
        data: { storyName: "CRM-123 Sync accounts with SAP" },
      },
      { prompt: "orgType", data: { orgType: "sandbox" } },
      { prompt: "sandboxOrg", data: { sandboxOrg: "dev" } },
      { prompt: "openOrg", data: { openOrg: "no" } },
    ]);
  });

  test("recording: save / publish user story", async function () {
    if (!shouldTake("rec-work-save")) {
      this.skip();
    }
    await recordWorkflowCommand("work-save", "sf hardis:work:save", 120, [
      { prompt: "commitReady", data: { commitReady: "commitReady" } },
      { prompt: "pushCommits", data: { pushCommits: "yes" } },
    ]);
  });

  // Recordings of the VS Code user guides: one GIF per panel, played at the
  // top of its guide page
  test("recording: welcome page", async function () {
    if (!shouldTake("rec-welcome")) {
      this.skip();
    }
    await shootPanel(panelManager, {
      name: "welcome-for-recording",
      force: true,
      command: "vscode-sfdx-hardis.showWelcome",
      lwcId: "s-welcome",
      settleMs: 3500,
    });
    await record("welcome", 14, async () => {
      await sleep(1500);
      for (let i = 0; i < 3; i++) {
        await click(1170, 700, { scroll: -2 });
      }
      await sleep(2000);
      for (let i = 0; i < 4; i++) {
        await click(1170, 700, { scroll: 4 });
      }
      await sleep(2500);
    });
  });

  test("recording: org monitoring", async function () {
    if (!shouldTake("rec-org-monitoring")) {
      this.skip();
    }
    await shootPanel(panelManager, {
      name: "org-monitoring-for-recording",
      force: true,
      command: "vscode-sfdx-hardis.showOrgMonitoring",
      lwcId: "s-org-monitoring",
      settleMs: 3500,
    });
    await record("org-monitoring", 16, async () => {
      await sleep(1500);
      await click(1450, 218); // "Packages" menu
      await sleep(2500);
      await click(1450, 218); // closed again
      await sleep(1000);
      for (let i = 0; i < 4; i++) {
        await click(1170, 700, { scroll: -3 });
      }
      await sleep(2500);
    });
  });

  test("recording: command runner", async function () {
    if (!shouldTake("rec-command-runner")) {
      this.skip();
    }
    await recordWorkflowCommand(
      "command-runner",
      "sf hardis:org:mock-showcase",
      120,
      [
        { prompt: "setDefault", data: { setDefault: "yes" } },
        {
          prompt: "customSettings",
          data: { customSettings: ["APITalenDev__c", "Languages__c"] },
        },
        { prompt: "auditDays", data: { auditDays: 30 } },
      ],
    );
  });

  test("recording: metadata dependencies", async function () {
    if (!shouldTake("rec-metadata-dependencies")) {
      this.skip();
    }
    await shootPanel(panelManager, {
      name: "metadata-dependencies-for-recording",
      force: true,
      command: "vscode-sfdx-hardis.showMetadataDependencies",
      lwcId: "s-metadata-dependencies",
      settleMs: 4000,
      commandArgs: { type: "CustomObject", name: "Invoice__c" },
    });
    await record("metadata-dependencies", 16, async () => {
      await sleep(1500);
      await click(492, 465); // select the first component
      await sleep(900);
      await click(492, 515); // and the second one
      await sleep(1500);
      await click(1833, 465); // row menu of the first component
      await sleep(2500);
      await click(1833, 465); // closed again
      await sleep(1000);
      for (let i = 0; i < 3; i++) {
        await click(1170, 700, { scroll: -2 });
      }
      await sleep(2000);
    });
  });

  test("recording: data workbench", async function () {
    if (!shouldTake("rec-data-workbench")) {
      this.skip();
    }
    await shootPanel(panelManager, {
      name: "data-workbench-for-recording",
      force: true,
      command: "vscode-sfdx-hardis.showDataWorkbench",
      lwcId: "s-data-workbench",
      settleMs: 3500,
    });
    await record("data-workbench", 16, async () => {
      await sleep(1000);
      await click(625, 272); // first workspace
      await sleep(2500);
      await click(625, 400); // second workspace
      await sleep(2500);
      await click(625, 272); // back to the first one
      await sleep(1500);
      for (let i = 0; i < 3; i++) {
        await click(1370, 700, { scroll: -2 });
      }
      await sleep(2000);
    });
  });

  test("recording: files workbench", async function () {
    if (!shouldTake("rec-files-workbench")) {
      this.skip();
    }
    await shootPanel(panelManager, {
      name: "files-workbench-for-recording",
      force: true,
      command: "vscode-sfdx-hardis.showFilesWorkbench",
      lwcId: "s-files-workbench",
      settleMs: 3500,
    });
    await record("files-workbench", 14, async () => {
      await sleep(1000);
      await click(625, 272); // first workspace
      await sleep(2500);
      await click(625, 400); // second workspace
      await sleep(2500);
      await click(1673, 294); // "Edit": the workspace dialog
      await sleep(3000);
    });
  });

  test("extension configuration", async function () {
    await shootPanel(panelManager, {
      name: "extension-config",
      command: "vscode-sfdx-hardis.showExtensionConfig",
      lwcId: "s-extension-config",
      settleMs: 3000,
    });
  });

  test("sidebar: dependencies tree alone", async function () {
    if (!shouldTake("sidebar-dependencies")) {
      this.skip();
    }
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    await vscode.commands.executeCommand(
      "workbench.view.extension.sfdx-hardis-explorer",
    );
    await sleep(2000);
    await click(130, 57); // COMMANDS header: collapse
    await click(130, 85); // STATUS header (moved up): collapse
    await cleanChrome();
    await captureStable("sidebar-dependencies");
    // Restore the default side bar layout for the next screenshots
    await click(130, 85); // STATUS: expand
    await click(130, 57); // COMMANDS: expand
  });
  test("sidebar: commands tree with every CI/CD section expanded", async function () {
    if (!shouldTake("sidebar-commands")) {
      this.skip();
    }
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    await vscode.commands.executeCommand(
      "workbench.view.extension.sfdx-hardis-explorer",
    );
    await sleep(2000);
    // Collapse the Status and Dependencies views so the commands tree gets the
    // full height of the side bar
    await click(130, 664); // DEPENDENCIES header
    await click(130, 362); // STATUS header
    await parkPointer();
    await cleanChrome();
    await capture("sidebar-commands-collapsed");

    // Expand, capture and collapse again each section holding a documented menu
    // entry. The section is found by its id and expanded through the tree view,
    // not by clicking a row at a fixed height: a project that declares its own
    // menus adds rows above these, and clicking a hardcoded y then expanded
    // nothing and produced seven identical captures.
    const sections: Array<{ name: string; id: string }> = [
      // The custom menus a project declares in customCommands. Absent from the
      // product fixture; the training one declares one per level, and they are
      // the entry point of every lab of the course.
      { name: "custom-menu", id: "training-level-1" },
      { name: "custom-menu-2", id: "training-level-2" },
      { name: "custom-menu-3", id: "training-level-3" },
      { name: "advanced", id: "cicd-advanced" },
      { name: "misc", id: "cicd-misc" },
      { name: "org-operations", id: "org-operations" },
      { name: "setup", id: "setup-config" },
      { name: "packaging", id: "packaging" },
    ];
    const topics = await commandsProvider.getChildren();
    for (const section of sections) {
      const node = topics.find((topic: any) => topic.id === section.id);
      if (!node) {
        console.log(
          `      [shot] sidebar section ${section.id} not in the tree`,
        );
        continue;
      }
      await commandsTreeView.reveal(node, { expand: true, select: false });
      await sleep(900);
      await parkPointer();
      await cleanChrome();
      await capture(`sidebar-commands-${section.name}`);
      // Collapsing is not exposed, so the tree is rebuilt instead: refreshing
      // the provider returns every section to its declared collapsed state.
      await vscode.commands.executeCommand(
        "vscode-sfdx-hardis.refreshCommandsView",
      );
      await sleep(900);
    }
    // Restore the default side bar layout for the next screenshots
    await click(130, 362); // STATUS: expand
    await click(130, 664); // DEPENDENCIES: expand
  });

  // Scratch Org Pool panel, from the pool the mocked sf CLI describes (4 scratch orgs
  // available of 5, stored in the git provider). The fixture project has no poolConfig:
  // the panel is opened by its command. The second capture is taken two zoom levels out,
  // so the whole panel fits, down to its action cards.
  test("scratch org pool", async function () {
    if (!shouldTake("scratch-org-pool")) {
      this.skip();
    }
    const poolReady = (initData: any) =>
      initData.loading === false && !!initData.pool;
    await shootPanel(panelManager, {
      name: "scratch-org-pool",
      command: "vscode-sfdx-hardis.showScratchOrgPool",
      lwcId: "s-scratch-org-pool",
      ready: poolReady,
      settleMs: 3000,
      force: true,
    });
    await vscode.commands.executeCommand("workbench.action.zoomOut");
    await vscode.commands.executeCommand("workbench.action.zoomOut");
    await sleep(800);
    try {
      await shootPanel(panelManager, {
        name: "scratch-org-pool-full",
        command: "vscode-sfdx-hardis.showScratchOrgPool",
        lwcId: "s-scratch-org-pool",
        ready: poolReady,
        settleMs: 3000,
        force: true,
      });
    } finally {
      await vscode.commands.executeCommand("workbench.action.zoomIn");
      await vscode.commands.executeCommand("workbench.action.zoomIn");
      await sleep(800);
    }
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
  });

  // The settings menu of the DevOps Pipeline with its Scratch Org Pool entry, which only a
  // project with a pool shows. The fixture project has none, and must keep none for every
  // other capture: the pool is declared in the copy of the project for this capture only,
  // and removed right after. It is the last test for the same reason.
  test("scratch org pool: entry of the pipeline settings menu", async function () {
    if (!shouldTake("scratch-org-pool-menu")) {
      this.skip();
    }
    const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    if (!workspaceRoot) {
      throw new Error("No workspace folder to declare a scratch org pool in");
    }
    const configFile = path.join(workspaceRoot, ".sfdx-hardis.yml");
    const configBefore = fs.existsSync(configFile)
      ? fs.readFileSync(configFile, "utf8")
      : null;
    const poolConfig = [
      "poolConfig:",
      "  storageService: gitProvider",
      "  maxScratchOrgsNumber: 5",
      "",
    ].join(os.EOL);
    fs.writeFileSync(
      configFile,
      configBefore ? configBefore.trimEnd() + os.EOL + poolConfig : poolConfig,
    );
    try {
      // Same name as the final capture, which replaces this one: no other capture is written
      await shootPanel(panelManager, {
        name: "scratch-org-pool-menu",
        command: "vscode-sfdx-hardis.showPipeline",
        lwcId: "s-pipeline",
        ready: (data) =>
          pipelineFullyLoaded(data) &&
          data.pipelineData?.scratchOrgPoolEnabled === true,
        settleMs: 9000,
        force: true,
      });
      await click(1622, 104); // gear menu of the header
      await sleep(2500);
      await captureStable("scratch-org-pool-menu");
    } finally {
      if (configBefore === null) {
        fs.rmSync(configFile, { force: true });
      } else {
        fs.writeFileSync(configFile, configBefore);
      }
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    }
  });

  // Runs last: a panel never opens with a horizontal scrollbar, in VS Code or in a screenshot
  test("no capture shows a horizontal scrollbar", function () {
    const lines = [...horizontalScrollbars.entries()].map(
      ([name, offenders]) => `${name}: ${offenders.join(", ")}`,
    );
    if (lines.length > 0) {
      throw new Error(
        `Horizontal scrollbar in ${lines.length} capture(s):${os.EOL}${lines.join(os.EOL)}`,
      );
    }
  });
});
