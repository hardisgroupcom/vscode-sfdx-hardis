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
  buildExternalTestCheckCommand,
  buildExternalTestListCommand,
  buildExternalTestProvidersCheckCommand,
  buildExternalTestRunCommand,
  configTextDeclaresExternalTestGates,
  declaredExternalTestProvidersOf,
  externalTestCredentialMethodsOf,
  externalTestCredentialVariables,
  externalTestSecretListName,
  externalTestSecretName,
  isExternalTestSecretVariable,
  projectDeclaresExternalTestGates,
  SAFE_EXTERNAL_TEST_GATE_ID,
  withExternalTestConnectHints,
} from "../../utils/pipeline/externalTestUtils";
import { SfdxHardisConfigHelper } from "../../utils/pipeline/sfdxHardisConfigHelper";

/**
 * Tests of the external tests in the DevOps Pipeline and Pipeline Settings (sfdx-hardis
 * externalTestsPreDeploy / externalTestsPostDeploy): the rows of the External tests tab and the statuses built
 * from the JSON of sf hardis:project:external-test:list / check, the form of the gate editor, and the
 * command lines and shortcuts of the extension host.
 *
 * s/externalTestUtils holds no LWC import, so the whole module is run for real: its exports are turned
 * into plain declarations and returned by a function built from its source.
 */

const EXPORTED = [
  "externalTestStatusPillClass",
  "externalTestStatusLabel",
  "listedGates",
  "buildExternalTestGateRows",
  "buildExternalTestFailedTestRows",
  "describeExternalTestResult",
  "describeGateTests",
  "externalTestBadgeOfPullRequest",
  "externalTestBadgeOfBranch",
  "buildGateFormFields",
  "gateFormValues",
  "gateFromFormValues",
  "withDeclaredExternalTestProviders",
  "declaredExternalTestProviderKeys",
  "externalTestProviderSettingApplies",
  "cleanExternalTestProviderEntry",
  "buildExternalTestProviderRows",
  "externalTestProviderDisplayName",
  "externalTestToolId",
  "externalTestToolKind",
  "externalTestProviderNotes",
  "buildTailoredGateSections",
  "isTailoredGateFieldShown",
  "tailoredGateFormValues",
  "gateFromTailoredFormValues",
  "gateIdFromLabel",
  "buildExternalTestRecordedRows",
  "buildExternalTestRecordedTestRows",
  "formatExternalTestDuration",
  "SAFE_EXTERNAL_TEST_GATE_ID",
];

function loadExternalTestUtils(): any {
  const source = readModuleFile(
    "externalTestUtils",
    "externalTestUtils.js",
  ).replace(/^export /gm, "");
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

// What sf hardis:project:external-test:list --pr 123 --json returns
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

// What sf hardis:project:external-test:check --pr 123 --json returns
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
      skippedReason: "SKIP_EXTERNAL_TEST:pr-123-regression in the description",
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

suite("External tests", () => {
  const utils = loadExternalTestUtils();

  suite("External tests tab", () => {
    test("one row per gate, completed by its result", () => {
      const rows = utils.buildExternalTestGateRows(LIST, CHECK, translate, {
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
        utils.buildExternalTestGateRows(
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
        "SKIP_EXTERNAL_TEST:pr-123-regression in the description",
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
      const checking = utils.buildExternalTestGateRows(LIST, null, translate, {
        checking: true,
      });
      assert.ok(checking.every((row: any) => row.statusLabel === "Checking"));
      const notChecked = utils.buildExternalTestGateRows(
        LIST,
        null,
        translate,
        {},
      );
      assert.ok(
        notChecked.every((row: any) => row.statusLabel === "Not checked"),
      );
    });

    test("a gate started from the tab cannot be started twice", () => {
      const rows = utils.buildExternalTestGateRows(LIST, CHECK, translate, {
        runningGateIds: ["e2e-tickets"],
      });
      assert.strictEqual(rows[0].runDisabled, true);
      assert.strictEqual(rows[1].runDisabled, false);
    });

    test("a gate whose tool cannot start tests (canRun false from the CLI) cannot be run", () => {
      const rows = utils.buildExternalTestGateRows(
        {
          preDeploy: [
            { id: "xray-plan", provider: "xray", canRun: false },
            { id: "ado-suite", provider: "azure-devops", canRun: false },
            { id: "e2e", provider: "testzeus", canRun: true },
            { id: "older-cli", provider: "testzeus" },
          ],
        },
        null,
        translate,
      );
      assert.deepStrictEqual(
        rows.map((row: any) => row.runDisabled),
        [true, true, false, false],
      );
    });

    test("lists the tests that did not pass, and the tickets without tests", () => {
      const rows = utils.buildExternalTestFailedTestRows(CHECK, translate);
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

    test("lists the tests a suite ran, not the suite, among the tests that did not pass", () => {
      const rows = utils.buildExternalTestFailedTestRows(
        {
          preDeploy: [
            {
              id: "smoke",
              label: "Smoke",
              when: "pre-deploy",
              tests: [
                {
                  name: "smoke",
                  suite: "smoke",
                  status: "failed",
                  children: [
                    { name: "Login", status: "passed" },
                    { name: "Create quote", status: "failed" },
                  ],
                },
              ],
            },
          ],
        },
        translate,
      );
      assert.deepStrictEqual(
        rows.map((row: any) => [row.name, row.ticket]),
        [["Create quote", "smoke"]],
      );
    });

    test("lists the results kept on the Pull Request, one per external test, phase and org, with their tests", () => {
      const recorded = [
        {
          id: "e2e",
          label: "End to end",
          provider: "testzeus",
          providerLabel: "TestZeus",
          when: "post-deploy",
          orgBranch: "uat",
          status: "failed",
          passed: 1,
          failed: 1,
          missing: 0,
          running: 0,
          date: "2026-12-01T10:00:00Z",
          runs: [{ id: "sr1", url: "https://tz.example/test-suite-runs/sr1" }],
          tests: [
            {
              name: "Create quote",
              status: "failed",
              suite: "smoke",
              finishedAt: "2026-12-01T10:05:00Z",
              message: "Button not found",
            },
            {
              name: "Login",
              status: "passed",
              suite: "smoke",
              durationSeconds: 75,
              url: "https://tz.example/test-runs/r1",
            },
          ],
          testsLeftOut: 3,
          prNumber: 12,
        },
        {
          id: "e2e",
          label: "End to end",
          providerLabel: "TestZeus",
          when: "pre-deploy",
          orgBranch: "integration",
          status: "triggered",
          passed: 0,
          failed: 0,
          missing: 0,
          running: 0,
          date: "2026-11-30T10:00:00Z",
          runs: [],
          jobUrl: "javascript:alert(1)",
          tests: [],
          prNumber: 12,
        },
      ];
      const rows = utils.buildExternalTestRecordedRows({ recorded }, translate);
      assert.deepStrictEqual(
        rows.map((row: any) => [
          row.whenLabel,
          row.orgBranch,
          row.statusLabel,
          row.summary,
          row.dateLabel,
          row.testsLabel,
          row.testsDisabled,
        ]),
        [
          [
            "Before deployment",
            "integration",
            "Started",
            "",
            "2026-11-30",
            "Tests (0)",
            true,
          ],
          [
            "After deployment",
            "uat",
            "Failed",
            "1 of 2 tests passed",
            "2026-12-01",
            "Tests (2)",
            false,
          ],
        ],
      );
      assert.strictEqual(
        rows[1].runUrl,
        "https://tz.example/test-suite-runs/sr1",
      );
      assert.strictEqual(rows[0].runUrl, "");
      const tests = utils.buildExternalTestRecordedTestRows(
        rows[1].entry,
        translate,
      );
      assert.deepStrictEqual(
        tests.map((test: any) => [
          test.name,
          test.ticket,
          test.statusLabel,
          test.duration,
          test.finished,
          test.url,
          test.message,
        ]),
        [
          [
            "Create quote",
            "smoke",
            "Failed",
            "",
            "2026-12-01 10:05",
            "",
            "Button not found",
          ],
          [
            "Login",
            "smoke",
            "Passed",
            "1m 15s",
            "",
            "https://tz.example/test-runs/r1",
            "",
          ],
        ],
      );
      assert.deepStrictEqual(
        utils.buildExternalTestRecordedRows({}, translate),
        [],
      );
      assert.strictEqual(utils.formatExternalTestDuration(3720), "1h 02m");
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
      const badge = utils.externalTestBadgeOfPullRequest(CHECK, translate);
      assert.strictEqual(badge.code, "blocking");
      assert.strictEqual(badge.label, "Tests blocking");
      assert.strictEqual(badge.pillClass, "hardis-pill hardis-status-failed");
      assert.strictEqual(badge.url, "https://tool.example.com/runs/r1");
    });

    test("not passed, started, passed, or nothing to say", () => {
      const of = (statuses: string[]) =>
        utils.externalTestBadgeOfPullRequest(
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
        utils.externalTestBadgeOfBranch(
          { results: [{ status: "passed" }], blocking: 0 },
          translate,
        ).label,
        "Tests passed",
      );
      assert.strictEqual(
        utils.externalTestBadgeOfBranch(
          { results: [], blocking: 0 },
          translate,
        ),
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

    // What sfdx-hardis gives for a generic command before a deployment (gateFields.preDeploy)
    const genericFields = [
      { key: "label", group: "essential" },
      { key: "mode", group: "essential" },
      {
        key: "parameters.checkCommand",
        group: "essential",
        kind: "command",
        label: "Check command",
        showWhen: { key: "mode", values: ["check"] },
      },
      {
        key: "parameters.runCommand",
        group: "essential",
        kind: "command",
        label: "Run command",
        showWhen: { key: "mode", values: ["run"] },
      },
      {
        key: "parameters.needsOrg",
        group: "essential",
        kind: "boolean",
        default: true,
        label: "Needs an org",
      },
      { key: "suites", group: "tests", description: "Given to the commands" },
      {
        key: "maxAgeDays",
        group: "advanced",
        showWhen: { key: "mode", values: ["check"] },
      },
      { key: "allowFailure", group: "advanced" },
      { key: "id", group: "advanced" },
    ];

    test("the tailored form shows the fields of the tool, in its order and groups", () => {
      const values = utils.tailoredGateFormValues(schemaItem, genericFields, {
        id: "aer",
        provider: "generic",
        mode: "run",
        parameters: { runCommand: "npx aer", needsOrg: false },
      });
      const sections = utils.buildTailoredGateSections(
        genericFields,
        schemaItem,
        values,
      );
      assert.deepStrictEqual(
        sections.essential.map((field: any) => field.key),
        ["mode", "parameters.runCommand", "parameters.needsOrg"],
      );
      // mode has two choices: buttons, not a list
      assert.strictEqual(sections.essential[0].isChoice, true);
      assert.strictEqual(sections.essential[1].isCommand, true);
      assert.strictEqual(sections.essential[1].value, "npx aer");
      assert.strictEqual(sections.essential[2].value, false);
      assert.strictEqual(
        sections.tests[0].description,
        "Given to the commands",
      );
      // maxAgeDays only applies in mode check
      assert.deepStrictEqual(
        sections.advanced.map((field: any) => field.key),
        ["allowFailure", "id"],
      );
      // An empty mode reads as its default, check
      assert.ok(
        utils.isTailoredGateFieldShown(genericFields[2], schemaItem, {
          mode: "",
        }),
      );
    });

    test("the gate of the tailored form keeps only what its tool reads", () => {
      const values = {
        ...utils.tailoredGateFormValues(schemaItem, genericFields, null),
        id: "aer",
        provider: "generic",
        mode: "run",
        maxAgeDays: "7",
        "parameters.checkCommand": "npx aer check",
        "parameters.runCommand": " npx aer ",
      };
      const { gate, errors } = utils.gateFromTailoredFormValues(
        schemaItem,
        genericFields,
        values,
        {
          originalParameters: { runCommand: "old", reportFile: "out.json" },
          keepParameters: true,
          existingIds: [],
        },
      );
      assert.deepStrictEqual(errors, []);
      // maxAgeDays and the check command are hidden in mode run, the default of needsOrg is not written,
      // a setting sfdx-hardis does not describe stays
      assert.deepStrictEqual(gate, {
        id: "aer",
        provider: "generic",
        mode: "run",
        parameters: { reportFile: "out.json", runCommand: "npx aer" },
      });
      const switched = utils.gateFromTailoredFormValues(
        schemaItem,
        genericFields,
        { ...values, "parameters.needsOrg": false },
        {
          originalParameters: { reportFile: "out.json" },
          keepParameters: false,
        },
      ).gate;
      assert.deepStrictEqual(switched.parameters, {
        runCommand: "npx aer",
        needsOrg: false,
      });
    });

    test("a new gate gets an id made from its label", () => {
      assert.strictEqual(
        utils.gateIdFromLabel("End to end tests (TestZeus) - Été"),
        "end-to-end-tests-testzeus-ete",
      );
      assert.strictEqual(utils.gateIdFromLabel(""), "");
    });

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
          ["provider", "externalTestGateRequiredField"],
          ["maxAgeDays", "externalTestGateInvalidNumber"],
          ["parameters", "externalTestGateInvalidParameters"],
          ["id", "externalTestGateDuplicateId"],
        ],
      );
    });

    test("only offers the test tools the project declares", () => {
      const fields = utils.buildGateFormFields(
        schemaItem,
        utils.gateFormValues(schemaItem, null),
      );
      const providerOf = (list: any[]) =>
        list.find((field: any) => field.key === "provider");
      // sfdx-hardis did not say (older version): every tool stays offered
      assert.strictEqual(
        utils.withDeclaredExternalTestProviders(fields, null, translate),
        fields,
      );
      const declared = providerOf(
        utils.withDeclaredExternalTestProviders(fields, ["generic"], translate),
      );
      assert.deepStrictEqual(
        declared.options.map((option: any) => option.value),
        ["generic"],
      );
      assert.strictEqual(declared.noProviderDeclared, false);
      // The tool of the gate being edited stays, marked as not declared
      const edited = providerOf(
        utils.withDeclaredExternalTestProviders(
          utils.buildGateFormFields(
            schemaItem,
            utils.gateFormValues(schemaItem, { id: "a", provider: "testzeus" }),
          ),
          ["generic"],
          translate,
        ),
      );
      assert.deepStrictEqual(
        edited.options.map((option: any) => [option.value, option.label]),
        [
          ["generic", "Generic command"],
          ["testzeus", "TestZeus (not declared)"],
        ],
      );
      // None declared: a note pointing to the declaration instead of an empty choice
      const none = providerOf(
        utils.withDeclaredExternalTestProviders(fields, [], translate),
      );
      assert.strictEqual(none.isEnum, false);
      assert.strictEqual(none.noProviderDeclared, true);
    });

    test("refuses an id the Run button could not pass on a command line", () => {
      const { errors } = utils.gateFromFormValues(schemaItem, {
        id: "e2e tickets",
        provider: "testzeus",
      });
      assert.deepStrictEqual(
        errors.map((error: any) => [error.key, error.i18nKey]),
        [["id", "externalTestGateInvalidId"]],
      );
      const [row] = utils.buildExternalTestGateRows(
        { preDeploy: [{ id: "e2e tickets", provider: "testzeus" }] },
        null,
        translate,
      );
      assert.strictEqual(row.runDisabled, true);
      assert.strictEqual(
        utils.SAFE_EXTERNAL_TEST_GATE_ID.source,
        SAFE_EXTERNAL_TEST_GATE_ID.source,
      );
    });
  });

  suite("test tools", () => {
    test("reads the declared tools the way sfdx-hardis does", () => {
      assert.deepStrictEqual(
        utils.declaredExternalTestProviderKeys([
          { provider: "TestZeus" },
          { provider: " generic " },
          { provider: "" },
          null,
          { provider: "testzeus", baseUrl: "https://api.example.com" },
          // A generic command is named by its id
          { provider: "generic", id: " AER " },
        ]),
        ["testzeus", "generic", "aer"],
      );
      assert.deepStrictEqual(
        utils.declaredExternalTestProviderKeys(undefined),
        [],
      );
    });

    test("keeps only the settings the chosen tool reads", () => {
      assert.ok(utils.externalTestProviderSettingApplies("testzeus", "appUrl"));
      assert.ok(!utils.externalTestProviderSettingApplies("xray", "appUrl"));
      assert.ok(utils.externalTestProviderSettingApplies("xray", "region"));
      assert.ok(!utils.externalTestProviderSettingApplies("", "region"));
      assert.deepStrictEqual(
        utils.cleanExternalTestProviderEntry({
          provider: "xray",
          baseUrl: "https://left.from.testzeus",
          appUrl: "",
          region: " eu ",
        }),
        { provider: "xray", region: "eu" },
      );
    });

    test("shows each declared tool with its connection", () => {
      const declared = [
        { provider: "testzeus", appUrl: "https://app.example.com" },
        { provider: "generic" },
        { provider: "xray" },
      ];
      const options = {
        labels: {
          testzeus: "TestZeus",
          generic: "Generic command",
          xray: "Xray",
        },
        settingTitles: { appUrl: "Application URL" },
      };
      const checking = utils.buildExternalTestProviderRows(
        declared,
        null,
        translate,
        { ...options, checking: true },
      );
      assert.deepStrictEqual(
        checking.map((row: any) => [row.label, row.state, row.statusPillClass]),
        [
          ["TestZeus", "checking", "hardis-pill hardis-status-running"],
          ["Generic command", "checking", "hardis-pill hardis-status-running"],
          ["Xray", "checking", "hardis-pill hardis-status-running"],
        ],
      );
      assert.strictEqual(
        checking[0].settings,
        "Application URL: https://app.example.com",
      );
      // The answer of sf hardis:project:connection:check --type external-tests
      const rows = utils.buildExternalTestProviderRows(
        declared,
        [
          {
            type: "external-tests",
            provider: "testzeus",
            label: "TestZeus",
            connected: false,
            detail: "Missing TESTZEUS_TOKEN",
          },
          {
            type: "external-tests",
            provider: "generic",
            label: "Generic command",
            connected: true,
            detail: null,
          },
        ],
        translate,
        options,
      );
      assert.deepStrictEqual(
        rows.map((row: any) => [row.state, row.statusLabel, row.detail]),
        [
          ["notConnected", "Not connected", "Missing TESTZEUS_TOKEN"],
          ["connected", "Connected", ""],
          // Declared after the check (not saved yet): not checked
          ["notChecked", "Not checked", ""],
        ],
      );
      assert.strictEqual(
        rows[0].tooltip,
        "TestZeus: not connected: Missing TESTZEUS_TOKEN",
      );
      assert.strictEqual(rows[1].tooltip, "Generic command: connected");
      assert.strictEqual(rows[1].connected, true);
    });

    test("names a generic command by the tool its declaration gives, keyed by its id", () => {
      const declared = [
        {
          provider: "generic",
          id: "aer",
          label: " aer ",
          runCommand:
            "sf aer apex run test --install-aer --test-level RunLocalTests --result-format junit",
        },
      ];
      const kindNames = { testzeus: "TestZeus", generic: "Generic command" };
      const [row] = utils.buildExternalTestProviderRows(
        declared,
        [
          {
            type: "external-tests",
            provider: "aer",
            providerType: "generic",
            label: "aer",
            connected: true,
          },
        ],
        translate,
        { labels: kindNames, settingTitles: { runCommand: "Run command" } },
      );
      // Header: the tool, its logo by its kind. Tables: the kind of tool, then the tool
      assert.strictEqual(row.provider, "aer");
      assert.strictEqual(row.providerType, "generic");
      assert.strictEqual(row.state, "connected");
      assert.strictEqual(row.label, "aer");
      assert.strictEqual(row.tableLabel, "Generic command (aer)");
      // The label is a name, not a setting of the tool; a long command shows its start
      assert.ok(
        row.settings.startsWith("id: aer, Run command: sf aer apex run test"),
      );
      assert.ok(row.settings.endsWith("…"));
      for (const setting of [
        "label",
        "checkCommand",
        "runCommand",
        "needsOrg",
      ]) {
        assert.ok(utils.externalTestProviderSettingApplies("generic", setting));
        assert.ok(
          !utils.externalTestProviderSettingApplies("testzeus", setting),
        );
      }
      // sfdx-hardis reads the id of every declaration: saving a TestZeus entry keeps it
      assert.ok(utils.externalTestProviderSettingApplies("testzeus", "id"));
      assert.deepStrictEqual(
        utils.cleanExternalTestProviderEntry({
          provider: "testzeus",
          id: "tz-uat",
          checkCommand: "left over",
        }),
        { provider: "testzeus", id: "tz-uat" },
      );
      assert.strictEqual(
        utils.externalTestProviderDisplayName("AER", kindNames, declared),
        "Generic command (aer)",
      );
      assert.strictEqual(
        utils.externalTestProviderDisplayName("testzeus", kindNames, [
          { provider: "testzeus" },
        ]),
        "TestZeus",
      );
      assert.strictEqual(
        utils.externalTestProviderDisplayName("generic", kindNames, [
          { provider: "generic" },
        ]),
        "Generic command",
      );
      assert.strictEqual(
        utils.externalTestToolId({ provider: "aer", providerType: "generic" }),
        "aer",
      );
      assert.strictEqual(
        utils.externalTestToolKind({
          provider: "aer",
          providerType: "generic",
        }),
        "generic",
      );
      assert.strictEqual(
        utils.externalTestToolId({ provider: "generic", id: "aer" }),
        "aer",
      );
      assert.strictEqual(
        utils.externalTestToolKind({ provider: "generic", id: "aer" }),
        "generic",
      );
    });

    test("offers the declared tools by their id as the provider of an external test", () => {
      const [field] = utils.withDeclaredExternalTestProviders(
        [
          {
            key: "provider",
            value: "playwright",
            options: [],
            isEnum: false,
            isText: true,
            kind: "text",
          },
        ],
        ["testzeus", "aer"],
        translate,
      );
      assert.strictEqual(field.isEnum, true);
      assert.strictEqual(field.isText, false);
      assert.deepStrictEqual(
        field.options.map((option: any) => option.value),
        ["testzeus", "aer", "playwright"],
      );
    });

    test("shows an external test of a tool not connected here as unknown, and its badge too", () => {
      assert.strictEqual(
        utils.externalTestStatusLabel("unknown", translate),
        "Unknown",
      );
      assert.strictEqual(
        utils.externalTestStatusPillClass("unknown"),
        "hardis-pill hardis-status-unknown",
      );
      const badge = utils.externalTestBadgeOfPullRequest(
        {
          preDeploy: [
            { id: "a", status: "passed", blocking: false },
            { id: "b", status: "unknown", blocking: false },
          ],
          postDeploy: [],
          blocking: 0,
        },
        translate,
      );
      assert.strictEqual(badge.code, "unknown");
      assert.strictEqual(badge.pillClass, "hardis-pill hardis-status-unknown");
    });

    test("says once per tool why its gates are in error", () => {
      const gate = (
        id: string,
        provider: string,
        errorCode: string,
        message = "",
      ) => ({
        id,
        provider,
        providerLabel: provider === "testzeus" ? "TestZeus" : provider,
        status: "error",
        errorCode,
        message,
      });
      const notes = utils.externalTestProviderNotes(
        {
          preDeploy: [
            gate(
              "a",
              "testzeus",
              "provider-not-connected",
              "TestZeus is not connected: Missing TESTZEUS_TOKEN",
            ),
            gate(
              "b",
              "testzeus",
              "provider-not-connected",
              "TestZeus is not connected: Missing TESTZEUS_TOKEN",
            ),
            gate("c", "xray", "provider-not-declared"),
            gate("d", "generic", "invalid-definition", "bad"),
          ],
          postDeploy: [gate("e", "xray", "provider-not-declared")],
        },
        translate,
      );
      assert.deepStrictEqual(
        notes.map((note: any) => [note.notDeclared, note.text]),
        [
          [false, "TestZeus is not connected: Missing TESTZEUS_TOKEN"],
          [
            true,
            translate("externalTestProviderNotDeclaredNote", { label: "xray" }),
          ],
        ],
      );
      assert.deepStrictEqual(
        utils.externalTestProviderNotes(null, translate),
        [],
      );
    });
  });

  suite("extension host", () => {
    test("builds the command lines of sfdx-hardis", () => {
      assert.strictEqual(
        buildExternalTestListCommand(123),
        "sf hardis:project:external-test:list --pr 123 --agent --skipauth",
      );
      assert.strictEqual(
        buildExternalTestCheckCommand({ prNumber: 123 }),
        "sf hardis:project:external-test:check --pr 123 --agent --skipauth",
      );
      assert.strictEqual(
        buildExternalTestCheckCommand({ branch: "uat" }),
        "sf hardis:project:external-test:check --branch uat --agent --skipauth",
      );
      assert.strictEqual(
        buildExternalTestRunCommand({ prNumber: 123 }, "e2e-tickets"),
        "sf hardis:project:external-test:run --pr 123 --id e2e-tickets",
      );
      assert.strictEqual(
        buildExternalTestRunCommand({ branch: "integration" }, "apex-aer"),
        "sf hardis:project:external-test:run --branch integration --id apex-aer",
      );
      assert.ok(SAFE_EXTERNAL_TEST_GATE_ID.test("pr-123.regression"));
      assert.ok(!SAFE_EXTERNAL_TEST_GATE_ID.test("x; rm -rf"));
      assert.ok(!SAFE_EXTERNAL_TEST_GATE_ID.test('x"'));
      assert.strictEqual(
        buildExternalTestProvidersCheckCommand(),
        "sf hardis:project:connection:check --type external-tests --agent --skipauth",
      );
    });

    test("reads the test tools of the project config like sfdx-hardis", () => {
      assert.deepStrictEqual(
        declaredExternalTestProvidersOf(
          {
            externalTestProviders: [
              { provider: "TestZeus", appUrl: "https://app.example.com" },
              { provider: "" },
              { baseUrl: "https://nothing" },
              { provider: "custom" },
              { provider: "generic", label: " aer " },
            ],
          },
          { testzeus: "TestZeus", generic: "Generic command" },
        ),
        [
          {
            provider: "testzeus",
            appUrl: "https://app.example.com",
            label: "TestZeus",
          },
          { provider: "custom", label: "custom" },
          // A generic command keeps the name of the tool it runs
          { provider: "generic", label: "aer" },
        ],
      );
      assert.deepStrictEqual(declaredExternalTestProvidersOf({}), []);
      assert.deepStrictEqual(declaredExternalTestProvidersOf(null), []);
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
        assert.strictEqual(await projectDeclaresExternalTestGates(root), false);
        fs.writeFileSync(
          path.join(root, "config", "branches", ".sfdx-hardis.uat.yml"),
          "externalTestEnvironment: uat_env\nexternalTestsPostDeploy:\n  - id: e2e\n    provider: testzeus\n",
        );
        assert.strictEqual(await projectDeclaresExternalTestGates(root), true);
      } finally {
        fs.rmSync(root, { recursive: true, force: true });
      }
      assert.ok(
        configTextDeclaresExternalTestGates(
          "externalTestsPreDeploy:\n  - id: a",
        ),
      );
      assert.ok(
        !configTextDeclaresExternalTestGates("# externalTestsPreDeployX"),
      );
      assert.ok(
        !configTextDeclaresExternalTestGates("externalTestEnvironment: uat"),
      );
    });

    test("Pipeline Settings groups the external test settings in their own tab", () => {
      const section = SfdxHardisConfigHelper.SECTIONS.find(
        (candidate) => candidate.label === "externalTestsSection",
      );
      assert.deepStrictEqual(section?.keys, [
        "externalTestProviders",
        "externalTestsPreDeploy",
        "externalTestsPostDeploy",
        "externalTestUsername",
        "externalTestEnvironment",
      ]);
      const scopes = Object.fromEntries(
        SfdxHardisConfigHelper.CONFIGURABLE_FIELDS.filter((field) =>
          section?.keys.includes(field.name),
        ).map((field) => [field.name, field.scopes]),
      );
      assert.deepStrictEqual(scopes, {
        // Project config only: a branch config cannot change the test tools
        externalTestProviders: ["global"],
        externalTestsPreDeploy: ["global", "branch"],
        externalTestsPostDeploy: ["global", "branch"],
        externalTestUsername: ["global", "branch"],
        externalTestEnvironment: ["branch"],
      });
    });
  });

  test("every label is translated in the 9 locales", () => {
    const keys = new Set<string>([
      "externalTestsSection",
      "externalTestGateSaved",
    ]);
    for (const [module, file] of [
      ["externalTestUtils", "externalTestUtils.js"],
      ["externalTests", "externalTests.js"],
      ["externalTests", "externalTests.html"],
      ["externalTestGateEditor", "externalTestGateEditor.js"],
      ["externalTestGateEditor", "externalTestGateEditor.html"],
    ]) {
      const source = readModuleFile(module, file);
      for (const match of source.matchAll(/i18n\.(externalTest\w+)/g)) {
        keys.add(match[1]);
      }
      for (const match of source.matchAll(/"(externalTest\w+)"/g)) {
        keys.add(match[1]);
      }
    }
    assert.ok(keys.size > 40, `only ${keys.size} keys found`);
    assertKeysTranslated(keys);
  });
  test("keeps the secrets of a test tool per repository, under names sfdx-hardis gives", () => {
    assert.strictEqual(
      externalTestSecretName("github.com/acme/crm.git", "TESTZEUS_TOKEN"),
      "EXTERNAL_TEST_SECRET_TESTZEUS_TOKEN_GITHUB_COM_ACME_CRM",
    );
    assert.notStrictEqual(
      externalTestSecretName("github.com/acme/crm", "TESTZEUS_TOKEN"),
      externalTestSecretName("github.com/acme/hr", "TESTZEUS_TOKEN"),
    );
    assert.strictEqual(
      externalTestSecretListName("github.com/acme/crm"),
      "EXTERNAL_TEST_SECRETS_GITHUB_COM_ACME_CRM",
    );
    assert.ok(isExternalTestSecretVariable("XRAY_CLIENT_SECRET"));
    for (const refused of ["", "token", "A B", "PATH;rm", 42, null]) {
      assert.ok(!isExternalTestSecretVariable(refused), String(refused));
    }
    const methods = externalTestCredentialMethodsOf({
      credentialMethods: [
        {
          id: "password",
          label: "Email and password",
          credentials: [
            {
              variable: "TESTZEUS_EMAIL",
              label: "TestZeus email",
              secret: false,
            },
            { variable: "TESTZEUS_PASSWORD", label: "TestZeus password" },
          ],
        },
        {
          id: "token",
          label: "Token",
          credentials: [{ variable: "TESTZEUS_TOKEN" }],
        },
        { id: "bad", label: "Bad", credentials: [{ variable: "bad name" }] },
        { id: "empty", label: "Empty", credentials: [] },
      ],
    });
    assert.deepStrictEqual(
      methods.map((method) => method.id),
      ["password", "token"],
    );
    assert.deepStrictEqual(methods[0].credentials, [
      { variable: "TESTZEUS_EMAIL", label: "TestZeus email", secret: false },
      {
        variable: "TESTZEUS_PASSWORD",
        label: "TestZeus password",
        secret: true,
      },
    ]);
    assert.deepStrictEqual(methods[1].credentials, [
      { variable: "TESTZEUS_TOKEN", label: "TESTZEUS_TOKEN", secret: true },
    ]);
    assert.deepStrictEqual(externalTestCredentialVariables(methods), [
      "TESTZEUS_EMAIL",
      "TESTZEUS_PASSWORD",
      "TESTZEUS_TOKEN",
    ]);
    assert.deepStrictEqual(externalTestCredentialMethodsOf(null), []);
  });

  test("says in VS Code to click the logo of a tool whose secrets the extension asks for", () => {
    const credentialMethods = [
      {
        id: "token",
        label: "Token",
        credentials: [{ variable: "TESTZEUS_TOKEN", label: "TestZeus token" }],
      },
    ];
    const [missing, refused, connected, generic] = withExternalTestConnectHints(
      [
        {
          provider: "testzeus",
          label: "TestZeus",
          connected: false,
          tokenSource: null,
          detail: "TestZeus is not configured: set TESTZEUS_TOKEN",
          credentialMethods,
        },
        {
          provider: "testzeus",
          label: "TestZeus",
          connected: false,
          tokenSource: "env",
          detail: "401 invalid token",
          credentialMethods,
        },
        {
          provider: "testzeus",
          label: "TestZeus",
          connected: true,
          tokenSource: "env",
          detail: null,
          credentialMethods,
        },
        {
          provider: "generic",
          label: "aer",
          connected: false,
          tokenSource: null,
          detail: "no command",
          credentialMethods: [],
        },
      ],
      translate,
    );
    assert.ok(missing.detail.includes("sign in"), missing.detail);
    assert.ok(!missing.detail.includes("TESTZEUS_TOKEN"), missing.detail);
    assert.ok(missing.detail.includes("DevOps Pipeline"), missing.detail);
    assert.ok(refused.detail.startsWith("401 invalid token "), refused.detail);
    assert.ok(refused.detail.includes("TestZeus"), refused.detail);
    assert.strictEqual(connected.detail, null);
    assert.strictEqual(generic.detail, "no command");
  });
});
