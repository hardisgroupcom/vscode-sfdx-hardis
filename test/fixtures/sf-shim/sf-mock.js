#!/usr/bin/env node
/* eslint-disable */
/**
 * Mock of the Salesforce CLI (`sf`) used by the UI integration tests.
 *
 * Goals:
 *  - Answer instantly to the CLI probes issued by the extension at startup
 *    (`sf --version`, `sf plugins`, `sf org display --json`, ...)
 *  - For `sf hardis:*` commands, behave like the real sfdx-hardis plugin from
 *    the extension's point of view: print "WS Client started", connect to the
 *    extension's WebSocket server (--websocket host:port), send initClient
 *    (reusing SFDX_HARDIS_COMMAND_CONTEXT_ID when provided, like recent
 *    sfdx-hardis versions), stream a few log lines, then close.
 *  - Log every invocation as a JSON line into $SF_MOCK_LOG so tests can assert
 *    that (and when) commands were really executed.
 *
 * Environment variables:
 *  - SF_MOCK_LOG: path of the invocation log file (one JSON object per line)
 *  - SF_MOCK_NODE_MODULES: node_modules folder providing the `ws` package
 *  - SF_MOCK_BOOT_DELAY_MS: optional artificial CLI boot delay
 *  - SFDX_HARDIS_COMMAND_CONTEXT_ID: provisional context id set by the extension
 */
"use strict";

const fs = require("fs");
const path = require("path");

const args = process.argv.slice(2);

// ---------------------------------------------------------------------------
// "docs" profile: realistic data used by the documentation screenshot harness
// (SFDX_HARDIS_DOC_SCREENSHOTS / src/test/ui/docScreenshots.test.ts), so every
// panel shows plausible content instead of an empty state.
// ---------------------------------------------------------------------------
const DOCS_PROFILE = process.env.SF_MOCK_PROFILE === "docs";
// "ok" (everything installed and up to date) or "missing" (a plugin is absent
// and another one is outdated), to screenshot both states of the Setup panel
const DEPS_STATE = process.env.SF_MOCK_DEPS_STATE || "ok";

// Versions reported by the mock. The screenshot driver
// (scripts/take-doc-screenshots.js) overwrites them with the real npm "latest"
// versions through SF_MOCK_VERSIONS_FILE, so the Setup panel shows every
// dependency as up to date instead of "upgrade available".
const DOCS_VERSIONS = {
  "@salesforce/cli": "2.134.6",
  "sfdx-hardis": "8.1.0",
  "@salesforce/plugin-packaging": "2.27.17",
  sfdmu: "5.6.4",
  "sfdx-git-delta": "6.31.0",
  "sf-git-merge-driver": "1.9.0",
  "sfdx-browserforce-plugin": "7.0.0",
  node: "24.11.1",
};
if (process.env.SF_MOCK_VERSIONS_FILE) {
  try {
    Object.assign(
      DOCS_VERSIONS,
      JSON.parse(fs.readFileSync(process.env.SF_MOCK_VERSIONS_FILE, "utf8")),
    );
  } catch {
    // Keep the defaults when the file is missing or unreadable
  }
}

const DOCS_PLUGINS = [
  "sfdx-hardis",
  "@salesforce/plugin-packaging",
  "sfdmu",
  "sfdx-git-delta",
  "sf-git-merge-driver",
  "sfdx-browserforce-plugin",
].map((name) => ({ name, version: DOCS_VERSIONS[name] }));

function docsPlugins() {
  if (DEPS_STATE === "missing") {
    return DOCS_PLUGINS.filter((p) => p.name !== "sfdx-git-delta").map((p) =>
      p.name === "sfdmu" ? { name: "sfdmu", version: "5.4.1" } : p,
    );
  }
  return DOCS_PLUGINS;
}

// ---------------------------------------------------------------------------
// Alternate fixture universe (SF_MOCK_UNIVERSE).
//
// Unset means everything above, byte for byte: no existing command, script or
// CI job changes meaning. Set to a universe name, the mock reads
//   test/fixtures/screenshot/<name>/sf-mock-overlay.json
// and uses only the keys that file declares, falling back to the values above
// for everything else.
//
// It is how the sfdx-hardis training gets screenshots showing Helios Energy
// instead of MyCompany-CRM without editing a single existing fixture value.
// ---------------------------------------------------------------------------
const MOCK_UNIVERSE = process.env.SF_MOCK_UNIVERSE || "";
// Help text of the two risky answers of the promotion conflict question, as
// sfdx-hardis words it (promotionCreateConflictTakeSourceHelp)
const TAKE_SOURCE_HELP =
  "Risky: nobody reviews what this answer decides. A change made in the target branch on the same lines (a hotfix, a retrofit) can be lost, and lines of User Stories that are not part of this promotion can come along. No validation job notices: the files are listed under a warning in the Pull Request description, check them before merging.";
const UNIVERSE_OVERLAY = (() => {
  if (!MOCK_UNIVERSE) {
    return {};
  }
  // The shim is copied to a temporary folder for the documentation run, so the
  // folder is passed explicitly. The relative path is the fallback for a shim
  // still sitting in the repository.
  const file = process.env.SF_MOCK_UNIVERSE_DIR
    ? path.join(process.env.SF_MOCK_UNIVERSE_DIR, "sf-mock-overlay.json")
    : path.join(
        __dirname,
        "..",
        "screenshot",
        MOCK_UNIVERSE,
        "sf-mock-overlay.json",
      );
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    // An unreadable overlay must never silently change the base universe
    return {};
  }
})();

/** The overlay value for a key, or the base fixture when the overlay is silent. */
function universeValue(key, fallback) {
  return Object.prototype.hasOwnProperty.call(UNIVERSE_OVERLAY, key)
    ? UNIVERSE_OVERLAY[key]
    : fallback;
}

const DOCS_ORGS = {
  nonScratchOrgs: [
    {
      username: "deploy.user@mycompany.com",
      alias: "PRODUCTION",
      orgId: "00D3X0000008aBcUAI",
      instanceUrl: "https://mycompany.my.salesforce.com",
      instanceApiVersion: "67.0",
      loginUrl: "https://login.salesforce.com",
      connectedStatus: "Connected",
      isDefaultUsername: false,
      isSandbox: false,
      isScratch: false,
      isDevHub: true,
      isDefaultDevHubUsername: true,
    },
    {
      username: "deploy.user@mycompany.com.preprod",
      alias: "PREPROD",
      orgId: "00D5f0000012XyZEAU",
      instanceUrl: "https://mycompany--preprod.sandbox.my.salesforce.com",
      instanceApiVersion: "67.0",
      loginUrl: "https://test.salesforce.com",
      connectedStatus: "Connected",
      isDefaultUsername: false,
      isSandbox: true,
      isScratch: false,
    },
    {
      username: "deploy.user@mycompany.com.uat",
      alias: "UAT",
      orgId: "00D5f0000012XyaEAE",
      instanceUrl: "https://mycompany--uat.sandbox.my.salesforce.com",
      instanceApiVersion: "67.0",
      loginUrl: "https://test.salesforce.com",
      connectedStatus: "Connected",
      isDefaultUsername: false,
      isSandbox: true,
      isScratch: false,
    },
    {
      username: "deploy.user@mycompany.com.integ",
      alias: "INTEGRATION",
      orgId: "00D5f0000012XybEAE",
      instanceUrl: "https://mycompany--integ.sandbox.my.salesforce.com",
      instanceApiVersion: "67.0",
      loginUrl: "https://test.salesforce.com",
      connectedStatus: "Connected",
      isDefaultUsername: true,
      isSandbox: true,
      isScratch: false,
    },
    {
      username: "alex.martin@mycompany.com.dev",
      alias: "DEV-Alex",
      orgId: "00D5f0000012XycEAE",
      instanceUrl: "https://mycompany--dev.sandbox.my.salesforce.com",
      instanceApiVersion: "67.0",
      loginUrl: "https://test.salesforce.com",
      connectedStatus: "Connected",
      isDefaultUsername: false,
      isSandbox: true,
      isScratch: false,
    },
    {
      username: "sam.dubois@mycompany.com.dev2",
      alias: "DEV-Sam",
      orgId: "00D5f0000012XydEAE",
      instanceUrl: "https://mycompany--dev2.sandbox.my.salesforce.com",
      instanceApiVersion: "67.0",
      loginUrl: "https://test.salesforce.com",
      connectedStatus:
        "Unable to refresh session due to: expired access/refresh token",
      isDefaultUsername: false,
      isSandbox: true,
      isScratch: false,
    },
    {
      username: "deploy.user@mycompany.com.qa",
      orgId: "00D5f0000012XyfEAE",
      instanceUrl: "https://mycompany--qa.sandbox.my.salesforce.com",
      instanceApiVersion: "67.0",
      loginUrl: "https://test.salesforce.com",
      connectedStatus: "Connected",
      isDefaultUsername: false,
      isSandbox: true,
      isScratch: false,
    },
    {
      username: "integration.bot@mycompany.com",
      alias: "TECHNICAL_ORG",
      orgId: "00D5f0000012XygEAE",
      instanceUrl: "https://mycompany-tech.develop.my.salesforce.com",
      instanceApiVersion: "67.0",
      loginUrl: "https://login.salesforce.com",
      connectedStatus: "Connected",
      isDefaultUsername: false,
      isSandbox: false,
      isScratch: false,
    },
  ],
  scratchOrgs: [
    {
      username: "test-9k2mfhqz1x8s@example.com",
      alias: "scratch-CRM-1042",
      orgId: "00D5f0000012XyeEAE",
      instanceUrl: "https://flow-power-3821-dev-ed.scratch.my.salesforce.com",
      instanceApiVersion: "67.0",
      connectedStatus: "Connected",
      isScratch: true,
      isSandbox: false,
      status: "Active",
      createdDate: "2026-08-04T09:12:00.000Z",
      expirationDate: "2026-08-25",
      devHubUsername: "deploy.user@mycompany.com",
    },
  ],
};

// A second customer next to MyCompany, for the Orgs Manager captures that show
// the difference between the opened project and the others
// (SF_MOCK_EXTRA_PROJECT=acme): its own group, a red production and grey
// sandboxes, since the opened project does not know them.
function acmeOrgs() {
  const org = (username, alias, instanceUrl, isSandbox, orgId) => ({
    username: username,
    alias: alias,
    orgId: orgId,
    instanceUrl: instanceUrl,
    instanceApiVersion: "67.0",
    loginUrl: isSandbox
      ? "https://test.salesforce.com"
      : "https://login.salesforce.com",
    connectedStatus: "Connected",
    isDefaultUsername: false,
    isSandbox: isSandbox,
    isScratch: false,
  });
  return [
    org(
      "admin@acme-corp.com",
      "ACME_PROD",
      "https://acme.my.salesforce.com",
      false,
      "00D8d000004AcMeEAK",
    ),
    org(
      "admin@acme-corp.com.uat",
      "ACME_UAT",
      "https://acme--uat.sandbox.my.salesforce.com",
      true,
      "00D8d000004AcUaEAK",
    ),
    org(
      "admin@acme-corp.com.dev",
      "ACME_DEV",
      "https://acme--dev.sandbox.my.salesforce.com",
      true,
      "00D8d000004AcDvEAK",
    ),
  ];
}

function docsOrgList() {
  const orgs = universeValue("orgs", DOCS_ORGS);
  // The product documentation only: a training universe keeps its own orgs
  if (process.env.SF_MOCK_EXTRA_PROJECT !== "acme" || MOCK_UNIVERSE) {
    return orgs;
  }
  return {
    ...orgs,
    nonScratchOrgs: [...(orgs.nonScratchOrgs || []), ...acmeOrgs()],
  };
}

const TEST_ORGS = {
  nonScratchOrgs: [
    {
      username: "sam.dubois@mycompany.com.dev1",
      alias: "dev1",
      orgId: "00D5g000004ABCDEAA",
      instanceUrl: "https://mycompany--dev1.sandbox.my.salesforce.com",
      instanceApiVersion: "67.0",
      loginUrl: "https://test.salesforce.com",
      connectedStatus: "Connected",
      isDefaultUsername: true,
      isSandbox: true,
      isScratch: false,
    },
  ],
};

// A few metadata items per type, for the Metadata Retriever panel
const DOCS_METADATA = {
  ApexClass: [
    "AccountTriggerHandler",
    "AccountTriggerHandlerTest",
    "OpportunityService",
    "OpportunityServiceTest",
    "QuoteApprovalController",
    "InvoiceBatchScheduler",
    "CaseAssignmentSelector",
    "InvoiceService",
    "InvoiceServiceTest",
    "TimesheetReminderBatch",
    "CustomerPortalController",
  ],
  Flow: [
    "Account_Hierarchy_Sync",
    "Opportunity_Stage_Notification",
    "Quote_Approval_Process",
    "Case_Auto_Escalation",
    "Lead_Conversion_Assistant",
  ],
  CustomObject: [
    "Project__c",
    "Milestone__c",
    "Invoice__c",
    "Account",
    "Opportunity",
    "Contact",
  ],
  PermissionSet: [
    "CRM_Manager",
    "CRM_Sales_User",
    "Billing_Administrator",
    "Service_Agent",
  ],
  Profile: ["System Administrator", "Sales User", "Service User"],
  LightningComponentBundle: [
    "accountHierarchyTree",
    "quoteApprovalCard",
    "invoiceSummary",
  ],
  CustomLabel: ["Quote_Approval_Required", "Invoice_Sent_Message"],
  Layout: ["Account-Account Layout", "Opportunity-Sales Layout"],
};

// Recent changes of the org, as returned by the SourceMember tooling query
// used by the "Recent Changes" mode of the Metadata Retriever
const DOCS_SOURCE_MEMBERS = [
  [
    "ActionableListDefinition",
    "General_Contact_List",
    "Automated Process",
    "modified",
  ],
  [
    "ActionableListDefinition",
    "General_Lead_List",
    "Automated Process",
    "modified",
  ],
  ["Bot", "Customer_Support_Agent", "Alex Martin", "modified"],
  ["BotVersion", "Customer_Support_Agent.v3", "Alex Martin", "modified"],
  [
    "GenAiPlannerBundle",
    "Customer_Support_Agent_v3",
    "Alex Martin",
    "modified",
  ],
  ["Profile", "Admin", "Nicolas Vuillamy", "modified"],
  ["ApexClass", "OpportunityService", "Alex Martin", "modified"],
  ["ApexClass", "QuoteApprovalController", "Alex Martin", "created"],
  ["ApexClass", "InvoiceBatchScheduler", "Sam Dubois", "modified"],
  ["Flow", "Quote_Approval_Process", "Sam Dubois", "created"],
  ["Flow", "Account_Hierarchy_Sync", "Alex Martin", "modified"],
  ["CustomField", "Opportunity.Approval_Status__c", "Sam Dubois", "created"],
  ["CustomField", "Account.Segment__c", "Nicolas Vuillamy", "modified"],
  ["PermissionSet", "CRM_Manager", "Nicolas Vuillamy", "modified"],
  ["Layout", "Opportunity-Sales Layout", "Alex Martin", "modified"],
  ["LightningComponentBundle", "quoteApprovalCard", "Sam Dubois", "created"],
  ["CustomLabel", "Quote_Approval_Required", "Alex Martin", "created"],
  ["ValidationRule", "Opportunity.Amount_Required", "Sam Dubois", "modified"],
];

function docsSourceMemberRecords() {
  // The extension queries "... ORDER BY MemberType, MemberName": honor it so
  // the Metadata Retriever results are ordered by type like with a real org
  const source = universeValue("sourceMembers", DOCS_SOURCE_MEMBERS);
  const sorted = [...source].sort((a, b) =>
    a[0] === b[0] ? a[1].localeCompare(b[1]) : a[0].localeCompare(b[0]),
  );
  // A row may carry its own date, for a universe where when a change happened
  // is what tells the reader which rows are theirs
  return sorted.map(([type, name, author, operation, date], index) => ({
    attributes: { type: "SourceMember" },
    MemberType: type,
    MemberName: name,
    LastModifiedDate:
      date ||
      `2026-08-1${(index % 8) + 1}T0${(index % 9) + 1}:2${index % 9}:00.000+0000`,
    LastModifiedBy: { Name: author },
    IsNewMember: operation === "created",
    IsDeleted: false,
    IsNameObsolete: false,
  }));
}

function docsMetadataFor(type) {
  const names = DOCS_METADATA[type];
  if (!names) {
    return [];
  }
  return names.map((fullName, index) => ({
    createdByName: index % 2 === 0 ? "Alex Martin" : "Sam Dubois",
    createdDate: "2026-05-1" + (index % 9) + "T10:2" + (index % 9) + ":00.000Z",
    fileName: type + "s/" + fullName,
    fullName: fullName,
    id: "0Ab5f00000" + String(index).padStart(6, "0"),
    lastModifiedByName: index % 3 === 0 ? "Nicolas Vuillamy" : "Alex Martin",
    lastModifiedDate:
      "2026-08-0" + (index % 9) + "T14:1" + (index % 9) + ":00.000Z",
    manageableState: "unmanaged",
    type: type,
  }));
}

function logInvocation(extra) {
  const logFile = process.env.SF_MOCK_LOG;
  if (!logFile) {
    return;
  }
  try {
    fs.mkdirSync(path.dirname(logFile), { recursive: true });
    fs.appendFileSync(
      logFile,
      JSON.stringify({
        time: Date.now(),
        args,
        contextId: process.env.SFDX_HARDIS_COMMAND_CONTEXT_ID || null,
        ...extra,
      }) + "\n",
    );
  } catch {
    // Logging must never break the mock
  }
}

// What `hardis:project:action:list --with-workflows` returns for one Pull Request: the runs read
// from its sfdx-hardis comments and from the MegaLinter one
function mockWorkflowRuns(prId) {
  const pullRequestUrl = `https://github.com/mycompany/salesforce-crm/pull/${prId}`;
  const base = {
    quickDeploy: false,
    testLevel: "",
    errorCount: null,
    failedTestsCount: null,
    coverageText: "",
    legacy: false,
  };
  return [
    {
      ...base,
      kind: "validation",
      status: "valid",
      targetBranch: "integration",
      jobUrl: "https://github.com/mycompany/salesforce-crm/actions/runs/1128",
      commentUrl: `${pullRequestUrl}#comment-1`,
      date: "2026-08-20T08:41:00.000Z",
      testLevel: "RunSpecifiedTests",
      errorCount: 0,
      failedTestsCount: 0,
      body: [
        "## 🔍 Validation Results (deployment simulation)",
        "",
        "✅ Deployment check success",
        "",
        "No error has been found during the deployment",
        "",
        "✅ Your code coverage is ok 😊 **91%**, while target is **75%**",
        "",
        "<details><summary>🧪 Apex test classes</summary>",
        "",
        "  - AccountHierarchyServiceTest",
        "  - AccountSegmentBatchTest",
        "",
        "</details>",
        "",
        "| Component | Type | Change |",
        "| --- | --- | --- |",
        "| Account_Hierarchy_Sync | Flow | Created |",
        "| AccountHierarchyService | ApexClass | Updated |",
      ].join("\n"),
    },
    {
      ...base,
      kind: "megalinter",
      status: "valid",
      commentUrl: `${pullRequestUrl}#comment-2`,
      date: "2026-08-20T08:39:00.000Z",
      body: [
        "## ⚠️ [MegaLinter](https://megalinter.io/9.0.1) analysis: Success with warnings",
        "",
        "| Descriptor | Linter | Files | Fixed | Errors | Warnings | Elapsed time |",
        "| --- | --- | --- | --- | --- | --- | --- |",
        "| ⚠️ COPYPASTE | [jscpd](https://megalinter.io/9.0.1/descriptors/copypaste_jscpd) | yes | | 3 | no | 1.93s |",
        "| ✅ REPOSITORY | [gitleaks](https://megalinter.io/9.0.1/descriptors/repository_gitleaks) | yes | | no | no | 1.19s |",
        "| ✅ SALESFORCE | [sfdx-scanner-apex](https://megalinter.io/9.0.1/descriptors/salesforce_sfdx_scanner_apex) | 12 | | 0 | 2 | 41.2s |",
        "",
        // The banner MegaLinter ends its comments with, then an image of anybody else: the panel
        // only loads the first one
        "[![MegaLinter is graciously provided by OX Security](https://raw.githubusercontent.com/oxsecurity/megalinter/main/docs/assets/images/ox-banner.png)](https://www.ox.security/?ref=megalinter)",
        "",
        "![An image from somewhere else](https://example.com/tracker.png)",
      ].join("\n"),
    },
  ];
}

function outputJsonIfRequested(jsonValue, plainText) {
  if (args.includes("--json")) {
    console.log(JSON.stringify(jsonValue));
  } else {
    console.log(plainText);
  }
}

// ---------------------------------------------------------------------------
// Command shots (scripts/command-screenshots of sfdx-hardis, src/test/ui/commandShots.test.ts):
// the REAL Salesforce CLI answers every call, through this shim, so that a command the local
// machine can not run (no ServiceNow, no Confluence, a CI-only context...) can still be replayed
// from a transcript, and so that a real run can be recorded into one.
//
//  - SF_MOCK_PASSTHROUGH: path of the bin/run.js of the real @salesforce/cli. Set, every call
//    goes to the real CLI, with the same arguments, environment and standard streams
//  - SF_MOCK_TRANSCRIPTS: folder of <command id>.json transcripts. A sf hardis:* call whose
//    command has one is replayed from it instead of running
//  - SF_MOCK_RECORD_DIR: folder where a real sf hardis:* run writes its transcript: the shim
//    stands between the CLI and the extension on the WebSocket, and writes what the CLI sent
// ---------------------------------------------------------------------------
const PASSTHROUGH = process.env.SF_MOCK_PASSTHROUGH || "";

function transcriptFileOf(commandId) {
  const dir = process.env.SF_MOCK_TRANSCRIPTS;
  if (!dir || !commandId.startsWith("hardis:")) {
    return null;
  }
  const file = path.join(dir, `${commandId.replace(/:/g, "_")}.json`);
  return fs.existsSync(file) ? file : null;
}

function loadWs() {
  return require(path.join(process.env.SF_MOCK_NODE_MODULES || "", "ws"));
}

// Runs the real CLI and returns its exit code
function passThrough(cliArgs) {
  const { spawn } = require("child_process");
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [PASSTHROUGH, ...cliArgs], {
      stdio: "inherit",
      env: process.env,
    });
    child.on("exit", (code) => resolve(code ?? 1));
    child.on("error", (err) => {
      console.error("sf-mock: unable to start the real sf: " + err.message);
      resolve(1);
    });
  });
}

/**
 * Runs the real CLI with the WebSocket address of a relay of its own: everything the CLI sends
 * goes on to the extension and is written to <record dir>/<command>.json with the delay since
 * the message before, and everything the extension answers goes back to the CLI.
 */
async function recordThrough(commandId) {
  const websocketArgIndex = args.indexOf("--websocket");
  const extensionHostPort = args[websocketArgIndex + 1];
  const WebSocket = loadWs();
  const server = new WebSocket.Server({ host: "127.0.0.1", port: 0 });
  await new Promise((resolve) => server.on("listening", resolve));
  const relayArgs = [...args];
  relayArgs[websocketArgIndex + 1] = `127.0.0.1:${server.address().port}`;
  const events = [];
  let last = Date.now();
  server.on("connection", (cli) => {
    const extension = new WebSocket(`ws://${extensionHostPort}`);
    const pending = [];
    extension.on("open", () => {
      while (pending.length > 0) {
        extension.send(pending.shift());
      }
    });
    cli.on("message", (raw) => {
      const text = raw.toString();
      try {
        const message = JSON.parse(text);
        delete message.context;
        const now = Date.now();
        events.push({ delay: now - last, message });
        last = now;
      } catch {
        // Not JSON: forwarded, not recorded
      }
      if (extension.readyState === WebSocket.OPEN) {
        extension.send(text);
      } else {
        pending.push(text);
      }
    });
    extension.on("message", (raw) => {
      if (cli.readyState === WebSocket.OPEN) {
        cli.send(raw.toString());
      }
    });
    cli.on("close", () => extension.close());
    extension.on("close", () => cli.close());
    extension.on("error", () => cli.close());
  });
  const code = await passThrough(relayArgs);
  server.close();
  const dir = process.env.SF_MOCK_RECORD_DIR;
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, `${commandId.replace(/:/g, "_")}.json`),
    JSON.stringify({ command: commandId, exitCode: code, events }, null, 2),
  );
  return code;
}

/**
 * Plays a transcript to the extension: every message with its delay (capped, so a replay never
 * waits minutes), a "prompts" message waits for the answer of the extension, and the exit code
 * is the recorded one.
 */
async function replayTranscript(commandId, file) {
  const transcript = JSON.parse(fs.readFileSync(file, "utf8"));
  console.log("WS Client started");
  const websocketArgIndex = args.indexOf("--websocket");
  if (websocketArgIndex < 0) {
    console.log(`Replayed ${commandId} (no websocket)`);
    return transcript.exitCode ?? 0;
  }
  const WebSocket = loadWs();
  const contextId =
    process.env.SFDX_HARDIS_COMMAND_CONTEXT_ID || String(process.pid);
  const context = { command: commandId, id: contextId };
  const ws = new WebSocket(`ws://${args[websocketArgIndex + 1]}`);
  await new Promise((resolve, reject) => {
    ws.on("open", resolve);
    ws.on("error", reject);
  });
  const promptWaiters = [];
  ws.on("message", (raw) => {
    try {
      const data = JSON.parse(raw.toString());
      if (data.event === "cancelCommand") {
        process.exit(1);
      }
      if (data.event === "promptsResponse" && promptWaiters.length > 0) {
        promptWaiters.shift()(data.promptsResponse);
      }
    } catch {
      // Ignore unparseable messages
    }
  });
  const maxDelay = parseInt(
    process.env.SF_MOCK_REPLAY_MAX_DELAY_MS || "1500",
    10,
  );
  for (const entry of transcript.events || []) {
    await new Promise((resolve) =>
      setTimeout(resolve, Math.min(entry.delay || 0, maxDelay)),
    );
    const message = entry.message || {};
    if (message.event === "prompts") {
      const answered = new Promise((resolve) => promptWaiters.push(resolve));
      ws.send(JSON.stringify({ ...message, context }));
      await answered;
      continue;
    }
    ws.send(JSON.stringify({ ...message, context }));
  }
  await new Promise((resolve) => setTimeout(resolve, 300));
  ws.close();
  return transcript.exitCode ?? 0;
}

async function main() {
  logInvocation({});
  if (PASSTHROUGH) {
    const commandId = args[0] || "";
    const transcript = transcriptFileOf(commandId);
    if (transcript) {
      return await replayTranscript(commandId, transcript);
    }
    if (
      process.env.SF_MOCK_RECORD_DIR &&
      commandId.startsWith("hardis:") &&
      args.includes("--websocket")
    ) {
      return await recordThrough(commandId);
    }
    return await passThrough(args);
  }
  const bootDelay = parseInt(process.env.SF_MOCK_BOOT_DELAY_MS || "0", 10);
  if (bootDelay > 0) {
    await new Promise((resolve) => setTimeout(resolve, bootDelay));
  }

  const first = args[0] || "";

  if (first === "--version" || first === "version") {
    console.log(
      DOCS_PROFILE
        ? `@salesforce/cli/${DOCS_VERSIONS["@salesforce/cli"]} win32-x64 node-v${DOCS_VERSIONS.node}`
        : "@salesforce/cli/2.100.0 win32-x64 node-v20.0.0",
    );
    return 0;
  }

  if (first === "plugins") {
    if (DOCS_PROFILE) {
      const plugins = docsPlugins();
      outputJsonIfRequested(
        plugins.map((plugin) => ({ ...plugin, type: "user", tag: "latest" })),
        plugins.map((plugin) => `${plugin.name} ${plugin.version}`).join("\n"),
      );
      return 0;
    }
    outputJsonIfRequested(
      [{ name: "sfdx-hardis", version: "6.0.0", type: "user" }],
      "sfdx-hardis 6.0.0",
    );
    return 0;
  }

  if (first === "org" && args[1] === "list" && args[2] === "metadata") {
    const typeIndex = args.indexOf("--metadata-type");
    const type = typeIndex > -1 ? args[typeIndex + 1] : "";
    outputJsonIfRequested(
      {
        status: 0,
        result: DOCS_PROFILE
          ? (universeValue("metadata", null) || {})[type] ||
            docsMetadataFor(type)
          : [],
      },
      "",
    );
    return 0;
  }

  if (first === "org" && args[1] === "list") {
    // Outside the docs profile, one developer sandbox (the default org): the target of the
    // Backpromote panel tests, whose plan fixture names it
    outputJsonIfRequested(
      {
        status: 0,
        result: DOCS_PROFILE ? docsOrgList() : TEST_ORGS,
      },
      "",
    );
    return 0;
  }

  if (first === "org" && args[1] === "display") {
    outputJsonIfRequested(
      DOCS_PROFILE
        ? {
            status: 0,
            result: universeValue("orgDisplay", {
              id: "00D5f0000012XybEAE",
              username: "deploy.user@mycompany.com.integ",
              instanceUrl: "https://mycompany--integ.sandbox.my.salesforce.com",
              apiVersion: "67.0",
              connectedStatus: "Connected",
              alias: "INTEGRATION",
            }),
          }
        : {
            status: 0,
            result: {
              id: "00D000000000001EAA",
              username: "test-user@example.com",
              instanceUrl: "https://dummy-instance.my.salesforce.com",
              apiVersion: "62.0",
              connectedStatus: "Connected",
              alias: "dummy-org",
            },
          },
      DOCS_PROFILE
        ? `${universeValue("orgDisplay", { username: "deploy.user@mycompany.com.integ" }).username} (Connected)`
        : "test-user@example.com (Connected)",
    );
    return 0;
  }

  if (first === "data" && args[1] === "query") {
    const query = args[args.indexOf("--query") + 1] || "";
    let records = [];
    if (DOCS_PROFILE && query.includes("FROM SourceMember")) {
      records = docsSourceMemberRecords();
    } else if (DOCS_PROFILE && query.includes("FROM ApexClass")) {
      // Schedulable classes picker of the deployment action editor
      records = universeValue("apexClasses", [
        {
          Name: "AccountHierarchySyncBatch",
          Body: "global class AccountHierarchySyncBatch implements Database.Batchable<SObject>, Schedulable {",
        },
        {
          Name: "InvoiceBatchScheduler",
          Body: "global class InvoiceBatchScheduler implements Database.Batchable<SObject>, Schedulable {",
        },
        {
          Name: "TimesheetReminderBatch",
          Body: "global class TimesheetReminderBatch implements Schedulable {",
        },
        {
          Name: "OpportunityService",
          Body: "public with sharing class OpportunityService {",
        },
      ]);
    } else if (DOCS_PROFILE && query.includes("FROM Network")) {
      // Communities picker of the deployment action editor
      records = [{ Name: "Customer Portal" }, { Name: "Partner Community" }];
    }
    outputJsonIfRequested(
      {
        status: 0,
        result: { totalSize: records.length, done: true, records },
      },
      "",
    );
    return 0;
  }

  if (first === "package" && args[1] === "installed") {
    outputJsonIfRequested(
      {
        status: 0,
        result: DOCS_PROFILE
          ? [
              {
                Id: "0A35f000000TN2ACAW",
                SubscriberPackageName: "Conga Composer",
                SubscriberPackageNamespace: "APXTConga4",
                SubscriberPackageVersionNumber: "8.187.0.1",
                SubscriberPackageVersionName: "Conga Composer 8 Winter 26",
              },
              {
                Id: "0A35f000000TN2BCAW",
                SubscriberPackageName: "DocuSign eSignature",
                SubscriberPackageNamespace: "dsfs",
                SubscriberPackageVersionNumber: "7.6.0.1",
                SubscriberPackageVersionName: "DocuSign for Salesforce",
              },
              {
                Id: "0A35f000000TN2CCAW",
                SubscriberPackageName: "MyCompany Core",
                SubscriberPackageNamespace: "mcc",
                SubscriberPackageVersionNumber: "2.14.0.3",
                SubscriberPackageVersionName: "MyCompany Core 2.14",
              },
            ]
          : [],
      },
      "",
    );
    return 0;
  }

  if (first === "config" && args[1] === "get") {
    const configName = args[2] || "";
    outputJsonIfRequested(
      {
        status: 0,
        result: [
          {
            name: configName,
            value:
              DOCS_PROFILE && configName === "target-org"
                ? "deploy.user@mycompany.com.integ"
                : null,
          },
        ],
      },
      "",
    );
    return 0;
  }

  // Status of the deployment actions per org branch, for the Deployment Actions
  // tab: the action recovery variant serves its statuses, any other run answers
  // none, so the status column stays hidden and the base images do not move
  // Mark as done of the showcase recording: the status of the action is written in the state
  // file, and answered as sfdx-hardis answers it, with the statuses of the Pull Request
  if (
    first === "hardis:project:action:set-status" &&
    DOCS_PROFILE &&
    args.includes("--json") &&
    readShowcaseState()
  ) {
    const showcase = readShowcaseState();
    const prId = args[args.indexOf("--pr") + 1] || "";
    const actionId = (args[args.indexOf("--action-id") + 1] || "").replace(
      /"/g,
      "",
    );
    const orgBranch = args[args.indexOf("--org-branch") + 1] || "";
    for (const entry of (showcase.actionStatuses || {})[prId] || []) {
      if (entry.actionId === actionId && entry.orgBranch === orgBranch) {
        entry.status = "success";
        entry.note = showcase.markedDoneNote || "";
      }
    }
    fs.writeFileSync(
      process.env.SF_MOCK_SHOWCASE_FILE,
      JSON.stringify(showcase, null, 2),
    );
    // A real sfdx-hardis takes a few seconds: the button of the panel is seen spinning
    await new Promise((resolve) => setTimeout(resolve, 1200));
    outputJsonIfRequested(
      { status: 0, result: { statuses: showcase.actionStatuses } },
      "",
    );
    return 0;
  }

  // The files a job published as artifacts: a universe names the ones of its own jobs, by job
  // address. Nothing is written on disk, the panel only lists them
  if (first === "hardis:git:artifacts:download" && DOCS_PROFILE) {
    const jobUrl = (args[args.indexOf("--job-url") + 1] || "").replace(
      /"/g,
      "",
    );
    const files = universeValue("jobArtifacts", {})[jobUrl] || [
      { path: "apex-coverage-results.json", sizeBytes: 3270 },
      { path: "deploy-result-calculated-package-xml.json", sizeBytes: 28477 },
      { path: "deployment-components.csv", sizeBytes: 1786 },
      { path: "xls/deployment-components.xlsx", sizeBytes: 8730 },
    ];
    outputJsonIfRequested(
      {
        status: 0,
        result: {
          status: "success",
          jobUrl,
          folder: path.join(process.cwd(), "hardis-report", "job-artifacts"),
          artifacts: [],
          files,
          message: "",
        },
      },
      "",
    );
    return 0;
  }

  // The ENV variable names sfdx-hardis reads for a ${NAME} value of a browser action, per major
  // branch, as `sf hardis:project:action:types --type browser` describes them (CI/CD variables
  // provider: the branch suffix variants, then the bare name)
  if (first === "hardis:project:action:types" && DOCS_PROFILE) {
    const branchNames = (branch) => [
      `{NAME}_${branch}`,
      `{NAME}_${branch.toUpperCase()}`,
      "{NAME}",
    ];
    outputJsonIfRequested(
      {
        status: 0,
        result: {
          types: [
            {
              type: "browser",
              details: {
                secretsLookup: {
                  provider: "ci-variables",
                  label: "CI/CD variables",
                  branches: [
                    ...["integration", "uat", "main"].map((branch) => ({
                      branch,
                      names: branchNames(branch),
                    })),
                    { branch: "dev-sandboxes", names: ["{NAME}"] },
                  ],
                },
              },
            },
          ],
        },
      },
      "",
    );
    return 0;
  }

  // Check of a Browserforce setting value: accepted, after the few seconds the real plugin takes,
  // so the Check button is seen spinning
  if (
    first === "browserforce" &&
    args[1] === "plugins" &&
    args[2] === "validate" &&
    DOCS_PROFILE
  ) {
    await new Promise((resolve) => setTimeout(resolve, 6000));
    outputJsonIfRequested(
      {
        status: 0,
        result: { valid: true, errors: [], environmentVariables: [] },
      },
      "",
    );
    return 0;
  }

  if (
    first === "hardis:project:action:list" &&
    DOCS_PROFILE &&
    args.includes("--with-status")
  ) {
    const recovery = readActionRecoveryOverlay();
    const showcase = readShowcaseState();
    // --with-workflows: the validation, MegaLinter and deployment comments of each Pull Request
    // asked for, so the Pull Request view has its three tabs filled
    let workflows;
    if (args.includes("--with-workflows")) {
      workflows = {};
      // --workflow-pr-ids names the Pull Requests whose comments are read, --pr-ids otherwise
      const idsFlag = args.includes("--workflow-pr-ids")
        ? "--workflow-pr-ids"
        : "--pr-ids";
      const prIds = (args[args.indexOf(idsFlag) + 1] || "").split(",");
      for (const prId of prIds.filter((id) => /^\d+$/.test(id))) {
        workflows[prId] =
          (showcase && (showcase.workflows || {})[prId]) ||
          universeValue("workflows", {})[prId] ||
          mockWorkflowRuns(prId);
      }
    }
    outputJsonIfRequested(
      {
        status: 0,
        result: {
          statuses: showcase
            ? showcase.actionStatuses
            : recovery
              ? recovery.actionStatuses
              : null,
          // The files of the jobs can be downloaded: the runs get their Files button
          ...(workflows ? { workflows, artifactsSupported: true } : {}),
        },
      },
      "",
    );
    return 0;
  }

  // Monitoring catalog: answered from a snapshot of the real
  // `sf hardis:config:monitoring-defaults --json` payload, so the Org
  // Monitoring and Monitoring Configuration panels show their full catalog
  if (first === "hardis:config:monitoring-defaults" && DOCS_PROFILE) {
    const catalog = JSON.parse(
      fs.readFileSync(path.join(__dirname, "monitoring-defaults.json"), "utf8"),
    );
    outputJsonIfRequested({ status: 0, result: catalog }, "");
    return 0;
  }

  // Metadata Dependencies panel: the components of the fixture org that use Invoice__c,
  // with the fields the CLI adds for the panel (API name, Setup path, local file)
  if (
    first === "hardis:doc:metadata-deps" &&
    DOCS_PROFILE &&
    args.includes("--json")
  ) {
    // The uses direction answers its own fixture
    const fixture = args.includes("uses")
      ? "metadata-dependencies-uses.json"
      : "metadata-dependencies.json";
    const dependencies = JSON.parse(
      fs.readFileSync(path.join(__dirname, fixture), "utf8"),
    );
    outputJsonIfRequested({ status: 0, result: dependencies }, "");
    return 0;
  }

  // Name suggestions of the Metadata Dependencies panel: the listing of a type in the fixture org
  if (
    first === "hardis:org:list:metadata" &&
    DOCS_PROFILE &&
    args.includes("--json")
  ) {
    const type = args[args.indexOf("--type") + 1] || "";
    const names = {
      ApexClass: [
        "InvoiceBatchScheduler",
        "InvoiceService",
        "InvoiceServiceTest",
        "OpportunityService",
      ],
      CustomObject: ["Account", "Invoice__c", "Opportunity", "Timesheet__c"],
    };
    const items = (names[type] || []).map((fullName, index) => ({
      fullName,
      id: `000000000000${index}AAA`,
    }));
    outputJsonIfRequested(
      {
        status: 0,
        result: {
          type,
          folder: null,
          kind: "components",
          items,
          listable: true,
          fromCache: true,
        },
      },
      "",
    );
    return 0;
  }

  // Custom functions catalog, read by the Custom Functions tab of Pipeline Settings and by the
  // deployment action editor, which builds its form from the inputs a function declares. The
  // payload mirrors the customFunctions block of the fixture project .sfdx-hardis.yml, which is
  // what a real project holds and what the real command reads.
  if (first === "hardis:project:function:list" && DOCS_PROFILE) {
    const customFunctions = JSON.parse(
      fs.readFileSync(path.join(__dirname, "custom-functions.json"), "utf8"),
    );
    outputJsonIfRequested({ status: 0, result: customFunctions }, "");
    return 0;
  }

  // DORA metrics panel: four major branches over 13 weeks, with failures, items needing
  // attention and the values of the previous period. The report command itself (no
  // --data-only) runs like any other sfdx-hardis command, in the command runner.
  // SF_MOCK_DORA=old simulates an sfdx-hardis that does not know the flags of the panel,
  // =legacy one that answers the report read from an org, =error a failed reading.
  if (
    first === "hardis:doc:dora-report" &&
    args.includes("--data-only") &&
    args.includes("--json")
  ) {
    const variant = process.env.SF_MOCK_DORA || "";
    if (variant === "old") {
      console.log(
        JSON.stringify({
          code: "NonexistentFlagsError",
          name: "NonexistentFlagsError",
          message: "Nonexistent flag: --data-only\nSee more help with --help",
          status: 2,
          stack: "",
        }),
      );
      return 2;
    }
    if (variant === "error") {
      console.log(
        JSON.stringify({
          name: "SfError",
          message:
            "The token cannot read the CI jobs of https://github.com/mycompany/salesforce-crm (HTTP 403)",
          status: 1,
          stack: "",
        }),
      );
      return 1;
    }
    if (variant === "legacy") {
      outputJsonIfRequested(
        { status: 0, result: { outputString: "DORA report generated" } },
        "",
      );
      return 0;
    }
    // A fixture universe can serve its own report, so the panel shows its own repository,
    // branches and people. Without one, the base report is used, unchanged.
    const universeReport = process.env.SF_MOCK_UNIVERSE_DIR
      ? path.join(process.env.SF_MOCK_UNIVERSE_DIR, "dora-report.json")
      : "";
    const reportFile =
      universeReport && fs.existsSync(universeReport)
        ? universeReport
        : path.join(__dirname, "dora-report.json");
    const report = JSON.parse(fs.readFileSync(reportFile, "utf8"));
    // The fixture holds one period: only its length follows the flag
    const period = parseInt(args[args.indexOf("--period") + 1], 10);
    if (args.includes("--period") && Number.isInteger(period)) {
      report.period.days = period;
    }
    outputJsonIfRequested({ status: 0, result: report }, "");
    return 0;
  }

  // Scratch Org Pool panel: a pool stored in the git provider, 4 scratch orgs available of 5,
  // with the last scratch orgs taken, one failed creation and the limits of the Dev Hub.
  // The dates are fixed, like the ones of the DORA report, so a capture never changes.
  // SF_MOCK_POOL=noGitProvider simulates a git provider that cannot be read, =noPool a
  // project without a pool, =old an sfdx-hardis that answers the pool storage instead of
  // describing the pool, =error a command that fails. SF_MOCK_POOL_DELAY_MS makes the
  // answer wait, for the tests that change something while the pool is read.
  // `sf hardis:config:org-init --json`: the org initialization steps of the project, built from
  // its older settings (test/fixtures/sf-shim/org-init.json). With --validate-scratch-def, the
  // definition of that file is validated: an unknown settings name is an issue, as in the CLI.
  if (first === "hardis:config:org-init" && args.includes("--json")) {
    // SF_MOCK_ORG_INIT_DELAY_MS makes the answer wait, so a test sees the loading state
    const orgInitDelayMs = parseInt(
      process.env.SF_MOCK_ORG_INIT_DELAY_MS || "0",
      10,
    );
    if (orgInitDelayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, orgInitDelayMs));
    }
    // A universe overlay (the training's Helios project) can replace the whole answer
    const payload = universeValue(
      "orgInit",
      JSON.parse(
        fs.readFileSync(path.join(__dirname, "org-init.json"), "utf8"),
      ),
    );
    // The org shape levels, read from the workspace files as the CLI does, so a save shows
    const readShape = (file) => {
      if (!fs.existsSync(file)) {
        return null;
      }
      const match = /^scratchOrgShape:\s*['"]?([^'"\r\n]+)/m.exec(
        fs.readFileSync(file, "utf8"),
      );
      return match ? match[1].trim() : null;
    };
    payload.scratchOrgShapes.global = readShape(
      path.join(process.cwd(), "config", ".sfdx-hardis.yml"),
    );
    for (const branch of payload.scratchOrgShapes.majorBranches) {
      payload.scratchOrgShapes.branches[branch] = readShape(
        path.join(
          process.cwd(),
          "config",
          "branches",
          `.sfdx-hardis.${branch}.yml`,
        ),
      );
    }
    const validateIndex = args.indexOf("--validate-scratch-def");
    if (validateIndex >= 0) {
      const defFile = String(args[validateIndex + 1] || "").replace(
        /^"|"$/g,
        "",
      );
      const content = JSON.parse(fs.readFileSync(defFile, "utf8"));
      const known = payload.scratchDefHints.settingsNames;
      // As in the CLI: a wrong type blocks, an unknown settings name is only a warning
      payload.scratchDef = {
        path: defFile,
        exists: true,
        content,
        issues:
          content.hasSampleData !== undefined &&
          typeof content.hasSampleData !== "boolean"
            ? ["hasSampleData: Invalid input: expected boolean"]
            : [],
        warnings: Object.keys(content.settings || {})
          .filter((name) => !known.includes(name))
          .map(
            (name) =>
              `settings.${name}: unknown settings name for Salesforce CLI`,
          ),
      };
    }
    // The options that read an org: the Dev Hub values, settings, and the features of an org shape.
    // SF_MOCK_ORG_INIT_NO_ORG=true answers as a project with no Dev Hub and no default org.
    const needsOrg =
      args.includes("--org-values") ||
      args.includes("--import-settings") ||
      args.includes("--import-features-from-shape");
    if (needsOrg && process.env.SF_MOCK_ORG_INIT_NO_ORG === "true") {
      console.log(
        JSON.stringify({
          name: "SfError",
          message:
            "No org to read from: pass --source-org, or set a default Dev Hub or a default org.",
          status: 1,
          stack: "",
        }),
      );
      return 1;
    }
    if (args.includes("--org-values")) {
      payload.orgValues = {
        orgUsername: "devhub@mycompany.com",
        languages: [
          { value: "en_US", label: "English" },
          { value: "fr", label: "French" },
          { value: "de", label: "German" },
        ],
        countries: [
          { value: "FR", label: "France" },
          { value: "DE", label: "Germany" },
          { value: "US", label: "United States" },
        ],
        releases: {
          current: { version: "68.0", label: "Winter '27" },
          previous: { version: "67.0", label: "Summer '26" },
          preview: { version: "69.0", label: "Spring '27" },
        },
      };
    }
    const importSettingsIndex = args.indexOf("--import-settings");
    if (importSettingsIndex >= 0) {
      const names = String(args[importSettingsIndex + 1] || "").split(",");
      const settings = {};
      for (const name of names) {
        settings[name] = { enableMockSetting: true, mockLimit: 5 };
      }
      payload.importedSettings = { settings, errors: [] };
    }
    if (args.includes("--list-org-shapes")) {
      payload.orgShapes = [
        {
          orgId: "00D0000000ShapeOrg",
          username: "prod@mycompany.com",
          alias: "prod",
          createdDate: "2026-10-01T08:00:00.000+0000",
        },
      ];
    }
    if (args.includes("--import-features-from-shape")) {
      payload.importedShape = {
        shapeId: "3SR000000000001",
        features: ["PersonAccounts", "MaxApexCodeSize:40", "MockShapeFeature"],
        settings: null,
      };
    }
    outputJsonIfRequested({ status: 0, result: payload }, "");
    return 0;
  }

  if (first === "hardis:scratch:pool:view" && args.includes("--json")) {
    const variant = process.env.SF_MOCK_POOL || "";
    const delayMs = parseInt(process.env.SF_MOCK_POOL_DELAY_MS || "0", 10);
    if (delayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
    if (variant === "error") {
      console.log(
        JSON.stringify({
          name: "SfError",
          message: "The project configuration cannot be read",
          status: 1,
          stack: "",
        }),
      );
      return 1;
    }
    if (variant === "noPool") {
      outputJsonIfRequested(
        {
          status: 0,
          result: {
            status: 1,
            outputString: "Scratch org pool configuration to create",
            errorKind: "noPool",
          },
        },
        "",
      );
      return 0;
    }
    if (variant === "noGitProvider") {
      outputJsonIfRequested(
        {
          status: 0,
          result: {
            status: 1,
            outputString: "Scratch org pool storage can not be reached",
            errorKind: "noGitProvider",
            errorMessage:
              "No git provider token found to read the scratch org pool",
            storageService: "gitProvider",
          },
        },
        "",
      );
      return 0;
    }
    if (variant === "old") {
      // What sfdx-hardis answered before the panel: the storage itself, credentials included
      outputJsonIfRequested(
        {
          status: 0,
          result: {
            status: 0,
            outputString: "Viewed scratch org pool",
            poolStorage: {
              scratchOrgs: [
                {
                  scratchOrgUsername: "deploy.user@hardis-scratch-old.com",
                  authFileJson: { accessToken: "mock-pool-credential" },
                },
              ],
            },
            availableScratchOrgs: 1,
            maxScratchOrgs: 5,
          },
        },
        "",
      );
      return 0;
    }
    // A universe overlay (the training's Helios project) can replace the whole pool
    const pool = universeValue(
      "scratchOrgPool",
      JSON.parse(
        fs.readFileSync(path.join(__dirname, "scratch-org-pool.json"), "utf8"),
      ),
    );
    outputJsonIfRequested(
      {
        status: 0,
        result: {
          status: 0,
          outputString: "Viewed scratch org pool",
          pool,
          storageService: pool.storageService,
          dashboardUrl: pool.dashboardUrl,
          availableScratchOrgs: pool.available,
          maxScratchOrgs: pool.max,
        },
      },
      "",
    );
    return 0;
  }

  // Development orgs of the DevOps Pipeline: none in the base universe, so the diagram of the
  // documentation screenshots stays as it was. A universe overlay can declare `devOrgs`, and
  // the dev orgs variant of the screenshot run passes its list in SF_MOCK_DEV_ORGS_FILE.
  if (first === "hardis:project:dev-org:list" && args.includes("--json")) {
    const devOrgs = readJsonFileOr(
      process.env.SF_MOCK_DEV_ORGS_FILE,
      universeValue("devOrgs", {
        enabled: true,
        dashboardUrl: null,
        currentUser: { name: "Nicolas", email: "nicolas@example.com" },
        staleDays: 30,
        orgs: [],
        branches: [],
        warnings: [],
      }),
    );
    outputJsonIfRequested(
      {
        status: 0,
        result: {
          status: 0,
          outputString: `${(devOrgs.orgs || []).length} development orgs`,
          devOrgs,
        },
      },
      "",
    );
    return 0;
  }

  // Release versions of the DevOps Pipeline, listed on demand: one version on the branches of
  // the release versions UI test. SF_MOCK_RELEASE_VERSIONS=error simulates a CLI that fails.
  if (first === "hardis:project:version:list" && args.includes("--json")) {
    if (process.env.SF_MOCK_RELEASE_VERSIONS === "error") {
      console.log(
        JSON.stringify({
          name: "SfError",
          message: "The version tags cannot be read",
          status: 1,
          stack: "",
        }),
      );
      return 1;
    }
    const entry = (tag, branchName, prerelease) => ({
      tag,
      version: tag.replace(/^v/, ""),
      variables: {},
      prerelease,
      branchName,
      commit: "abc1234",
      deployedAt: "2026-11-20T10:00:00.000Z",
      org: null,
      pullRequest: 12,
      jobUrl: null,
      tagUrl: null,
      releaseUrl: null,
    });
    const uat = entry("v1.5.0-rc.3", "versions-uat", true);
    const main = entry("v1.4.0", "versions-main", false);
    outputJsonIfRequested(
      {
        status: 0,
        result: {
          enabled: true,
          initialVersion: "1.0.0",
          minimumVersion: null,
          branches: [
            { branchName: "versions-uat", current: uat, nextOnPromotion: [] },
            { branchName: "versions-main", current: main, nextOnPromotion: [] },
          ],
          history: [uat, main],
        },
      },
      "",
    );
    return 0;
  }

  // Replacement Rules panel: list, preview, create, update and delete
  if (first.startsWith("hardis:project:replacement:")) {
    return await answerReplacementRules(first);
  }

  // Backpromote panel: plan, prepare, run, confirm and reset answer plan documents
  if (
    first === "hardis:work:backpromote" &&
    (args.includes("--plan") ||
      args.includes("--prepare") ||
      args.includes("--auto") ||
      args.includes("--confirm-action") ||
      args.includes("--reset"))
  ) {
    return answerBackpromote();
  }

  if (first.startsWith("hardis")) {
    return await runHardisCommand(first);
  }

  // Any other sf command: succeed silently
  outputJsonIfRequested({ status: 0, result: {} }, "OK");
  return 0;
}

/**
 * `sf hardis:project:replacement:*` of the Replacement Rules panel, from
 * test/fixtures/sf-shim/replacement-rules.json: list answers its "list" block (rules of the
 * project, of the uat branch file and of issue #128, built-in rules), preview its "preview" block
 * of the --target-branch (uat when the branch has none of its own, "default" without the flag).
 * apply answers its "apply" block, with a commit hash when --commit is passed.
 * create, update and delete answer a success, and log the rule of --rule-file (event
 * "replacementRuleFile"), so that a test can read what the panel wrote: the file itself is
 * removed by the extension once the command ends.
 * SF_MOCK_REPLACEMENT=old simulates an sfdx-hardis without the replacement rules commands,
 * =error a list that fails, =writeError a create, update or delete that fails.
 * SF_MOCK_REPLACEMENT_DELAY_MS makes every answer wait.
 */
async function answerReplacementRules(command) {
  const variant = process.env.SF_MOCK_REPLACEMENT || "";
  const delayMs = parseInt(process.env.SF_MOCK_REPLACEMENT_DELAY_MS || "0", 10);
  if (delayMs > 0) {
    await new Promise((resolve) => setTimeout(resolve, delayMs));
  }
  const action = command.slice("hardis:project:replacement:".length);
  const failWith = (message, name = "SfError", exitCode = 1) => {
    console.log(JSON.stringify({ name, message, status: exitCode, stack: "" }));
    return exitCode;
  };
  if (variant === "old") {
    return failWith(
      `Command ${command} not found.`,
      "CommandNotFoundError",
      127,
    );
  }
  // A universe overlay (the training's Helios project) can replace the whole fixture
  const baseFixture = JSON.parse(
    fs.readFileSync(path.join(__dirname, "replacement-rules.json"), "utf8"),
  );
  const fixture = universeValue("replacementRules", baseFixture);
  const flag = (name) =>
    args.includes(name) ? args[args.indexOf(name) + 1] : undefined;
  if (action === "list") {
    if (variant === "error") {
      return failWith("The project configuration cannot be read");
    }
    outputJsonIfRequested({ status: 0, result: fixture.list }, "");
    return 0;
  }
  if (action === "preview") {
    const targetBranch = flag("--target-branch");
    const preview = JSON.parse(
      JSON.stringify(
        fixture.preview[targetBranch || "default"] || fixture.preview.uat,
      ),
    );
    if (targetBranch && !fixture.preview[targetBranch]) {
      preview.target.targetBranch = targetBranch;
      preview.target.label = targetBranch;
    }
    outputJsonIfRequested({ status: 0, result: preview }, "");
    return 0;
  }
  if (action === "apply") {
    // An overlay without its own apply block answers the one of the base fixture
    const apply = JSON.parse(
      JSON.stringify(fixture.apply || baseFixture.apply),
    );
    apply.commit = args.includes("--commit") ? apply.commit : null;
    outputJsonIfRequested({ status: 0, result: apply }, "");
    return 0;
  }
  if (["create", "update", "delete"].includes(action)) {
    if (variant === "writeError") {
      return failWith("Rule payment-api-endpoint: xmlPath is required");
    }
    const ruleFile = flag("--rule-file");
    let rule = null;
    if (ruleFile) {
      try {
        rule = JSON.parse(fs.readFileSync(ruleFile, "utf8"));
      } catch (e) {
        return failWith(`Rule file ${ruleFile} cannot be read: ${e.message}`);
      }
      logInvocation({ event: "replacementRuleFile", rule });
    }
    const id = flag("--id") || (rule && rule.id) || "";
    const layer = flag("--layer") || "project";
    outputJsonIfRequested(
      {
        status: 0,
        result: {
          outputString: `Replacement rule ${id} ${action}d in the ${layer}`,
          id,
          layer,
        },
      },
      "",
    );
    return 0;
  }
  return failWith(`Command ${command} not found.`, "CommandNotFoundError", 127);
}

/**
 * `sf hardis:work:backpromote` answers the plan (version 3) of
 * test/fixtures/backpromote/backpromote-plan.json, with the parent branch of --parent-branch
 * and the start Pull Request of --from-pull-request when given. --prepare marks the files of
 * the --on-diff flags as prepared with one marker left and writes a prompt file, --auto
 * answers the run result (a package-no-overwrite.xml item the sandbox has is deployed only
 * with --include-no-overwrite), --confirm-action records the manual action, --reset empties the pending merges.
 * SF_MOCK_BACKPROMOTE_CLI=old simulates an sfdx-hardis version that does not know the panel
 * flags yet, =tokenMissing a plan blocked on the git provider check, =noHistory a sandbox
 * with no backpromote row within the scan limit (nothing selected, no window), =dirty a
 * working tree with uncommitted changes, =conflictsRemaining a run refused because a
 * prepared file still holds markers, =deployFailed a run whose deployment failed,
 * =confirmIgnored a manual action confirmation that records nothing.
 */
function answerBackpromote() {
  const variant = process.env.SF_MOCK_BACKPROMOTE_CLI || "";
  if (variant === "old") {
    console.log(
      JSON.stringify({
        code: "NonexistentFlagsError",
        name: "NonexistentFlagsError",
        message: "Nonexistent flag: --parent-branch\nSee more help with --help",
        status: 2,
        stack: "",
      }),
    );
    return 2;
  }
  // A fixture universe can serve its own plan, so the Backpromote screenshots
  // of that universe show its own orgs and Pull Requests. Without one, the base
  // plan is used, unchanged. SF_MOCK_BACKPROMOTE_PLAN_FILE serves another plan of the base
  // project: the recordings use it, for a sandbox that is in the dev orgs of the pipeline.
  const recordedPlan = process.env.SF_MOCK_BACKPROMOTE_PLAN_FILE || "";
  const universePlan = process.env.SF_MOCK_UNIVERSE_DIR
    ? path.join(process.env.SF_MOCK_UNIVERSE_DIR, "backpromote-plan.json")
    : "";
  const planFile =
    recordedPlan ||
    (universePlan && fs.existsSync(universePlan)
      ? universePlan
      : path.join(__dirname, "..", "backpromote", "backpromote-plan.json"));
  const plan = JSON.parse(fs.readFileSync(planFile, "utf8"));
  const flagValue = (name) => {
    const index = args.indexOf(name);
    return index >= 0 ? args[index + 1] : null;
  };
  const flagValues = (name) => {
    const values = [];
    for (let index = 0; index < args.length; index++) {
      if (args[index] === name && args[index + 1] !== undefined) {
        values.push(args[index + 1]);
      }
    }
    return values;
  };
  const parentBranch = flagValue("--parent-branch");
  if (parentBranch) {
    plan.parentBranch = parentBranch;
    plan.backpromoteBranch.name = `backpromote/${parentBranch}/${plan.targetOrg.sandboxName}`;
  }
  // SF_MOCK_BACKPROMOTE_BRANCH: the name of the backpromote branch (a test that must be on it)
  if (process.env.SF_MOCK_BACKPROMOTE_BRANCH) {
    plan.backpromoteBranch.name = process.env.SF_MOCK_BACKPROMOTE_BRANCH;
  }
  // The relative paths of the plan are relative to the git root: the workspace here
  plan.gitRoot = process.cwd();
  const runId = flagValue("--run-id");
  if (runId) {
    plan.runId = runId;
  }
  const progressFile = process.env.SFDX_HARDIS_PROGRESS_FILE;
  // SF_MOCK_BACKPROMOTE_STEP_DELAY_MS: a pause after each step, so that the steps can be seen
  const stepDelay = parseInt(
    process.env.SF_MOCK_BACKPROMOTE_STEP_DELAY_MS || "0",
    10,
  );
  const progress = (step, message) => {
    if (progressFile) {
      fs.appendFileSync(
        progressFile,
        JSON.stringify({ time: new Date().toISOString(), step, message }) +
          "\n",
      );
    }
    if (stepDelay > 0) {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, stepDelay);
    }
  };
  progress("targetOrg", "Reading the target sandbox");
  progress(
    "listing",
    "Listing the Pull Requests merged in " + plan.parentBranch,
  );
  const fromPullRequest = Number(flagValue("--from-pull-request"));
  if (fromPullRequest > 0) {
    plan.window.startPullRequest = fromPullRequest;
    let after = true;
    for (const pr of plan.pullRequests) {
      pr.selected = pr.number === fromPullRequest;
      pr.inWindow = after;
      if (pr.number === fromPullRequest) {
        after = false;
      }
    }
  }
  if (variant === "tokenMissing") {
    plan.status = "blocked";
    plan.checks = [
      {
        id: "gitProvider",
        ok: false,
        message: "No git provider token: set GITHUB_TOKEN",
        details: [],
      },
    ];
    plan.pullRequests = [];
    plan.items = [];
    plan.deletions = [];
    plan.actions = [];
    plan.comparison = [];
    plan.window = null;
  } else if (variant === "noHistory" && !(fromPullRequest > 0)) {
    plan.scan = { read: 5, limit: 100, found: false, hasMore: true };
    plan.window = null;
    plan.items = [];
    plan.deletions = [];
    plan.actions = [];
    plan.comparison = [];
    for (const pr of plan.pullRequests) {
      pr.selected = false;
      pr.inWindow = false;
      pr.backpromote = null;
      pr.beforeLastBackpromote = false;
      pr.scanned = true;
    }
  } else if (variant === "dirty") {
    plan.checkout.clean = false;
    plan.checkout.dirtyFiles = [
      "force-app/main/default/classes/LeadRouter.cls",
      "NOTES.md",
    ];
  }
  // Same rule as sfdx-hardis: a package-no-overwrite.xml item the sandbox has (unless every
  // compared file of it is missing there) is left alone unless --include-no-overwrite names it
  const included = flagValues("--include-no-overwrite");
  const noOverwriteInSandbox = (key) => {
    const comparisons = plan.comparison.filter(
      (comparison) => comparison.item === key,
    );
    return (
      comparisons.length === 0 ||
      comparisons.some((comparison) => comparison.status !== "missingInOrg")
    );
  };
  const held = new Set(
    plan.items
      .filter(
        (item) =>
          item.noOverwrite &&
          noOverwriteInSandbox(item.key) &&
          !included.includes(item.key),
      )
      .map((item) => item.key),
  );
  const mergedFiles = flagValues("--on-diff")
    .filter((value) => value.endsWith("=merge"))
    .map((value) => value.substring(0, value.length - "=merge".length))
    .filter(
      (file) =>
        !plan.comparison.some(
          (comparison) => comparison.file === file && held.has(comparison.item),
        ),
    );
  // The step lines of a run, worded like sfdx-hardis (the documentation screenshots show them).
  // A scratch org is named by its alias there: its sandboxName is its org id.
  const orgName =
    plan.targetOrg.orgType === "scratch" && plan.targetOrg.alias
      ? plan.targetOrg.alias
      : plan.targetOrg.sandboxName;
  const stepLabel = (step) =>
    ({
      checkout: "Checking out " + plan.backpromoteBranch.name,
      preActions: "Running the pre-deployment actions",
      deploy: "Deploying the metadata to " + orgName,
      destructive: "Deleting the removed metadata from " + orgName,
      postActions: "Running the post-deployment actions",
      comments: "Updating the Backpromotes comments of the Pull Requests",
      push: "Pushing " + plan.backpromoteBranch.name,
    })[step] || step;
  if (args.includes("--prepare")) {
    progress("checkout", "Checking out " + plan.backpromoteBranch.name);
    progress("merges", "Writing " + mergedFiles.length + " merged file(s)");
    plan.mode = "prepare";
    plan.checkout.onBackpromoteBranch = true;
    plan.checkout.currentBranch = plan.backpromoteBranch.name;
    plan.checkout.stashed = args.includes("stash");
    plan.checkout.stashMessage = plan.checkout.stashed
      ? "sfdx-hardis backpromote " +
        plan.runId +
        " from " +
        plan.checkout.originalBranch
      : null;
    for (const comparison of plan.comparison) {
      if (mergedFiles.includes(comparison.file)) {
        comparison.decision = "merge";
        comparison.prepared = true;
        comparison.markersRemaining = 1;
      }
    }
    plan.promptFile = path.join(
      process.cwd(),
      "hardis-report",
      "backpromote-merge-prompt-" + plan.runId + ".md",
    );
    fs.mkdirSync(path.dirname(plan.promptFile), { recursive: true });
    fs.writeFileSync(
      plan.promptFile,
      [
        "Solve the conflict markers of these files in the checkout of " +
          plan.backpromoteBranch.name +
          ", then commit them on that branch:",
        ...mergedFiles.map((file) => "- " + file),
        "",
      ].join("\n"),
      "utf8",
    );
    plan.runCommand =
      "sf hardis:work:backpromote --auto --target-org " +
      plan.targetOrg.username +
      " --parent-branch " +
      plan.parentBranch +
      " --run-id " +
      plan.runId +
      " --json";
    outputJsonIfRequested({ status: 0, result: plan, warnings: [] }, "");
    return 0;
  }
  if (args.includes("--auto") && !args.includes("--reset")) {
    plan.mode = "run";
    if (variant === "conflictsRemaining") {
      plan.status = "conflictsRemaining";
      plan.message =
        "1 prepared file still holds conflict markers: force-app/main/default/classes/InvoiceCalculator.cls";
      console.log(
        JSON.stringify({
          status: 1,
          name: "BackpromoteConflictsRemaining",
          message: plan.message,
          data: plan,
          warnings: [],
        }),
      );
      return 1;
    }
    if (variant === "deployFailed") {
      for (const step of ["checkout", "preActions", "deploy"]) {
        progress(step, stepLabel(step));
      }
      plan.status = "deployFailed";
      plan.message =
        "The sandbox refused 1 component(s): ApexClass:InvoiceCalculator. Fix them on the backpromote branch " +
        plan.backpromoteBranch.name +
        " and run the backpromote again, or untick them to leave them out of this backpromote.";
      plan.result = {
        deployed: 0,
        deleted: 0,
        excluded: [],
        actions: { run: [], skipped: [], failed: [], pending: [] },
        conflictPending: [],
        commentedPullRequests: [],
        pushed: false,
        pushRejected: false,
        deployReport: path.join(
          process.cwd(),
          "hardis-report",
          "backpromote-deploy.log",
        ),
        deployErrors: [
          {
            key: "ApexClass:InvoiceCalculator",
            type: "ApexClass",
            name: "InvoiceCalculator",
            file: "force-app/main/default/classes/InvoiceCalculator.cls",
            line: 12,
            problem: "Unexpected token '}'.",
            tip: {
              label: "Apex compilation error",
              message:
                "The class **InvoiceCalculator** does not compile in the sandbox. You can:\n- Fix the syntax error on the backpromote branch and run the backpromote again\n- Untick **InvoiceCalculator** to leave it out of this backpromote",
              docUrl:
                "https://sfdx-hardis.cloudity.com/salesforce-deployment-assistant-home/",
            },
            aiTip: null,
          },
        ],
        deployErrorsPromptFile: path.join(
          process.cwd(),
          "hardis-report",
          "backpromote-deploy-errors-prompt-" + plan.runId + ".md",
        ),
        orgUrl: plan.targetOrg.instanceUrl,
      };
      fs.mkdirSync(path.dirname(plan.result.deployErrorsPromptFile), {
        recursive: true,
      });
      fs.writeFileSync(
        plan.result.deployErrorsPromptFile,
        "Find why the sandbox refused ApexClass InvoiceCalculator (Unexpected token '}'.) and fix it on the backpromote branch " +
          plan.backpromoteBranch.name +
          ".\n",
        "utf8",
      );
      plan.checkout.onBackpromoteBranch = true;
      plan.checkout.currentBranch = plan.backpromoteBranch.name;
      console.log(
        JSON.stringify({
          status: 1,
          name: "BackpromoteDeployFailed",
          message: plan.message,
          data: plan,
          warnings: [],
        }),
      );
      return 1;
    }
    for (const step of [
      "checkout",
      "preActions",
      "deploy",
      "destructive",
      "postActions",
      "comments",
      "push",
    ]) {
      progress(step, stepLabel(step));
    }
    plan.checkout.onBackpromoteBranch = true;
    plan.checkout.currentBranch = plan.backpromoteBranch.name;
    const excluded = flagValues("--exclude-metadata").filter((key) =>
      plan.items.some((item) => item.key === key && !held.has(item.key)),
    );
    const actions = flagValue("--actions");
    // A fixture universe serves its own plan, so what the run reports has to
    // come from that plan. Without a universe the base fixture answers exactly
    // as before, which is what keeps the product screenshots unchanged.
    const ownPlan = MOCK_UNIVERSE !== "" || recordedPlan !== "";
    const commentedPullRequests = ownPlan
      ? plan.pullRequests
          .filter((pullRequest) => !recordedPlan || pullRequest.inWindow)
          .map((pullRequest) => pullRequest.number)
      : [415, 417, 418];
    const runnableActionIds = ownPlan
      ? plan.actions
          .filter((action) => !action.manual)
          .map((action) => action.id)
      : ["load-sla-thresholds"];
    const skippedActionIds = ownPlan ? [] : ["recalculate-quote-sharing"];
    const manualActionIds = ownPlan
      ? plan.actions
          .filter((action) => action.manual)
          .map((action) => action.id)
      : ["enable-sla-approval"];
    // "Keep org version": the item stays as it is in the sandbox
    const keptFiles = flagValues("--on-diff")
      .filter((value) => value.endsWith("=org"))
      .map((value) => value.substring(0, value.length - "=org".length));
    const kept = new Set(
      plan.comparison
        .filter((comparison) => keptFiles.includes(comparison.file))
        .map((comparison) => comparison.item),
    );
    plan.result = {
      deployed: plan.items.filter(
        (item) =>
          !held.has(item.key) &&
          !kept.has(item.key) &&
          !excluded.includes(item.key),
      ).length,
      deleted: args.includes("--skip-destructive") ? 0 : plan.deletions.length,
      excluded: excluded.map((key) => ({ key, reason: "excluded" })),
      actions: {
        run: args.includes("--skip-actions")
          ? []
          : runnableActionIds.filter(
              (id) => !actions || actions.split(",").includes(id),
            ),
        skipped: skippedActionIds,
        failed: [],
        pending: args.includes("--skip-actions") ? [] : manualActionIds,
      },
      conflictPending: [],
      commentedPullRequests,
      pushed: mergedFiles.length > 0,
      pushRejected: false,
      deployReport: path.join(
        process.cwd(),
        "hardis-report",
        "backpromote-deploy.log",
      ),
      orgUrl: plan.targetOrg.instanceUrl,
    };
    outputJsonIfRequested({ status: 0, result: plan, warnings: [] }, "");
    return 0;
  }
  if (args.includes("--confirm-action")) {
    plan.mode = "confirm";
    // =confirmIgnored: the Pull Request of the action is outside the scan, sfdx-hardis
    // answers ok with a warning and records nothing
    if (variant !== "confirmIgnored") {
      for (const id of flagValues("--confirm-action")) {
        const action = plan.actions.find((entry) => entry.id === id);
        if (action) {
          action.alreadyRunOn = new Date().toISOString();
        }
      }
    }
    outputJsonIfRequested({ status: 0, result: plan, warnings: [] }, "");
    return 0;
  }
  if (args.includes("--reset")) {
    plan.mode = "reset";
    plan.backpromoteBranch.existsOnOrigin = false;
    plan.backpromoteBranch.head = null;
    plan.backpromoteBranch.pendingMerges = [];
    outputJsonIfRequested({ status: 0, result: plan, warnings: [] }, "");
    return 0;
  }
  progress("delta", "Computing the delta");
  progress("compare", "Comparing with the sandbox");
  outputJsonIfRequested({ status: 0, result: plan, warnings: [] }, "");
  return 0;
}

async function runHardisCommand(commandId) {
  // Commands containing "slow-boot" simulate a real CLI whose boot takes a
  // while: the window during which the user can close the pending panel
  if (commandId.includes("slow-boot")) {
    await new Promise((resolve) => setTimeout(resolve, 3000));
  }
  // Same marker as the real sfdx-hardis WebSocketClient constructor
  console.log("WS Client started");

  const websocketArgIndex = args.indexOf("--websocket");
  const websocketHostPort =
    websocketArgIndex > -1 ? args[websocketArgIndex + 1] : null;
  if (!websocketHostPort) {
    console.log(`Executed mock command ${commandId} (no websocket)`);
    return 0;
  }

  let WebSocket;
  try {
    WebSocket = require(
      path.join(process.env.SF_MOCK_NODE_MODULES || "", "ws"),
    );
  } catch (e) {
    console.error("sf-mock: unable to load ws package: " + e.message);
    return 1;
  }

  const contextId =
    process.env.SFDX_HARDIS_COMMAND_CONTEXT_ID || String(process.pid);
  const context = { command: commandId, id: contextId };

  return await new Promise((resolve) => {
    const ws = new WebSocket(`ws://${websocketHostPort}`);
    // Ends a command nobody answers. Counted again from each answer: a scenario with several
    // questions, recorded on a busy machine, takes longer than that as a whole
    let safetyTimeout = null;
    const armSafetyTimeout = () => {
      clearTimeout(safetyTimeout);
      safetyTimeout = setTimeout(() => {
        try {
          ws.terminate();
        } catch {}
        resolve(0);
      }, 20000);
    };
    armSafetyTimeout();

    const send = (data) => ws.send(JSON.stringify({ ...data, context }));

    // Like the real sfdx-hardis: exit when the extension cancels the command
    // (the user closed the command execution tab)
    ws.on("message", (raw) => {
      try {
        const data = JSON.parse(raw.toString());
        if (data.event === "cancelCommand") {
          logInvocation({ event: "cancelled" });
          process.exit(1);
        }
      } catch {
        // Ignore unparseable messages
      }
    });

    // Showcase scenario: prompts are answered by the extension side, resolve
    // the pending waiter when the response arrives
    const promptWaiters = [];
    ws.on("message", (raw) => {
      try {
        const data = JSON.parse(raw.toString());
        if (data.event === "promptsResponse" && promptWaiters.length > 0) {
          armSafetyTimeout();
          const waiter = promptWaiters.shift();
          waiter(data.promptsResponse);
        }
      } catch {
        // Ignore unparseable messages
      }
    });
    // The extension answers initClient once its panel can show a question, and the real CLI asks
    // nothing before that
    const panelReady = new Promise((r) => {
      ws.on("message", (raw) => {
        if (raw.toString().includes('"event":"userInput"')) {
          r();
        }
      });
    });
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const askPrompt = (prompt) => {
      const responsePromise = new Promise((r) => promptWaiters.push(r));
      send({ event: "prompts", prompts: [prompt] });
      // Marker so tests can wait for the prompt before answering it
      logInvocation({ event: "promptAsked", promptName: prompt.name });
      return responsePromise;
    };
    // Commands containing "mock-fail" end in error, with exit code 1.
    // Commands containing "slow-exit" keep their process alive for a while
    // after reporting their end, like a CLI that still flushes its logs: the
    // window during which Run again must not be refused as a duplicate.
    const fails = commandId.includes("mock-fail");
    const finish = () => {
      send({ event: "closeClient", status: fails ? "error" : "success" });
      setTimeout(
        () => {
          clearTimeout(safetyTimeout);
          try {
            ws.close();
          } catch {}
          logInvocation({ event: "wsClosed" });
          resolve(fails ? 1 : 0);
        },
        commandId.includes("slow-exit") ? 3000 : 300,
      );
    };

    ws.on("open", async () => {
      logInvocation({ event: "wsOpen" });
      // Commands containing "slow-init" simulate sfdx-hardis versions that
      // import the whole command class between the WebSocket connection and
      // the initClient message: the extension must show the panel as running
      // from the connection, without waiting for initClient
      if (commandId.includes("slow-init")) {
        await sleep(4000);
      }
      send({ event: "initClient" });
      if (commandId.includes("showcase")) {
        // Rich scenario exercising the whole command panel protocol:
        // sections, sub-commands, warning, table, question, progress,
        // multiselect and report files
        clearTimeout(safetyTimeout);
        await runShowcaseScenario(send, askPrompt, sleep);
        finish();
        return;
      }
      if (commandId.includes("mock-yes-no")) {
        await panelReady;
        await runYesNoScenario(send, askPrompt);
        finish();
        return;
      }
      // Documentation recordings of the three CI/CD workflow commands
      const docScenario = DOCS_SCENARIOS[commandId];
      if (DOCS_PROFILE && docScenario) {
        clearTimeout(safetyTimeout);
        await docScenario(send, askPrompt, sleep);
        finish();
        return;
      }
      send({
        event: "commandLogLine",
        logType: "log",
        message: `Mock execution of ${commandId}`,
      });
      if (commandId.includes("long-run")) {
        // Long-running command: stays connected until cancelled by the
        // extension or until the safety timeout fires
        return;
      }
      send({
        event: "commandLogLine",
        logType: "success",
        message: "Mock command completed",
      });
      // Leave a little time for the extension to process, then close
      setTimeout(finish, 500);
    });

    ws.on("error", (err) => {
      clearTimeout(safetyTimeout);
      console.error("sf-mock: websocket error: " + err.message);
      resolve(0);
    });
  });
}

/**
 * Streams a realistic sfdx-hardis command over the WebSocket protocol.
 * Used by the command panel UI tests and for visual QA of the panel.
 */
async function runShowcaseScenario(send, askPrompt, sleep) {
  const log = (logType, message, extra) =>
    send({ event: "commandLogLine", logType, message, ...(extra || {}) });

  log(
    "action",
    "This command will save information that must be restored after org refresh, in the following order:\n- Certificates\n- Custom Settings\n- Records\n- Connected Apps",
  );
  await sleep(80);
  log("log", "Detected 4 item types to save before the refresh.");
  // A SOQL query with its structured events: running chip, then the number of records
  const showcaseQuery = { id: "showcase-query-1", type: "soql" };
  log(
    "log",
    "[SOQL Query] SELECT Id, DeveloperName, ExpirationDate FROM Certificate ORDER BY DeveloperName",
    { query: { ...showcaseQuery, status: "running" } },
  );
  await sleep(150);
  log("log", "[SOQL Query] Retrieved 12 records", {
    query: {
      ...showcaseQuery,
      status: "completed",
      recordCount: 12,
      batchCount: 1,
    },
  });
  log(
    "action",
    "Checking which Connected Apps can be converted to External Client Apps...",
  );
  send({
    event: "commandSubCommandStart",
    data: {
      command: 'sf project generate --name "sfdx-hardis-blank-project"',
      cwd: ".",
    },
  });
  await sleep(350);
  send({
    event: "commandSubCommandEnd",
    data: {
      command: 'sf project generate --name "sfdx-hardis-blank-project"',
      success: true,
    },
  });
  log(
    "warning",
    "3 Connected App(s) have no matching External Client App. Since Spring '26, Connected Apps can not be re-created after a sandbox refresh, so they will probably be LOST after the refresh:",
  );
  log(
    "table",
    JSON.stringify([
      {
        name: "Amalto",
        lastUpdatedDate: "2019-03-28 16:57",
        lastUpdatedBy: "Salesforce Scheduled Jobs",
      },
      {
        name: "Azure_Data_Factory",
        lastUpdatedDate: "2025-10-13 11:13",
        lastUpdatedBy: "Nicolas Vuillamy",
      },
      {
        name: "CustomerInfoAPI",
        lastUpdatedDate: "2023-04-12 10:12",
        lastUpdatedBy: "User Integration",
      },
    ]),
  );
  await sleep(120);

  // Question 1: simple yes/no select
  log("action", "Do you want to set the selected org as your default org?", {
    isQuestion: true,
  });
  await askPrompt({
    name: "setDefault",
    type: "select",
    message: "Do you want to set the selected org as your default org?",
    choices: [
      {
        title: "✅ Yes",
        value: "yes",
        description: "Use this org as the default org of the project",
      },
      {
        title: "❌ No",
        value: "no",
        description: "Keep the current default org",
      },
    ],
  });
  log("log", "✅ Yes");
  await sleep(100);

  // Progress with known number of steps
  send({
    event: "progressStart",
    title: "Describing 149 objects...",
    totalSteps: 149,
  });
  for (let step = 1; step <= 149; step += 8) {
    send({ event: "progressStep", step, totalSteps: 149 });
    await sleep(35);
  }
  send({ event: "progressEnd", totalSteps: 149 });
  log(
    "log",
    "Described 149 objects (115 excluded without local customizations).",
  );
  await sleep(100);

  // Question 2: multiselect with many options
  log("action", "Select the Custom Settings to retrieve", { isQuestion: true });
  const customSettingsResponse = await askPrompt({
    name: "customSettings",
    type: "multiselect",
    message: "Select the Custom Settings to retrieve",
    choices: [
      { title: "APITalenDev__c", value: "APITalenDev__c" },
      { title: "APITalenProd__c", value: "APITalenProd__c" },
      {
        title: "Conga_Composer_Settings__c",
        value: "Conga_Composer_Settings__c",
        description: "APXTCFQ namespace",
      },
      { title: "AmaltoToAdresses__c", value: "AmaltoToAdresses__c" },
      {
        title: "Chargent_Settings__c",
        value: "Chargent_Settings__c",
        description: "ChargentBase namespace",
      },
      { title: "CybersourceSettings__c", value: "CybersourceSettings__c" },
      {
        title: "DefaultOrderItemValues__c",
        value: "DefaultOrderItemValues__c",
      },
      { title: "Languages__c", value: "Languages__c" },
    ],
  });
  // Echo the answer like the real CLI does
  const selection =
    (customSettingsResponse &&
      customSettingsResponse[0] &&
      customSettingsResponse[0].customSettings) ||
    [];
  log(
    "log",
    "☑ " +
      (Array.isArray(selection) ? selection.join(", ") : String(selection)),
  );
  await sleep(100);

  // Question 3: select with many options (rendered as a filterable list)
  log(
    "action",
    "Please select the number of days in the past from today you want to detect suspicious setup activities",
    { isQuestion: true },
  );
  const daysResponse = await askPrompt({
    name: "auditDays",
    type: "select",
    message:
      "Please select the number of days in the past from today you want to detect suspicious setup activities",
    choices: [1, 2, 3, 4, 5, 6, 7, 14, 30, 60, 90, 180].map((days) => ({
      title: String(days),
      value: days,
    })),
  });
  const daysSelected =
    (daysResponse && daysResponse[0] && daysResponse[0].auditDays) || 30;
  log("log", String(daysSelected));
  await sleep(100);

  // Last section: a Tooling API query whose record count chip stays visible once completed
  log("action", "Generating the data dictionary...");
  const dictionaryQuery = { id: "showcase-query-2", type: "tooling" };
  log(
    "log",
    "[SOQL Query Tooling] SELECT Id, DeveloperName, Description FROM CustomObject WHERE NamespacePrefix = null",
    { query: { ...dictionaryQuery, status: "running" } },
  );
  await sleep(200);
  log("log", "[SOQL Query Tooling] Retrieved 34 records", {
    query: {
      ...dictionaryQuery,
      status: "completed",
      recordCount: 34,
      batchCount: 1,
    },
  });
  await sleep(100);

  // Report files + final status
  send({
    event: "reportFile",
    file: "reports/data-dictionary.xlsx",
    title: "Data dictionary (XLSX)",
    type: "report",
  });
  send({
    event: "reportFile",
    file: "reports/data-dictionary.csv",
    title: "Data dictionary (CSV)",
    type: "report",
  });
  send({
    event: "reportFile",
    file: "https://sfdx-hardis.cloudity.com/hardis/org/refresh/before-refresh/",
    title: "Command documentation",
    type: "docUrl",
  });
  log("success", "Data dictionary generated for 34 objects.");
  await sleep(200);
}

/**
 * Yes/no questions as the real sfdx-hardis sends them: a list of two choices, whose initial is
 * the index of the answer it proposes. Each answer is logged for the test that gave it.
 */
async function runYesNoScenario(send, askPrompt) {
  const questions = [
    { name: "proposesNo", initial: 1 },
    { name: "proposesYes", initial: 0 },
    { name: "cancelled", initial: 0 },
  ];
  for (const { name, initial } of questions) {
    const message = `Make DEV1 the default org of integration, for the whole team? (${name})`;
    send({
      event: "commandLogLine",
      logType: "action",
      message,
      isQuestion: true,
    });
    const response = await askPrompt({
      name,
      type: "select",
      message,
      choices: [
        { title: "✅ Yes", value: true },
        { title: "❌ No", value: false },
      ],
      initial,
    });
    logInvocation({
      event: "promptAnswered",
      promptName: name,
      answer: response?.[0]?.[name],
    });
  }
}

/**
 * Scenarios of the CI/CD workflow commands hardis:work:new and
 * hardis:work:save, used by the documentation recordings
 * (docs/assets/images/new-user-story-2026.gif and save-publish-pr-2026.gif).
 * They replay, anonymized, the log lines, questions and report files of real
 * runs of these commands (see hardis-report/commands/*.log of any sfdx-hardis
 * CI/CD project).
 */
// The story the recorded command scenarios walk through. An alternate universe
// (SF_MOCK_UNIVERSE) overrides the whole block through its "scenario" key, so a
// screenshot never tells the reader to pick a name that exists nowhere in their
// project.
const DOCS_SCENARIO = {
  repoUrl: "https://github.com/mycompany/salesforce-crm.git",
  targetBranch: "integration",
  targetBranches: [
    {
      title: "integration",
      value: "integration",
      description: "New features and enhancements (BUILD)",
    },
    {
      title: "preprod",
      value: "preprod",
      description: "Hotfixes on the production version (RUN)",
    },
  ],
  storyName: "CRM-123 Sync accounts with SAP",
  storyBranch: "feature/CRM-123-Sync-accounts-with-SAP",
  devOrgs: [
    {
      title: "https://mycompany--dev.sandbox.my.salesforce.com",
      value: "dev",
      description: "alex.martin@mycompany.com.dev",
    },
    {
      title: "https://mycompany--dev2.sandbox.my.salesforce.com",
      value: "dev2",
      description: "sam.dubois@mycompany.com.dev2",
    },
  ],
  publishItems: null,
  ...universeValue("scenario", {}),
};

const DOCS_REPO_URL = DOCS_SCENARIO.repoUrl.replace(/\.git$/, "");
const DOCS_STORY_BRANCH = DOCS_SCENARIO.storyBranch;
const DOCS_TARGET_BRANCH = DOCS_SCENARIO.targetBranch;
const DOCS_DEV_ORG = DOCS_SCENARIO.devOrgs[0];
const DOCS_DEV_ORG_URL = DOCS_DEV_ORG.title;
const DOCS_DEV_ORG_USER = DOCS_DEV_ORG.description;
const DOCS_MANUAL_ACTIONS_URL =
  DOCS_SCENARIO.manualActionsUrl ||
  "https://mycompany.sharepoint.com/sites/crm/ManualActions.xlsx";
const DOCS_MANUAL_ACTIONS_IN_SFDX_HARDIS =
  DOCS_SCENARIO.manualActionsMode === "sfdxHardis";

// The delta package.xml the Save / Publish scenario shows, taken from the
// universe so the components named are the ones the learner just changed
const DOCS_PACKAGE_TYPES = DOCS_SCENARIO.packageXmlTypes || [
  { name: "ApexClass", members: ["AccountSyncService"] },
  { name: "CustomField", members: ["Account.SAP_Reference__c"] },
  { name: "Flow", members: ["Account_Sync_With_SAP"] },
];

const DOCS_PACKAGE_MEMBER_COUNT = DOCS_PACKAGE_TYPES.reduce(
  (total, type) => total + type.members.length,
  0,
);

function deltaPackageXml() {
  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<Package xmlns="http://soap.sforce.com/2006/04/metadata">',
  ];
  for (const type of DOCS_PACKAGE_TYPES) {
    lines.push("    <types>");
    for (const member of type.members) {
      lines.push(`        <members>${member}</members>`);
    }
    lines.push(`        <name>${type.name}</name>`);
    lines.push("    </types>");
  }
  lines.push("    <version>64.0</version>", "</Package>");
  return lines.join("\n");
}

/** The JSON content of a file named by an environment variable, or the fallback. */
function readJsonFileOr(file, fallback) {
  if (!file) {
    return fallback;
  }
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return fallback;
  }
}

/**
 * Overlay of the action recovery variant (SFDX_HARDIS_DOC_SCREENSHOTS_ACTION_RECOVERY),
 * or null outside of it.
 */
function readActionRecoveryOverlay() {
  const file = process.env.SF_MOCK_ACTION_RECOVERY_FILE;
  if (!file) {
    return null;
  }
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

/**
 * State of the showcase recording of the DevOps Pipeline (SF_MOCK_SHOWCASE_FILE), or null
 * outside of it: the comments of its Pull Request and the statuses of its deployment actions.
 * The recording test rewrites the file as the Pull Request is merged, then deployed.
 */
function readShowcaseState() {
  const file = process.env.SF_MOCK_SHOWCASE_FILE;
  if (!file) {
    return null;
  }
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

const DOCS_SCENARIOS = {
  // Retry of a failed post-deployment action, as sfdx-hardis runs it: the action
  // succeeds, the command asks about the actions its failure stopped, and the
  // next one fails
  "hardis:project:action:run": async (send, askPrompt, sleep) => {
    const log = (logType, message, extra) =>
      send({ event: "commandLogLine", logType, message, ...(extra || {}) });
    const recovery = (readActionRecoveryOverlay() || {}).scenario || {
      prNumber: 1042,
      orgBranch: "integration",
      username: "deploy.user@mycompany.com.integ",
      gitUser: "Jane Doe",
      retryActionLabel: "Assign the sales managers to the Key Accounts group",
      nextActionLabel: "Recalculate the account scores once",
      nextActionError: "Apex class AccountScoreBach not found in the org",
    };
    const subCommand = async (command, ms, success = true) => {
      send({ event: "commandSubCommandStart", data: { command, cwd: "." } });
      await sleep(ms);
      send({ event: "commandSubCommandEnd", data: { command, success } });
    };
    log(
      "action",
      `Org branch ${recovery.orgBranch}, user ${recovery.username}`,
    );
    log(
      "action",
      `Running action ${recovery.retryActionLabel} of Pull Request #${recovery.prNumber} in ${recovery.orgBranch}...`,
    );
    await subCommand(
      "sf apex run --file scripts/apex/crew-leads-add-delivery-managers.apex",
      900,
    );
    log(
      "success",
      `[DeploymentActions] Action ${recovery.retryActionLabel} succeeded`,
    );
    const message =
      "2 action(s) were stopped by this failure. What do you want to do?";
    log("action", message, { isQuestion: true });
    await askPrompt({
      name: "value",
      type: "select",
      message,
      description: message,
      choices: [
        { title: "Run the next action only", value: "one" },
        { title: "Run all the next actions", value: "all" },
        { title: "Stop here", value: "none" },
      ],
    });
    log("log", "Run the next action only");
    log(
      "action",
      `Running action ${recovery.nextActionLabel} of Pull Request #${recovery.prNumber} in ${recovery.orgBranch}...`,
    );
    await sleep(600);
    log(
      "error",
      `[DeploymentActions] Action ${recovery.nextActionLabel} is not valid: ${recovery.nextActionError}`,
    );
    log("action", `Actions run in ${recovery.orgBranch}`);
    log(
      "table",
      JSON.stringify([
        {
          PR: `#${recovery.prNumber}`,
          Action: recovery.retryActionLabel,
          Status: "success",
        },
        {
          PR: `#${recovery.prNumber}`,
          Action: recovery.nextActionLabel,
          Status: "failed",
        },
      ]),
    );
    log(
      "error",
      `Action ${recovery.nextActionLabel} failed: ${recovery.nextActionError}`,
    );
  },
  // Mark as done of an action performed by hand
  "hardis:project:action:set-status": async (send, askPrompt, sleep) => {
    const log = (logType, message, extra) =>
      send({ event: "commandLogLine", logType, message, ...(extra || {}) });
    const recovery = (readActionRecoveryOverlay() || {}).scenario || {
      prNumber: 1042,
      orgBranch: "integration",
      username: "deploy.user@mycompany.com.integ",
      gitUser: "Jane Doe",
      closeActionLabel: "Add the deployment user to the Key Accounts group",
    };
    log(
      "action",
      `Recording the action of Pull Request #${recovery.prNumber} as done in ${recovery.orgBranch}...`,
    );
    await sleep(700);
    log(
      "success",
      `Action ${recovery.closeActionLabel} recorded as done in ${recovery.orgBranch}.`,
    );
    log(
      "action",
      `Not run in CI, then closed by hand by ${recovery.gitUser} (${recovery.username}) on 2026-10-03 14:05 UTC.`,
    );
  },
  "hardis:work:new": async (send, askPrompt, sleep) => {
    const log = (logType, message, extra) =>
      send({ event: "commandLogLine", logType, message, ...(extra || {}) });

    log(
      "action",
      "Creating a new User Story (dev or config) with SFDX Hardis CI/CD",
    );
    log("log", "When unsure, press ENTER to use the default value");
    send({
      event: "commandSubCommandStart",
      data: { command: "git stash", cwd: "." },
    });
    await sleep(400);
    send({
      event: "commandSubCommandEnd",
      data: { command: "git stash", success: true },
    });

    // hardis:work:new only asks when the project allows more than one target
    // branch: with a single one it says which it took and moves on
    if (DOCS_SCENARIO.targetBranches.length > 1) {
      log(
        "action",
        "What will be the target branch of your new User Story ? (the branch where you will make your Pull Request after the User Story is completed)",
        { isQuestion: true },
      );
      await askPrompt({
        name: "targetBranch",
        type: "select",
        message:
          "What will be the target branch of your new User Story ? (the branch where you will make your Pull Request after the User Story is completed)",
        choices: DOCS_SCENARIO.targetBranches,
      });
      log("log", DOCS_TARGET_BRANCH);
    } else {
      log(
        "action",
        `Automatically selected target branch is ${DOCS_TARGET_BRANCH}`,
      );
    }
    await sleep(150);

    // A project that declares branchPrefixChoices gets its own wording, which is
    // what the command shows: the universe carries them when it declares any
    const storyTypeChoices = DOCS_SCENARIO.branchPrefixChoices || [
      {
        title: "\u{1F3D7}️ Feature",
        value: "feature",
        description: "New feature, enhancement or configuration change",
      },
      {
        title: "\u{1F6E0}️ Fix",
        value: "fix",
        description: "Fix a defect found in an org",
      },
    ];
    log("action", "What type of User Story do you want to create?", {
      isQuestion: true,
    });
    await askPrompt({
      name: "storyType",
      type: "select",
      message: "What type of User Story do you want to create?",
      description:
        "Select the category of work that best describes your User Story",
      choices: storyTypeChoices,
    });
    log("log", storyTypeChoices[0].title);
    await sleep(150);

    log("action", "What is the name of your new User Story?", {
      isQuestion: true,
    });
    await askPrompt({
      name: "storyName",
      type: "text",
      message: "What is the name of your new User Story?",
      description:
        "Enter a descriptive name for your User Story. It becomes the name of your git branch, so avoid accents and special characters.",
      placeholder: `Ex: ${DOCS_SCENARIO.storyNameExample || DOCS_SCENARIO.storyName}`,
    });
    // What the user typed, which is what the branch is named after: the two
    // have to agree or the screenshot teaches a name that produces another branch
    log("log", DOCS_SCENARIO.storyNameExample || DOCS_SCENARIO.storyName);
    await sleep(150);

    log(
      "action",
      `Checking out latest version of branch integration from ${DOCS_REPO_URL}.git...`,
    );
    log("action", `Creating new branch ${DOCS_STORY_BRANCH}...`);
    send({
      event: "commandSubCommandStart",
      data: {
        command: `git checkout -b ${DOCS_STORY_BRANCH} --no-track origin/integration`,
        cwd: ".",
      },
    });
    await sleep(900);
    send({
      event: "commandSubCommandEnd",
      data: {
        command: `git checkout -b ${DOCS_STORY_BRANCH} --no-track origin/integration`,
        success: true,
      },
    });
    log("success", `Created and checked out git branch ${DOCS_STORY_BRANCH}`);
    await sleep(200);

    log("action", "Which Salesforce org do you want to work in?", {
      isQuestion: true,
    });
    await askPrompt({
      name: "orgType",
      type: "select",
      message: "Which Salesforce org do you want to work in?",
      description:
        "Choose the type of Salesforce org to use for your development work",
      choices: [
        {
          title: "\u{1F30E} Sandbox org with source tracking",
          value: "sandbox",
          description:
            "Work in a developer sandbox provided by your Release Manager",
        },
        {
          title: "\u{1FA90} Scratch org",
          value: "scratch",
          description:
            "Scratch orgs are configured on my project so I want to create or reuse one",
        },
        // Offered whenever a default org is set, which it is once a learner
        // has connected their orgs
        ...(DOCS_SCENARIO.currentOrgChoice
          ? [
              {
                title: `\u{1F60E} Current org ${DOCS_DEV_ORG_URL.replace(/^https:\/\//, "")}`,
                value: "currentOrg",
                description: `Use your default org with username ${DOCS_DEV_ORG_USER}`,
              },
            ]
          : []),
        {
          title: "\u{1F920} I'm hardcore, I don't need an org !",
          value: "noOrg",
          description: DOCS_SCENARIO.currentOrgChoice
            ? "Work with XML and sfdx-hardis configuration only, without a connected org"
            : "Work with XML and sfdx-hardis configuration only",
        },
      ],
    });
    // A universe whose contributors build in scratch orgs (the training) answers
    // with the scratch org list, the one hardis:work:new shows for that choice.
    // It has no sandbox initialization question, and it opens the org itself.
    if (DOCS_SCENARIO.devOrgType === "scratch") {
      log("log", "\u{1FA90} Scratch org");
      await sleep(150);

      log("action", `Select a scratch org for branch ${DOCS_STORY_BRANCH}`, {
        isQuestion: true,
      });
      await askPrompt({
        name: "scratchOrg",
        type: "select",
        message: `Select a scratch org for branch ${DOCS_STORY_BRANCH}`,
        description:
          "Choose whether to create a new scratch org or reuse an existing one",
        choices: [
          {
            title: "Create new scratch org",
            value: "newScratchOrg",
            description:
              "Generate a new scratch org; you'll be ready to work in a few minutes",
          },
          {
            title: "Reuse current org",
            value: "currentOrg",
            description: `Reuse current org ${DOCS_DEV_ORG_URL}. Beware of conflicts if others have merged changes.`,
          },
          ...DOCS_SCENARIO.devOrgs.map((org) => ({
            title: `Reuse scratch org ${org.value}`,
            value: org.value,
            description: org.title,
          })),
        ],
      });
      log(
        "action",
        `Selected scratch org ${DOCS_DEV_ORG_URL} with user ${DOCS_DEV_ORG_USER}`,
      );
      send({
        event: "commandSubCommandStart",
        data: {
          command: `sf config set target-org=${DOCS_DEV_ORG_USER}`,
          cwd: ".",
        },
      });
      await sleep(800);
      send({
        event: "commandSubCommandEnd",
        data: {
          command: `sf config set target-org=${DOCS_DEV_ORG_USER}`,
          success: true,
        },
      });
      log("action", "Opening scratch org in browser...");
      send({
        event: "commandSubCommandStart",
        data: { command: "sf org open", cwd: "." },
      });
      await sleep(800);
      send({
        event: "commandSubCommandEnd",
        data: { command: "sf org open", success: true },
      });
    } else {
      log("log", "\u{1F30E} Sandbox org with source tracking");
      await sleep(150);

      log(
        "action",
        `Select a sandbox org to work in branch ${DOCS_STORY_BRANCH}`,
        { isQuestion: true },
      );
      await askPrompt({
        name: "sandboxOrg",
        type: "select",
        message: `Select a sandbox org to work in branch ${DOCS_STORY_BRANCH}`,
        choices: [
          ...DOCS_SCENARIO.devOrgs,
          {
            title: "\u{1F517} Connect to another org",
            value: "other",
            description: "Authenticate to an org that is not in the list yet",
          },
        ],
      });
      log("log", DOCS_DEV_ORG_URL);
      await sleep(150);

      log(
        "action",
        `Setting ${DOCS_DEV_ORG_URL} (${DOCS_DEV_ORG_USER}) as default org...`,
      );
      send({
        event: "commandSubCommandStart",
        data: {
          command: `sf config set target-org=${DOCS_DEV_ORG_USER}`,
          cwd: ".",
        },
      });
      await sleep(1000);
      send({
        event: "commandSubCommandEnd",
        data: {
          command: `sf config set target-org=${DOCS_DEV_ORG_USER}`,
          success: true,
        },
      });

      // No sandbox initialization question: hardis:work:new only asks it when
      // the project sets offerSandboxInit, and neither fixture project does
      log(
        "action",
        `The metadata merged in ${DOCS_TARGET_BRANCH} is brought into your org by a backpromote, not by this command`,
      );
      await sleep(200);

      log(
        "action",
        `Do you want to open org ${DOCS_DEV_ORG_USER} in your browser?`,
        { isQuestion: true },
      );
      await askPrompt({
        name: "openOrg",
        type: "select",
        message: `Do you want to open org ${DOCS_DEV_ORG_USER} in your browser?`,
        choices: [
          { title: "✅ Yes", value: "yes" },
          { title: "❌ No", value: "no" },
        ],
      });
      log("log", "❌ No");
      await sleep(200);
    }

    log("action", `Ready to work in branch ${DOCS_STORY_BRANCH}`);
    log("log", `Use your default org with username ${DOCS_DEV_ORG_USER}`);
    log("log", `Your current org URL is ${DOCS_DEV_ORG_URL}`);
    await sleep(600);
  },

  "hardis:work:save": async (send, askPrompt, sleep) => {
    const log = (logType, message, extra) =>
      send({ event: "commandLogLine", logType, message, ...(extra || {}) });

    send({
      event: "commandSubCommandStart",
      data: { command: "git status --porcelain -b -u --null", cwd: "." },
    });
    await sleep(400);
    send({
      event: "commandSubCommandEnd",
      data: { command: "git status --porcelain -b -u --null", success: true },
    });
    log(
      "action",
      `Preparing Pull Request from branch ${DOCS_STORY_BRANCH} to ${DOCS_TARGET_BRANCH}`,
    );
    await sleep(150);

    log(
      "action",
      "Have you already committed the updated metadata you want to deploy?",
      { isQuestion: true },
    );
    await askPrompt({
      name: "commitReady",
      type: "select",
      message:
        "Have you already committed the updated metadata you want to deploy?",
      description:
        "Select your current state regarding git commits and metadata updates",
      choices: [
        {
          title:
            "\u{1F60E} Yes, my commit(s) are ready! I staged my files and created one or multiple commits.",
          value: "commitReady",
          description:
            "You have already pulled updates from your org (or locally updated the files), staged your files, and created a commit",
        },
        {
          title:
            "\u{1F610} No, please pull my latest updates from my org so I can commit my metadata",
          value: "pleasePull",
          description:
            "Pull latest updates from org so you can stage files and create your commit",
        },
        {
          title: "\u{1F631} What is a commit? What does pull mean? Help!",
          value: "help",
          description:
            "Don't panic, just click on the link that will appear in the console (CTRL + Click) and you'll learn!",
        },
      ],
    });
    log(
      "log",
      "\u{1F60E} Yes, my commit(s) are ready! I staged my files and created one or multiple commits.",
    );
    await sleep(200);

    log(
      "action",
      "Updating manifest/package.xml and manifest/destructiveChanges.xml using sfdx-git-delta...",
    );
    send({
      event: "commandSubCommandStart",
      data: {
        command: `sf sgd:source:delta --from ${DOCS_TARGET_BRANCH} --to ${DOCS_STORY_BRANCH} --ignore-whitespace --source-dir force-app --json`,
        cwd: ".",
      },
    });
    await sleep(1200);
    send({
      event: "commandSubCommandEnd",
      data: {
        command: `sf sgd:source:delta --from ${DOCS_TARGET_BRANCH} --to ${DOCS_STORY_BRANCH} --ignore-whitespace --source-dir force-app --json`,
        success: true,
      },
    });
    log(
      "log",
      `Calculating package.xml diff from [${DOCS_TARGET_BRANCH}] to [${DOCS_STORY_BRANCH} - commit]`,
    );
    log(
      "log",
      [
        "Delta package.xml diff to be merged within manifest/package.xml:",
        deltaPackageXml(),
      ].join("\n"),
    );
    send({
      event: "reportFile",
      file: "manifest/package.xml",
      title: `Git Delta package.xml (${DOCS_PACKAGE_MEMBER_COUNT})`,
      type: "report",
    });
    await sleep(250);

    log(
      "action",
      "Apply cleaning of references to destructivechanges (DestructiveChanges.xml: Remove source files mentioned in destructiveChanges.xml)...",
    );
    await sleep(400);
    log(
      "action",
      "Run cleaning command flowPositions (Flows: Replace all positions in AutoLayout Flows by 0 to simplify conflicts management) ...",
    );
    send({
      event: "commandSubCommandStart",
      data: { command: "sf hardis:project:clean:flowpositions", cwd: "." },
    });
    await sleep(700);
    send({
      event: "commandSubCommandEnd",
      data: {
        command: "sf hardis:project:clean:flowpositions",
        success: true,
      },
    });
    log("log", "Setting flows as Auto Layout and remove positions...");
    log("log", "Updated 1 flow to remove positions");
    await sleep(250);

    log(
      "action",
      `Do you want to push your commit(s) to the git server? (git push to remote git branch ${DOCS_STORY_BRANCH})`,
      { isQuestion: true },
    );
    await askPrompt({
      name: "pushCommits",
      type: "select",
      message: `Do you want to push your commit(s) to the git server? (git push to remote git branch ${DOCS_STORY_BRANCH})`,
      choices: [
        { title: "✅ Yes", value: "yes" },
        { title: "❌ No", value: "no" },
      ],
    });
    log("log", "✅ Yes");
    await sleep(200);

    log(
      "action",
      `Pushing commit(s) to remote branch origin/${DOCS_STORY_BRANCH}...`,
    );
    send({
      event: "commandSubCommandStart",
      data: {
        command: `git push --set-upstream origin ${DOCS_STORY_BRANCH}`,
        cwd: ".",
      },
    });
    await sleep(1000);
    send({
      event: "commandSubCommandEnd",
      data: {
        command: `git push --set-upstream origin ${DOCS_STORY_BRANCH}`,
        success: true,
      },
    });

    log(
      "action",
      `If your work is completed, create a Pull Request, otherwise push new commits to the ${DOCS_STORY_BRANCH} branch.`,
    );
    log(
      "log",
      `- Repository: ${DOCS_REPO_URL}\n- Source branch: ${DOCS_STORY_BRANCH}\n- Target branch: integration`,
    );
    log(
      "log",
      "When your Pull Request has been merged:\n- DO NOT REUSE THE SAME BRANCH\n- Use New User Story menu (sf hardis:work:new), even if you work in the same sandbox or scratch org \u{1F60A}",
    );
    // A project that manages its manual actions as deployment actions
    // (manualActionsMode: sfdxHardis) is sent to the DevOps Pipeline panel, and
    // gets no button for an external file
    log(
      "warning",
      DOCS_MANUAL_ACTIONS_IN_SFDX_HARDIS
        ? "Open the DevOps Pipeline panel to review and update the manual actions for your pull request."
        : `If you have pre-deployment or post-deployment manual actions, record them in ${DOCS_MANUAL_ACTIONS_URL}`,
    );
    send({
      event: "reportFile",
      file: `${DOCS_REPO_URL}/compare/integration...${encodeURIComponent(DOCS_STORY_BRANCH)}?expand=1`,
      title: "Create Pull Request",
      type: "actionUrl",
    });
    if (!DOCS_MANUAL_ACTIONS_IN_SFDX_HARDIS) {
      send({
        event: "reportFile",
        file: DOCS_MANUAL_ACTIONS_URL,
        title: "Update Manual Actions file",
        type: "actionUrl",
      });
    }
    send({
      event: "reportFile",
      file: "vscode-sfdx-hardis.showPipeline",
      title: "Update the Deployment Actions of your Pull Request",
      type: "actionCommand",
      commandArgs: [
        {
          focus: "deploymentActions",
          sourceBranch: DOCS_STORY_BRANCH,
          targetBranch: "integration",
        },
      ],
    });
    send({
      event: "reportFile",
      file: "https://sfdx-hardis.cloudity.com/salesforce-devops-publish-user-story/#create-merge-request",
      title: "View Pull Request documentation",
      type: "docUrl",
    });
    await sleep(600);
  },

  // A promotion branch (Beta), what the Create promotion button of the uat
  // window of the DevOps Pipeline runs. Replays the log lines, the two
  // questions and the report files of sf hardis:project:promotion:create, in
  // the order the command produces them (src/commands/hardis/project/promotion/
  // create.ts and promotionCreateUtils.ts of sfdx-hardis): the candidate table,
  // the selection to confirm, one cherry-pick that conflicts, the recommended
  // answer, and the run finishing with a prompt for a coding agent.
  "hardis:project:promotion:create": async (send, askPrompt, sleep) => {
    const log = (logType, message, extra) =>
      send({ event: "commandLogLine", logType, message, ...(extra || {}) });
    const question = async (prompt) => {
      log("action", prompt.message, { isQuestion: true });
      return askPrompt(prompt);
    };
    const subCommand = async (command, ms, success = true) => {
      send({ event: "commandSubCommandStart", data: { command, cwd: "." } });
      await sleep(ms);
      send({ event: "commandSubCommandEnd", data: { command, success } });
    };
    // The window of the base universe is the one of the promotion branches
    // documentation: four stories waiting in uat, PR 113 and PR 115 approved,
    // the scheduler written on top of the pricing story it is not promoted with
    const promo = {
      sourceBranch: "uat",
      targetBranch: "preprod",
      allowedSteps: "uat > preprod",
      branchName: "promotion/uat/preprod/2026-08-20-0930",
      candidates: [
        {
          number: 113,
          title: "CRM-1001 Renewal reminder emails",
          author: "lisa-chen",
          commit: "7c41ab9",
          date: "2026-08-10 14:12",
          branch: "feature/CRM-1001-renewal-reminder-emails",
        },
        {
          number: 114,
          title: "CRM-1008 Contract pricing rules",
          author: "sam-dubois",
          commit: "a91c0e4",
          date: "2026-08-11 09:40",
          branch: "feature/CRM-1008-contract-pricing-rules",
        },
        {
          number: 115,
          title: "CRM-1012 Service appointment scheduler",
          author: "sam-dubois",
          commit: "2f90d34",
          date: "2026-08-11 16:05",
          branch: "feature/CRM-1012-service-appointment-scheduler",
        },
        {
          number: 116,
          title: "CRM-1015 Territory assignment rules",
          author: "nadia-ferreira",
          commit: "c07e5b2",
          date: "2026-08-12 08:55",
          branch: "feature/CRM-1015-territory-assignment-rules",
        },
      ],
      selected: [113, 115],
      conflict: {
        number: 115,
        files: [
          "force-app/main/default/layouts/Contract-Contract Layout.layout-meta.xml",
          "force-app/main/default/permissionsets/Sales_Manager.permissionset-meta.xml",
        ],
      },
      pullRequestNumber: 130,
      pullRequestUrl: "https://github.com/mycompany/salesforce-crm/pull/130",
      candidatesReport: "hardis-report/promotion-candidates-2026-08-20-0930",
      promptReport:
        "hardis-report/promotion-conflicts-prompt-2026-08-20-0931.md",
      ...(DOCS_SCENARIO.promotionCreate || {}),
    };
    // The label the command gives a candidate everywhere: numbers, title,
    // author of the Pull Request, short SHA
    const labelOf = (c) =>
      `#${c.number} ${c.title} (${c.author}) [${c.commit}]`;
    const selectedCandidates = promo.candidates.filter((c) =>
      promo.selected.includes(c.number),
    );

    log(
      "log",
      `Promotion steps allowed by allowedPromotionSteps: ${promo.allowedSteps}`,
    );
    log("log", "Git provider connected: GitHub");
    await subCommand("git status --porcelain", 200);
    log(
      "action",
      `Listing the Pull Requests merged into ${promo.sourceBranch} and not yet promoted to ${promo.targetBranch}...`,
    );
    await subCommand(
      `git fetch origin ${promo.sourceBranch} ${promo.targetBranch}`,
      700,
    );
    await sleep(300);
    log(
      "table",
      JSON.stringify(
        promo.candidates.map((c) => ({
          "Pull Requests": `#${c.number}`,
          Title: c.title,
          Author: c.author,
          Commit: c.commit,
          Date: c.date,
          "Already promoted by": "",
        })),
      ),
    );
    send({
      event: "reportFile",
      file: `${promo.candidatesReport}.csv`,
      title: `Pull Requests waiting for promotion from ${promo.sourceBranch} to ${promo.targetBranch} (CSV)`,
      type: "report",
    });
    send({
      event: "reportFile",
      file: `${promo.candidatesReport}.xlsx`,
      title: `Pull Requests waiting for promotion from ${promo.sourceBranch} to ${promo.targetBranch} (XLSX)`,
      type: "report",
    });
    await sleep(300);

    // Newest first in the prompt, the stories the panel ticked already selected
    await question({
      name: "pullRequests",
      type: "multiselect",
      message:
        "Select the Pull Requests to carry in the promotion branch (space to select, enter to confirm)",
      description:
        "Select the Pull Requests to carry in the promotion branch (space to select, enter to confirm)",
      choices: [...promo.candidates].reverse().map((c) => ({
        title: labelOf(c),
        value: c.commit,
        description: c.branch,
      })),
      initial: selectedCandidates.map((c) => c.commit),
    });
    log("log", selectedCandidates.map((c) => `#${c.number}`).join(", "));
    log(
      "action",
      `${selectedCandidates.length} Pull Request(s) selected for the promotion`,
    );
    await sleep(200);

    log(
      "action",
      `Creating promotion branch ${promo.branchName} from origin/${promo.targetBranch}...`,
    );
    await subCommand(
      `git checkout -b ${promo.branchName} origin/${promo.targetBranch}`,
      600,
    );
    for (const candidate of selectedCandidates) {
      log("action", `Cherry-picking ${labelOf(candidate)}...`);
      const conflicts = candidate.number === promo.conflict.number;
      await subCommand(
        `git cherry-pick -x ${candidate.commit}`,
        700,
        !conflicts,
      );
      if (!conflicts) {
        continue;
      }
      log(
        "warning",
        `Cherry-pick of ${labelOf(candidate)} conflicts. This User Story probably depends on another one that is not part of the promotion. Conflicting files:\n${promo.conflict.files.join("\n")}`,
      );
      await question({
        name: "conflict",
        type: "select",
        message: `What do you want to do with ${labelOf(candidate)}?`,
        description: `What do you want to do with ${labelOf(candidate)}?`,
        choices: [
          {
            title:
              "Recommended: commit this User Story and every following conflict with their conflict markers, without asking again",
            value: "commit-with-markers-all",
            description:
              "The promotion is assembled in one go, then a coding agent solves every conflict at once: copy the prompt from the Pull Request description (also saved in hardis-report/) and paste it to Claude Code, Codex, Copilot... This is the recommended way, as a promotion window usually conflicts on the same files story after story.",
          },
          // Same order as sfdx-hardis: the recommended answer, the same for this story only,
          // solving it now, leaving it out, the risky ones, undoing everything
          {
            title:
              "Commit this User Story anyway, with its conflict markers, to solve them later on the branch (by hand or with a coding agent)",
            value: "commit-with-markers",
          },
          {
            title: "Solve the conflicts of this User Story now, then continue",
            value: "solve-now",
            description:
              "The command lists the conflicting files, and opens them when it runs in VS Code. Solve them, save, then come back to this prompt: the command checks that no marker is left and continues the promotion.",
          },
          {
            title: "Leave this User Story out of the promotion and continue",
            value: "skip",
          },
          {
            title:
              "Keep the source branch version of the conflicting lines (risky)",
            value: "take-source",
            description: TAKE_SOURCE_HELP,
          },
          {
            title:
              "Keep the source branch version for this conflict and every following one, without asking again (risky)",
            value: "take-source-all",
            description: TAKE_SOURCE_HELP,
          },
          { title: "Stop and undo the promotion branch", value: "abort" },
        ],
      });
      log("log", "commit-with-markers-all");
      log("action", "Conflict handling: commit-with-markers-all");
      await subCommand("git add -A", 200);
      log(
        "log",
        "Git hooks skipped for this commit: it holds conflict markers on purpose, to be solved on the promotion branch",
      );
      await subCommand(
        'git -c core.hooksPath="/tmp/sfdx-hardis-no-git-hooks" -c core.editor=true cherry-pick --continue',
        400,
      );
      log(
        "warning",
        `${labelOf(candidate)} committed with conflict markers in: ${promo.conflict.files.join(", ")}. Solve them on the branch before merging`,
      );
    }

    log("action", `Pushing promotion branch ${promo.branchName}...`);
    await subCommand(`git push -u origin ${promo.branchName}`, 900);
    log(
      "action",
      `Creating the Pull Request from ${promo.branchName} to ${promo.targetBranch}...`,
    );
    await sleep(700);
    log("success", `Promotion Pull Request created: ${promo.pullRequestUrl}`);
    log(
      "success",
      `Promotion branch ${promo.branchName} assembled with ${selectedCandidates.length} User Story(ies): ${selectedCandidates.map((c) => `#${c.number}`).join(", ")}`,
    );
    log(
      "warning",
      `1 User Story(ies) carry conflict markers to solve before the Pull Request can be merged: ${promo.conflict.files.join(", ")}`,
    );
    log(
      "warning",
      `A prompt to solve the committed conflicts with a coding agent (Claude Code, Codex, Copilot...) is saved in ${promo.promptReport} and embedded in the Pull Request description`,
    );
    send({
      event: "reportFile",
      file: promo.promptReport,
      title: "Prompt for a coding agent to solve the promotion conflicts",
      type: "report",
    });
    send({
      event: "reportFile",
      file: promo.pullRequestUrl,
      title: "Open the promotion Pull Request",
      type: "actionUrl",
    });
    await sleep(600);
  },

  // CI authentication of a major branch, what the DevOps Pipeline gear menu >
  // Add/Configure Org runs. Replays the questions, log lines and report files of
  // sf hardis:project:configure:auth in the order the command asks them, as it
  // runs once VS Code has relaunched it with the chosen org as default org. The
  // two values it prints are fake, in the shape of the real ones.
  "hardis:project:configure:auth": async (send, askPrompt, sleep) => {
    const log = (logType, message, extra) =>
      send({ event: "commandLogLine", logType, message, ...(extra || {}) });
    const question = async (prompt) => {
      log("action", prompt.message, { isQuestion: true });
      return askPrompt(prompt);
    };
    const subCommand = async (command, ms) => {
      send({ event: "commandSubCommandStart", data: { command, cwd: "." } });
      await sleep(ms);
      send({
        event: "commandSubCommandEnd",
        data: { command, success: true },
      });
    };
    const auth = {
      branchName: "integration",
      orgAlias: "INTEGRATION",
      remoteBranches: ["integration", "main", "preprod", "uat"],
      mergeTargets: ["uat"],
      contactEmail: "release.manager@mycompany.com",
      ...(DOCS_SCENARIO.authConfig || {}),
    };
    const orgs = universeValue("orgs", DOCS_ORGS);
    const byUrl = (a, b) =>
      (a.instanceUrl || "").localeCompare(b.instanceUrl || "");
    const orgList = [
      ...[...(orgs.scratchOrgs || [])].sort(byUrl),
      ...[...(orgs.nonScratchOrgs || [])].sort(byUrl),
    ];
    // A universe can configure an org its other screens do not list yet (the
    // training configures helios-preprod, which joins the pipeline in Level 3)
    if (auth.org && !orgList.some((o) => o.username === auth.org.username)) {
      orgList.push(auth.org);
    }
    const org = orgList.find((o) => o.alias === auth.orgAlias) || orgList[0];
    const branch = auth.branchName;
    const upper = branch.toUpperCase();
    const branchConfigFile = `./config/branches/.sfdx-hardis.${branch}.yml`;
    const keyFile = `config/branches/.jwt/${branch}.key`;
    const consumerKey =
      "3MVG9Rd3qC6oMalVq8Hk2vT0bXa1cLmNpQrStUvWxYz4AbCdEfGhIjKlMnOpQrStUvWxYz0123456789AbCdEfGhIjKlMnOpQrStUvWxYz01234567";
    const decryptionKey = "7f3a9c1e5b2d8f4a6c0e9b7d3f1a5c8e"; // gitleaks:allow (fake value of a mocked command)

    log(
      "action",
      "This command will configure the authentication between a git branch and a Salesforce org.",
    );
    log("action", "Listing your authenticated orgs...");
    await sleep(300);
    await question({
      name: "org",
      type: "select",
      message:
        "Please select or login into the org you want to configure the SF CLI Authentication",
      description:
        "Choose a Salesforce org from the list of authenticated orgs",
      choices: [
        {
          title: "\u{1F30D} Login to another org",
          value: "other",
          description:
            "Connect in Web Browser to a Sandbox, a Production Org, a Dev Org or a Scratch Org",
        },
        ...orgList.map((o) => ({
          title: `${o.instanceUrl.replace("https://", "")} (${o.alias})`,
          // The org the scenario configures answers to a fixed value, so the
          // test can pick it without knowing the universe's usernames
          value: o === org ? "configuredOrg" : o.username,
          description:
            `Connected with ${o.username}` +
            (o.devHubUsername ? ` (Hub: ${o.devHubUsername})` : ""),
        })),
        {
          title:
            "\u{1F631} I already authenticated my org but I don't see it !",
          value: "clearCache",
          description:
            "It might be a sfdx-hardis cache issue, reset it and try again !",
        },
        {
          title: "❌ Cancel",
          value: "cancel",
          description: "Get out of here \u{1F60A}",
        },
      ],
    });
    log("log", `${org.instanceUrl.replace("https://", "")} (${org.alias})`);
    log("action", `Selected Org ${org.username} - ${org.instanceUrl}`);
    await subCommand(`sf config set target-org=${org.username}`, 500);
    log(
      "action",
      `Checking if the org username has changed from ${org.username}...`,
    );
    await subCommand("sf config get target-org", 300);

    await question({
      name: "branchName",
      type: "select",
      message:
        "What is the name of the git branch you want to configure Automated CI/CD deployments from?",
      description: "Enter the git branch name for this org configuration",
      placeholder: "Select the git branch name",
      choices: auth.remoteBranches.map((b) => ({ title: b, value: b })),
    });
    log("log", branch);
    await sleep(150);

    await question({
      name: "instanceUrl",
      type: "select",
      message: `What is the base URL or domain or the org you want to connect to, as ${branch} related org ?`,
      description:
        "Select the Salesforce environment type or specify a custom URL for authentication",
      choices: [
        {
          title: `♻️ ${org.instanceUrl}`,
          value: org.instanceUrl,
          description: "Your current default org",
        },
        {
          title:
            "\u{1F4DD} Custom login URL (Sandbox, DevHub or Production Org)",
          value: "custom",
          description:
            "Recommended option \u{1F60A} Example: https://myclient--preprod.sandbox.lightning.force.com/",
        },
        {
          title: "\u{1F9EA} Sandbox or Scratch org (test.salesforce.com)",
          value: "https://test.salesforce.com",
          description:
            "The org I want to connect is a sandbox or a scratch org",
        },
        {
          title:
            "☢️ Other: Dev org, Production org or DevHub org (login.salesforce.com)",
          value: "https://login.salesforce.com",
          description: "The org I want to connect is NOT a sandbox",
        },
      ],
    });
    const instanceUrl = org.loginUrl || "https://test.salesforce.com";
    log("log", instanceUrl);
    await sleep(150);

    await question({
      name: "mergeTargets",
      type: "multiselect",
      message: `What are the target git branches that ${branch} will be able to merge in? (very often a single target branch to select)`,
      description:
        "Select the git branches that this branch will be able to merge in (for example, integration can merge into uat, and preprod can merge into main)",
      placeholder: "Select the target git branches",
      choices: auth.remoteBranches.map((b) => ({ title: b, value: b })),
      initial: auth.mergeTargets,
    });
    log("log", auth.mergeTargets.join(", "));
    await sleep(150);

    await question({
      name: "username",
      type: "text",
      message:
        "What is the Salesforce username that will be used for deployments by CI server ? Example: admin.sfdx@myclient.com",
      description: "Enter the Salesforce username for this configuration",
      placeholder: "Ex: admin.sfdx@myclient.com",
      initial: org.username,
    });
    log("log", org.username);
    send({
      event: "reportFile",
      file: branchConfigFile,
      title: `Updated ${branch} config file`,
      type: "report",
    });
    await sleep(150);

    await question({
      name: "certSource",
      type: "select",
      message: "How do you want to provide the SSL certificate?",
      description:
        "Choose between generating a self-signed certificate (default) or using your own CA-signed certificate.",
      choices: [
        {
          title: "Generate a self-signed certificate (default)",
          value: "selfSigned",
          description:
            "sfdx-hardis generates the key pair, the certificate, and deploys the External Client App for you.",
        },
        {
          title:
            "Use a CA-signed certificate I already have (manual External Client App creation)",
          value: "caSigned",
          description:
            "You will create the External Client App manually in Setup; sfdx-hardis only collects the values for CI/CD variables.",
        },
      ],
    });
    log("log", "Generate a self-signed certificate (default)");
    log("action", "Generating SSL certificate...");
    await subCommand(
      'openssl req -nodes -newkey rsa:2048 -keyout server.key -out server.csr -subj "/C=GB/ST=Paris/L=Paris/O=Hardis Group/OU=sfdx-hardis/CN=hardis-group.com"',
      700,
    );
    await subCommand(
      "openssl x509 -req -sha256 -days 3650 -in server.csr -signkey server.key -out server.crt",
      500,
    );
    send({
      event: "reportFile",
      file: keyFile,
      title: `Encrypted SSL certificate key for branch ${branch}`,
      type: "report",
    });

    await question({
      name: "createApp",
      type: "confirm",
      message:
        "Do you want sfdx-hardis to configure the SF CLI External Client App or Connected App on your org ?",
      description:
        "Creates a Connected App required for CI/CD authentication. Choose yes if you are unsure.",
      initial: true,
    });
    log("log", "✅ Yes");
    await sleep(150);

    await question({
      name: "certStorage",
      type: "select",
      message: "Which JWT certificate storage mode do you want?",
      description:
        "Choose how the encrypted JWT certificate key should be stored for CI/CD authentication.",
      choices: [
        {
          title:
            "ClientId + decryption key as secret variables + encrypted certificate as file (default)",
          value: "file",
          description:
            "Keep current behavior: store clientId and decryption key as variables, and encrypted certificate as a local file.",
        },
        {
          title:
            "ClientId + decryption key + encrypted certificate as secret variables",
          value: "variable",
          description:
            "Store clientId, decryption key, and encrypted certificate as CI/CD secret variables (recommended for fully secret-based auth).",
        },
      ],
    });
    log(
      "log",
      "ClientId + decryption key as secret variables + encrypted certificate as file (default)",
    );

    log(
      "action",
      "Please configure both below variables in your CI/CD platform.",
    );
    log(
      "log",
      `- Variable: SFDX_CLIENT_ID_${upper}\n- Value: <copy>${consumerKey}</copy>`,
    );
    log(
      "log",
      `- Variable: SFDX_CLIENT_KEY_${upper}\n- Value: <copy>${decryptionKey}</copy>`,
    );
    log(
      "log",
      "Help to configure CI/CD variables: https://sfdx-hardis.cloudity.com/salesforce-devops-setup-auth/",
    );
    log(
      "warning",
      `If you are using GitHub or Azure, you also need to manually add references to SFDX_CLIENT_ID_${upper} and SFDX_CLIENT_KEY_${upper} in your pipeline YAML definition file (.github/workflows/*.yml or azure-pipelines-*.yml).`,
    );
    send({
      event: "reportFile",
      file: "https://sfdx-hardis.cloudity.com/salesforce-devops-setup-auth/",
      title: "Help to configure CI variables",
      type: "docUrl",
    });
    await question({
      name: "variablesSet",
      type: "confirm",
      message:
        "Please confirm when variables have been set (copy the variable names and values in the section above)",
      description:
        "Confirm when you have configured the required CI/CD environment variables in your deployment platform",
    });
    log("log", "✅ Yes");

    const appName = `sfdxhardis${branch
      .replace(/[^a-zA-Z0-9]/g, "_")
      .toLowerCase()
      .replace(/_+/g, "_")
      .substring(0, 20)}`;
    await question({
      name: "appName",
      type: "text",
      message: "How would you like to name the External Client App?",
      description:
        "Name for the External Client App that will be created in your Salesforce org",
      placeholder: "Ex: sfdx_hardis",
      initial: appName,
    });
    log("log", appName);
    await question({
      name: "contactEmail",
      type: "text",
      message:
        "Enter a contact email for the External Client App (ex: teoman.sertcelik@gmail.com)",
      initial: auth.contactEmail,
    });
    log("log", auth.contactEmail);
    await question({
      name: "profile",
      type: "select",
      message:
        "What profile will be pre-authorized for the External Client App ? (ex: System Administrator)",
      choices: [
        { title: "System Administrator", value: "System Administrator" },
        { title: "Standard User", value: "Standard User" },
      ],
    });
    log("log", "System Administrator");

    log(
      "action",
      `Deploying External Client App ${appName} into target org ${org.username} ...`,
    );
    log(
      "log",
      `External Client App metadata files:\n- externalClientApps/${appName}.eca-meta.xml\n- extlClntAppOauthSettings/${appName}OAuthSettings.ecaOauth-meta.xml\n- extlClntAppGlobalOauthSets/${appName}GlblOAuth.ecaGlblOauth-meta.xml (certificate and consumer key hidden)\n- extlClntAppPolicies/${appName}_defaultPolicy.ecaPlcy-meta.xml\n- extlClntAppOauthPolicies/${appName}OAuthSettings_defaultPolicy.ecaOauthPlcy-meta.xml`,
    );
    await subCommand(
      `sf project deploy start --metadata-dir "/tmp/sfdx-hardis-eca" --wait 120 --test-level NoTestRun --api-version 64.0 --target-org ${org.username} --json`,
      1500,
    );
    log("action", `Successfully deployed ${appName} External Client App`);
    log(
      "action",
      `Branch ${branch} successfully configured for authentication!`,
    );
    log(
      "warning",
      "Make sure you have set the environment variables in your CI/CD platform",
    );
    log(
      "warning",
      "Don't forget to commit the sfdx-hardis config file and the encrypted certificated key in git!",
    );
    await sleep(600);
  },

  // Productivity command example (docs/assets/images/ProductivityCommands.png):
  // replay of a real `sf hardis:org:user:activateinvalid` run (reactivation of
  // sandbox users whose email was suffixed with .invalid by a refresh),
  // anonymized
  // Connecting an org, which is what the Orgs Manager "Add org" button runs.
  // The alias question is the point of this scenario: the default is built from
  // the org address, and on a fresh Developer Edition that address is a random
  // string, so the name has to be typed rather than accepted.
  "hardis:org:select": async (send, askPrompt, sleep) => {
    const log = (logType, message, extra) =>
      send({ event: "commandLogLine", logType, message, ...(extra || {}) });

    log("action", "Please select the org you want to connect");
    await sleep(400);
    await askPrompt({
      name: "orgSelect",
      type: "select",
      message: "Please select an org",
      description: "Pick an org you already connected, or connect a new one",
      choices: [
        { title: "Connect to another org", value: "connectOrg" },
        {
          title: "helios-dev",
          value: "helios-dev",
          description: "helios.deploy+helios-dev@heliostraining.invalid",
        },
      ],
    });
    log("log", "Connect to another org");
    await sleep(300);

    log("action", "Authenticating using web login");
    log("log", "Please login in the open web browser");
    await sleep(900);
    log(
      "other",
      "Successfully logged to https://orgfarm-9f2a1c7e4b-dev-ed.develop.my.salesforce.com",
    );
    await sleep(300);

    log("action", "What name do you want to give this org?", {
      isQuestion: true,
    });
    await askPrompt({
      name: "alias",
      type: "text",
      message: "What name do you want to give this org?",
      description:
        "This alias replaces the long username in every list and every command. Keep the suggestion or type your own.",
      initial: "orgfarm-9f2a1c7e4b",
    });
    log("log", "helios-dev");
    await sleep(200);

    log("action", "Naming the org helios-dev");
    log(
      "success",
      "Org helios.deploy+helios-dev@heliostraining.invalid is now known as helios-dev",
    );
    await sleep(200);
  },

  "hardis:org:user:activateinvalid": async (send, askPrompt, sleep) => {
    const log = (logType, message, extra) =>
      send({ event: "commandLogLine", logType, message, ...(extra || {}) });
    const invalidUsers = [
      ["Alex Martin", "alex.martin@mycompany.com"],
      ["Amelia Clark", "amelia.clark@mycompany.com"],
      ["Bruno Keller", "bruno.keller@mycompany.com"],
      ["Carla Mendes", "carla.mendes@mycompany.com"],
      ["David Osei", "david.osei@mycompany.com"],
      ["Elena Petrova", "elena.petrova@mycompany.com"],
      ["Farid Haddad", "farid.haddad@mycompany.com"],
      ["Grace Wong", "grace.wong@mycompany.com"],
      ["Hugo Fernandez", "hugo.fernandez@mycompany.com"],
      ["Ines Laurent", "ines.laurent@mycompany.com"],
      ["Lisa Chen", "lisa.chen@mycompany.com"],
      ["Sam Dubois", "sam.dubois@mycompany.com"],
    ];

    log("action", "Querying User records with email ending with .invalid...");
    log(
      "log",
      "[BulkApiV2] SELECT Id,Name,Username,Email,ProfileId FROM User WHERE Email LIKE '%.invalid' and IsActive=true",
    );
    await sleep(600);
    log("log", "[BulkApiV2] Bulk Query completed with 23 results.");
    await sleep(200);

    log(
      "action",
      "Do you want to replace invalid mails by valid mails for all 23 found users in org deploy.user@mycompany.com.uat?",
      { isQuestion: true },
    );
    await askPrompt({
      name: "confirmSelect",
      type: "select",
      message:
        "Do you want to replace invalid mails by valid mails for all 23 found users in org deploy.user@mycompany.com.uat?",
      description:
        "Choose whether to update email addresses for all found users or select specific ones",
      choices: [
        { title: "Yes, all 23 users", value: "all" },
        {
          title: "No, I want to manually select by profile(s)",
          value: "selectProfiles",
        },
        { title: "No, I want to manually select user(s)", value: "select" },
      ],
    });
    log("log", "No, I want to manually select user(s)");
    await sleep(200);

    log(
      "action",
      "Please select users that you want to remove the .invalid from emails",
      { isQuestion: true },
    );
    const selectedUsersResponse = await askPrompt({
      name: "selectUsers",
      type: "multiselect",
      message:
        "Please select users that you want to remove the .invalid from emails",
      description:
        "Choose specific users to reactivate by removing .invalid suffix from their email addresses",
      choices: invalidUsers.map(([name, email]) => ({
        title: `${name} - ${email}.invalid`,
        value: email,
      })),
    });
    const selectedEmails =
      (selectedUsersResponse &&
        selectedUsersResponse[0] &&
        selectedUsersResponse[0].selectUsers) ||
      invalidUsers.slice(0, 7).map(([, email]) => email);
    log(
      "log",
      invalidUsers
        .filter(([, email]) => selectedEmails.includes(email))
        .map(([name, email]) => `${name} - ${email}.invalid`)
        .join("\n"),
    );
    await sleep(200);

    log("action", `Reactivating ${selectedEmails.length} user(s)...`);
    log(
      "log",
      `[BulkApiV2] Bulk UPDATE on ${selectedEmails.length} records of object User`,
    );
    await sleep(900);
    log(
      "log",
      `[BulkApiV2] Bulk UPDATE on User completed.\n- Success: ${selectedEmails.length} records\n- Failed: 0 records\n- Unprocessed: 0 records`,
    );
    await sleep(200);

    log(
      "action",
      `Results of the reactivation of ${selectedEmails.length} users by removing the .invalid from their email`,
    );
    log(
      "table",
      JSON.stringify(
        selectedEmails.map((email, index) => ({
          Id: "0055f00000AbCd" + String(index + 1).padStart(2, "0") + "AAB",
          Email: email,
        })),
      ),
    );
    send({
      event: "reportFile",
      file: "hardis-report/reactivated-users-2026-08-20.csv",
      title: "Reactivated users (CSV)",
      type: "report",
    });
    send({
      event: "reportFile",
      file: "hardis-report/reactivated-users-2026-08-20.xlsx",
      title: "Reactivated users (XLSX)",
      type: "report",
    });
    log(
      "success",
      `${selectedEmails.length} users have been reactivated by removing the .invalid from their email`,
    );
    await sleep(400);
  },

  // Package installation (docs/assets/images/animation-install-packages.gif):
  // replay of a real `sf hardis:package:install` run launched from the
  // Installed Packages workbench, with an invented successful ending. The
  // package list shows popular AppExchange apps; the installed package (DLRS)
  // is really written into the workspace .sfdx-hardis.yml so the Installed
  // Packages panel shows it after a refresh.
  "hardis:package:install": async (send, askPrompt, sleep) => {
    const log = (logType, message, extra) =>
      send({ event: "commandLogLine", logType, message, ...(extra || {}) });
    const packageChoices = [
      "Conga Composer",
      "DocuSign eSignature for Salesforce",
      "Declarative Lookup Rollup Summaries Tool",
      "Dynamic Flow Progress",
      "FormAssembly",
      "Nonprofit Success Pack",
      "Salesforce CPQ",
      "Salesforce Maps",
    ].map((name) => ({
      title: `${name} - AppExchange`,
      value: name,
    }));
    packageChoices.push({ title: "Other", value: "other" });

    log(
      "action",
      "Please select the package you want to install on org deploy.user@mycompany.com.integ",
      { isQuestion: true },
    );
    await askPrompt({
      name: "selectPackage",
      type: "select",
      message:
        "Please select the package you want to install on org deploy.user@mycompany.com.integ",
      description: "Choose which package to install from the available list",
      choices: packageChoices,
    });
    log("log", "Other");
    await sleep(200);

    log(
      "action",
      "What is the id of the Package Version to install ? (starting with 04t)",
      { isQuestion: true },
    );
    await askPrompt({
      name: "packageVersionId",
      type: "text",
      message:
        "What is the id of the Package Version to install ? (starting with 04t)\nYou can find it using tooling api request Select Id,SubscriberPackage.Name,SubscriberPackageVersionId from InstalledSubscriberPackage",
      description:
        "Enter the package version ID for the package you want to install",
      placeholder: "Ex: 04t1t000003VYzRAAW",
    });
    log("log", "04t5p000001BlVPAA0");
    await sleep(200);

    log(
      "action",
      "Enter the password for this package (leave empty if package is not protected by a password)",
      { isQuestion: true },
    );
    await askPrompt({
      name: "installationKey",
      type: "text",
      message:
        "Enter the password for this package (leave empty if package is not protected by a password)",
      description:
        "Provide the installation password if the package is protected",
      placeholder: "Ex: MyPassword123",
    });
    await sleep(200);

    log("action", "Listing packages installed on current org...");
    send({
      event: "commandSubCommandStart",
      data: { command: "sf package installed list --json", cwd: "." },
    });
    await sleep(800);
    send({
      event: "commandSubCommandEnd",
      data: { command: "sf package installed list --json", success: true },
    });

    log("action", "Installing package 04t5p000001BlVPAA0...");
    send({
      event: "commandSubCommandStart",
      data: {
        command:
          "sf package install --package 04t5p000001BlVPAA0 --no-prompt --security-type AdminsOnly --wait 60 --json",
        cwd: ".",
      },
    });
    await sleep(3500);
    send({
      event: "commandSubCommandEnd",
      data: {
        command:
          "sf package install --package 04t5p000001BlVPAA0 --no-prompt --security-type AdminsOnly --wait 60 --json",
        success: true,
      },
    });
    log(
      "success",
      "Package Declarative Lookup Rollup Summaries Tool (04t5p000001BlVPAA0) has been installed on org deploy.user@mycompany.com.integ",
    );
    await sleep(300);

    log(
      "action",
      "Please select packages to add to your project configuration",
      { isQuestion: true },
    );
    await askPrompt({
      name: "packagesToConfig",
      type: "multiselect",
      message: "Please select packages to add to your project configuration",
      description:
        "Select packages to add to your project configuration for automatic installation during scratch org creation and/or deployments",
      choices: [
        {
          title: "Declarative Lookup Rollup Summaries Tool (2.23.0.12)",
          value: "dlrs",
        },
      ],
    });
    log("log", "☑ Declarative Lookup Rollup Summaries Tool (2.23.0.12)");
    await sleep(200);

    log(
      "action",
      "Please select the install configuration for Declarative Lookup Rollup Summaries Tool",
      { isQuestion: true },
    );
    await askPrompt({
      name: "installConfig",
      type: "select",
      message:
        "Please select the install configuration for Declarative Lookup Rollup Summaries Tool",
      description:
        "Configure how this package should be automatically installed during CI/CD operations",
      choices: [
        {
          title:
            "Deploy automatically Declarative Lookup Rollup Summaries Tool on integration/production orgs only",
          value: "deploy",
        },
        {
          title:
            "Install automatically Declarative Lookup Rollup Summaries Tool on scratch orgs only",
          value: "scratch",
        },
        {
          title:
            "Both: Install & deploy automatically Declarative Lookup Rollup Summaries Tool",
          value: "scratch-deploy",
        },
        {
          title:
            "Do not configure Declarative Lookup Rollup Summaries Tool installation / deployment",
          value: "none",
        },
      ],
    });
    log(
      "log",
      "Both: Install & deploy automatically Declarative Lookup Rollup Summaries Tool",
    );
    await sleep(200);

    // Register the package in the workspace .sfdx-hardis.yml, like the real
    // command: the Installed Packages panel then shows it after a refresh
    try {
      const yaml = require(
        path.join(process.env.SF_MOCK_NODE_MODULES || "", "js-yaml"),
      );
      const configFile = path.join(process.cwd(), ".sfdx-hardis.yml");
      const config = yaml.load(fs.readFileSync(configFile, "utf8")) || {};
      config.installedPackages = (config.installedPackages || []).concat([
        {
          Id: "0A35f000000TN2ECAW",
          SubscriberPackageId: "0333X000000DlrsQAC",
          SubscriberPackageName: "Declarative Lookup Rollup Summaries Tool",
          SubscriberPackageNamespace: "dlrs",
          SubscriberPackageVersionId: "04t5p000001BlVPAA0",
          SubscriberPackageVersionName: "DLRS Winter 26",
          SubscriberPackageVersionNumber: "2.23.0.12",
          installOnScratchOrgs: true,
          installDuringDeployments: true,
        },
      ]);
      fs.writeFileSync(configFile, yaml.dump(config));
    } catch (e) {
      logInvocation({ event: "configWriteFailed", error: String(e) });
    }

    log(
      "action",
      "Updated package configuration in .sfdx-hardis.yml config file",
    );
    send({
      event: "reportFile",
      file: ".sfdx-hardis.yml#installedPackages",
      title: "Package config in .sfdx-hardis.yml",
      type: "report",
    });
    await sleep(500);
  },
};

main().then(
  (code) => process.exit(code),
  (err) => {
    console.error("sf-mock failed: " + (err && err.message));
    process.exit(1);
  },
);
