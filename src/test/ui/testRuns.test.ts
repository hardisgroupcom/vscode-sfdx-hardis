import * as assert from "assert";
import * as fs from "fs";
import * as path from "path";
import * as vscode from "vscode";
import * as yaml from "js-yaml";
import {
  activateExtension,
  waitFor,
  waitForLoadedPipeline,
} from "./uiTestUtils";

/**
 * UI integration tests of the test run gates in the DevOps Pipeline (sfdx-hardis
 * testRunsPreDeploy / testRunsPostDeploy): the Test runs tab of the Pull Request view and the
 * statuses of the pipeline, against the answers of sf hardis:project:test-run:list / check
 * served by the mocked CLI from test/fixtures/sf-shim/test-runs.json.
 *
 * The webview DOM is not reachable from the extension host: the tests drive the extension side
 * of the panel the way the LWC does, and read what it answers.
 */

const LWC_ID = "s-pipeline";
const PR_NUMBER = 128;
const FIXTURE = path.join(
  __dirname,
  "..",
  "..",
  "..",
  "test",
  "fixtures",
  "sf-shim",
  "test-runs.json",
);

suite("Test runs UI tests", function () {
  let panelManager: any;
  let panel: any;
  let sent: any[] = [];
  const envBefore = process.env.SF_MOCK_TEST_RUNS_FILE;
  let actionsFile = "";
  let actionsFileBefore: string | null = null;

  /** Sends a message the way the LWC does, and waits for the answer of the given type */
  async function ask(
    message: any,
    answerType: string,
    timeoutMs = 30000,
  ): Promise<any> {
    const from = sent.length;
    panel.simulateWebviewMessage(message);
    const answer = await waitFor(
      () => sent.slice(from).find((entry) => entry.type === answerType),
      timeoutMs,
      `${answerType} to be sent`,
    );
    return answer.data;
  }

  suiteSetup(async function () {
    const api = await activateExtension();
    panelManager = api.getLwcPanelManager();
    process.env.SF_MOCK_TEST_RUNS_FILE = FIXTURE;
    panelManager.disposePanel(LWC_ID);
    await vscode.commands.executeCommand("vscode-sfdx-hardis.showPipeline");
    const loaded = await waitForLoadedPipeline(panelManager);
    panel = loaded.panel;
    sent = loaded.sent;
    const root = vscode.workspace.workspaceFolders![0].uri.fsPath;
    actionsFile = path.join(
      root,
      "scripts",
      "actions",
      `.sfdx-hardis.${PR_NUMBER}.yml`,
    );
    actionsFileBefore = fs.existsSync(actionsFile)
      ? fs.readFileSync(actionsFile, "utf8")
      : null;
  });

  suiteTeardown(function () {
    panelManager?.disposePanel(LWC_ID);
    if (envBefore === undefined) {
      delete process.env.SF_MOCK_TEST_RUNS_FILE;
    } else {
      process.env.SF_MOCK_TEST_RUNS_FILE = envBefore;
    }
    if (actionsFile) {
      if (actionsFileBefore === null) {
        fs.rmSync(actionsFile, { force: true });
      } else {
        fs.writeFileSync(actionsFile, actionsFileBefore, "utf8");
      }
    }
  });

  test("a project that declares no gate never starts sfdx-hardis for them", async function () {
    const answer = await ask(
      {
        type: "loadTestRunGates",
        data: { prNumber: PR_NUMBER, requestId: 1, mayDeclare: false },
      },
      "returnTestRunGates",
    );
    assert.strictEqual(answer.requestId, 1);
    assert.deepStrictEqual(answer.gates, { preDeploy: [], postDeploy: [] });
  });

  test("the gates of a Pull Request are listed by sfdx-hardis, with the schema of a gate", async function () {
    const answer = await ask(
      {
        type: "loadTestRunGates",
        data: {
          prNumber: PR_NUMBER,
          requestId: 2,
          mayDeclare: true,
          force: true,
        },
      },
      "returnTestRunGates",
    );
    assert.strictEqual(answer.prNumber, PR_NUMBER);
    assert.deepStrictEqual(
      answer.gates.preDeploy.map((gate: any) => gate.id),
      ["e2e-tickets"],
    );
    assert.deepStrictEqual(
      answer.gates.postDeploy.map((gate: any) => gate.id),
      ["regression"],
    );
    assert.ok(answer.schemas.preDeploy?.properties?.mode, "pre has a mode");
    assert.ok(
      !answer.schemas.postDeploy?.properties?.mode,
      "a post-deployment gate has no mode",
    );
  });

  test("their latest results are read from the test tools, and kept for the statuses", async function () {
    const answer = await ask(
      {
        type: "checkTestRuns",
        data: { prNumber: PR_NUMBER, requestId: 3, force: true },
      },
      "returnTestRunCheck",
    );
    assert.strictEqual(answer.requestId, 3);
    assert.strictEqual(answer.result.blocking, 1);
    assert.ok(answer.checkedAt > 0);
    // The statuses of the pipeline reuse that answer
    const badge = await ask(
      {
        type: "loadTestRunBadges",
        data: {
          prNumbers: [PR_NUMBER],
          branches: ["uat"],
          declaredInPullRequests: { [String(PR_NUMBER)]: true },
        },
      },
      "returnTestRunBadge",
    );
    assert.strictEqual(badge.kind, "pr");
    assert.strictEqual(badge.key, String(PR_NUMBER));
    assert.strictEqual(badge.result.blocking, 1);
  });

  test("a gate is saved in the file of the Pull Request, an id cannot be used twice, and it is deleted", async function () {
    const saved = await ask(
      {
        type: "saveTestRunGate",
        data: {
          prNumber: PR_NUMBER,
          when: "pre-deploy",
          gate: { id: "ui-gate", provider: "generic", suites: ["all"] },
        },
      },
      "testRunGateSaved",
    );
    assert.strictEqual(saved.ok, true, saved.error);
    const content: any = yaml.load(fs.readFileSync(actionsFile, "utf8"));
    assert.deepStrictEqual(content.testRunsPreDeploy, [
      { id: "ui-gate", provider: "generic", suites: ["all"] },
    ]);

    const duplicate = await ask(
      {
        type: "saveTestRunGate",
        data: {
          prNumber: PR_NUMBER,
          when: "post-deploy",
          gate: { id: "ui-gate", provider: "testzeus" },
        },
      },
      "testRunGateSaved",
    );
    assert.strictEqual(duplicate.ok, false);
    assert.ok(duplicate.error.includes("ui-gate"), duplicate.error);

    const deleted = await ask(
      {
        type: "deleteTestRunGate",
        data: { prNumber: PR_NUMBER, when: "pre-deploy", gateId: "ui-gate" },
      },
      "testRunGateSaved",
    );
    assert.strictEqual(deleted.ok, true, deleted.error);
    const after: any = yaml.load(fs.readFileSync(actionsFile, "utf8")) || {};
    assert.strictEqual(after.testRunsPreDeploy, undefined);
  });

  test("a gate run in the command runner tells the window when it ends", async function () {
    const ended = await ask(
      {
        type: "runTestRunGate",
        data: { prNumber: PR_NUMBER, gateId: "e2e-tickets" },
      },
      "testRunCompleted",
      90000,
    );
    assert.ok(ended, "the window is told the run ended");
  });

  test("a gate id that is not plain characters is never run", async function () {
    const from = sent.length;
    panel.simulateWebviewMessage({
      type: "runTestRunGate",
      data: { prNumber: PR_NUMBER, gateId: "x; rm -rf /" },
    });
    await new Promise((resolve) => setTimeout(resolve, 3000));
    assert.ok(
      !sent.slice(from).some((entry) => entry.type === "testRunCompleted"),
      "nothing was run",
    );
  });
});
