import * as assert from "assert";
import * as vscode from "vscode";
import { t } from "../../i18n/i18n";
import { CacheManager } from "../../utils/cache-manager";
import {
  ORG_GROUPS_PREF,
  OrgGroupsState,
} from "../../utils/orgGroupsUtils";
import { listAllOrgs } from "../../utils/orgUtils";
import {
  activateExtension,
  openFreshPanel,
  readMockLog,
  waitFor,
  waitForPanelLoaded,
} from "./uiTestUtils";

/**
 * UI integration tests of the org groups of the Orgs Manager panel, against the
 * mocked sf CLI. The docs profile is forced so `sf org list` answers the full
 * MyCompany universe (production + sandboxes + a scratch org with its Dev Hub)
 * instead of the single sandbox of the ordinary test profile.
 *
 * The whole universe shares the "mycompany" My Domain (the scratch org through
 * its Dev Hub), so opening the panel builds one automatic group holding them all.
 *
 * The webview DOM is not reachable from the extension host: the tests drive the
 * extension side of the panel (group state persisted, rows decorated, messages
 * answered) the way the LWC does, the drag and drop of a row included.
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
    // profile serves the full org universe needed by the grouping tests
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

  const MYCOMPANY_ORGS = [PRODUCTION, PREPROD, UAT, SCRATCH];

  /** Opens the panel and waits for the automatic group of the docs universe */
  async function openGrouped(): Promise<any> {
    await openPanel();
    return waitForOrgs("the orgs");
  }

  function groupOfRow(state: any, username: string): string {
    const row = state.orgs.find((org: any) => org.username === username);
    assert.ok(row, `${username} is listed`);
    return row.groupName;
  }

  async function createGroup(name: string): Promise<void> {
    await groupRoundTrip(
      { type: "createOrgGroup", data: { name: name } },
      `the group ${name} to be created`,
      (groups) => groups.groups.some((group) => group.name === name),
    );
  }

  /** What the LWC sends when a row is dropped on a section ("" is Ungrouped) */
  const moveOrgs = (usernames: string[], group: string) =>
    groupRoundTrip(
      { type: "moveOrgsToGroup", data: { usernames: usernames, group: group } },
      `the orgs to be moved to "${group}"`,
      (groups) =>
        usernames.every((username) => (groups.assignments[username] || "") === group),
    );

  test("opening the panel groups the orgs of one My Domain automatically", async function () {
    const state = await openGrouped();
    for (const username of MYCOMPANY_ORGS) {
      assert.strictEqual(groupOfRow(state, username), "mycompany", username);
    }
    const uat = state.orgs.find((org: any) => org.username === UAT);
    assert.strictEqual(uat.instanceHost, "mycompany--uat", "the host is shown without its Salesforce suffix");
    const stored = storedState();
    assert.deepStrictEqual(stored?.groups, [
      { name: "mycompany", collapsed: false, domain: "mycompany" },
    ]);
  });

  test("a group made by hand receives a dragged org, without any sf call", async function () {
    await openGrouped();
    const callsBefore = readMockLog().length;
    await createGroup("Mine");
    await moveOrgs([UAT], "Mine");
    assert.strictEqual(
      groupOfRow(panel.getInitializationData(), UAT),
      "Mine",
      "the decorated rows follow the move",
    );
    assert.strictEqual(
      readMockLog().length,
      callsBefore,
      "a group change must never call the sf CLI",
    );
    const reopened = await openGrouped();
    assert.strictEqual(groupOfRow(reopened, UAT), "Mine", "the automatic grouping leaves a moved org alone");
    assert.strictEqual(groupOfRow(reopened, PREPROD), "mycompany");
  });

  test("an org dragged to Ungrouped stays there", async function () {
    await openGrouped();
    await moveOrgs([PREPROD], "");
    const reopened = await openGrouped();
    assert.strictEqual(groupOfRow(reopened, PREPROD), "");
    assert.strictEqual(groupOfRow(reopened, UAT), "mycompany");
  });

  test("a renamed group keeps its orgs and is not built again under its old name", async function () {
    await openGrouped();
    await groupRoundTrip(
      { type: "renameOrgGroup", data: { name: "mycompany", newName: "MyCompany CRM" } },
      "the group to be renamed",
      (groups) =>
        groups.groups.some((group) => group.name === "MyCompany CRM") &&
        groups.assignments[PREPROD] === "MyCompany CRM",
    );
    await openGrouped();
    assert.deepStrictEqual(
      storedState()?.groups.map((group) => `${group.name}:${group.domain}`),
      ["MyCompany CRM:mycompany"],
    );
  });

  test("deleting a group only ungroups: the orgs stay, no logout runs, the group does not come back", async function () {
    const loaded = await openGrouped();
    const orgCount = loaded.orgs.length;
    const original = vscode.window.showWarningMessage;
    try {
      // The confirmation dialog is answered with its "yes" label
      (vscode.window as any).showWarningMessage = async () => t("yesLabel");
      await groupRoundTrip(
        { type: "deleteOrgGroup", data: { name: "mycompany" } },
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
    const reopened = await openGrouped();
    assert.deepStrictEqual(storedState()?.groups, [], "a deleted group is not built again");
    assert.strictEqual(groupOfRow(reopened, PRODUCTION), "");
  });

  test("forgetting an org prunes its group assignment", async function () {
    await openGrouped();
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
      ["mycompany"],
      "the group itself stays",
    );
  });

  test("an unknown username, an unknown group and an invalid name are refused", async function () {
    await openGrouped();
    const before = JSON.stringify(storedState());
    panel.simulateWebviewMessage({
      type: "moveOrgsToGroup",
      data: { usernames: ["ghost@nowhere.invalid"], group: "" },
    });
    panel.simulateWebviewMessage({
      type: "moveOrgsToGroup",
      data: { usernames: [UAT], group: "Deleted elsewhere" },
    });
    panel.simulateWebviewMessage({
      type: "createOrgGroup",
      data: { name: "x".repeat(41) },
    });
    panel.simulateWebviewMessage({
      type: "createOrgGroup",
      data: { name: "MYCOMPANY" },
    });
    await new Promise((resolve) => setTimeout(resolve, 1000));
    assert.strictEqual(JSON.stringify(storedState()), before, "the state is unchanged");
  });

  test("an org dragged inside its group keeps its place, and the reset brings the default order back", async function () {
    await openGrouped();
    const order = [UAT, PRODUCTION, PREPROD, SCRATCH];
    await groupRoundTrip(
      { type: "setOrgGroupOrder", data: { group: "mycompany", usernames: order } },
      "the custom order to be saved",
      (groups) => (groups.orgOrder?.mycompany || []).length === 4,
    );
    const reopened = await openGrouped();
    assert.deepStrictEqual(reopened.orgGroups.orgOrder.mycompany, order, "the order survives a reopen");
    await groupRoundTrip(
      { type: "setOrgGroupOrder", data: { group: "mycompany", usernames: [] } },
      "the custom order to be reset",
      (groups) => !groups.orgOrder?.mycompany,
    );
    assert.deepStrictEqual(storedState()?.orgOrder, {});
  });

  test("an org dropped on a row of another group lands at that place", async function () {
    await openGrouped();
    await createGroup("Mine");
    await moveOrgs([PRODUCTION], "Mine");
    await groupRoundTrip(
      {
        type: "moveOrgsToGroup",
        data: { usernames: [UAT], group: "Mine", order: [UAT, PRODUCTION] },
      },
      "the org to be moved before the production org",
      (groups) => groups.assignments[UAT] === "Mine",
    );
    assert.deepStrictEqual(storedState()?.orgOrder?.Mine, [UAT, PRODUCTION]);
  });

  test("resetting all groups brings back the automatic groups and logs nobody out", async function () {
    await openGrouped();
    await createGroup("Mine");
    await moveOrgs([UAT], "Mine");
    await groupRoundTrip(
      { type: "renameOrgGroup", data: { name: "mycompany", newName: "Renamed" } },
      "the group to be renamed",
      (groups) => groups.groups.some((group) => group.name === "Renamed"),
    );
    // The mock log holds the whole suite: only what the reset ran counts
    const logBefore = readMockLog().length;
    const original = vscode.window.showWarningMessage;
    try {
      (vscode.window as any).showWarningMessage = async () => t("yesLabel");
      await groupRoundTrip(
        { type: "resetOrgGroups", data: {} },
        "the groups to be reset",
        (groups) => groups.groups.length === 1 && groups.groups[0].name === "mycompany",
      );
    } finally {
      (vscode.window as any).showWarningMessage = original;
    }
    const stored = storedState();
    for (const username of MYCOMPANY_ORGS) {
      assert.strictEqual(stored?.assignments[username], "mycompany", username);
    }
    assert.deepStrictEqual(stored?.keptUngrouped, []);
    assert.deepStrictEqual(stored?.orgOrder, {});
    assert.strictEqual(readMockLog().length, logBefore, "a reset must never call the sf CLI, a logout least of all");
  });

  test("the collapse state survives a close and reopen", async function () {
    await openGrouped();
    panel.simulateWebviewMessage({
      type: "setOrgGroupCollapsed",
      data: { name: "mycompany", collapsed: true },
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
