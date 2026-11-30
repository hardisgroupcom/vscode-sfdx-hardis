/* eslint-disable */
// LWC: ignore parsing errors for import/export, handled by LWC compiler
// @ts-nocheck
// eslint-env es6

/**
 * Pure helpers of the test run gates (sfdx-hardis testRunsPreDeploy / testRunsPostDeploy) in the
 * webviews: the rows of the Test runs tab of a Pull Request, the statuses of the DevOps Pipeline,
 * and the form of the gate editor built from the schema of a gate.
 *
 * sfdx-hardis decides everything (which gates apply, their status, which ones block): these
 * functions only turn the JSON of sf hardis:project:test-run:list / check into what is shown.
 * `translate(key, vars)` is the t() of the component.
 *
 * No LWC import and no DOM: every function here is run for real by the unit tests
 * (src/test/suite/testRunUtils.test.ts).
 */

export const TEST_RUN_PHASES = ["pre-deploy", "post-deploy"];

// Characters a gate id may hold to be run from here: the extension passes it on a command line and
// refuses any other (SAFE_TEST_RUN_GATE_ID of src/utils/pipeline/testRunUtils.ts, keep in sync)
export const SAFE_TEST_RUN_GATE_ID = /^[\w.:@/+-]+$/;

// Status of a gate or of a test -> hue of the status pill and its i18n key
const STATUS_HUES = {
  passed: "success",
  failed: "failed",
  error: "failed",
  missing: "pending",
  running: "running",
  // Started in the test tool after a deployment: a fact, not an activity followed here
  triggered: "info",
  skipped: "unknown",
};
const STATUS_LABEL_KEYS = {
  passed: "testRunStatusPassed",
  failed: "testRunStatusFailed",
  error: "testRunStatusError",
  missing: "testRunStatusMissing",
  running: "testRunStatusRunning",
  triggered: "testRunStatusTriggered",
  skipped: "testRunStatusSkipped",
};
const ORIGIN_LABEL_KEYS = {
  project: "testRunOriginProject",
  branch: "testRunOriginBranch",
  "pull-request": "testRunOriginPullRequest",
};
// Status of a Pull Request or a branch in the DevOps Pipeline
const BADGES = {
  blocking: { labelKey: "testRunBadgeBlocking", hue: "failed" },
  notPassed: { labelKey: "testRunBadgeNotPassed", hue: "pending" },
  started: { labelKey: "testRunBadgeStarted", hue: "info" },
  passed: { labelKey: "testRunBadgePassed", hue: "success" },
};
// Fields of the editor whose value is a list typed one item per line
const LINES_SEPARATOR = /\r?\n/;

export function testRunStatusPillClass(status) {
  return `hardis-pill hardis-status-${STATUS_HUES[status] || "unknown"}`;
}

export function testRunStatusLabel(status, translate) {
  const key = STATUS_LABEL_KEYS[status];
  return key ? translate(key) : String(status || "");
}

/** The gates of a test-run:list answer, both phases, each one with its phase */
export function listedGates(gates) {
  const preDeploy = Array.isArray(gates?.preDeploy) ? gates.preDeploy : [];
  const postDeploy = Array.isArray(gates?.postDeploy) ? gates.postDeploy : [];
  return [
    ...preDeploy.map((gate) => ({ ...gate, when: "pre-deploy" })),
    ...postDeploy.map((gate) => ({ ...gate, when: "post-deploy" })),
  ];
}

/**
 * One row per gate of the Test runs tab: the gates of test-run:list, completed by their result in
 * the test-run:check answer when there is one. A gate without result yet shows "checking" while
 * the check runs, "not checked" otherwise.
 */
export function buildTestRunGateRows(gates, check, translate, options = {}) {
  const results = [
    ...(Array.isArray(check?.preDeploy) ? check.preDeploy : []),
    ...(Array.isArray(check?.postDeploy) ? check.postDeploy : []),
  ];
  const running = Array.isArray(options.runningGateIds)
    ? options.runningGateIds
    : [];
  return listedGates(gates).map((gate) => {
    const result =
      results.find(
        (candidate) =>
          candidate?.id === gate.id &&
          (!candidate.when || candidate.when === gate.when),
      ) || null;
    const status = result?.status || "";
    const runUrl = firstRunUrl(result);
    // Set by the extension: written in the file of the Pull Request of the checked out branch
    const editable = gate.editable === true;
    let statusLabel = testRunStatusLabel(status, translate);
    let statusPillClass = testRunStatusPillClass(status);
    if (!result) {
      statusLabel = translate(
        options.checking ? "testRunStatusChecking" : "testRunStatusNotChecked",
      );
      statusPillClass = options.checking
        ? "hardis-pill hardis-status-running"
        : "hardis-pill hardis-status-unknown";
    }
    return {
      key: `${gate.when}:${gate.id}`,
      id: gate.id,
      when: gate.when,
      label: gate.label || gate.id,
      whenLabel: translate(
        gate.when === "post-deploy"
          ? "testRunWhenPostDeploy"
          : "testRunWhenPreDeploy",
      ),
      providerLabel: result?.providerLabel || gate.provider || "",
      environment: result?.environment || gate.environment || "",
      originLabel: originLabel(gate, translate),
      status,
      statusLabel,
      statusPillClass,
      blocking: result?.blocking === true,
      blockingLabel:
        result?.blocking === true ? translate("testRunBlocking") : "",
      blockingPillClass:
        result?.blocking === true ? "hardis-pill hardis-status-failed" : "",
      summary: describeTestRunResult(result, translate),
      runUrl,
      runLinkLabel: runUrl ? translate("testRunOpenRun") : "",
      runLabel: running.includes(gate.id)
        ? translate("testRunRunStarted")
        : translate("testRunRun"),
      // An id the command line refuses cannot be run from here: the button would do nothing
      runDisabled:
        running.includes(gate.id) ||
        !SAFE_TEST_RUN_GATE_ID.test(String(gate.id || "")),
      canEdit: options.canEdit === true && editable,
      gate: definitionOf(gate),
    };
  });
}

/**
 * The tests that did not pass, with the gate they belong to, for the table under the gates.
 * Skipped tests are left out: they did not fail.
 */
export function buildTestRunFailedTestRows(check, translate) {
  const rows = [];
  const results = [
    ...(Array.isArray(check?.preDeploy) ? check.preDeploy : []),
    ...(Array.isArray(check?.postDeploy) ? check.postDeploy : []),
  ];
  results.forEach((result) => {
    (Array.isArray(result?.tests) ? result.tests : [])
      .filter(
        (test) => test && test.status !== "passed" && test.status !== "skipped",
      )
      .forEach((test, index) => {
        rows.push({
          key: `${result.when}:${result.id}:${index}`,
          gateLabel: result.label || result.id,
          name: test.name || "",
          ticket: test.ticket || test.suite || "",
          statusLabel: testRunStatusLabel(test.status, translate),
          statusPillClass: testRunStatusPillClass(test.status),
          url: safeUrl(test.run?.url),
          message: test.message || "",
        });
      });
    const withoutTests = Array.isArray(result?.ticketsWithoutTests)
      ? result.ticketsWithoutTests
      : [];
    withoutTests.forEach((ticket, index) => {
      rows.push({
        key: `${result.when}:${result.id}:no-test:${index}`,
        gateLabel: result.label || result.id,
        name: translate("testRunNoTestForTicket"),
        ticket,
        statusLabel: testRunStatusLabel("missing", translate),
        statusPillClass: testRunStatusPillClass("missing"),
        url: "",
        message: "",
      });
    });
  });
  return rows;
}

/** One line on the outcome of a gate: its tests counted, or why it was skipped or failed */
export function describeTestRunResult(result, translate) {
  if (!result) {
    return "";
  }
  if (result.status === "skipped") {
    return result.skippedReason || result.message || "";
  }
  const tests = Array.isArray(result.tests) ? result.tests : [];
  const parts = [];
  if (tests.length > 0) {
    parts.push(
      translate("testRunTestsPassedCount", {
        passed: tests.filter((test) => test.status === "passed").length,
        total: tests.length,
      }),
    );
  }
  const withoutTests = Array.isArray(result.ticketsWithoutTests)
    ? result.ticketsWithoutTests.length
    : 0;
  if (withoutTests > 0) {
    parts.push(
      translate("testRunTicketsWithoutTestsCount", { count: withoutTests }),
    );
  }
  if (result.message) {
    parts.push(result.message);
  }
  return parts.join(" - ");
}

/** What a gate tests, in a few words: its suites, its written tickets, or the tickets of the deployment */
export function describeGateTests(gate, translate) {
  if (gate?.scope === "suites") {
    return (Array.isArray(gate.suites) ? gate.suites : []).join(", ");
  }
  const tickets = Array.isArray(gate?.tickets) ? gate.tickets : [];
  return tickets.length > 0
    ? tickets.join(", ")
    : translate("testRunTicketsOfDeployment");
}

/**
 * Status of a Pull Request in the DevOps Pipeline, from its test-run:check answer: blocking when
 * a gate blocks its validation, not passed when a result is red, missing or in error, started
 * when tests are still running, passed when every result is green. Null when nothing was read.
 */
export function testRunBadgeOfPullRequest(check, translate) {
  const results = [
    ...(Array.isArray(check?.preDeploy) ? check.preDeploy : []),
    ...(Array.isArray(check?.postDeploy) ? check.postDeploy : []),
  ];
  const blocking =
    Number(check?.blocking) > 0 || results.some((result) => result?.blocking);
  return badgeOf(results, blocking, translate);
}

/** Status of a branch in the DevOps Pipeline, from its test-run:check --branch answer */
export function testRunBadgeOfBranch(check, translate) {
  return badgeOf(
    Array.isArray(check?.results) ? check.results : [],
    false,
    translate,
  );
}

/**
 * The fields of the gate editor, from the schema of one gate (items of testRunsPreDeploy or
 * testRunsPostDeploy): a text, a choice, a switch, a number, a list typed one item per line, or a
 * JSON object. `values` are the texts typed so far (see gateFormValues).
 */
export function buildGateFormFields(schemaItem, values) {
  const properties = schemaItem?.properties || {};
  const required = Array.isArray(schemaItem?.required)
    ? schemaItem.required
    : [];
  return Object.keys(properties).map((key) => {
    const schema = properties[key] || {};
    const kind = fieldKind(schema);
    const value = values ? values[key] : undefined;
    return {
      key,
      kind,
      label: schema.title || key,
      description: schema.description || "",
      required: required.includes(key),
      value: kind === "boolean" ? value === true : (value ?? ""),
      options: Array.isArray(schema.enum)
        ? schema.enum.map((option, index) => ({
            label:
              Array.isArray(schema.enumNames) && schema.enumNames[index]
                ? String(schema.enumNames[index])
                : String(option),
            value: String(option),
          }))
        : [],
      isText: kind === "text",
      isEnum: kind === "enum",
      isBoolean: kind === "boolean",
      isInteger: kind === "integer",
      isLines: kind === "lines",
      isJson: kind === "json",
      minimum: typeof schema.minimum === "number" ? schema.minimum : null,
    };
  });
}

/**
 * The values of the editor for a gate: lists one item per line, the parameters as indented
 * JSON, numbers as text. A new gate starts with the defaults of the schema.
 */
export function gateFormValues(schemaItem, gate) {
  const properties = schemaItem?.properties || {};
  const values = {};
  for (const key of Object.keys(properties)) {
    const schema = properties[key] || {};
    const kind = fieldKind(schema);
    const raw =
      gate && gate[key] !== undefined && gate[key] !== null
        ? gate[key]
        : gate
          ? undefined
          : schema.default;
    if (kind === "boolean") {
      values[key] = raw === true;
    } else if (kind === "lines") {
      values[key] = Array.isArray(raw) ? raw.join("\n") : "";
    } else if (kind === "json") {
      values[key] =
        raw && typeof raw === "object" && Object.keys(raw).length > 0
          ? JSON.stringify(raw, null, 2)
          : "";
    } else {
      values[key] = raw === undefined ? "" : String(raw);
    }
  }
  return values;
}

/**
 * The gate the editor values describe, and what is wrong with them: a required field left empty,
 * a number below its minimum, parameters that are not a JSON object, or an id another gate of the
 * Pull Request already uses. Each error names its field and an i18n key.
 */
export function gateFromFormValues(schemaItem, values, existingIds = []) {
  const properties = schemaItem?.properties || {};
  const required = Array.isArray(schemaItem?.required)
    ? schemaItem.required
    : [];
  const gate = {};
  const errors = [];
  for (const key of Object.keys(properties)) {
    const schema = properties[key] || {};
    const kind = fieldKind(schema);
    const raw = values ? values[key] : undefined;
    let value;
    if (kind === "boolean") {
      value = raw === true ? true : undefined;
    } else if (kind === "lines") {
      const items = String(raw || "")
        .split(LINES_SEPARATOR)
        .map((item) => item.trim())
        .filter(Boolean);
      value = items.length > 0 ? items : undefined;
    } else if (kind === "json") {
      const text = String(raw || "").trim();
      if (text) {
        try {
          value = JSON.parse(text);
        } catch (e) {
          value = null;
        }
        if (!value || typeof value !== "object" || Array.isArray(value)) {
          errors.push({ key, i18nKey: "testRunGateInvalidParameters" });
          value = undefined;
        }
      }
    } else if (kind === "integer") {
      const text = String(raw ?? "").trim();
      if (text) {
        const number = Number(text);
        const minimum = typeof schema.minimum === "number" ? schema.minimum : 1;
        if (!Number.isInteger(number) || number < minimum) {
          errors.push({ key, i18nKey: "testRunGateInvalidNumber" });
        } else {
          value = number;
        }
      }
    } else {
      const text = String(raw ?? "").trim();
      value = text || undefined;
    }
    if (value === undefined && required.includes(key)) {
      if (!errors.some((error) => error.key === key)) {
        errors.push({ key, i18nKey: "testRunGateRequiredField" });
      }
      continue;
    }
    if (value !== undefined) {
      gate[key] = value;
    }
  }
  if (gate.id && !SAFE_TEST_RUN_GATE_ID.test(gate.id)) {
    errors.push({ key: "id", i18nKey: "testRunGateInvalidId" });
  } else if (gate.id && (existingIds || []).includes(gate.id)) {
    errors.push({ key: "id", i18nKey: "testRunGateDuplicateId" });
  }
  return { gate, errors };
}

function badgeOf(results, blocking, translate) {
  const statuses = results.map((result) => result?.status);
  let code = null;
  if (blocking) {
    code = "blocking";
  } else if (
    statuses.some((status) => ["failed", "missing", "error"].includes(status))
  ) {
    code = "notPassed";
  } else if (
    statuses.some((status) => ["running", "triggered"].includes(status))
  ) {
    code = "started";
  } else if (statuses.includes("passed")) {
    code = "passed";
  }
  if (!code) {
    return null;
  }
  const url =
    results
      .filter((result) => result?.status !== "passed")
      .map(firstRunUrl)
      .find(Boolean) ||
    results.map(firstRunUrl).find(Boolean) ||
    "";
  return {
    code,
    label: translate(BADGES[code].labelKey),
    pillClass: `hardis-pill hardis-status-${BADGES[code].hue}`,
    url,
  };
}

function fieldKind(schema) {
  if (Array.isArray(schema.enum)) {
    return "enum";
  }
  if (schema.type === "boolean") {
    return "boolean";
  }
  if (schema.type === "integer" || schema.type === "number") {
    return "integer";
  }
  if (schema.type === "array") {
    return "lines";
  }
  if (schema.type === "object") {
    return "json";
  }
  return "text";
}

function originLabel(gate, translate) {
  const key = ORIGIN_LABEL_KEYS[gate.origin];
  if (!key) {
    return "";
  }
  return gate.origin === "pull-request" && gate.pullRequestId
    ? `${translate(key)} #${gate.pullRequestId}`
    : translate(key);
}

// The definition as written in a config file: what the CLI attached when listing it is removed
function definitionOf(gate) {
  const { when, origin, pullRequestId, pullRequest, editable, ...definition } =
    gate;
  return definition;
}

function firstRunUrl(result) {
  const runs = Array.isArray(result?.runs) ? result.runs : [];
  for (const run of runs) {
    const url = safeUrl(run?.url);
    if (url) {
      return url;
    }
  }
  return "";
}

// Only a plain http(s) address is turned into a link
function safeUrl(url) {
  const text = String(url || "");
  return /^https?:\/\/[^\s"'<>]+$/i.test(text) ? text : "";
}
