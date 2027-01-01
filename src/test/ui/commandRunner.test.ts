import * as assert from "assert";
import { execFileSync } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { CdpWindow, captureWindowTo, inWebview } from "./cdpWindow";
import {
  activateExtension,
  readMockLog,
  runCommandAndWaitForPanel,
  waitFor,
} from "./uiTestUtils";

/**
 * UI integration tests for the command execution panel (Command Runner).
 *
 * The mocked sf CLI (test/fixtures/sf-shim) exposes a "showcase" command that
 * streams the full sfdx-hardis WebSocket protocol: action sections, raw logs,
 * sub-commands, a warning, a table, a select question, a progress bar, a
 * multiselect question and report files. The test answers the prompts through
 * the panel message bridge and asserts the run completes.
 *
 * Visual QA: set SFDX_HARDIS_VISUAL_SHOWCASE=true to also capture full-screen
 * PNGs of the panel at each interesting state (prompt shown, progress running,
 * multiselect shown, completed) into SFDX_HARDIS_VISUAL_SHOWCASE_DIR (defaults
 * to <tmp>/sfdx-hardis-visual). Combine with a slower pace if needed.
 */

const VISUAL_MODE = process.env.SFDX_HARDIS_VISUAL_SHOWCASE === "true";

function captureScreen(name: string): void {
  if (!VISUAL_MODE || process.platform !== "win32") {
    return;
  }
  const outDir =
    process.env.SFDX_HARDIS_VISUAL_SHOWCASE_DIR ||
    path.join(os.tmpdir(), "sfdx-hardis-visual");
  fs.mkdirSync(outDir, { recursive: true });
  const file = path.join(outDir, `${name}.png`);
  const psScript = [
    "Add-Type -AssemblyName System.Windows.Forms,System.Drawing;",
    "$b=[System.Windows.Forms.SystemInformation]::VirtualScreen;",
    "$bmp=New-Object System.Drawing.Bitmap $b.Width,$b.Height;",
    "$g=[System.Drawing.Graphics]::FromImage($bmp);",
    "$g.CopyFromScreen($b.Left,$b.Top,0,0,$bmp.Size);",
    `$bmp.Save('${file.replace(/'/g, "''")}',[System.Drawing.Imaging.ImageFormat]::Png);`,
  ].join(" ");
  try {
    execFileSync("powershell", ["-NoProfile", "-Command", psScript], {
      stdio: "pipe",
      timeout: 15000,
    });
    console.log(`      [visual] captured ${file}`);
  } catch (error) {
    console.log(
      `      [visual] screenshot failed: ${(error as Error).message}`,
    );
  }
}

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

// Screenshots are full-screen: bring the showcase panel to the foreground
// first, so a panel left open by a previous test does not cover it
async function focusAndCapture(panel: any, name: string): Promise<void> {
  if (VISUAL_MODE) {
    try {
      panel.reveal();
    } catch {
      // Panel may already be disposed at capture time
    }
    await sleep(400);
  }
  captureScreen(name);
}

suite("Command Runner UI tests", function () {
  this.timeout(120000);
  let api: any;

  suiteSetup(async function () {
    api = await activateExtension();
  });

  test("showcase command streams the full protocol (sections, sub-commands, table, prompts, progress, reports) and completes", async function () {
    const panelManager = api.getLwcPanelManager();
    const mockLogStart = readMockLog().length;

    const panelId = await runCommandAndWaitForPanel(
      panelManager,
      "sf hardis:org:mock-showcase",
      10000,
    );

    const newEntries = () => readMockLog().slice(mockLogStart);

    // First prompt: simple select question shown inside the panel
    await waitFor(
      () =>
        newEntries().some(
          (entry) =>
            entry.event === "promptAsked" && entry.promptName === "setDefault",
        ),
      30000,
      "select prompt to be asked by the showcase command",
    );
    // Leave time for the prompt card to render in the webview
    await sleep(VISUAL_MODE ? 1200 : 300);
    const panel = panelManager.getPanel(panelId);
    assert.ok(panel, "command execution panel must exist");
    await focusAndCapture(panel, "command-runner-1-select-prompt");
    panel.simulateWebviewMessage({
      type: "submit",
      data: { setDefault: "yes" },
    });

    // Progress bar runs after the first answer
    if (VISUAL_MODE) {
      await sleep(500);
      await focusAndCapture(panel, "command-runner-2-progress");
    }

    // Second prompt: multiselect
    await waitFor(
      () =>
        newEntries().some(
          (entry) =>
            entry.event === "promptAsked" &&
            entry.promptName === "customSettings",
        ),
      30000,
      "multiselect prompt to be asked by the showcase command",
    );
    await sleep(VISUAL_MODE ? 1200 : 300);
    await focusAndCapture(panel, "command-runner-3-multiselect-prompt");
    panel.simulateWebviewMessage({
      type: "submit",
      data: { customSettings: ["APITalenDev__c", "Languages__c"] },
    });

    // Third prompt: select with many choices (filterable list variant)
    await waitFor(
      () =>
        newEntries().some(
          (entry) =>
            entry.event === "promptAsked" && entry.promptName === "auditDays",
        ),
      30000,
      "list select prompt to be asked by the showcase command",
    );
    await sleep(VISUAL_MODE ? 1200 : 300);
    await focusAndCapture(panel, "command-runner-4-select-list");
    panel.simulateWebviewMessage({
      type: "submit",
      data: { auditDays: 30 },
    });

    // The run completes and the panel transitions to completed
    await waitFor(
      () => panelManager.getPanel(panelId)?.commandStatus === "completed",
      60000,
      "showcase command panel to complete",
    );
    await sleep(VISUAL_MODE ? 1200 : 100);
    await focusAndCapture(panel, "command-runner-5-completed");

    // The mock really went through the whole scenario
    const events = newEntries().map((entry) => entry.event);
    assert.ok(events.includes("wsOpen"), "mock CLI must have connected");
    assert.strictEqual(
      newEntries().filter((entry) => entry.event === "promptAsked").length,
      3,
      "all three showcase prompts must have been asked",
    );
  });

  test("the focus starts on the proposed answer, and Enter answers the button that has the focus", async function () {
    const panelManager = api.getLwcPanelManager();
    const mockLogStart = readMockLog().length;
    const answerOf = (name: string) =>
      readMockLog()
        .slice(mockLogStart)
        .find(
          (entry) =>
            entry.event === "promptAnswered" && entry.promptName === name,
        );
    const port = CdpWindow.portFromEnv();
    assert.ok(port, "the window must have a debugging port");
    const keyboard = new CdpWindow(port);
    const enter = { key: "Enter", code: "Enter", keyCode: 13, text: "\r" };
    const tab = { key: "Tab", code: "Tab", keyCode: 9 };

    // The label of the control that has the focus while this question is shown
    const focusedLabel = (question: string) =>
      inWebview(`
        const shown = deepAll(panelDocument, ".prompt-message-content")
          .some((element) => element.textContent.includes("(${question})"));
        if (!shown) { return null; }
        let active = panelDocument.activeElement;
        while (active?.shadowRoot?.activeElement) {
          active = active.shadowRoot.activeElement;
        }
        return active?.localName === "button"
          ? active.textContent.trim() : null;`);
    const waitForFocus = async (question: string, label: string) => {
      let focused: string | null = null;
      const deadline = Date.now() + 20000;
      while (Date.now() < deadline) {
        focused = await focusedLabel(question);
        if (focused?.endsWith(label)) {
          return;
        }
        await sleep(200);
      }
      const state = await inWebview(`
        if (!deepAll(panelDocument, ".prompt-message-content").length) { return null; }
        const chain = [];
        let active = panelDocument.activeElement;
        while (active) {
          chain.push(active.localName + "." + active.className);
          active = active.shadowRoot?.activeElement;
        }
        return { chain,
          pageHasFocus: panelDocument.hasFocus(),
          visibility: panelDocument.visibilityState,
          frames: [...document.querySelectorAll("iframe")]
            .map((element) => element.id + " " + element.style.visibility),
          question: deepAll(panelDocument, ".prompt-message-content")
            .map((element) => element.textContent),
          buttons: deepAll(panelDocument, ".select-option-button").length };`);
      assert.fail(
        `${question}: the focus is on "${focused}", expected "${label}": ` +
          JSON.stringify(state),
      );
    };
    const waitForAnswer = async (question: string) => {
      await waitFor(
        () => answerOf(question) !== undefined,
        10000,
        `the answer to ${question}`,
      );
      return answerOf(question)?.answer;
    };

    try {
      await runCommandAndWaitForPanel(
        panelManager,
        "sf hardis:org:mock-yes-no",
        10000,
      );
      await waitForFocus("proposesNo", "No");
      await captureWindowTo(
        process.env.SFDX_HARDIS_VISUAL_SHOWCASE_DIR || "",
        "command-runner-proposes-no",
      );
      await keyboard.press(enter);
      assert.strictEqual(await waitForAnswer("proposesNo"), false);

      await waitForFocus("proposesYes", "Yes");
      await keyboard.press(tab);
      await waitForFocus("proposesYes", "No");
      await keyboard.press(enter);
      assert.strictEqual(await waitForAnswer("proposesYes"), false);

      await waitForFocus("cancelled", "Yes");
      await keyboard.press(tab);
      await keyboard.press(tab);
      await waitForFocus("cancelled", "Cancel");
      await keyboard.press(enter);
      assert.strictEqual(await waitForAnswer("cancelled"), "exitNow");
    } finally {
      keyboard.close();
    }
  });

  test("pending panel shows Running as soon as the CLI connects, before initClient", async function () {
    const panelManager = api.getLwcPanelManager();

    // The mock CLI connects right away but sends initClient only 4 seconds
    // later, like the sfdx-hardis versions that import the command class
    // between the two
    const panelId = await runCommandAndWaitForPanel(
      panelManager,
      "sf hardis:org:mock-slow-init",
      10000,
    );
    const panel = panelManager.getPanel(panelId);
    assert.ok(panel, "command execution panel must exist");

    // The connection-time flip must happen while the panel is still waiting
    // for its initClient adoption
    let statusAtFlip: string | null = null;
    await waitFor(
      () => {
        const current = panelManager.getPanel(panelId);
        if (current?.cliConnected === true) {
          statusAtFlip = current.commandStatus;
          return true;
        }
        return false;
      },
      10000,
      "cliConnected flip after the WebSocket connection",
    );
    assert.strictEqual(
      statusAtFlip,
      "pending",
      "the Running badge must be pushed before the initClient adoption",
    );

    // The delayed initClient then adopts the panel and the command completes
    await waitFor(
      () => panelManager.getPanel(panelId)?.commandStatus === "completed",
      60000,
      "slow-init command to complete after its delayed initClient",
    );
  });
});
