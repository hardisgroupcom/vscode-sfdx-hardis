/* eslint-disable */
// LWC: ignore parsing errors for import/export, handled by LWC compiler
// @ts-nocheck
// eslint-env es6

/**
 * Pure helpers of the external tests (sfdx-hardis externalTestsPreDeploy / externalTestsPostDeploy) in the
 * webviews: the rows of the External tests tab of a Pull Request, the statuses of the DevOps Pipeline,
 * the form of the gate editor built from the schema of a gate, and the test tools the project
 * declares (externalTestProviders) with their connection.
 *
 * sfdx-hardis decides everything (which gates apply, their status, which ones block): these
 * functions only turn the JSON of sf hardis:project:external-test:list / check into what is shown.
 * `translate(key, vars)` is the t() of the component.
 *
 * No LWC import and no DOM: every function here is run for real by the unit tests
 * (src/test/suite/externalTestUtils.test.ts).
 */

export const EXTERNAL_TEST_PHASES = ["pre-deploy", "post-deploy"];

// Characters a gate id may hold to be run from here: the extension passes it on a command line and
// refuses any other (SAFE_EXTERNAL_TEST_GATE_ID of src/utils/pipeline/externalTestUtils.ts, keep in sync)
export const SAFE_EXTERNAL_TEST_GATE_ID = /^[\w.:@/+-]+$/;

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
  // The test tool is not connected here: nothing is known of the tests
  unknown: "unknown",
};
const STATUS_LABEL_KEYS = {
  passed: "externalTestStatusPassed",
  failed: "externalTestStatusFailed",
  error: "externalTestStatusError",
  missing: "externalTestStatusMissing",
  running: "externalTestStatusRunning",
  triggered: "externalTestStatusTriggered",
  skipped: "externalTestStatusSkipped",
  unknown: "externalTestStatusUnknown",
};
const ORIGIN_LABEL_KEYS = {
  project: "externalTestOriginProject",
  branch: "externalTestOriginBranch",
  "pull-request": "externalTestOriginPullRequest",
};
// Status of a Pull Request or a branch in the DevOps Pipeline
const BADGES = {
  blocking: { labelKey: "externalTestBadgeBlocking", hue: "failed" },
  notPassed: { labelKey: "externalTestBadgeNotPassed", hue: "pending" },
  started: { labelKey: "externalTestBadgeStarted", hue: "info" },
  unknown: { labelKey: "externalTestBadgeUnknown", hue: "unknown" },
  passed: { labelKey: "externalTestBadgePassed", hue: "success" },
};
// Fields of the editor whose value is a list typed one item per line
const LINES_SEPARATOR = /\r?\n/;
// A setting of the test tool in the tailored form of a gate: parameters.<name>
const PARAMETER_PREFIX = "parameters.";
// Written whatever the tool: what identifies the gate
const ALWAYS_KEPT_GATE_KEYS = ["id", "provider", "label"];
// Settings of an externalTestProviders entry that only some test tools read (described as such by the
// schema of sfdx-hardis). Any other setting applies to every tool
const EXTERNAL_TEST_PROVIDER_SETTINGS = {
  baseUrl: ["testzeus"],
  appUrl: ["testzeus"],
  region: ["xray"],
  // `id` is read for every tool (sfdx-hardis names a declaration by its id, else its provider): two
  // TestZeus instances need one each. A generic command is named after the tool it runs, and holds
  // its commands
  label: ["generic"],
  checkCommand: ["generic"],
  runCommand: ["generic"],
  needsOrg: ["generic"],
};
// Connection of a declared test tool -> hue of its pill and its i18n key
const PROVIDER_STATES = {
  connected: { hue: "success", labelKey: "connectedLabel" },
  notConnected: { hue: "failed", labelKey: "externalTestProviderNotConnected" },
  checking: { hue: "running", labelKey: "externalTestStatusChecking" },
  notChecked: { hue: "unknown", labelKey: "externalTestStatusNotChecked" },
};
// Results of gates in error because of their test tool, as sfdx-hardis codes them
const PROVIDER_ERROR_CODES = [
  "provider-not-connected",
  "provider-not-declared",
];

export function externalTestStatusPillClass(status) {
  return `hardis-pill hardis-status-${STATUS_HUES[status] || "unknown"}`;
}

export function externalTestStatusLabel(status, translate) {
  const key = STATUS_LABEL_KEYS[status];
  return key ? translate(key) : String(status || "");
}

/**
 * The results the Pull Request keeps (recorded of the external-test:check answer, from its External
 * tests comment): one row per external test, phase and org, the latest result there. Empty when
 * sfdx-hardis kept none or is too old to say.
 */
export function buildExternalTestRecordedRows(check, translate) {
  const entries = Array.isArray(check?.recorded) ? check.recorded : [];
  return entries
    .filter((entry) => entry && entry.id && entry.orgBranch)
    .map((entry) => {
      const tests = Array.isArray(entry.tests) ? entry.tests : [];
      const runUrl =
        (Array.isArray(entry.runs) ? entry.runs : [])
          .map((run) => safeUrl(run?.url))
          .find(Boolean) || safeUrl(entry.jobUrl);
      return {
        key: `${entry.id}|${entry.when}|${entry.orgBranch}`,
        id: entry.id,
        label: entry.label || entry.id,
        when: entry.when,
        whenLabel: translate(
          entry.when === "post-deploy"
            ? "externalTestWhenPostDeploy"
            : "externalTestWhenPreDeploy",
        ),
        orgBranch: entry.orgBranch,
        providerLabel: entry.providerLabel || entry.provider || "",
        statusLabel: externalTestStatusLabel(entry.status, translate),
        statusPillClass: externalTestStatusPillClass(entry.status),
        runUrl,
        summary: describeRecordedCounts(entry, translate),
        dateLabel: formatRecordedDate(entry.date),
        sortDate: Date.parse(entry.date) || 0,
        testsLabel: translate("externalTestShowTests", { count: tests.length }),
        testsDisabled: tests.length === 0,
        entry,
      };
    })
    .sort(
      (a, b) =>
        a.label.localeCompare(b.label) ||
        (a.when === b.when ? 0 : a.when === "pre-deploy" ? -1 : 1) ||
        a.sortDate - b.sortDate,
    );
}

/** The tests a kept result ran, as the test tool returned them: the ones that did not pass first */
export function buildExternalTestRecordedTestRows(entry, translate) {
  const tests = Array.isArray(entry?.tests) ? entry.tests : [];
  return tests.map((test, index) => ({
    key: `${index}`,
    name: test.name || "",
    ticket: test.suite || test.ticket || "",
    statusLabel: externalTestStatusLabel(test.status, translate),
    statusPillClass: externalTestStatusPillClass(test.status),
    url: safeUrl(test.url),
    duration: formatExternalTestDuration(test.durationSeconds),
    finished: formatRecordedDate(test.finishedAt, true),
    message: test.message || "",
  }));
}

/** "12s", "3m 05s", "1h 02m": how long a test ran (same format as the sfdx-hardis comments) */
export function formatExternalTestDuration(seconds) {
  if (
    seconds === undefined ||
    seconds === null ||
    !Number.isFinite(seconds) ||
    seconds < 0
  ) {
    return "";
  }
  const total = Math.round(seconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const rest = total % 60;
  if (hours > 0) {
    return `${hours}h ${String(minutes).padStart(2, "0")}m`;
  }
  if (minutes > 0) {
    return `${minutes}m ${String(rest).padStart(2, "0")}s`;
  }
  return `${rest}s`;
}

/** The gates of an external-test:list answer, both phases, each one with its phase */
export function listedGates(gates) {
  const preDeploy = Array.isArray(gates?.preDeploy) ? gates.preDeploy : [];
  const postDeploy = Array.isArray(gates?.postDeploy) ? gates.postDeploy : [];
  return [
    ...preDeploy.map((gate) => ({ ...gate, when: "pre-deploy" })),
    ...postDeploy.map((gate) => ({ ...gate, when: "post-deploy" })),
  ];
}

/**
 * One row per gate of the External tests tab: the gates of external-test:list, completed by their result in
 * the external-test:check answer when there is one. A gate without result yet shows "checking" while
 * the check runs, "not checked" otherwise.
 */
export function buildExternalTestGateRows(
  gates,
  check,
  translate,
  options = {},
) {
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
    let statusLabel = externalTestStatusLabel(status, translate);
    let statusPillClass = externalTestStatusPillClass(status);
    if (!result) {
      statusLabel = translate(
        options.checking
          ? "externalTestStatusChecking"
          : "externalTestStatusNotChecked",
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
          ? "externalTestWhenPostDeploy"
          : "externalTestWhenPreDeploy",
      ),
      providerLabel: result?.providerLabel || gate.provider || "",
      environment: result?.environment || gate.environment || "",
      originLabel: originLabel(gate, translate),
      status,
      statusLabel,
      statusPillClass,
      blocking: result?.blocking === true,
      blockingLabel:
        result?.blocking === true ? translate("externalTestBlocking") : "",
      blockingPillClass:
        result?.blocking === true ? "hardis-pill hardis-status-failed" : "",
      summary: describeExternalTestResult(result, translate),
      runUrl,
      runLinkLabel: runUrl ? translate("externalTestOpenRun") : "",
      runLabel: running.includes(gate.id)
        ? translate("externalTestRunStarted")
        : translate("externalTestRun"),
      // An id the command line refuses, or a tool that only stores results, cannot be run from
      // here: the button would do nothing, or end in an error
      runDisabled:
        running.includes(gate.id) ||
        !SAFE_EXTERNAL_TEST_GATE_ID.test(String(gate.id || "")) ||
        // external-test:list says whether its tool can start its tests (canRun, unset before 8.29.0)
        gate.canRun === false,
      canEdit: options.canEdit === true && editable,
      gate: definitionOf(gate),
    };
  });
}

/**
 * The tests that did not pass, with the gate they belong to, for the table under the gates.
 * Skipped tests are left out: they did not fail.
 */
export function buildExternalTestFailedTestRows(check, translate) {
  const rows = [];
  const results = [
    ...(Array.isArray(check?.preDeploy) ? check.preDeploy : []),
    ...(Array.isArray(check?.postDeploy) ? check.postDeploy : []),
  ];
  results.forEach((result) => {
    flattenExternalTestResults(result?.tests)
      .filter(
        (test) => test && test.status !== "passed" && test.status !== "skipped",
      )
      .forEach((test, index) => {
        rows.push({
          key: `${result.when}:${result.id}:${index}`,
          gateLabel: result.label || result.id,
          name: test.name || "",
          ticket: test.ticket || test.suite || "",
          statusLabel: externalTestStatusLabel(test.status, translate),
          statusPillClass: externalTestStatusPillClass(test.status),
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
        name: translate("externalTestNoTestForTicket"),
        ticket,
        statusLabel: externalTestStatusLabel("missing", translate),
        statusPillClass: externalTestStatusPillClass("missing"),
        url: "",
        message: "",
      });
    });
  });
  return rows;
}

/** One line on the outcome of a gate: its tests counted, or why it was skipped or failed */
export function describeExternalTestResult(result, translate) {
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
      translate("externalTestTestsPassedCount", {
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
      translate("externalTestTicketsWithoutTestsCount", {
        count: withoutTests,
      }),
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
    : translate("externalTestTicketsOfDeployment");
}

/**
 * Status of a Pull Request in the DevOps Pipeline, from its external-test:check answer: blocking when
 * a gate blocks its validation, not passed when a result is red, missing or in error, started
 * when tests are still running, passed when every result is green. Null when nothing was read.
 */
export function externalTestBadgeOfPullRequest(check, translate) {
  const results = [
    ...(Array.isArray(check?.preDeploy) ? check.preDeploy : []),
    ...(Array.isArray(check?.postDeploy) ? check.postDeploy : []),
  ];
  const blocking =
    Number(check?.blocking) > 0 || results.some((result) => result?.blocking);
  return badgeOf(results, blocking, translate);
}

/** Status of a branch in the DevOps Pipeline, from its external-test:check --branch answer */
export function externalTestBadgeOfBranch(check, translate) {
  return badgeOf(
    Array.isArray(check?.results) ? check.results : [],
    false,
    translate,
  );
}

/**
 * The fields of the gate editor, from the schema of one gate (items of externalTestsPreDeploy or
 * externalTestsPostDeploy): a text, a choice, a switch, a number, a list typed one item per line, or a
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
          errors.push({ key, i18nKey: "externalTestGateInvalidParameters" });
          value = undefined;
        }
      }
    } else if (kind === "integer") {
      const text = String(raw ?? "").trim();
      if (text) {
        const number = Number(text);
        const minimum = typeof schema.minimum === "number" ? schema.minimum : 1;
        if (!Number.isInteger(number) || number < minimum) {
          errors.push({ key, i18nKey: "externalTestGateInvalidNumber" });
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
        errors.push({ key, i18nKey: "externalTestGateRequiredField" });
      }
      continue;
    }
    if (value !== undefined) {
      gate[key] = value;
    }
  }
  if (gate.id && !SAFE_EXTERNAL_TEST_GATE_ID.test(gate.id)) {
    errors.push({ key: "id", i18nKey: "externalTestGateInvalidId" });
  } else if (gate.id && (existingIds || []).includes(gate.id)) {
    errors.push({ key: "id", i18nKey: "externalTestGateDuplicateId" });
  }
  return { gate, errors };
}

/**
 * The form of an external test tailored to its test tool: the fields sfdx-hardis gives for the tool
 * and the phase (gateFields of external-test:list or of the connection check), in their order, each
 * in its group, those whose condition is not met left out. A property of the external test takes its
 * label, kind and choices from the schema; a setting of the tool (parameters.<name>) from sfdx-hardis.
 * Returns { essential, tests, advanced }.
 */
export function buildTailoredGateSections(gateFields, schemaItem, values) {
  const sections = { essential: [], tests: [], advanced: [] };
  const schemaFields = new Map(
    buildGateFormFields(schemaItem, values).map((field) => [field.key, field]),
  );
  for (const gateField of Array.isArray(gateFields) ? gateFields : []) {
    if (!isTailoredGateFieldShown(gateField, schemaItem, values)) {
      continue;
    }
    const field = gateField.key.startsWith(PARAMETER_PREFIX)
      ? parameterFormField(gateField, values)
      : schemaFields.get(gateField.key);
    if (!field) {
      continue;
    }
    const group = sections[gateField.group] ? gateField.group : "advanced";
    const options = field.options || [];
    sections[group].push({
      ...field,
      description: gateField.description || field.description,
      placeholder: gateField.placeholder || field.placeholder || "",
      // Two or three choices read better as buttons than as a list
      isChoice: field.isEnum && options.length <= 3,
      isEnum: field.isEnum && options.length > 3,
    });
  }
  return sections;
}

/** Whether a field of the tailored form shows: its condition on another field (or its default) is met */
export function isTailoredGateFieldShown(gateField, schemaItem, values) {
  const condition = gateField?.showWhen;
  if (!condition || !condition.key) {
    return true;
  }
  const raw = values ? values[condition.key] : undefined;
  const fallback = schemaItem?.properties?.[condition.key]?.default;
  const value = String(
    raw === undefined || raw === null || raw === "" ? (fallback ?? "") : raw,
  );
  return (condition.values || []).map(String).includes(value);
}

/**
 * The values of the tailored form of a gate: the properties of the schema (see gateFormValues), and
 * one value per setting of the tool (parameters.<name>), its default when the gate has none.
 */
export function tailoredGateFormValues(schemaItem, gateFields, gate) {
  const values = gateFormValues(schemaItem, gate);
  for (const gateField of Array.isArray(gateFields) ? gateFields : []) {
    if (!gateField.key.startsWith(PARAMETER_PREFIX)) {
      continue;
    }
    const name = gateField.key.slice(PARAMETER_PREFIX.length);
    const raw = gate?.parameters?.[name];
    if (gateField.kind === "boolean") {
      values[gateField.key] =
        raw === undefined ? gateField.default === true : raw === true;
    } else {
      values[gateField.key] =
        raw === undefined ? String(gateField.default ?? "") : String(raw);
    }
  }
  return values;
}

/**
 * The gate written from the tailored form: only the fields shown for its tool are kept (a field
 * hidden by its condition, or of another tool, is dropped), the settings of the tool go into
 * parameters (a switch left on its default is not written), and the settings sfdx-hardis does not
 * describe stay when the tool did not change. Same answer as gateFromFormValues: { gate, errors }.
 * options: { originalParameters, keepParameters, existingIds }
 */
export function gateFromTailoredFormValues(
  schemaItem,
  gateFields,
  values,
  options = {},
) {
  const fields = Array.isArray(gateFields) ? gateFields : [];
  const shownKeys = new Set(
    fields
      .filter((gateField) =>
        isTailoredGateFieldShown(gateField, schemaItem, values),
      )
      .map((gateField) => gateField.key),
  );
  const kept = { ...values };
  for (const key of Object.keys(schemaItem?.properties || {})) {
    if (!ALWAYS_KEPT_GATE_KEYS.includes(key) && !shownKeys.has(key)) {
      kept[key] = undefined;
    }
  }
  const parameters =
    options.keepParameters && options.originalParameters
      ? { ...options.originalParameters }
      : {};
  for (const gateField of fields) {
    if (!gateField.key.startsWith(PARAMETER_PREFIX)) {
      continue;
    }
    const name = gateField.key.slice(PARAMETER_PREFIX.length);
    delete parameters[name];
    if (!shownKeys.has(gateField.key)) {
      continue;
    }
    const raw = values[gateField.key];
    if (gateField.kind === "boolean") {
      if ((raw === true) !== (gateField.default === true)) {
        parameters[name] = raw === true;
      }
    } else if (String(raw ?? "").trim()) {
      parameters[name] = String(raw).trim();
    }
  }
  kept.parameters =
    Object.keys(parameters).length > 0 ? JSON.stringify(parameters) : "";
  return gateFromFormValues(schemaItem, kept, options.existingIds || []);
}

/** An id typed from the label of a new gate: "End to end tests" gives end-to-end-tests */
export function gateIdFromLabel(label) {
  return String(label || "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
}

/**
 * The fields of the gate editor once the test tools the project declares are known: the provider
 * choice only offers them, plus the tool of the gate being edited, marked as not declared. With
 * none to offer, the field becomes a note pointing to the declaration (`noProviderDeclared`).
 * `declaredKeys` null means sfdx-hardis did not say (a version before externalTestProviders): every
 * tool stays offered.
 */
export function withDeclaredExternalTestProviders(
  fields,
  declaredKeys,
  translate,
) {
  if (!Array.isArray(declaredKeys)) {
    return fields;
  }
  return fields.map((field) => {
    if (field.key !== "provider") {
      return field;
    }
    // The provider of an external test is the id of a declared tool (testzeus, aer): the choices
    // are the declared ids, named as the schema names their kind when it lists them
    const current = String(field.value || "");
    const schemaOptions = Array.isArray(field.options) ? field.options : [];
    const optionOf = (key) =>
      schemaOptions.find((option) => option.value === key) || {
        label: key,
        value: key,
      };
    const options = declaredKeys.map((key) => optionOf(key));
    if (current && !declaredKeys.includes(current)) {
      const option = optionOf(current);
      options.push({
        ...option,
        label: translate("externalTestProviderNotDeclaredOption", {
          label: option.label,
        }),
      });
    }
    if (options.length === 0) {
      return { ...field, options, isEnum: false, noProviderDeclared: true };
    }
    return {
      ...field,
      kind: "enum",
      options,
      isEnum: true,
      isText: false,
      noProviderDeclared: false,
    };
  });
}

/**
 * The id of a test tool, what the provider of an external test names: the id of its
 * externalTestProviders entry, else its provider, in lower case. Also reads the tools sfdx-hardis
 * describes (their provider is already the id).
 */
export function externalTestToolId(entry) {
  return String(entry?.id || entry?.provider || "")
    .trim()
    .toLowerCase();
}

/**
 * The kind of a test tool (testzeus, generic...), which gives its logo and its settings: the
 * provider of an externalTestProviders entry, the providerType sfdx-hardis gives with a connection.
 */
export function externalTestToolKind(entry) {
  return String(entry?.providerType || entry?.provider || "")
    .trim()
    .toLowerCase();
}

/**
 * The ids of the test tools of an externalTestProviders list, the way sfdx-hardis reads them: an entry
 * without provider is left out, the id is in lower case (declaredExternalTestProvidersOf of
 * src/utils/pipeline/externalTestUtils.ts does the same, keep in sync).
 */
export function declaredExternalTestProviderKeys(declared) {
  if (!Array.isArray(declared)) {
    return [];
  }
  const keys = declared
    .filter(
      (entry) =>
        entry &&
        typeof entry === "object" &&
        String(entry.provider || "").trim() !== "",
    )
    .map((entry) => externalTestToolId(entry));
  return [...new Set(keys)];
}

/**
 * The name of a test tool in a table: the name of its kind (`kindNames`: enumNames of the schema, by
 * key), then the label its declaration gives when it has one (a generic command names the tool it
 * runs: "Generic command (aer)"). `id` is what the provider of an external test names, `declared`
 * the externalTestProviders list.
 */
export function externalTestProviderDisplayName(id, kindNames, declared) {
  const key = String(id || "")
    .trim()
    .toLowerCase();
  const entry = (Array.isArray(declared) ? declared : []).find(
    (candidate) => externalTestToolId(candidate) === key,
  );
  const kind = entry ? externalTestToolKind(entry) : key;
  const toolName = (kindNames || {})[kind] || entry?.provider || id || "";
  const label = String(entry?.label || "").trim();
  return label && label !== toolName ? `${toolName} (${label})` : toolName;
}

/** Whether a setting of an externalTestProviders entry is read by its tool: the others are hidden */
export function externalTestProviderSettingApplies(provider, settingKey) {
  const tools = EXTERNAL_TEST_PROVIDER_SETTINGS[settingKey];
  return (
    !tools ||
    tools.includes(
      String(provider || "")
        .trim()
        .toLowerCase(),
    )
  );
}

/**
 * An externalTestProviders entry as it is written in the config: empty settings, and the settings
 * another tool reads (left from a previous choice of tool), are left out.
 */
export function cleanExternalTestProviderEntry(entry) {
  const provider = String(entry?.provider || "").trim();
  const cleaned = { provider };
  for (const [key, value] of Object.entries(entry || {})) {
    const kept = typeof value === "string" ? value.trim() : value;
    if (
      key === "provider" ||
      kept === "" ||
      kept === undefined ||
      kept === null ||
      !externalTestProviderSettingApplies(provider, key)
    ) {
      continue;
    }
    cleaned[key] = kept;
  }
  return cleaned;
}

/**
 * One row per entry of externalTestProviders, in the same order, with its connection read in the
 * answer of sf hardis:project:connection:check --type external-tests (`statuses`, its providers list,
 * null while it is not there). `options.labels` names each key (enumNames of the schema),
 * `options.settingTitles` each setting, `options.checking` says the check runs.
 */
export function buildExternalTestProviderRows(
  declared,
  statuses,
  translate,
  options = {},
) {
  const labels = options.labels || {};
  const settingTitles = options.settingTitles || {};
  return (Array.isArray(declared) ? declared : []).map((entry, index) => {
    // Its id (aer for a generic command named aer), and its kind, which gives its logo
    const provider = externalTestToolId(entry);
    const providerType = externalTestToolKind(entry);
    const status = Array.isArray(statuses)
      ? statuses.find((candidate) => externalTestToolId(candidate) === provider)
      : null;
    let state = "notChecked";
    if (status) {
      state = status.connected === true ? "connected" : "notConnected";
    } else if (!Array.isArray(statuses) && options.checking) {
      state = "checking";
    }
    // The name the declaration gives (a generic command names the tool it runs) comes first
    const label =
      String(entry?.label || "").trim() ||
      status?.label ||
      labels[providerType] ||
      provider ||
      "";
    const detail = state === "notConnected" ? String(status.detail || "") : "";
    // A command can be long: the start of it says which one
    const settings = Object.keys(entry || {})
      .filter(
        (key) =>
          key !== "provider" &&
          key !== "label" &&
          entry[key] !== "" &&
          entry[key] !== undefined &&
          entry[key] !== null,
      )
      .map((key) => {
        const value = String(entry[key]);
        const shown = value.length > 60 ? `${value.slice(0, 59)}…` : value;
        return `${settingTitles[key] || key}: ${shown}`;
      })
      .join(", ");
    let tooltip = translate("externalTestProviderTooltipNotChecked", { label });
    if (state === "connected") {
      tooltip = translate("externalTestProviderTooltipConnected", { label });
    } else if (state === "notConnected") {
      tooltip = translate("externalTestProviderTooltipNotConnected", {
        label,
        detail,
      });
    }
    return {
      key: `${provider}:${index}`,
      provider,
      providerType,
      label,
      tableLabel: externalTestProviderDisplayName(provider, labels, [entry]),
      settings,
      state,
      connected: state === "connected",
      statusLabel: translate(PROVIDER_STATES[state].labelKey),
      statusPillClass: `hardis-pill hardis-status-${PROVIDER_STATES[state].hue}`,
      detail,
      tooltip,
    };
  });
}

/**
 * The notes of the External tests tab about the test tools, once per tool: its gates came back in error
 * because it is not connected (the message of sfdx-hardis says what to set), or because it is not
 * declared in externalTestProviders (`notDeclared`: the declaration is in the Pipeline Settings).
 */
export function externalTestProviderNotes(check, translate) {
  const results = [
    ...(Array.isArray(check?.preDeploy) ? check.preDeploy : []),
    ...(Array.isArray(check?.postDeploy) ? check.postDeploy : []),
  ];
  const notes = [];
  for (const result of results) {
    const code = result?.errorCode;
    if (!PROVIDER_ERROR_CODES.includes(code)) {
      continue;
    }
    const key = `${code}:${String(result.provider || "").toLowerCase()}`;
    if (notes.some((note) => note.key === key)) {
      continue;
    }
    const label = result.providerLabel || result.provider || "";
    const notDeclared = code === "provider-not-declared";
    notes.push({
      key,
      notDeclared,
      text: notDeclared
        ? translate("externalTestProviderNotDeclaredNote", { label })
        : result.message ||
          translate("externalTestProviderTooltipNotConnected", {
            label,
            detail: "",
          }),
    });
  }
  return notes;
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
  } else if (statuses.includes("unknown")) {
    // A test tool not connected here: the tests that passed say nothing of the others
    code = "unknown";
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

// The field of a setting of the tool, described by sfdx-hardis instead of the schema
function parameterFormField(gateField, values) {
  const kind = gateField.kind === "boolean" ? "boolean" : "text";
  const value = values ? values[gateField.key] : undefined;
  return {
    key: gateField.key,
    kind,
    label: gateField.label || gateField.key.slice(PARAMETER_PREFIX.length),
    description: gateField.description || "",
    required: false,
    value: kind === "boolean" ? value === true : (value ?? ""),
    options: [],
    isText: kind === "text" && gateField.kind !== "command",
    isCommand: gateField.kind === "command",
    isEnum: false,
    isBoolean: kind === "boolean",
    isInteger: false,
    isLines: false,
    isJson: false,
    minimum: null,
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

// The tests of a list of results, a suite replaced by the tests it ran when the tool listed them
function flattenExternalTestResults(tests) {
  return (Array.isArray(tests) ? tests : []).flatMap((test) =>
    Array.isArray(test?.children) && test.children.length > 0
      ? test.children.map((child) => ({
          ...child,
          suite: child.suite || test.suite || test.name,
        }))
      : [test],
  );
}

function describeRecordedCounts(entry, translate) {
  if (entry.status === "error") {
    return entry.message || "";
  }
  const total =
    (entry.passed || 0) +
    (entry.failed || 0) +
    (entry.missing || 0) +
    (entry.running || 0);
  if (total === 0) {
    return entry.message || "";
  }
  return translate("externalTestTestsPassedCount", {
    passed: entry.passed || 0,
    total,
  });
}

function formatRecordedDate(date, withTime = false) {
  const time = Date.parse(date || "");
  if (Number.isNaN(time)) {
    return "";
  }
  const iso = new Date(time).toISOString();
  return withTime
    ? `${iso.slice(0, 10)} ${iso.slice(11, 16)}`
    : iso.slice(0, 10);
}
