import * as assert from "assert";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import {
  assertKeysTranslated,
  loadLocale,
  readModuleFile,
} from "./lwcSourceUtils";
import {
  buildTestRunCheckCommand,
  buildTestRunListCommand,
  buildTestRunRunCommand,
  configTextDeclaresTestRunGates,
  projectDeclaresTestRunGates,
  SAFE_TEST_RUN_GATE_ID,
} from "../../utils/pipeline/testRunUtils";
import { SfdxHardisConfigHelper } from "../../utils/pipeline/sfdxHardisConfigHelper";

/**
 * Tests of the test run gates in the DevOps Pipeline and Pipeline Settings (sfdx-hardis
 * testRunsPreDeploy / testRunsPostDeploy): the rows of the Test runs tab and the statuses built
 * from the JSON of sf hardis:project:test-run:list / check, the form of the gate editor, and the
 * command lines and shortcuts of the extension host.
 *
 * s/testRunUtils holds no LWC import, so the whole module is run for real: its exports are turned
 * into plain declarations and returned by a function built from its source.
 */

const EXPORTED = [
  "testRunStatusPillClass",
  "testRunStatusLabel",
  "listedGates",
  "buildTestRunGateRows",
  "buildTestRunFailedTestRows",
  "describeTestRunResult",
  "describeGateTests",
  "testRunBadgeOfPullRequest",
  "testRunBadgeOfBranch",
  "buildGateFormFields",
  "gateFormValues",
  "gateFromFormValues",
  "SAFE_TEST_RUN_GATE_ID",
];

function loadTestRunUtils(): any {
  const source = readModuleFile("testRunUtils", "testRunUtils.js").replace(
    /^export /gm,
    "",
  );
  return new Function(`${source}\nreturn { ${EXPORTED.join(", ")} };`)();
}

const en = loadLocale("en");
function translate(key: string, vars?: Record<string, any>): string {
  let value = en[key] ?? key;
  for (const [name, varValue] of Object.entries(vars || {})) {
    value = value.replace(
      new RegExp(`\\{\\{${name}\\}\\}`, "g"),
      String(varValue),
    );
  }
  return value;
}

// What sf hardis:project:test-run:list --pr 123 --json returns
const LIST = {
  preDeploy: [
    {
      id: "e2e-tickets",
      label: "End to end tests of the tickets",
      provider: "testzeus",
      mode: "check",
      origin: "project",
      when: "pre-deploy",
    },
    {
      id: "pr-123-regression",
      provider: "testzeus",
      scope: "suites",
      suites: ["quote_regression"],
      origin: "pull-request",
      pullRequestId: 123,
      when: "pre-deploy",
      // Added by the extension: the gate is written in the file of the Pull Request
      editable: true,
    },
  ],
  postDeploy: [
    {
      id: "e2e-after-deploy",
      label: "After deployment",
      provider: "testzeus",
      origin: "branch",
      when: "post-deploy",
    },
  ],
};

// What sf hardis:project:test-run:check --pr 123 --json returns
const CHECK = {
  preDeploy: [
    {
      id: "e2e-tickets",
      label: "End to end tests of the tickets",
      provider: "testzeus",
      providerLabel: "TestZeus",
      when: "pre-deploy",
      mode: "check",
      environment: "integration_env",
      branch: "integration",
      status: "failed",
      blocking: true,
      allowFailure: false,
      tests: [
        { name: "Quote total", status: "passed", ticket: "PROJ-1" },
        {
          name: "Quote discount",
          status: "failed",
          ticket: "PROJ-1",
          message: "Expected 10",
          run: { id: "r1", url: "https://tool.example.com/runs/r1" },
        },
        { name: "Old test", status: "skipped", ticket: "PROJ-1" },
      ],
      runs: [{ id: "r1", url: "https://tool.example.com/runs/r1" }],
      ticketsWithoutTests: ["PROJ-2"],
    },
    {
      id: "pr-123-regression",
      label: "pr-123-regression",
      provider: "testzeus",
      providerLabel: "TestZeus",
      when: "pre-deploy",
      mode: "check",
      environment: "integration_env",
      branch: "integration",
      status: "skipped",
      blocking: false,
      allowFailure: false,
      tests: [],
      runs: [],
      ticketsWithoutTests: [],
      skippedCode: "skip-keyword",
      skippedReason: "SKIP_TEST_RUN:pr-123-regression in the description",
    },
  ],
  postDeploy: [
    {
      id: "e2e-after-deploy",
      label: "After deployment",
      provider: "testzeus",
      providerLabel: "TestZeus",
      when: "post-deploy",
      mode: "trigger",
      environment: "uat_env",
      branch: "uat",
      status: "triggered",
      blocking: false,
      allowFailure: false,
      tests: [],
      runs: [{ id: "r2", url: "javascript:alert(1)" }],
      ticketsWithoutTests: [],
    },
  ],
  blocking: 1,
};

suite("Test run gates", () => {
  const utils = loadTestRunUtils();

  suite("Test runs tab", () => {
    test("one row per gate, completed by its result", () => {
      const rows = utils.buildTestRunGateRows(LIST, CHECK, translate, {
        canEdit: true,
      });
      assert.deepStrictEqual(
        rows.map((row: any) => row.key),
        [
          "pre-deploy:e2e-tickets",
          "pre-deploy:pr-123-regression",
          "post-deploy:e2e-after-deploy",
        ],
      );
      const [blocking, skipped, started] = rows;
      assert.strictEqual(blocking.statusLabel, "Failed");
      assert.strictEqual(
        blocking.statusPillClass,
        "hardis-pill hardis-status-failed",
      );
      assert.strictEqual(blocking.blockingLabel, "Blocking");
      assert.strictEqual(blocking.environment, "integration_env");
      assert.strictEqual(blocking.providerLabel, "TestZeus");
      assert.strictEqual(blocking.runUrl, "https://tool.example.com/runs/r1");
      assert.strictEqual(
        blocking.summary,
        "1 of 3 tests passed - tickets without tests: 1",
      );
      assert.strictEqual(blocking.originLabel, "Project");
      // Only the gates written in the file of the Pull Request are changed from the tab
      assert.strictEqual(blocking.canEdit, false);
      assert.strictEqual(
        utils.buildTestRunGateRows(
          { preDeploy: [{ ...LIST.preDeploy[1], editable: false }] },
          null,
          translate,
          { canEdit: true },
        )[0].canEdit,
        false,
        "a gate of the description of the Pull Request is not in its file",
      );
      assert.strictEqual(skipped.canEdit, true);
      assert.strictEqual(skipped.originLabel, "Pull Request #123");
      assert.strictEqual(
        skipped.summary,
        "SKIP_TEST_RUN:pr-123-regression in the description",
      );
      assert.strictEqual(started.statusLabel, "Started");
      assert.strictEqual(started.whenLabel, "After deployment");
      // A link that is not a plain web address is never offered
      assert.strictEqual(started.runUrl, "");
      // The definition handed to the editor carries nothing the CLI attached
      assert.deepStrictEqual(skipped.gate, {
        id: "pr-123-regression",
        provider: "testzeus",
        scope: "suites",
        suites: ["quote_regression"],
      });
    });

    test("says the results are being read, or were not read", () => {
      const checking = utils.buildTestRunGateRows(LIST, null, translate, {
        checking: true,
      });
      assert.ok(checking.every((row: any) => row.statusLabel === "Checking"));
      const notChecked = utils.buildTestRunGateRows(LIST, null, translate, {});
      assert.ok(
        notChecked.every((row: any) => row.statusLabel === "Not checked"),
      );
    });

    test("a gate started from the tab cannot be started twice", () => {
      const rows = utils.buildTestRunGateRows(LIST, CHECK, translate, {
        runningGateIds: ["e2e-tickets"],
      });
      assert.strictEqual(rows[0].runDisabled, true);
      assert.strictEqual(rows[1].runDisabled, false);
    });

    test("lists the tests that did not pass, and the tickets without tests", () => {
      const rows = utils.buildTestRunFailedTestRows(CHECK, translate);
      assert.deepStrictEqual(
        rows.map((row: any) => [row.name, row.ticket, row.statusLabel]),
        [
          ["Quote discount", "PROJ-1", "Failed"],
          ["No test linked to this ticket", "PROJ-2", "Not run"],
        ],
      );
      assert.strictEqual(rows[0].url, "https://tool.example.com/runs/r1");
      assert.strictEqual(rows[0].message, "Expected 10");
    });

    test("describes what a gate tests", () => {
      assert.strictEqual(
        utils.describeGateTests(LIST.preDeploy[1], translate),
        "quote_regression",
      );
      assert.strictEqual(
        utils.describeGateTests(LIST.preDeploy[0], translate),
        "Tickets of the deployment",
      );
      assert.strictEqual(
        utils.describeGateTests({ tickets: ["A-1", "A-2"] }, translate),
        "A-1, A-2",
      );
    });
  });

  suite("DevOps Pipeline statuses", () => {
    test("a Pull Request with a blocking gate is blocking", () => {
      const badge = utils.testRunBadgeOfPullRequest(CHECK, translate);
      assert.strictEqual(badge.code, "blocking");
      assert.strictEqual(badge.label, "Tests blocking");
      assert.strictEqual(badge.pillClass, "hardis-pill hardis-status-failed");
      assert.strictEqual(badge.url, "https://tool.example.com/runs/r1");
    });

    test("not passed, started, passed, or nothing to say", () => {
      const of = (statuses: string[]) =>
        utils.testRunBadgeOfPullRequest(
          {
            preDeploy: statuses.map((status) => ({ status, blocking: false })),
            postDeploy: [],
            blocking: 0,
          },
          translate,
        )?.code || null;
      assert.strictEqual(of(["passed", "missing"]), "notPassed");
      assert.strictEqual(of(["passed", "error"]), "notPassed");
      assert.strictEqual(of(["passed", "running"]), "started");
      assert.strictEqual(of(["triggered"]), "started");
      assert.strictEqual(of(["passed", "skipped"]), "passed");
      assert.strictEqual(of(["skipped"]), null);
      assert.strictEqual(of([]), null);
    });

    test("a branch shows the results read on its org", () => {
      assert.strictEqual(
        utils.testRunBadgeOfBranch(
          { results: [{ status: "passed" }], blocking: 0 },
          translate,
        ).label,
        "Tests passed",
      );
      assert.strictEqual(
        utils.testRunBadgeOfBranch({ results: [], blocking: 0 }, translate),
        null,
      );
    });
  });

  suite("gate editor", () => {
    const schemaItem = {
      required: ["id", "provider"],
      properties: {
        id: { type: "string", title: "Id" },
        provider: {
          type: "string",
          enum: ["testzeus", "generic"],
          enumNames: ["TestZeus", "Generic command"],
        },
        mode: { type: "string", enum: ["check", "run"], default: "check" },
        suites: { type: "array", items: { type: "string" } },
        maxAgeDays: { type: "integer", minimum: 1 },
        allowFailure: { type: "boolean", default: false },
        parameters: { type: "object" },
      },
    };

    test("builds a field for every property of the schema", () => {
      const fields = utils.buildGateFormFields(
        schemaItem,
        utils.gateFormValues(schemaItem, null),
      );
      assert.deepStrictEqual(
        fields.map((field: any) => [field.key, field.kind, field.required]),
        [
          ["id", "text", true],
          ["provider", "enum", true],
          ["mode", "enum", false],
          ["suites", "lines", false],
          ["maxAgeDays", "integer", false],
          ["allowFailure", "boolean", false],
          ["parameters", "json", false],
        ],
      );
      assert.strictEqual(fields[1].options[1].label, "Generic command");
      // A new gate starts with the defaults of the schema
      assert.strictEqual(fields[2].value, "check");
    });

    test("reads back what was typed, typed values included", () => {
      const values = utils.gateFormValues(schemaItem, {
        id: "aer",
        provider: "generic",
        suites: ["all", "smoke"],
        maxAgeDays: 7,
        parameters: { needsOrg: false },
      });
      assert.strictEqual(values.suites, "all\nsmoke");
      assert.strictEqual(values.maxAgeDays, "7");
      const { gate, errors } = utils.gateFromFormValues(schemaItem, values, [
        "other",
      ]);
      assert.deepStrictEqual(errors, []);
      assert.deepStrictEqual(gate, {
        id: "aer",
        provider: "generic",
        suites: ["all", "smoke"],
        maxAgeDays: 7,
        parameters: { needsOrg: false },
      });
    });

    test("refuses a missing field, a wrong number, bad parameters and a used id", () => {
      const { errors } = utils.gateFromFormValues(
        schemaItem,
        {
          id: "taken",
          provider: "",
          maxAgeDays: "0",
          parameters: "[1, 2]",
        },
        ["taken"],
      );
      assert.deepStrictEqual(
        errors.map((error: any) => [error.key, error.i18nKey]),
        [
          ["provider", "testRunGateRequiredField"],
          ["maxAgeDays", "testRunGateInvalidNumber"],
          ["parameters", "testRunGateInvalidParameters"],
          ["id", "testRunGateDuplicateId"],
        ],
      );
    });

    test("refuses an id the Run button could not pass on a command line", () => {
      const { errors } = utils.gateFromFormValues(schemaItem, {
        id: "e2e tickets",
        provider: "testzeus",
      });
      assert.deepStrictEqual(
        errors.map((error: any) => [error.key, error.i18nKey]),
        [["id", "testRunGateInvalidId"]],
      );
      const [row] = utils.buildTestRunGateRows(
        { preDeploy: [{ id: "e2e tickets", provider: "testzeus" }] },
        null,
        translate,
      );
      assert.strictEqual(row.runDisabled, true);
      assert.strictEqual(
        utils.SAFE_TEST_RUN_GATE_ID.source,
        SAFE_TEST_RUN_GATE_ID.source,
      );
    });
  });

  suite("extension host", () => {
    test("builds the command lines of sfdx-hardis", () => {
      assert.strictEqual(
        buildTestRunListCommand(123),
        "sf hardis:project:test-run:list --pr 123 --agent --skipauth",
      );
      assert.strictEqual(
        buildTestRunCheckCommand({ prNumber: 123 }),
        "sf hardis:project:test-run:check --pr 123 --agent --skipauth",
      );
      assert.strictEqual(
        buildTestRunCheckCommand({ branch: "uat" }),
        "sf hardis:project:test-run:check --branch uat --agent --skipauth",
      );
      assert.strictEqual(
        buildTestRunRunCommand(123, "e2e-tickets"),
        "sf hardis:project:test-run:run --pr 123 --gate e2e-tickets",
      );
      assert.ok(SAFE_TEST_RUN_GATE_ID.test("pr-123.regression"));
      assert.ok(!SAFE_TEST_RUN_GATE_ID.test("x; rm -rf"));
      assert.ok(!SAFE_TEST_RUN_GATE_ID.test('x"'));
    });

    test("never starts sfdx-hardis in a project that declares no gate", async () => {
      const root = fs.mkdtempSync(
        path.join(os.tmpdir(), "sfdx-hardis-testruns-"),
      );
      try {
        fs.mkdirSync(path.join(root, "config", "branches"), {
          recursive: true,
        });
        fs.writeFileSync(
          path.join(root, "config", ".sfdx-hardis.yml"),
          "projectName: demo\ncommandsPreDeploy: []\n",
        );
        assert.strictEqual(await projectDeclaresTestRunGates(root), false);
        fs.writeFileSync(
          path.join(root, "config", "branches", ".sfdx-hardis.uat.yml"),
          "testRunEnvironment: uat_env\ntestRunsPostDeploy:\n  - id: e2e\n    provider: testzeus\n",
        );
        assert.strictEqual(await projectDeclaresTestRunGates(root), true);
      } finally {
        fs.rmSync(root, { recursive: true, force: true });
      }
      assert.ok(
        configTextDeclaresTestRunGates("testRunsPreDeploy:\n  - id: a"),
      );
      assert.ok(!configTextDeclaresTestRunGates("# testRunsPreDeployX"));
      assert.ok(!configTextDeclaresTestRunGates("testRunEnvironment: uat"));
    });

    test("Pipeline Settings groups the test run settings in their own tab", () => {
      const section = SfdxHardisConfigHelper.SECTIONS.find(
        (candidate) => candidate.label === "testRunsSection",
      );
      assert.deepStrictEqual(section?.keys, [
        "testRunsPreDeploy",
        "testRunsPostDeploy",
        "testUsername",
        "testRunEnvironment",
      ]);
      const scopes = Object.fromEntries(
        SfdxHardisConfigHelper.CONFIGURABLE_FIELDS.filter((field) =>
          section?.keys.includes(field.name),
        ).map((field) => [field.name, field.scopes]),
      );
      assert.deepStrictEqual(scopes, {
        testRunsPreDeploy: ["global", "branch"],
        testRunsPostDeploy: ["global", "branch"],
        testUsername: ["global", "branch"],
        testRunEnvironment: ["branch"],
      });
    });
  });

  test("every label is translated in the 9 locales", () => {
    const keys = new Set<string>(["testRunsSection", "testRunGateSaved"]);
    for (const [module, file] of [
      ["testRunUtils", "testRunUtils.js"],
      ["testRuns", "testRuns.js"],
      ["testRuns", "testRuns.html"],
      ["testRunGateEditor", "testRunGateEditor.js"],
      ["testRunGateEditor", "testRunGateEditor.html"],
    ]) {
      const source = readModuleFile(module, file);
      for (const match of source.matchAll(/i18n\.(testRun\w+)/g)) {
        keys.add(match[1]);
      }
      for (const match of source.matchAll(/"(testRun\w+)"/g)) {
        keys.add(match[1]);
      }
    }
    assert.ok(keys.size > 40, `only ${keys.size} keys found`);
    assertKeysTranslated(keys);
  });
});
