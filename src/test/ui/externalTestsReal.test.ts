import * as assert from "assert";
import * as vscode from "vscode";
import { activateExtension, waitFor } from "./uiTestUtils";
import { captureWindowTo, inWebview } from "./cdpWindow";
import { getAllTranslations, t } from "../../i18n/i18n";

/**
 * The external tests in the extension against a REAL project: the test tool icons of the DevOps
 * Pipeline header with their connection, the External tests tab of the Pipeline Settings (project
 * scope, then the uat branch), and the External tests tab of a Pull Request window with the results
 * read by the real sf hardis:project:external-test:check from TestZeus and the generic command.
 *
 * The external-tests end to end scenario of sfdx-hardis runs it after some of its steps, to check
 * what the panels show and to capture them. It only reads: it never runs an external test and never
 * saves a setting. Besides what EXPECT asks, it fails on the UI defects it can see in the DOM: a
 * panel wider than its window, a text cut at the right edge, a table that scrolls sideways, an
 * empty cell where a value is expected, "undefined", "null" or "[object Object]" shown, a raw
 * i18n key or {{placeholder}} left in a text.
 *
 *   SFDX_HARDIS_REAL_EXTERNAL_TESTS=true
 *   SFDX_HARDIS_LAB_WORKSPACE                 a clone of the repository, opened as the workspace
 *   SFDX_HARDIS_REAL_EXTERNAL_TESTS_SHOTS     folder of the captures
 *   SFDX_HARDIS_REAL_EXTERNAL_TESTS_PREFIX    prefix of the capture names (ex: 05-uat-blocked)
 *   SFDX_HARDIS_REAL_EXTERNAL_TESTS_PR        optional: number of the Pull Request whose External
 *                                             tests tab is checked and captured
 *   SFDX_HARDIS_REAL_EXTERNAL_TESTS_EXPECT    optional JSON, what must be shown before the capture:
 *                                             { "providers": { "<tool>": "connected" | "notConnected"
 *                                                 | "notChecked" },
 *                                               "pr": { "<external test id or label>": "<status>" },
 *                                               "recorded": { "<external test id>@<org branch>":
 *                                                 "<status>" } }
 *                                             status: passed, failed, error, missing, running,
 *                                             triggered, skipped or unknown
 *   plus GITHUB_TOKEN (the Pull Requests) and TESTZEUS_TOKEN (the test tool) in the environment,
 *   and an sf CLI whose sfdx-hardis has hardis:project:external-test:* (sf plugins link of the
 *   branch under test)
 *
 *   yarn dev && yarn compile && node ./out/test/runUiTest.js
 *
 * Captures, in SHOTS: <prefix>-pipeline, <prefix>-settings-external-tests (and -2 when the lists do
 * not fit), <prefix>-settings-external-tests-uat (and -2), <prefix>-pr-external-tests (and -2 when
 * the tests that did not pass are below the window), <prefix>-pr-external-tests-kept and
 * <prefix>-pr-external-tests-kept-tests (the results kept on the Pull Request, and the tests of the
 * first one that has some).
 */

const REAL_MODE = process.env.SFDX_HARDIS_REAL_EXTERNAL_TESTS === "true";
const PIPELINE_LWC_ID = "s-pipeline";
const SETTINGS_LWC_ID = "s-pipeline-config";
const UAT_BRANCH = "uat";
// The pipeline lists its branches and Pull Requests with the real CLI and the git provider
const WAIT_FOR_PIPELINE_MS = 180000;
// The connection of the test tools is checked once the Pull Requests are loaded: one sfdx-hardis
// start, then a call to each test tool
const WAIT_FOR_PROVIDERS_MS = 300000;
// The Pipeline Settings read the local config, then the connection again (cached by the header)
const WAIT_FOR_SETTINGS_MS = 180000;
// The tab shows once sf hardis:project:external-test:list answered for the Pull Request
const WAIT_FOR_GATES_MS = 300000;
// sf hardis:project:external-test:check reads every result in the test tools
const WAIT_FOR_CHECK_MS = 600000;
const SUITE_TIMEOUT_MS = 1800000;

// Status of an external test -> its i18n key (STATUS_LABEL_KEYS of s/externalTestUtils)
const STATUS_LABEL_KEYS: Record<string, string> = {
  passed: "externalTestStatusPassed",
  failed: "externalTestStatusFailed",
  error: "externalTestStatusError",
  missing: "externalTestStatusMissing",
  running: "externalTestStatusRunning",
  triggered: "externalTestStatusTriggered",
  skipped: "externalTestStatusSkipped",
  unknown: "externalTestStatusUnknown",
};
// Hue of a connection pill of the Pipeline Settings -> state (PROVIDER_STATES of s/externalTestUtils)
const PILL_STATES: Record<string, string> = {
  success: "connected",
  failed: "notConnected",
  running: "checking",
  unknown: "notChecked",
};
// Texts that are never meant to be shown: a value that was not there, an object printed as is, an
// interpolation left in a translation
const BAD_TEXT_SOURCE =
  "(^|[^\\w])(undefined|null|NaN)([^\\w]|$)|\\[object Object\\]|\\{\\{\\s*\\w+\\s*\\}\\}";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// Helpers of the page of a webview, next to deepAll and panelDocument (see inWebview). No template
// literal and no ${ in it: it is inserted as is in the expressions below.
const PAGE_HELPERS = String.raw`
  const view = panelDocument.defaultView;
  const isVisible = (element) => {
    const rect = element.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) {
      return false;
    }
    const style = view.getComputedStyle(element);
    return style.display !== "none" && style.visibility !== "hidden" && Number(style.opacity) !== 0;
  };
  const parentOf = (element) =>
    element.parentElement || (element.getRootNode && element.getRootNode().host) || null;
  const deepText = (root) => {
    const parts = [];
    const walk = (node) => {
      for (const child of Array.from(node.childNodes || [])) {
        if (child.nodeType === 3) {
          parts.push(child.nodeValue);
        } else if (child.nodeType === 1 && !["STYLE", "SCRIPT", "TEMPLATE"].includes(child.tagName)) {
          walk(child);
          if (child.shadowRoot) {
            walk(child.shadowRoot);
          }
        }
      }
    };
    walk(root);
    if (root.shadowRoot) {
      walk(root.shadowRoot);
    }
    return parts.join(" ").replace(/\s+/g, " ").trim();
  };
  // The rows of a lightning datatable: its key, and per field the text and the pill of the cell
  const tableRows = (table) => {
    const base = table.shadowRoot || table;
    return deepAll(base, "tr[data-row-key-value]")
      .filter((row) => row.getAttribute("data-row-key-value") !== "HEADER")
      .map((row) => {
        const cells = {};
        for (const cell of Array.from(row.children)) {
          const colKey = cell.getAttribute("data-col-key-value") || "";
          if (!colKey) {
            continue;
          }
          const field = colKey.replace(/-[^-]+-\d+$/, "");
          const pill = deepAll(cell, ".hardis-pill")[0] || null;
          cells[field] = {
            text: deepText(cell),
            label: cell.getAttribute("data-label") || field,
            pillClass: pill ? String(pill.className || "") : "",
          };
        }
        return { key: row.getAttribute("data-row-key-value") || "", cells };
      });
  };
  const describe = (element, text) => {
    const classes = String(element.className && element.className.baseVal !== undefined ? element.className.baseVal : element.className || "")
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .join(".");
    return element.tagName.toLowerCase() + (classes ? "." + classes : "") + (text ? ' "' + text.slice(0, 80) + '"' : "");
  };
  // An element whose overflow is clipped or scrolled by an ancestor that fits in the window is cut
  // on purpose (a table that scrolls, an ellipsis): the check of the scrollers reports the tables
  const clippedByDesign = (element) => {
    let current = parentOf(element);
    while (current && current.nodeType === 1) {
      const style = view.getComputedStyle(current);
      if (["auto", "scroll", "hidden", "clip"].includes(style.overflowX)) {
        return current.getBoundingClientRect().right <= view.innerWidth + 1;
      }
      current = parentOf(current);
    }
    return false;
  };
  // The UI defects of the elements under each scope: options.keys are the i18n keys (a text equal to
  // one is a key left untranslated), options.required the fields of datatable cells that must
  // never be empty, by datatable selector
  const findDefects = (scopes, options) => {
    const defects = [];
    const add = (text) => {
      if (!defects.includes(text) && defects.length < 40) {
        defects.push(text);
      }
    };
    const badText = new RegExp(options.badText);
    const keys = new Set(options.keys || []);
    const isRawKey = (text) =>
      /^externalTest[A-Z]\w*$/.test(text) || (keys.has(text) && /[a-z][A-Z]/.test(text));
    const page = panelDocument.scrollingElement || panelDocument.documentElement;
    if (page && page.scrollWidth > page.clientWidth + 2) {
      add("the panel scrolls sideways: " + page.scrollWidth + "px of content in " + page.clientWidth + "px");
    }
    for (const scope of scopes) {
      const base = scope.shadowRoot || scope;
      for (const element of [scope].concat(deepAll(base, "*"))) {
        if (["STYLE", "SCRIPT", "TEMPLATE"].includes(element.tagName) || !isVisible(element)) {
          continue;
        }
        const own = Array.from(element.childNodes || [])
          .filter((node) => node.nodeType === 3)
          .map((node) => node.nodeValue)
          .join(" ")
          .replace(/\s+/g, " ")
          .trim();
        if (own) {
          if (badText.test(own)) {
            add("text shown: " + describe(element, own));
          }
          if (isRawKey(own)) {
            add("untranslated i18n key shown: " + describe(element, own));
          }
          const rect = element.getBoundingClientRect();
          if (rect.right > view.innerWidth + 1 && !clippedByDesign(element)) {
            add("cut at the right edge of the panel: " + describe(element, own));
          }
        }
        for (const attribute of ["title", "aria-label", "alt", "placeholder"]) {
          const value = (element.getAttribute(attribute) || "").trim();
          if (value && (badText.test(value) || isRawKey(value))) {
            add(attribute + ' "' + value.slice(0, 80) + '" on ' + describe(element, ""));
          }
        }
      }
      for (const scroller of deepAll(base, ".slds-scrollable_x")) {
        if (isVisible(scroller) && scroller.scrollWidth > scroller.clientWidth + 4) {
          add("a table scrolls sideways: " + scroller.scrollWidth + "px of columns in " + scroller.clientWidth + "px");
        }
      }
      for (const selector of Object.keys(options.required || {})) {
        const tables = (scope.matches && scope.matches(selector) ? [scope] : []).concat(deepAll(base, selector));
        for (const table of tables) {
          if (!isVisible(table)) {
            continue;
          }
          for (const row of tableRows(table)) {
            for (const field of options.required[selector]) {
              const cell = row.cells[field];
              if (cell && !cell.text) {
                add("empty " + cell.label + " in the row " + row.key);
              }
            }
          }
        }
      }
    }
    return defects;
  };
`;

suite("External tests on a real project", function () {
  this.timeout(SUITE_TIMEOUT_MS);

  const shotsDir = process.env.SFDX_HARDIS_REAL_EXTERNAL_TESTS_SHOTS || "";
  const prefix = process.env.SFDX_HARDIS_REAL_EXTERNAL_TESTS_PREFIX || "step";
  const prNumber = Number(process.env.SFDX_HARDIS_REAL_EXTERNAL_TESTS_PR || "");
  let expectedProviders: Record<string, string> = {};
  let expectedPr: Record<string, string> = {};
  let expectedRecorded: Record<string, string> = {};
  let panelManager: any;
  // Label of each test tool shown by the header, by key: how the Pipeline Settings rows are matched
  const providerLabels: Record<string, string> = {};
  let i18nKeys: string[] = [];

  suiteSetup(async function () {
    if (!REAL_MODE) {
      this.skip();
    }
    const expected = parseExpected();
    expectedProviders = expected.providers;
    expectedPr = expected.pr;
    expectedRecorded = expected.recorded;
    i18nKeys = Object.keys(getAllTranslations());
    const api = await activateExtension();
    panelManager = api.getLwcPanelManager();
    await closeSideBars();
    await vscode.commands.executeCommand("vscode-sfdx-hardis.showPipeline");
    const panel: any = await waitFor(
      () => panelManager.getPanel(PIPELINE_LWC_ID),
      60000,
      "the pipeline panel to open",
    );
    await waitFor(
      () => {
        const state = panel.getInitializationData();
        return state && state.prLoading === false && state.pipelineData
          ? state
          : null;
      },
      WAIT_FOR_PIPELINE_MS,
      "the pipeline to be loaded with its Pull Requests",
      1000,
    );
  });

  test("the DevOps Pipeline header shows one icon per declared test tool", async function () {
    const problems: string[] = [];
    // The icons come once the Pull Requests are loaded, grey until each tool answered
    let shown: any[] = [];
    let settled = false;
    const start = Date.now();
    while (Date.now() - start < WAIT_FOR_PROVIDERS_MS) {
      const icons = await headerIcons();
      if (Array.isArray(icons)) {
        shown = icons;
        settled =
          Object.keys(expectedProviders).length > 0
            ? Object.entries(expectedProviders).every(([provider, state]) =>
                icons.some(
                  (icon: any) =>
                    icon.provider === provider && icon.state === state,
                ),
              )
            : icons.length > 0 &&
              icons.every((icon: any) => icon.state !== "notChecked");
        if (settled) {
          break;
        }
      }
      await sleep(2000);
    }
    for (const icon of shown) {
      providerLabels[icon.provider] = icon.label;
      console.log(
        `      test tool ${icon.provider} (${icon.label}): ${icon.state}, "${icon.tooltip}"`,
      );
    }
    if (!settled) {
      console.log(
        `      the test tool icons did not settle in ${WAIT_FOR_PROVIDERS_MS / 1000}s`,
      );
    }
    // Give the header the time to settle before it is captured
    await sleep(2000);
    await capture("pipeline");
    if (shown.length === 0) {
      problems.push(
        "[pipeline] no test tool icon in the DevOps Pipeline header (externalTestProviders declares none, or the pipeline never loaded)",
      );
    }
    for (const [provider, state] of Object.entries(expectedProviders)) {
      const icon = shown.find(
        (candidate: any) => candidate.provider === provider,
      );
      if (!icon) {
        problems.push(`[pipeline] no icon for the test tool ${provider}`);
      } else if (icon.state !== state) {
        problems.push(
          `[pipeline] ${provider} expected ${state}, shown ${icon.state} ("${icon.tooltip}")`,
        );
      }
    }
    if (problems.length > 0) {
      problems.push(`shown: ${describeIcons(shown)}`);
    }
    const defects = await pipelineHeaderDefects();
    problems.push(
      ...defects.map((defect) => `[pipeline] UI defect: ${defect}`),
    );
    assertNoProblems(problems);
  });

  test("Pipeline Settings External tests tab shows the declared tools and their status", async function () {
    const problems: string[] = [];
    panelManager.disposePanel(SETTINGS_LWC_ID);
    // The way a user gets there: the icon of a test tool without secrets (generic command). The icon
    // of a tool with secrets (TestZeus) asks for them, or offers to disconnect it, in a modal window
    const clicked = await inWebview(`
      const icon = deepAll(panelDocument, ".pipeline-test-providers button.provider-button").find(
        (button) => button.dataset.provider === "generic",
      );
      if (!icon) {
        return null;
      }
      icon.click();
      return true;
    `);
    if (!clicked) {
      // No icon: the command the icon runs, with the same tab
      await vscode.commands.executeCommand(
        "vscode-sfdx-hardis.showPipelineConfig",
        null,
        t("externalTestsSection"),
      );
    }
    const panel: any = await waitFor(
      () => panelManager.getPanel(SETTINGS_LWC_ID),
      WAIT_FOR_SETTINGS_MS,
      "the Pipeline Settings to open",
      500,
    );
    await waitForExternalTestsTab("the External tests tab of the project");
    // The connection of each declared tool: wait until none is being checked, or the expected ones
    let rows: any[] = [];
    let settled = false;
    const start = Date.now();
    while (Date.now() - start < WAIT_FOR_SETTINGS_MS) {
      const found = await settingsProviderRows();
      if (Array.isArray(found)) {
        rows = found;
        settled =
          Object.keys(expectedProviders).length > 0
            ? Object.entries(expectedProviders).every(([provider, state]) => {
                const row = rows.find((candidate: any) =>
                  isProviderRow(provider, candidate.label),
                );
                return !!row && row.state === state;
              })
            : rows.every(
                (row: any) =>
                  row.state !== "checking" && row.state !== "notChecked",
              );
        if (settled) {
          break;
        }
      }
      await sleep(2000);
    }
    for (const row of rows) {
      console.log(
        `      test tool row ${row.label}: ${row.state} "${row.status}" ${row.settings ? `(${row.settings})` : ""}`,
      );
    }
    if (!settled) {
      console.log(
        `      the connection pills did not settle in ${WAIT_FOR_SETTINGS_MS / 1000}s`,
      );
    }
    await sleep(2000);
    await capture("settings-external-tests");
    if (await scrollSettingsToLists()) {
      await sleep(1000);
      await capture("settings-external-tests-2");
    }
    for (const [provider, state] of Object.entries(expectedProviders)) {
      const row = rows.find((candidate: any) =>
        isProviderRow(provider, candidate.label),
      );
      if (!row) {
        problems.push(`[settings] no row for the test tool ${provider}`);
      } else if (row.state !== state) {
        problems.push(
          `[settings] ${provider} expected ${state}, shown ${row.state} ("${row.status}")`,
        );
      }
    }
    if (problems.length > 0) {
      problems.push(
        `shown: ${rows.map((row: any) => `${row.label} = ${row.state}`).join(", ") || "no test tool row"}`,
      );
    }
    problems.push(
      ...(await settingsDefects()).map(
        (defect) => `[settings] UI defect: ${defect}`,
      ),
    );

    // The same tab on the uat branch, when the scope selector of the panel offers it
    const state = panel.getInitializationData() || {};
    const branches: string[] = Array.isArray(state.availableBranches)
      ? state.availableBranches
      : [];
    if (branches.includes(UAT_BRANCH)) {
      const tabLabel = (await activeSettingsTab()) || t("externalTestsSection");
      panelManager.disposePanel(SETTINGS_LWC_ID);
      await vscode.commands.executeCommand(
        "vscode-sfdx-hardis.showPipelineConfig",
        UAT_BRANCH,
        tabLabel,
      );
      await waitFor(
        () => panelManager.getPanel(SETTINGS_LWC_ID),
        WAIT_FOR_SETTINGS_MS,
        `the Pipeline Settings of ${UAT_BRANCH} to open`,
        500,
      );
      await waitForExternalTestsTab(`the External tests tab of ${UAT_BRANCH}`);
      await sleep(3000);
      await capture("settings-external-tests-uat");
      if (await scrollSettingsToLists()) {
        await sleep(1000);
        await capture("settings-external-tests-uat-2");
      }
      problems.push(
        ...(await settingsDefects()).map(
          (defect) => `[settings ${UAT_BRANCH}] UI defect: ${defect}`,
        ),
      );
    } else {
      console.log(
        `      no ${UAT_BRANCH} in the scopes of the Pipeline Settings (${branches.join(", ") || "none"})`,
      );
    }
    panelManager.disposePanel(SETTINGS_LWC_ID);
    assertNoProblems(problems);
  });

  test("PR window External tests tab", async function () {
    if (!(prNumber > 0)) {
      this.skip();
    }
    const problems: string[] = [];
    panelManager.disposePanel(SETTINGS_LWC_ID);
    // The Pull Request link the other panels use: the pipeline opens the window of that Pull Request
    await vscode.commands.executeCommand("vscode-sfdx-hardis.showPipeline", {
      focus: "pullRequest",
      prNumber,
    });
    await closeSideBars();
    // The tab only shows once sfdx-hardis listed the external tests of the Pull Request
    await waitFor(
      async () =>
        (await inWebview(`
          const tab = deepAll(panelDocument, 'a[role="tab"][data-tab-value="externalTests"]')[0];
          if (!tab) {
            return null;
          }
          if (tab.getAttribute("aria-selected") !== "true") {
            tab.click();
            return null;
          }
          return true;
        `)) === true,
      WAIT_FOR_GATES_MS,
      `the External tests tab of the Pull Request #${prNumber} (no external test applies to it, or sf hardis:project:external-test:list failed)`,
      2000,
    );
    // Then their results, once sf hardis:project:external-test:check answered
    const checkingLabel = t("externalTestStatusChecking");
    const result: any = await waitFor(
      async () => {
        const read = await prExternalTests();
        return read &&
          !read.checking &&
          read.gates.length > 0 &&
          !read.gates.some((gate: any) => gate.status === checkingLabel)
          ? read
          : null;
      },
      WAIT_FOR_CHECK_MS,
      `the results of the external tests of #${prNumber}`,
      3000,
    );
    for (const gate of result.gates) {
      console.log(
        `      external test ${gate.id} (${gate.label}): ${gate.status}${gate.blocking ? `, ${gate.blocking}` : ""} - ${gate.summary}`,
      );
    }
    for (const failed of result.failedTests) {
      console.log(
        `      did not pass: ${failed.gate} / ${failed.name} ${failed.ticket} ${failed.status}`,
      );
    }
    for (const note of result.notes) {
      console.log(`      note: ${note}`);
    }
    await sleep(2000);
    await capture("pr-external-tests");
    if (result.failedTests.length > 0 && !result.failedTestsVisible) {
      await inWebview(`
        const failed = deepAll(panelDocument, 's-external-tests s-hardis-datatable[data-table="failedTests"]')[0];
        if (!failed) {
          return null;
        }
        failed.scrollIntoView({ block: "end" });
        return true;
      `);
      await sleep(1000);
      await capture("pr-external-tests-2");
    }
    const kept = await checkRecorded(result);
    problems.push(...kept.problems);
    problems.push(
      ...kept.defects.map(
        (defect: string) => `[pr #${prNumber}] UI defect: ${defect}`,
      ),
    );
    for (const [key, status] of Object.entries(expectedPr)) {
      const gate = result.gates.find(
        (candidate: any) => candidate.id === key || candidate.label === key,
      );
      const label = STATUS_LABEL_KEYS[status]
        ? t(STATUS_LABEL_KEYS[status])
        : status;
      if (!gate) {
        problems.push(`[pr #${prNumber}] external test ${key} not shown`);
      } else if (gate.status.toLowerCase() !== label.toLowerCase()) {
        problems.push(
          `[pr #${prNumber}] ${key} expected ${status} ("${label}"), shown "${gate.status}"`,
        );
      }
    }
    if (problems.length > 0) {
      problems.push(
        `shown: ${result.gates.map((gate: any) => `${gate.id} (${gate.label}) = ${gate.status}${gate.blocking ? ` [${gate.blocking}]` : ""}`).join(", ")}${result.notes.length > 0 ? `; notes: ${result.notes.join(" / ")}` : ""}`,
      );
    }
    problems.push(
      ...result.defects.map(
        (defect: string) => `[pr #${prNumber}] UI defect: ${defect}`,
      ),
    );
    assertNoProblems(problems);
  });

  // ---- helpers

  function parseExpected(): {
    providers: Record<string, string>;
    pr: Record<string, string>;
    recorded: Record<string, string>;
  } {
    const raw = process.env.SFDX_HARDIS_REAL_EXTERNAL_TESTS_EXPECT || "";
    if (!raw.trim()) {
      return { providers: {}, pr: {}, recorded: {} };
    }
    let parsed: any;
    try {
      parsed = JSON.parse(raw);
    } catch (error: any) {
      throw new Error(
        `SFDX_HARDIS_REAL_EXTERNAL_TESTS_EXPECT is not JSON: ${error?.message || error}`,
        { cause: error },
      );
    }
    const providers: Record<string, string> = {};
    for (const [provider, state] of Object.entries(parsed?.providers || {})) {
      providers[provider.trim().toLowerCase()] = normalizeProviderState(
        String(state),
      );
    }
    const pr: Record<string, string> = {};
    for (const [key, status] of Object.entries(parsed?.pr || {})) {
      pr[key] = String(status).trim().toLowerCase();
    }
    const recorded: Record<string, string> = {};
    for (const [key, status] of Object.entries(parsed?.recorded || {})) {
      recorded[key] = String(status).trim().toLowerCase();
    }
    return { providers, pr, recorded };
  }

  // A notification of VS Code can come at any time and cover the bottom right corner: cleared
  // before every capture, with the side bars closed so the panel takes the whole window
  async function capture(name: string): Promise<void> {
    await closeSideBars();
    await vscode.commands.executeCommand("notifications.clearAll");
    await sleep(500);
    await captureWindowTo(shotsDir, `${prefix}-${name}`);
  }

  async function closeSideBars(): Promise<void> {
    await vscode.commands.executeCommand("workbench.action.closeSidebar");
    await vscode.commands.executeCommand("workbench.action.closeAuxiliaryBar");
    await vscode.commands.executeCommand("workbench.action.closePanel");
    await vscode.commands.executeCommand("notifications.clearAll");
  }

  // The test tool icons of the pipeline header, each with its state read from its color and its
  // tooltip; null while the pipeline is not shown, an empty list when it shows none
  async function headerIcons(): Promise<any[] | null> {
    const icons = await inWebview(`
      if (deepAll(panelDocument, ".pipeline-tabs, .pipeline-container").length === 0) {
        return null;
      }
      return deepAll(panelDocument, ".pipeline-test-providers button.provider-button").map((button) => {
        const tile = deepAll(button, ".provider-icon")[0] || button.querySelector("span");
        const classes = tile ? String(tile.className || "") : "";
        return {
          provider: button.getAttribute("data-provider") || "",
          tooltip: button.getAttribute("title") || button.getAttribute("aria-label") || "",
          ariaLabel: button.getAttribute("aria-label") || "",
          colored: classes.includes("provider-colored"),
        };
      });
    `);
    if (!Array.isArray(icons)) {
      return null;
    }
    return icons.map((icon: any) => {
      const read = readHeaderTooltip(icon.tooltip, icon.colored);
      return { ...icon, ...read };
    });
  }

  // The state and the label of a header icon: colored when connected, else its tooltip says
  // whether the tool was checked (externalTestProviderTooltip* translations)
  function readHeaderTooltip(
    tooltip: string,
    colored: boolean,
  ): { state: string; label: string } {
    const connected = t("externalTestProviderTooltipConnected", { label: "" });
    const notChecked = t("externalTestProviderTooltipNotChecked", {
      label: "",
    });
    const notConnected = t("externalTestProviderTooltipNotConnected", {
      label: "",
      detail: "",
    });
    if (colored) {
      return {
        state: "connected",
        label: tooltip.endsWith(connected)
          ? tooltip.slice(0, tooltip.length - connected.length)
          : tooltip,
      };
    }
    if (tooltip.endsWith(notChecked)) {
      return {
        state: "notChecked",
        label: tooltip.slice(0, tooltip.length - notChecked.length),
      };
    }
    const at = tooltip.indexOf(notConnected.trim());
    return {
      state: "notConnected",
      label: at > 0 ? tooltip.slice(0, at) : tooltip,
    };
  }

  function describeIcons(icons: any[]): string {
    return (
      icons
        .map(
          (icon: any) => `${icon.provider} = ${icon.state} ("${icon.tooltip}")`,
        )
        .join(", ") || "no icon"
    );
  }

  async function pipelineHeaderDefects(): Promise<string[]> {
    const defects = await inWebview(`
      ${PAGE_HELPERS}
      const box = deepAll(panelDocument, ".pipeline-test-providers")[0];
      if (!box) {
        return null;
      }
      return findDefects([box], ${defectOptions({})});
    `);
    return Array.isArray(defects) ? defects : [];
  }

  // Waits for the Pipeline Settings shown on the External tests tab
  async function waitForExternalTestsTab(label: string): Promise<void> {
    const wanted = t("externalTestsSection");
    await waitFor(
      async () => ((await activeSettingsTab()) === wanted ? true : null),
      WAIT_FOR_SETTINGS_MS,
      label,
      1000,
    );
  }

  // The value of the tab shown by the Pipeline Settings (the label of its section)
  async function activeSettingsTab(): Promise<string | null> {
    return inWebview(`
      const tabset = deepAll(panelDocument, 'lightning-tabset[data-id="config-tabset"]')[0];
      if (!tabset) {
        return null;
      }
      const tab = deepAll(tabset.shadowRoot || tabset, 'a[role="tab"][aria-selected="true"]')[0]
        || deepAll(panelDocument, 'a[role="tab"][aria-selected="true"]')[0];
      return tab ? tab.getAttribute("data-tab-value") || (tab.textContent || "").trim() : null;
    `);
  }

  // The rows of the test tools table of the Pipeline Settings, with the state of their pill
  async function settingsProviderRows(): Promise<any[] | null> {
    const rows = await inWebview(`
      ${PAGE_HELPERS}
      const table = deepAll(panelDocument, 's-hardis-datatable[data-key="externalTestProviders"]')[0];
      if (!table) {
        return null;
      }
      return tableRows(table).map((row) => ({
        label: (row.cells._providerLabel || {}).text || "",
        settings: (row.cells._settings || {}).text || "",
        status: (row.cells._statusLabel || {}).text || "",
        pillClass: (row.cells._statusLabel || {}).pillClass || "",
      }));
    `);
    if (!Array.isArray(rows)) {
      return null;
    }
    return rows.map((row: any) => {
      const hue = (/hardis-status-(\w+)/.exec(row.pillClass) || [])[1] || "";
      return { ...row, state: PILL_STATES[hue] || hue || "none" };
    });
  }

  // When the lists of external tests end below the window, scrolls them into view: true when it did
  async function scrollSettingsToLists(): Promise<boolean> {
    const scrolled = await inWebview(`
      const tabset = deepAll(panelDocument, 'lightning-tabset[data-id="config-tabset"]')[0];
      if (!tabset) {
        return null;
      }
      const view = panelDocument.defaultView;
      const lists = ["externalTestsPreDeploy", "externalTestsPostDeploy", "externalTestProviders"]
        .map((key) => deepAll(panelDocument, 's-hardis-datatable[data-key="' + key + '"]')[0])
        .filter(Boolean);
      const body = deepAll(panelDocument, ".pipeline-config-tab-body")
        .find((element) => element.getBoundingClientRect().height > 0);
      const watched = lists.length > 0 ? lists : body ? [body] : [];
      const below = watched.some((element) => element.getBoundingClientRect().bottom > view.innerHeight);
      if (!below) {
        return false;
      }
      const first = deepAll(panelDocument, 's-hardis-datatable[data-key="externalTestsPreDeploy"]')[0]
        || deepAll(panelDocument, 's-hardis-datatable[data-key="externalTestsPostDeploy"]')[0];
      if (first) {
        first.scrollIntoView({ block: "center" });
      } else if (body) {
        body.scrollIntoView({ block: "end" });
      }
      return true;
    `);
    return scrolled === true;
  }

  async function settingsDefects(): Promise<string[]> {
    const defects = await inWebview(`
      ${PAGE_HELPERS}
      const tabset = deepAll(panelDocument, 'lightning-tabset[data-id="config-tabset"]')[0];
      if (!tabset) {
        return null;
      }
      const head = deepAll(panelDocument, ".hardis-page-head")[0];
      const bodies = deepAll(panelDocument, ".pipeline-config-tab-body").filter(isVisible);
      return findDefects((head ? [head] : []).concat(bodies), ${defectOptions({
        's-hardis-datatable[data-key="externalTestProviders"]': [
          "_providerLabel",
          "_statusLabel",
        ],
        's-hardis-datatable[data-key="externalTestsPreDeploy"]': [
          "id",
          "provider",
          "_modeDisplay",
        ],
        's-hardis-datatable[data-key="externalTestsPostDeploy"]': [
          "id",
          "provider",
          "_modeDisplay",
        ],
      })});
    `);
    return Array.isArray(defects) ? defects : [];
  }

  // The results kept on the Pull Request: each one read and compared with "recorded" of EXPECT, then
  // the tests of the first one that has some, opened with its Tests button. Both captured.
  async function checkRecorded(
    result: any,
  ): Promise<{ problems: string[]; defects: string[] }> {
    const problems: string[] = [];
    if (!result.recordedShown) {
      if (Object.keys(expectedRecorded).length > 0) {
        problems.push(
          `[pr #${prNumber}] the results kept on the Pull Request are not shown`,
        );
      }
      return { problems, defects: [] };
    }
    for (const row of result.recorded) {
      console.log(
        `      kept: ${row.label} / ${row.orgBranch}: ${row.status} - ${row.summary} (${row.date})`,
      );
    }
    for (const [key, status] of Object.entries(expectedRecorded)) {
      const [id, org] = key.split("@");
      const row = result.recorded.find(
        (candidate: any) =>
          candidate.key.startsWith(`${id}|`) && candidate.orgBranch === org,
      );
      const label = STATUS_LABEL_KEYS[status]
        ? t(STATUS_LABEL_KEYS[status])
        : status;
      if (!row) {
        problems.push(`[pr #${prNumber}] kept result ${key} not shown`);
      } else if (row.status.toLowerCase() !== label.toLowerCase()) {
        problems.push(
          `[pr #${prNumber}] kept result ${key} expected ${status} ("${label}"), shown "${row.status}"`,
        );
      }
    }
    await inWebview(`
      const label = deepAll(panelDocument, "s-external-tests .hardis-group-label").find(
        (candidate) => (candidate.textContent || "").trim() === ${JSON.stringify(t("externalTestRecordedTitle"))},
      );
      if (label) {
        label.scrollIntoView({ block: "start" });
      }
      return true;
    `);
    await sleep(1000);
    await capture("pr-external-tests-kept");
    // The first Tests button that is not disabled: the tests the tool ran for that result
    const opened = await inWebview(`
      const table = deepAll(panelDocument, 's-external-tests s-hardis-datatable[data-table="recorded"]')[0];
      if (!table) {
        return false;
      }
      const button = deepAll(table.shadowRoot || table, "button").find((candidate) => !candidate.disabled);
      if (!button) {
        return false;
      }
      button.click();
      return true;
    `);
    if (!opened) {
      return { problems, defects: [] };
    }
    const tests: any = await waitFor(
      async () => {
        const read = await prExternalTests();
        return read && read.recordedTests.length > 0 ? read : null;
      },
      10000,
      `the tests of a result kept on #${prNumber}`,
      500,
    );
    for (const test of tests.recordedTests) {
      console.log(
        `      kept test: ${test.name} ${test.ticket} ${test.status} ${test.duration}`,
      );
    }
    await inWebview(`
      // Its title is the last group label of the tab
      const labels = deepAll(panelDocument, "s-external-tests .hardis-group-label");
      if (labels.length > 0) {
        labels[labels.length - 1].scrollIntoView({ block: "start" });
      }
      return true;
    `);
    await sleep(1000);
    await capture("pr-external-tests-kept-tests");
    return { problems, defects: tests.defects };
  }

  // What the External tests tab of the Pull Request window shows: each external test with its status,
  // the tests that did not pass and whether they fit in the window, the notes, the UI defects
  async function prExternalTests(): Promise<any> {
    return inWebview(`
      ${PAGE_HELPERS}
      const tab = deepAll(panelDocument, "s-external-tests")[0];
      if (!tab) {
        return null;
      }
      const base = tab.shadowRoot || tab;
      const table = (name) => deepAll(base, 's-hardis-datatable[data-table="' + name + '"]')[0] || null;
      const gatesTable = table("gates");
      const gates = gatesTable
        ? tableRows(gatesTable).map((row) => ({
            id: row.key.replace(/^(pre|post)-deploy:/, ""),
            when: row.key.split(":")[0],
            label: (row.cells.label || {}).text || "",
            status: (row.cells.statusLabel || {}).text || "",
            statusPillClass: (row.cells.statusLabel || {}).pillClass || "",
            blocking: (row.cells.blockingLabel || {}).text || "",
            summary: (row.cells.summary || {}).text || "",
          }))
        : [];
      const failedTable = table("failedTests");
      const failedTests = failedTable
        ? tableRows(failedTable).map((row) => ({
            gate: (row.cells.gateLabel || {}).text || "",
            name: (row.cells.name || {}).text || "",
            ticket: (row.cells.ticket || {}).text || "",
            status: (row.cells.statusLabel || {}).text || "",
          }))
        : [];
      const failedTestsVisible = failedTable
        ? failedTable.getBoundingClientRect().bottom <= view.innerHeight &&
          failedTable.getBoundingClientRect().top >= 0
        : true;
      const notes = deepAll(base, ".hardis-note").filter(isVisible).map((note) => deepText(note));
      // The results kept on the Pull Request, and the tests of the one opened with its Tests button
      const recordedTable = table("recorded");
      const recorded = recordedTable
        ? tableRows(recordedTable).map((row) => ({
            key: row.key,
            label: (row.cells.label || {}).text || "",
            orgBranch: (row.cells.orgBranch || {}).text || "",
            status: (row.cells.statusLabel || {}).text || "",
            summary: (row.cells.summary || {}).text || "",
            date: (row.cells.dateLabel || {}).text || "",
          }))
        : [];
      const recordedTestsTable = table("recordedTests");
      const recordedTests = recordedTestsTable
        ? tableRows(recordedTestsTable).map((row) => ({
            name: (row.cells.name || {}).text || "",
            status: (row.cells.statusLabel || {}).text || "",
            ticket: (row.cells.ticket || {}).text || "",
            duration: (row.cells.duration || {}).text || "",
          }))
        : [];
      return {
        checking: deepAll(base, ".external-tests-checking").length > 0,
        gates,
        failedTests,
        failedTestsVisible,
        recordedShown: deepAll(base, ".hardis-group-label").some((label) => deepText(label) === ${JSON.stringify(t("externalTestRecordedTitle"))}),
        recorded,
        recordedTests,
        notes,
        defects: findDefects([tab], ${defectOptions({
          // The external tests, the tests that did not pass, the kept results and their tests
          's-hardis-datatable[data-table="gates"]': [
            "label",
            "whenLabel",
            "providerLabel",
            "statusLabel",
          ],
          's-hardis-datatable[data-table="failedTests"]': [
            "gateLabel",
            "name",
            "statusLabel",
          ],
          's-hardis-datatable[data-table="recorded"]': [
            "label",
            "whenLabel",
            "orgBranch",
            "statusLabel",
            "dateLabel",
          ],
          's-hardis-datatable[data-table="recordedTests"]': [
            "name",
            "statusLabel",
          ],
        })}),
      };
    `);
  }

  // Whether a row of the test tools table is that tool: it shows the label its header icon showed
  // (aer in "Generic command (aer)"), else a label that starts like its key (TestZeus for testzeus,
  // Generic command for generic)
  function isProviderRow(provider: string, label: string): boolean {
    return providerLabels[provider]
      ? label === providerLabels[provider] ||
          label.endsWith(`(${providerLabels[provider]})`)
      : sameProvider(provider, label);
  }

  // The options of findDefects, as a literal of the page
  function defectOptions(required: Record<string, string[]>): string {
    return JSON.stringify({
      badText: BAD_TEXT_SOURCE,
      keys: i18nKeys,
      required,
    });
  }

  function assertNoProblems(problems: string[]): void {
    if (problems.length > 0) {
      assert.fail(problems.join("; "));
    }
  }
});

// "connected", "notConnected" (also "not-connected", "disconnected"), "notChecked" (also "checking")
function normalizeProviderState(state: string): string {
  const compact = state.toLowerCase().replace(/[^a-z]/g, "");
  if (compact === "notconnected" || compact === "disconnected") {
    return "notConnected";
  }
  if (compact === "notchecked" || compact === "checking") {
    return "notChecked";
  }
  return compact;
}

// Whether the label of a test tool (TestZeus, Generic command) starts like its key
function sameProvider(provider: string, label: string): boolean {
  const compact = (value: string) =>
    value.toLowerCase().replace(/[^a-z0-9]/g, "");
  return (
    compact(label) === compact(provider) ||
    compact(label).startsWith(compact(provider))
  );
}
