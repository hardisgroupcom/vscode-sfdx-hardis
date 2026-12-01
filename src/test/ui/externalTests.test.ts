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
 * UI integration tests of the external tests in the DevOps Pipeline (sfdx-hardis
 * externalTestsPreDeploy / externalTestsPostDeploy): the External tests tab of the Pull Request view and the
 * statuses of the pipeline, and the test tools of the header with their connection, against the
 * answers of sf hardis:project:external-test:list / check and sf hardis:project:connection:check
 * --type external-tests served by the mocked CLI from test/fixtures/sf-shim/external-tests.json.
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
  "external-tests.json",
);

suite("External tests UI tests", function () {
  let panelManager: any;
  let panel: any;
  let sent: any[] = [];
  const envBefore = process.env.SF_MOCK_EXTERNAL_TESTS_FILE;
  let actionsFile = "";
  let actionsFileBefore: string | null = null;
  let projectConfigFile = "";
  let projectConfigBefore: string | null = null;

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
    process.env.SF_MOCK_EXTERNAL_TESTS_FILE = FIXTURE;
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
    // The project config the extension reads: the root one first, as sfdx-hardis-config-utils
    const rootConfig = path.join(root, ".sfdx-hardis.yml");
    projectConfigFile = fs.existsSync(rootConfig)
      ? rootConfig
      : path.join(root, "config", ".sfdx-hardis.yml");
    projectConfigBefore = fs.existsSync(projectConfigFile)
      ? fs.readFileSync(projectConfigFile, "utf8")
      : null;
  });

  suiteTeardown(function () {
    panelManager?.disposePanel(LWC_ID);
    if (envBefore === undefined) {
      delete process.env.SF_MOCK_EXTERNAL_TESTS_FILE;
    } else {
      process.env.SF_MOCK_EXTERNAL_TESTS_FILE = envBefore;
    }
    if (actionsFile) {
      if (actionsFileBefore === null) {
        fs.rmSync(actionsFile, { force: true });
      } else {
        fs.writeFileSync(actionsFile, actionsFileBefore, "utf8");
      }
    }
    restoreProjectConfig();
  });

  function restoreProjectConfig(): void {
    if (!projectConfigFile) {
      return;
    }
    if (projectConfigBefore === null) {
      fs.rmSync(projectConfigFile, { force: true });
    } else {
      fs.writeFileSync(projectConfigFile, projectConfigBefore, "utf8");
    }
  }

  test("a project that declares no gate never starts sfdx-hardis for them", async function () {
    const answer = await ask(
      {
        type: "loadExternalTestGates",
        data: { prNumber: PR_NUMBER, requestId: 1, mayDeclare: false },
      },
      "returnExternalTestGates",
    );
    assert.strictEqual(answer.requestId, 1);
    assert.deepStrictEqual(answer.gates, { preDeploy: [], postDeploy: [] });
  });

  test("the gates of a Pull Request are listed by sfdx-hardis, with the schema of a gate", async function () {
    const answer = await ask(
      {
        type: "loadExternalTestGates",
        data: {
          prNumber: PR_NUMBER,
          requestId: 2,
          mayDeclare: true,
          force: true,
        },
      },
      "returnExternalTestGates",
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
    // The test tools the project declares, for the provider choice of the gate editor
    assert.deepStrictEqual(
      answer.providers.map((provider: any) => provider.provider),
      ["testzeus", "generic"],
    );
  });

  test("their latest results are read from the test tools, and kept for the statuses", async function () {
    const answer = await ask(
      {
        type: "checkExternalTests",
        data: { prNumber: PR_NUMBER, requestId: 3, force: true },
      },
      "returnExternalTestCheck",
    );
    assert.strictEqual(answer.requestId, 3);
    assert.strictEqual(answer.result.blocking, 1);
    assert.ok(answer.checkedAt > 0);
    // The statuses of the pipeline reuse that answer
    const badge = await ask(
      {
        type: "loadExternalTestBadges",
        data: {
          prNumbers: [PR_NUMBER],
          branches: ["uat"],
          declaredInPullRequests: { [String(PR_NUMBER)]: true },
        },
      },
      "returnExternalTestBadge",
    );
    assert.strictEqual(badge.kind, "pr");
    assert.strictEqual(badge.key, String(PR_NUMBER));
    assert.strictEqual(badge.result.blocking, 1);
  });

  test("a gate is saved in the file of the Pull Request, an id cannot be used twice, and it is deleted", async function () {
    const saved = await ask(
      {
        type: "saveExternalTestGate",
        data: {
          prNumber: PR_NUMBER,
          when: "pre-deploy",
          gate: { id: "ui-gate", provider: "generic", suites: ["all"] },
        },
      },
      "externalTestGateSaved",
    );
    assert.strictEqual(saved.ok, true, saved.error);
    const content: any = yaml.load(fs.readFileSync(actionsFile, "utf8"));
    assert.deepStrictEqual(content.externalTestsPreDeploy, [
      { id: "ui-gate", provider: "generic", suites: ["all"] },
    ]);

    const duplicate = await ask(
      {
        type: "saveExternalTestGate",
        data: {
          prNumber: PR_NUMBER,
          when: "post-deploy",
          gate: { id: "ui-gate", provider: "testzeus" },
        },
      },
      "externalTestGateSaved",
    );
    assert.strictEqual(duplicate.ok, false);
    assert.ok(duplicate.error.includes("ui-gate"), duplicate.error);

    const deleted = await ask(
      {
        type: "deleteExternalTestGate",
        data: { prNumber: PR_NUMBER, when: "pre-deploy", gateId: "ui-gate" },
      },
      "externalTestGateSaved",
    );
    assert.strictEqual(deleted.ok, true, deleted.error);
    const after: any = yaml.load(fs.readFileSync(actionsFile, "utf8")) || {};
    assert.strictEqual(after.externalTestsPreDeploy, undefined);
  });

  test("a project that declares no test tool never starts sfdx-hardis for them", async function () {
    const answer = await ask(
      { type: "loadExternalTestProviders", data: { force: true } },
      "returnExternalTestProviders",
    );
    assert.deepStrictEqual(answer, {
      declared: [],
      statuses: [],
      checking: false,
    });
  });

  test("the test tools of the header come with their connection", async function () {
    fs.mkdirSync(path.dirname(projectConfigFile), { recursive: true });
    fs.writeFileSync(
      projectConfigFile,
      `${(projectConfigBefore || "").trimEnd()}\nexternalTestProviders:\n  - provider: testzeus\n  - provider: generic\n`,
      "utf8",
    );
    try {
      const from = sent.length;
      panel.simulateWebviewMessage({
        type: "loadExternalTestProviders",
        data: { force: true },
      });
      // At once the declared tools, then the answer of sfdx-hardis
      const answers = await waitFor(
        () => {
          const found = sent
            .slice(from)
            .filter((entry) => entry.type === "returnExternalTestProviders");
          return found.some((entry) => entry.data.checking === false)
            ? found
            : null;
        },
        60000,
        "the connection of the test tools",
      );
      assert.strictEqual(answers[0].data.checking, true);
      assert.deepStrictEqual(
        answers[0].data.declared.map((entry: any) => [
          entry.provider,
          entry.label,
        ]),
        [
          ["testzeus", "TestZeus"],
          ["generic", "Generic command"],
        ],
      );
      const final = answers[answers.length - 1].data;
      assert.deepStrictEqual(
        final.statuses.map((status: any) => [
          status.provider,
          status.connected,
        ]),
        [
          ["testzeus", false],
          ["generic", true],
        ],
      );
      assert.ok(
        String(final.statuses[0].detail).includes("TESTZEUS_TOKEN"),
        final.statuses[0].detail,
      );
    } finally {
      restoreProjectConfig();
    }
  });

  test("a gate run in the command runner tells the window when it ends", async function () {
    const ended = await ask(
      {
        type: "runExternalTestGate",
        data: { prNumber: PR_NUMBER, gateId: "e2e-tickets" },
      },
      "externalTestCompleted",
      90000,
    );
    assert.ok(ended, "the window is told the run ended");
  });

  test("a gate id that is not plain characters is never run", async function () {
    const from = sent.length;
    panel.simulateWebviewMessage({
      type: "runExternalTestGate",
      data: { prNumber: PR_NUMBER, gateId: "x; rm -rf /" },
    });
    await new Promise((resolve) => setTimeout(resolve, 3000));
    assert.ok(
      !sent.slice(from).some((entry) => entry.type === "externalTestCompleted"),
      "nothing was run",
    );
  });
});
