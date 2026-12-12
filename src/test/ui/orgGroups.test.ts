import * as assert from "assert";
import * as vscode from "vscode";
import { t } from "../../i18n/i18n";
import { CacheManager } from "../../utils/cache-manager";
import {
  emptyOrgGroupsState,
  ORG_GROUPS_PREF,
  OrgGroupsState,
} from "../../utils/orgGroupsUtils";
import { listAllOrgs } from "../../utils/orgUtils";
import {
  activateExtension,
  openFreshPanel,
  readMockLog,
  recordSentMessages,
  waitFor,
  waitForPanelLoaded,
} from "./uiTestUtils";

/**
 * UI integration tests of the org groups of the Orgs Manager panel, against the
 * mocked sf CLI. The docs profile is forced so `sf org list` answers the full
 * MyCompany universe (production + sandboxes + a scratch org with its Dev Hub)
 * instead of the single sandbox of the ordinary test profile.
 *
 * The webview DOM is not reachable from the extension host: the tests drive the
 * extension side of the panel (group state persisted, rows decorated, messages
 * answered) the way the LWC does.
 */

const LWC_ID = "s-org-manager";
const SHOW_COMMAND = "vscode-sfdx-hardis.openOrgsManager";

const PRODUCTION = "deploy.user@mycompany.com";
const PREPROD = "deploy.user@mycompany.com.preprod";
const UAT = "deploy.user@mycompany.com.uat";
const SCRATCH = "test-9k2mfhqz1x8s@example.com";

suite("Orgs Manager org groups UI tests", function () {
  let panelManager: any;
  let panel: any;

  suiteSetup(async function () {
    // The spawned sf mock inherits the extension host environment: the docs
    // profile serves the full org universe needed by the suggestion tests
    process.env.SF_MOCK_PROFILE = "docs";
    const api = await activateExtension();
    panelManager = api.getLwcPanelManager();
    // `sf org list` promises started at activation, before the profile was
    // set, are joined by the command deduplication and would serve the single
    // org of the ordinary profile: drain them until the docs universe answers
    await waitFor(
      async () => ((await listAllOrgs(false, false, true)).length > 3 ? true : null),
      30000,
      "the docs org universe to be served",
    );
  });

  suiteTeardown(async function () {
    delete process.env.SF_MOCK_PROFILE;
    await CacheManager.setPreference(ORG_GROUPS_PREF, undefined);
    panelManager?.disposePanel(LWC_ID);
  });

  setup(async function () {
    await CacheManager.setPreference(ORG_GROUPS_PREF, undefined);
  });

  function storedState(): OrgGroupsState | undefined {
    return CacheManager.getPreference<OrgGroupsState>(ORG_GROUPS_PREF);
  }

  function initGroups(): OrgGroupsState {
    return panel.getInitializationData().orgGroups;
  }

  async function openPanel(): Promise<any> {
    panel = await openFreshPanel(panelManager, LWC_ID, SHOW_COMMAND);
    return { ...panel.getInitializationData() };
  }

  /** The panel once the org rows of the docs universe arrived */
  const waitForOrgs = (label: string) =>
    waitForPanelLoaded(
      panel,
      label,
      (state) => Array.isArray(state.orgs) && state.orgs.length > 3,
    );

  /** Sends a group message and waits until the pushed group state satisfies accept */
  async function groupRoundTrip(
    message: { type: string; data: any },
    label: string,
    accept: (groups: OrgGroupsState) => boolean,
  ): Promise<OrgGroupsState> {
    panel.simulateWebviewMessage(message);
    return waitFor(
      () => {
        const groups = initGroups();
        return groups && accept(groups) ? groups : null;
      },
      8000,
      label,
    );
  }

  /**
   * Groups only ever come into existence by applying a suggestion: there is no
   * manual create and no manual move any more.
   */
  const applySuggestion = (group: string, usernames: string[]) =>
    groupRoundTrip(
      {
        type: "applyOrgGroupSuggestions",
        data: { suggestions: [{ group: group, usernames: usernames }] },
      },
      `the group ${group} to be created with its orgs`,
      (groups) =>
        groups.groups.some((entry) => entry.name === group) &&
        usernames.every((username) => groups.assignments[username] === group),
    );

  test("the panel opens with the empty group state and ungrouped rows", async function () {
    // The mocked `sf org list` can answer before the opening snapshot is
    // taken, so the loading flag itself is not asserted: every payload of the
    // panel (opening and pushes alike) must carry the group state
    const opening = await openPanel();
    assert.deepStrictEqual(opening.orgGroups, emptyOrgGroupsState());
    const state = await waitForOrgs("the orgs");
    assert.ok(state.orgs.length > 3, `expected the docs universe, got ${state.orgs.length} orgs`);
    for (const org of state.orgs) {
      assert.strictEqual(org.groupName, "", `${org.username} must start ungrouped`);
    }
  });

  test("applying a suggestion persists the group and decorates the rows, without any sf call", async function () {
    await openPanel();
    await waitForOrgs("the orgs");
    const callsBefore = readMockLog().length;
    await applySuggestion("MyCompany", [PREPROD, UAT]);
    assert.deepStrictEqual(
      storedState()?.groups.map((group) => group.name),
      ["MyCompany"],
    );
    assert.strictEqual(initGroups().groups[0].collapsed, false);
    const rows = panel.getInitializationData().orgs;
    for (const username of [PREPROD, UAT]) {
      const row = rows.find((org: any) => org.username === username);
      assert.strictEqual(row.groupName, "MyCompany", username);
    }
    assert.strictEqual(
      readMockLog().length,
      callsBefore,
      "a group assignment must never call the sf CLI",
    );
  });

  test("the manual grouping messages are gone: nothing can create or move by hand", async function () {
    await openPanel();
    await waitForOrgs("the orgs");
    await applySuggestion("MyCompany", [PREPROD]);
    // Both messages used to exist; a stale panel (or the CLI) sending them now
    // must change nothing at all
    panel.simulateWebviewMessage({
      type: "createOrgGroup",
      data: { name: "Handmade" },
    });
    panel.simulateWebviewMessage({
      type: "assignOrgsToGroup",
      data: { usernames: [UAT], group: "MyCompany" },
    });
    await new Promise((resolve) => setTimeout(resolve, 1000));
    assert.deepStrictEqual(
      storedState()?.groups.map((group) => group.name),
      ["MyCompany"],
      "no group created by hand",
    );
    assert.deepStrictEqual(
      storedState()?.assignments,
      { [PREPROD]: "MyCompany" },
      "no org moved by hand",
    );
  });

  test("renaming a group carries its assignments", async function () {
    await openPanel();
    await waitForOrgs("the orgs");
    await applySuggestion("Old", [PREPROD]);
    await groupRoundTrip(
      { type: "renameOrgGroup", data: { name: "Old", newName: "New" } },
      "the group to be renamed",
      (groups) =>
        groups.groups.some((group) => group.name === "New") &&
        groups.assignments[PREPROD] === "New",
    );
    assert.deepStrictEqual(storedState()?.assignments, { [PREPROD]: "New" });
  });

  test("deleting a group only ungroups: the orgs stay, no logout runs", async function () {
    await openPanel();
    const loaded = await waitForOrgs("the orgs");
    const orgCount = loaded.orgs.length;
    await applySuggestion("Doomed", [PREPROD]);
    const original = vscode.window.showWarningMessage;
    try {
      // The confirmation dialog is answered with its "yes" label
      (vscode.window as any).showWarningMessage = async () => t("yesLabel");
      await groupRoundTrip(
        { type: "deleteOrgGroup", data: { name: "Doomed" } },
        "the group to be deleted",
        (groups) => groups.groups.length === 0,
      );
    } finally {
      (vscode.window as any).showWarningMessage = original;
    }
    assert.deepStrictEqual(storedState()?.assignments, {});
    assert.strictEqual(panel.getInitializationData().orgs.length, orgCount);
    const logouts = readMockLog().filter(
      (entry: any) => entry.args && entry.args[0] === "org" && entry.args[1] === "logout",
    );
    assert.strictEqual(logouts.length, 0, "deleting a group must never log an org out");
  });

  test("forgetting an org prunes its group assignment", async function () {
    await openPanel();
    await waitForOrgs("the orgs");
    await applySuggestion("MyCompany", [PREPROD]);
    panel.simulateWebviewMessage({
      type: "forgetOrgs",
      data: { usernames: [PREPROD] },
    });
    await waitFor(
      () => {
        const stored = storedState();
        return stored && !(PREPROD in stored.assignments) ? stored : null;
      },
      20000,
      "the assignment to be pruned after the forget",
    );
    assert.deepStrictEqual(
      storedState()?.groups.map((group) => group.name),
      ["MyCompany"],
      "the group itself stays",
    );
  });

  test("suggestions bucket the MyCompany universe and apply on confirmation only", async function () {
    await openPanel();
    await waitForOrgs("the orgs");
    const sent = recordSentMessages(panel);
    panel.simulateWebviewMessage({ type: "suggestOrgGroups", data: {} });
    const suggestionsMessage = await waitFor(
      () => sent.find((message) => message.type === "orgGroupSuggestions"),
      8000,
      "the orgGroupSuggestions answer",
    );
    const suggestions = suggestionsMessage.data.suggestions;
    assert.strictEqual(suggestions.length, 1, JSON.stringify(suggestions));
    const suggestion = suggestions[0];
    assert.strictEqual(suggestion.group, "mycompany");
    assert.strictEqual(suggestion.reason, "mydomain");
    for (const username of [PRODUCTION, PREPROD, UAT, SCRATCH]) {
      assert.ok(
        suggestion.usernames.includes(username),
        `${username} belongs to the mycompany suggestion`,
      );
    }
    // Nothing applied yet
    assert.strictEqual((storedState() || emptyOrgGroupsState()).groups.length, 0);
    await groupRoundTrip(
      {
        type: "applyOrgGroupSuggestions",
        data: { suggestions: [{ group: suggestion.group, usernames: suggestion.usernames }] },
      },
      "the suggestion to be applied",
      (groups) =>
        groups.groups.some((group) => group.name === "mycompany") &&
        groups.assignments[SCRATCH] === "mycompany",
    );
    assert.strictEqual(
      Object.keys(storedState()?.assignments || {}).length,
      suggestion.usernames.length,
    );
  });

  test("an unknown username and an invalid group name are refused, state unchanged", async function () {
    await openPanel();
    await waitForOrgs("the orgs");
    await applySuggestion("MyCompany", [PREPROD]);
    panel.simulateWebviewMessage({
      type: "applyOrgGroupSuggestions",
      data: {
        suggestions: [
          { group: "Ghosts", usernames: ["ghost@nowhere.invalid"] },
          { group: "x".repeat(41), usernames: [UAT] },
        ],
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 1000));
    const stored = storedState();
    assert.deepStrictEqual(
      stored?.groups.map((group) => group.name),
      ["MyCompany"],
      "neither the ghost group nor the over-long one was written",
    );
    assert.deepStrictEqual(
      stored?.assignments,
      { [PREPROD]: "MyCompany" },
      "no ghost username written",
    );
  });

  test("the collapse state survives a close and reopen", async function () {
    await openPanel();
    await waitForOrgs("the orgs");
    await applySuggestion("MyCompany", [PREPROD]);
    panel.simulateWebviewMessage({
      type: "setOrgGroupCollapsed",
      data: { name: "MyCompany", collapsed: true },
    });
    await waitFor(
      () => (storedState()?.groups[0]?.collapsed === true ? true : null),
      8000,
      "the collapse to be persisted",
    );
    const opening = await openPanel();
    assert.strictEqual(opening.orgGroups.groups[0].collapsed, true);
    await waitForOrgs("the orgs after the reopen");
  });
});
