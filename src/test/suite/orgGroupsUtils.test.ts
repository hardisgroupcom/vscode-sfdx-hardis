import * as assert from "assert";
import {
  applyAutomaticOrgGroups,
  assignOrgsToGroup,
  createOrgGroup,
  decorateOrgsWithGroups,
  deleteOrgGroup,
  emptyOrgGroupsState,
  findProjectOrgGroup,
  groupOfUsername,
  normalizeOrgGroupsState,
  orgGroupKeyForOrg,
  OrgGroupsState,
  pruneOrgGroupAssignments,
  renameOrgGroup,
  reorderOrgGroups,
  setOrgGroupCollapsed,
  setOrgGroupOrder,
  suggestOrgGroups,
  validateOrgGroupName,
} from "../../utils/orgGroupsUtils";
import { SalesforceOrg } from "../../utils/orgUtils";
import { extractFunction, readModuleFile } from "./lwcSourceUtils";

function stateWith(
  groups: { name: string; collapsed?: boolean }[],
  assignments: Record<string, string> = {},
): OrgGroupsState {
  return {
    version: 1,
    groups: groups.map((g) => ({
      name: g.name,
      collapsed: g.collapsed === true,
    })),
    assignments: assignments,
    dismissedDomains: [],
    keptUngrouped: [],
    orgOrder: {},
    groupsOrderedByUser: false,
  };
}

suite("orgGroupsUtils state Test Suite", () => {
  test("normalizeOrgGroupsState yields the empty state for undefined", () => {
    assert.deepStrictEqual(
      normalizeOrgGroupsState(undefined),
      emptyOrgGroupsState(),
    );
  });

  test("normalizeOrgGroupsState yields the empty state for null", () => {
    assert.deepStrictEqual(
      normalizeOrgGroupsState(null),
      emptyOrgGroupsState(),
    );
  });

  test("normalizeOrgGroupsState yields the empty state for a string", () => {
    assert.deepStrictEqual(
      normalizeOrgGroupsState("nope"),
      emptyOrgGroupsState(),
    );
  });

  test("normalizeOrgGroupsState yields the empty state for an unknown version", () => {
    assert.deepStrictEqual(
      normalizeOrgGroupsState({ version: 99, groups: [], assignments: {} }),
      emptyOrgGroupsState(),
    );
  });

  test("normalizeOrgGroupsState keeps the first of duplicate group names differing by case", () => {
    const normalized = normalizeOrgGroupsState({
      version: 1,
      groups: [
        { name: "MyCompany", collapsed: false },
        { name: "MYCOMPANY", collapsed: true },
      ],
      assignments: {},
    });
    assert.deepStrictEqual(
      normalized.groups.map((g) => g.name),
      ["MyCompany"],
    );
  });

  test("normalizeOrgGroupsState drops empty and over-long group names", () => {
    const normalized = normalizeOrgGroupsState({
      version: 1,
      groups: [
        { name: "   ", collapsed: false },
        { name: "x".repeat(41), collapsed: false },
        { name: "Kept", collapsed: false },
      ],
      assignments: {},
    });
    assert.deepStrictEqual(
      normalized.groups.map((g) => g.name),
      ["Kept"],
    );
  });

  test("normalizeOrgGroupsState canonicalizes a case-mismatched assignment to the stored group name", () => {
    // A value matching a group only case-insensitively would stamp a groupName
    // matching no section, and the row would vanish from the panel
    const normalized = normalizeOrgGroupsState({
      version: 1,
      groups: [{ name: "MyCompany", collapsed: false }],
      assignments: { "a@x.com": "MYCOMPANY" },
    });
    assert.deepStrictEqual(normalized.assignments, { "a@x.com": "MyCompany" });
  });

  test("normalizeOrgGroupsState drops an assignment naming a non-existent group", () => {
    const normalized = normalizeOrgGroupsState({
      version: 1,
      groups: [{ name: "Kept", collapsed: false }],
      assignments: { "a@x.com": "Kept", "b@x.com": "Ghost" },
    });
    assert.deepStrictEqual(normalized.assignments, { "a@x.com": "Kept" });
  });

  test("createOrgGroup appends a new expanded group and returns a new object", () => {
    const state = stateWith([{ name: "First" }]);
    const next = createOrgGroup(state, "Second");
    assert.notStrictEqual(next, state);
    assert.deepStrictEqual(
      next.groups.map((g) => g.name),
      ["First", "Second"],
    );
    assert.strictEqual(next.groups[1].collapsed, false);
    assert.strictEqual(state.groups.length, 1);
  });

  test("renameOrgGroup carries the assignments and the collapsed flag", () => {
    const state = stateWith([{ name: "Old", collapsed: true }], {
      "a@x.com": "Old",
    });
    const next = renameOrgGroup(state, "Old", "New");
    assert.deepStrictEqual(
      next.groups.map((g) => `${g.name}:${g.collapsed}`),
      ["New:true"],
    );
    assert.deepStrictEqual(next.assignments, { "a@x.com": "New" });
  });

  test("renameOrgGroup applies a case-only rename", () => {
    const state = stateWith([{ name: "MyCompany" }], {
      "a@x.com": "MyCompany",
    });
    const next = renameOrgGroup(state, "MyCompany", "MYCOMPANY");
    assert.deepStrictEqual(
      next.groups.map((g) => g.name),
      ["MYCOMPANY"],
    );
    assert.deepStrictEqual(next.assignments, { "a@x.com": "MYCOMPANY" });
  });

  test("deleteOrgGroup drops the group and its assignments, nothing else", () => {
    const state = stateWith([{ name: "Gone" }, { name: "Kept" }], {
      "a@x.com": "Gone",
      "b@x.com": "Kept",
    });
    const next = deleteOrgGroup(state, "Gone");
    assert.deepStrictEqual(
      next.groups.map((g) => g.name),
      ["Kept"],
    );
    assert.deepStrictEqual(next.assignments, { "b@x.com": "Kept" });
    assert.deepStrictEqual(
      next.keptUngrouped,
      ["a@x.com"],
      "its orgs stay ungrouped",
    );
  });

  test("deleteOrgGroup dismisses the domain of the group", () => {
    const state = createOrgGroup(emptyOrgGroupsState(), "Renamed", "acme");
    const next = deleteOrgGroup(state, "Renamed");
    assert.deepStrictEqual(next.dismissedDomains, ["acme"]);
    assert.deepStrictEqual(deleteOrgGroup(next, "Renamed").dismissedDomains, [
      "acme",
    ]);
  });

  test("assignOrgsToGroup to Ungrouped keeps the orgs there, to a group releases them", () => {
    const state = stateWith([{ name: "A" }], { "a@x.com": "A" });
    const ungrouped = assignOrgsToGroup(state, ["A@x.com"], "");
    assert.deepStrictEqual(ungrouped.assignments, {});
    assert.deepStrictEqual(ungrouped.keptUngrouped, ["a@x.com"]);
    const regrouped = assignOrgsToGroup(ungrouped, ["a@x.com"], "A");
    assert.deepStrictEqual(regrouped.assignments, { "a@x.com": "A" });
    assert.deepStrictEqual(regrouped.keptUngrouped, []);
  });

  test("createOrgGroup stores a lowercased domain", () => {
    const next = createOrgGroup(emptyOrgGroupsState(), "Acme", " ACME ");
    assert.strictEqual(next.groups[0].domain, "acme");
    assert.strictEqual(
      createOrgGroup(emptyOrgGroupsState(), "Mine").groups[0].domain,
      undefined,
    );
  });

  test("normalizeOrgGroupsState repairs domains, dismissed domains and kept orgs", () => {
    const normalized = normalizeOrgGroupsState({
      version: 1,
      groups: [
        { name: "A", collapsed: false, domain: "Acme" },
        { name: "B", collapsed: false, domain: "acme" },
        { name: "C", collapsed: false, domain: 42 },
      ],
      assignments: { "a@x.com": "A" },
      dismissedDomains: ["Beta", "beta", 3, ""],
      keptUngrouped: ["A@x.com", "B@x.com", null],
    });
    assert.deepStrictEqual(
      normalized.groups.map((g) => `${g.name}:${g.domain || ""}`),
      ["A:acme", "B:", "C:"],
      "one group per domain",
    );
    assert.deepStrictEqual(normalized.dismissedDomains, ["beta"]);
    assert.deepStrictEqual(
      normalized.keptUngrouped,
      ["b@x.com"],
      "a grouped org is not kept ungrouped",
    );
  });

  test("normalizeOrgGroupsState reads a state saved before domains as empty lists", () => {
    const normalized = normalizeOrgGroupsState({
      version: 1,
      groups: [{ name: "A", collapsed: false }],
      assignments: {},
    });
    assert.deepStrictEqual(normalized.dismissedDomains, []);
    assert.deepStrictEqual(normalized.keptUngrouped, []);
  });

  test("pruneOrgGroupAssignments also forgets a kept ungrouped org", () => {
    const state = { ...stateWith([]), keptUngrouped: ["a@x.com", "b@x.com"] };
    assert.deepStrictEqual(
      pruneOrgGroupAssignments(state, ["A@x.com"]).keptUngrouped,
      ["b@x.com"],
    );
  });

  test("assignOrgsToGroup assigns and re-assigns usernames", () => {
    const state = stateWith([{ name: "A" }, { name: "B" }], { "a@x.com": "A" });
    const next = assignOrgsToGroup(state, ["a@x.com", "b@x.com"], "B");
    assert.deepStrictEqual(next.assignments, {
      "a@x.com": "B",
      "b@x.com": "B",
    });
  });

  test("assignOrgsToGroup ungroups with null", () => {
    const state = stateWith([{ name: "A" }], {
      "a@x.com": "A",
      "b@x.com": "A",
    });
    const next = assignOrgsToGroup(state, ["a@x.com"], null);
    assert.deepStrictEqual(next.assignments, { "b@x.com": "A" });
  });

  test("assignOrgsToGroup ungroups with an empty string", () => {
    const state = stateWith([{ name: "A" }], { "a@x.com": "A" });
    const next = assignOrgsToGroup(state, ["a@x.com"], "");
    assert.deepStrictEqual(next.assignments, {});
  });

  test("assignOrgsToGroup returns the state unchanged for an unknown target group", () => {
    const state = stateWith([{ name: "A" }], { "a@x.com": "A" });
    const next = assignOrgsToGroup(state, ["a@x.com", "b@x.com"], "Ghost");
    assert.deepStrictEqual(next, state);
  });

  test("assignOrgsToGroup normalizes usernames", () => {
    const state = stateWith([{ name: "A" }]);
    const next = assignOrgsToGroup(state, ["  User@X.COM "], "A");
    assert.deepStrictEqual(next.assignments, { "user@x.com": "A" });
  });

  test("setOrgGroupCollapsed flips the flag of the named group", () => {
    const state = stateWith([{ name: "A", collapsed: false }]);
    const next = setOrgGroupCollapsed(state, "A", true);
    assert.strictEqual(next.groups[0].collapsed, true);
  });

  test("setOrgGroupCollapsed with an empty name never creates a group", () => {
    const state = stateWith([{ name: "A" }]);
    const next = setOrgGroupCollapsed(state, "", true);
    assert.deepStrictEqual(next, state);
  });

  test("reorderOrgGroups applies the given order and ignores unknown names", () => {
    const state = stateWith([{ name: "A" }, { name: "B" }, { name: "C" }]);
    const next = reorderOrgGroups(state, ["C", "Ghost", "A"]);
    assert.deepStrictEqual(
      next.groups.map((g) => g.name),
      ["C", "A", "B"],
    );
  });

  test("pruneOrgGroupAssignments drops the removed usernames only", () => {
    const state = stateWith([{ name: "A" }], {
      "a@x.com": "A",
      "b@x.com": "A",
    });
    const next = pruneOrgGroupAssignments(state, ["A@X.com"]);
    assert.deepStrictEqual(next.assignments, { "b@x.com": "A" });
  });

  test("groupOfUsername answers the group, case-insensitively, and empty for unknown", () => {
    const state = stateWith([{ name: "A" }], { "a@x.com": "A" });
    assert.strictEqual(groupOfUsername(state, "A@X.COM"), "A");
    assert.strictEqual(groupOfUsername(state, "nobody@x.com"), "");
  });

  test("decorateOrgsWithGroups stamps groupName on every row", () => {
    const state = stateWith([{ name: "A" }], { "a@x.com": "A" });
    const rows = decorateOrgsWithGroups(
      [{ username: "A@x.com" }, { username: "b@x.com" }, {}],
      state,
    );
    assert.deepStrictEqual(
      rows.map((r) => r.groupName),
      ["A", "", ""],
    );
  });

  test("validateOrgGroupName rejects an empty name", () => {
    assert.strictEqual(validateOrgGroupName("", []), "orgGroupNameEmpty");
  });

  test("validateOrgGroupName rejects a whitespace-only name", () => {
    assert.strictEqual(validateOrgGroupName("   ", []), "orgGroupNameEmpty");
  });

  test("validateOrgGroupName rejects a 41-character name", () => {
    assert.strictEqual(
      validateOrgGroupName("x".repeat(41), []),
      "orgGroupNameTooLong",
    );
  });

  test("validateOrgGroupName rejects a duplicate in another case", () => {
    assert.strictEqual(
      validateOrgGroupName("MYCOMPANY", ["MyCompany"]),
      "orgGroupNameDuplicate",
    );
  });

  test("validateOrgGroupName allows renaming a group to its own name", () => {
    assert.strictEqual(
      validateOrgGroupName("MyCompany", ["MyCompany"], "MyCompany"),
      null,
    );
  });

  test("validateOrgGroupName accepts a valid name", () => {
    assert.strictEqual(validateOrgGroupName("MyCompany CRM", ["Other"]), null);
  });
});

function byUsername(orgs: SalesforceOrg[]): Map<string, SalesforceOrg> {
  return new Map(orgs.map((org) => [(org.username || "").toLowerCase(), org]));
}

function keyOf(org: SalesforceOrg, others: SalesforceOrg[] = []) {
  return orgGroupKeyForOrg(org, byUsername([org, ...others]));
}

suite("orgGroupsUtils suggestion Test Suite", () => {
  test("keys a production My Domain host", () => {
    assert.deepStrictEqual(
      keyOf({
        username: "p@x.com",
        instanceUrl: "https://mycompany.my.salesforce.com",
      }),
      { key: "mycompany", reason: "mydomain" },
    );
  });

  test("keys a sandbox on the part before the first --", () => {
    assert.deepStrictEqual(
      keyOf({
        username: "u@x.com",
        instanceUrl: "https://mycompany--uat.sandbox.my.salesforce.com",
      }),
      { key: "mycompany", reason: "mydomain" },
    );
  });

  test("keys a sandbox whose name itself contains a dash", () => {
    assert.deepStrictEqual(
      keyOf({
        username: "u@x.com",
        instanceUrl: "https://mycompany--dev-sam.sandbox.my.salesforce.com",
      }),
      { key: "mycompany", reason: "mydomain" },
    );
  });

  test("keys a Developer Edition with a custom My Domain, stripping -dev-ed", () => {
    assert.deepStrictEqual(
      keyOf({
        username: "d@x.com",
        instanceUrl: "https://mycompany-dev-ed.develop.my.salesforce.com",
      }),
      { key: "mycompany", reason: "mydomain" },
    );
  });

  test("yields no key for an orgfarm signup org", () => {
    assert.deepStrictEqual(
      keyOf({
        username: "o@x.com",
        instanceUrl:
          "https://orgfarm-d6b52e0a37-dev-ed.develop.my.salesforce.com",
      }),
      { key: null, reason: null },
    );
  });

  test("keys a scratch org through its Dev Hub", () => {
    const devHub: SalesforceOrg = {
      username: "hub@x.com",
      instanceUrl: "https://mycompany.my.salesforce.com",
    };
    assert.deepStrictEqual(
      keyOf(
        {
          username: "s@x.com",
          isScratch: true,
          devHubUsername: "hub@x.com",
          instanceUrl:
            "https://flow-power-3821-dev-ed.scratch.my.salesforce.com",
        },
        [devHub],
      ),
      { key: "mycompany", reason: "devhub" },
    );
  });

  test("yields no key for a scratch org whose Dev Hub is not listed", () => {
    assert.deepStrictEqual(
      keyOf({
        username: "s@x.com",
        isScratch: true,
        devHubUsername: "hub@x.com",
        instanceUrl: "https://flow-power-3821-dev-ed.scratch.my.salesforce.com",
      }),
      { key: null, reason: null },
    );
  });

  test("yields no key for a scratch org whose Dev Hub is itself ungroupable", () => {
    const devHub: SalesforceOrg = {
      username: "hub@x.com",
      instanceUrl: "https://eu11.salesforce.com",
    };
    assert.deepStrictEqual(
      keyOf(
        {
          username: "s@x.com",
          isScratch: true,
          devHubUsername: "hub@x.com",
          instanceUrl:
            "https://flow-power-3821-dev-ed.scratch.my.salesforce.com",
        },
        [devHub],
      ),
      { key: null, reason: null },
    );
  });

  test("yields no key for legacy instance hosts", () => {
    for (const url of [
      "https://eu11.salesforce.com",
      "https://cs42.salesforce.com",
      "https://ap5.cloudforce.com",
    ]) {
      assert.deepStrictEqual(
        keyOf({ username: "l@x.com", instanceUrl: url }),
        { key: null, reason: null },
        url,
      );
    }
  });

  test("yields no key for login/test hosts or a missing instanceUrl", () => {
    for (const org of [
      { username: "a@x.com", instanceUrl: "https://login.salesforce.com" },
      { username: "b@x.com", instanceUrl: "https://test.salesforce.com" },
      { username: "c@x.com" },
    ] as SalesforceOrg[]) {
      assert.deepStrictEqual(keyOf(org), { key: null, reason: null });
    }
  });

  test("keys a URL with a default port and a trailing slash", () => {
    assert.deepStrictEqual(
      keyOf({
        username: "p@x.com",
        instanceUrl: "https://mycompany.my.salesforce.com:443/",
      }),
      { key: "mycompany", reason: "mydomain" },
    );
  });

  test("keys an uppercase URL lowercased", () => {
    assert.deepStrictEqual(
      keyOf({
        username: "p@x.com",
        instanceUrl: "https://MyCompany--UAT.sandbox.my.salesforce.com",
      }),
      { key: "mycompany", reason: "mydomain" },
    );
  });

  test("skips a key longer than 40 characters instead of cutting it", () => {
    const longPrefix = "a".repeat(50);
    const result = keyOf({
      username: "p@x.com",
      instanceUrl: `https://${longPrefix}.my.salesforce.com`,
    });
    assert.deepStrictEqual(result, { key: null, reason: null });
  });

  test("keeps a key of exactly 40 characters", () => {
    const result = keyOf({
      username: "p@x.com",
      instanceUrl: `https://${"a".repeat(40)}.my.salesforce.com`,
    });
    assert.deepStrictEqual(result, { key: "a".repeat(40), reason: "mydomain" });
  });

  test("two My Domains sharing a 40-character prefix are not bucketed together", () => {
    const prefix = "b".repeat(40);
    const orgs: SalesforceOrg[] = [
      {
        username: "one@x.com",
        instanceUrl: `https://${prefix}-one.my.salesforce.com`,
      },
      {
        username: "two@x.com",
        instanceUrl: `https://${prefix}-two.my.salesforce.com`,
      },
    ];
    assert.deepStrictEqual(suggestOrgGroups(orgs, emptyOrgGroupsState()), []);
  });

  test("suggestOrgGroups drops a singleton bucket", () => {
    const orgs: SalesforceOrg[] = [
      {
        username: "solo@x.com",
        instanceUrl: "https://lonely.my.salesforce.com",
      },
    ];
    assert.deepStrictEqual(suggestOrgGroups(orgs, emptyOrgGroupsState()), []);
  });

  test("suggestOrgGroups keeps a singleton whose target group already exists", () => {
    const orgs: SalesforceOrg[] = [
      {
        username: "solo@x.com",
        instanceUrl: "https://mycompany.my.salesforce.com",
      },
    ];
    const state = createOrgGroup(emptyOrgGroupsState(), "MyCompany");
    const suggestions = suggestOrgGroups(orgs, state);
    assert.strictEqual(suggestions.length, 1);
    assert.strictEqual(suggestions[0].group, "MyCompany");
    assert.deepStrictEqual(suggestions[0].usernames, ["solo@x.com"]);
  });

  test("suggestOrgGroups never re-proposes an already grouped org", () => {
    const orgs: SalesforceOrg[] = [
      {
        username: "p@x.com",
        instanceUrl: "https://mycompany.my.salesforce.com",
      },
      {
        username: "u@x.com",
        instanceUrl: "https://mycompany--uat.sandbox.my.salesforce.com",
      },
    ];
    let state = createOrgGroup(emptyOrgGroupsState(), "Elsewhere");
    state = assignOrgsToGroup(state, ["p@x.com"], "Elsewhere");
    const suggestions = suggestOrgGroups(orgs, state);
    assert.deepStrictEqual(suggestions, []);
  });

  test("suggestOrgGroups sorts buckets by descending count then name", () => {
    const orgs: SalesforceOrg[] = [
      { username: "b1@x.com", instanceUrl: "https://beta.my.salesforce.com" },
      {
        username: "b2@x.com",
        instanceUrl: "https://beta--uat.sandbox.my.salesforce.com",
      },
      { username: "a1@x.com", instanceUrl: "https://acme.my.salesforce.com" },
      {
        username: "a2@x.com",
        instanceUrl: "https://acme--uat.sandbox.my.salesforce.com",
      },
      {
        username: "a3@x.com",
        instanceUrl: "https://acme--dev.sandbox.my.salesforce.com",
      },
    ];
    const suggestions = suggestOrgGroups(orgs, emptyOrgGroupsState());
    assert.deepStrictEqual(
      suggestions.map((s) => `${s.group}:${s.usernames.length}`),
      ["acme:3", "beta:2"],
    );
  });

  test("the LWC selection reconciliation drops usernames whose row left the section", () => {
    // After a group round trip the rows re-bucket: a selection kept on usernames
    // that left their section would leave "Forget selected" armed with zero
    // visible checkbox. The pure helper is lifted out of the component source.
    const source = readModuleFile("orgManager", "orgManager.js");
    const body = extractFunction(source, "reconcileSelection");
    const reconcileSelection = new Function(
      `${body}; return reconcileSelection;`,
    )() as (
      selectionByGroup: Record<string, string[]>,
      orgs: { username?: string; groupName?: string }[],
    ) => {
      selectionByGroup: Record<string, string[]>;
      selectedRowKeys: string[];
    };
    const result = reconcileSelection(
      { "": ["a@x.com", "b@x.com"], Kept: ["c@x.com"] },
      [
        { username: "a@x.com", groupName: "MyCompany" }, // moved out of Ungrouped
        { username: "b@x.com", groupName: "" }, // still ungrouped
        { username: "c@x.com", groupName: "Kept" },
      ],
    );
    assert.deepStrictEqual(result.selectionByGroup, {
      "": ["b@x.com"],
      Kept: ["c@x.com"],
    });
    assert.deepStrictEqual(result.selectedRowKeys.sort(), [
      "b@x.com",
      "c@x.com",
    ]);
  });

  test("the LWC sorts the rows: default org, default Dev Hub, then by type", () => {
    const source = readModuleFile("orgManager", "orgManager.js");
    const body = extractFunction(source, "sortOrgsByImportance");
    const sortOrgsByImportance = new Function(
      `${body}; return sortOrgsByImportance;`,
    )() as (orgs: Record<string, unknown>[]) => { username: string }[];
    const sorted = sortOrgsByImportance([
      { username: "scratch", orgType: "scratch" },
      { username: "uat", orgType: "sandbox" },
      { username: "integ", orgType: "sandbox", isDefaultUsername: true },
      { username: "dev-ed", orgType: "other" },
      { username: "prod", orgType: "production" },
      { username: "hub", orgType: "production", isDefaultDevHubUsername: true },
      // No orgType: typed from its flags
      { username: "flagged-scratch", isScratch: true },
    ]);
    assert.deepStrictEqual(
      sorted.map((org) => org.username),
      ["integ", "hub", "prod", "dev-ed", "uat", "scratch", "flagged-scratch"],
    );
  });

  test("the LWC drop-order computation places the dragged group before or after the target", () => {
    // Lifted out of orgManager.js like the other webview contract helpers
    const source = readModuleFile("orgManager", "orgManager.js");
    const body = extractFunction(source, "reorderedGroupNames");
    const reorderedGroupNames = new Function(
      `${body}; return reorderedGroupNames;`,
    )() as (
      names: string[],
      dragged: string,
      target: string,
      after?: boolean,
    ) => string[];
    // Drop C before A
    assert.deepStrictEqual(reorderedGroupNames(["A", "B", "C"], "C", "A"), [
      "C",
      "A",
      "B",
    ]);
    // Drop A before C
    assert.deepStrictEqual(reorderedGroupNames(["A", "B", "C"], "A", "C"), [
      "B",
      "A",
      "C",
    ]);
    // Drop onto the Ungrouped section (""), pinned last, puts the group last
    assert.deepStrictEqual(reorderedGroupNames(["A", "B", "C"], "A", ""), [
      "B",
      "C",
      "A",
    ]);
    // Dropped on the lower half of A: C lands just below it. Without this the
    // only way to put a group under another was to aim at the NEXT section,
    // which is unreachable when that section is collapsed to its header.
    assert.deepStrictEqual(reorderedGroupNames(["A", "B", "C"], "C", "A", true), [
      "A",
      "C",
      "B",
    ]);
    // After the last group, through its own section rather than Ungrouped
    assert.deepStrictEqual(reorderedGroupNames(["A", "B", "C"], "A", "C", true), [
      "B",
      "C",
      "A",
    ]);
    // Dropping a group onto itself changes nothing
    assert.deepStrictEqual(reorderedGroupNames(["A", "B", "C"], "B", "B"), [
      "A",
      "B",
      "C",
    ]);
  });

  test("the LWC puts the rows of a section in the custom order, the others after in the default order", () => {
    const source = readModuleFile("orgManager", "orgManager.js");
    const body = extractFunction(source, "applyCustomOrder");
    const applyCustomOrder = new Function(
      `${body}; return applyCustomOrder;`,
    )() as (
      rows: { username: string }[],
      order: string[] | undefined,
    ) => { username: string }[];
    const rows = [
      { username: "Prod@x.com" },
      { username: "uat@x.com" },
      { username: "dev@x.com" },
    ];
    // No custom order: the rows as they came
    assert.deepStrictEqual(applyCustomOrder(rows, undefined), rows);
    // The order holds lowercased usernames; an org missing from it goes after
    assert.deepStrictEqual(
      applyCustomOrder(rows, ["dev@x.com", "prod@x.com"]).map(
        (row) => row.username,
      ),
      ["dev@x.com", "Prod@x.com", "uat@x.com"],
    );
  });

  test("the LWC row drop computation places the dragged rows before or after the target row", () => {
    const source = readModuleFile("orgManager", "orgManager.js");
    const body = extractFunction(source, "reorderedRowKeys");
    const reorderedRowKeys = new Function(
      `${body}; return reorderedRowKeys;`,
    )() as (
      keys: string[],
      moving: string[],
      targetKey: string | null,
      after: boolean,
    ) => string[];
    // C dropped on the upper half of A, then on the lower half of A
    assert.deepStrictEqual(
      reorderedRowKeys(["A", "B", "C"], ["C"], "A", false),
      ["C", "A", "B"],
    );
    assert.deepStrictEqual(
      reorderedRowKeys(["A", "B", "C"], ["C"], "A", true),
      ["A", "C", "B"],
    );
    // A selection of two keeps its order
    assert.deepStrictEqual(
      reorderedRowKeys(["A", "B", "C", "D"], ["D", "A"], "C", true),
      ["B", "C", "A", "D"],
    );
    // A row dropped on itself does not move
    assert.deepStrictEqual(
      reorderedRowKeys(["A", "B", "C"], ["B"], "B", true),
      ["A", "B", "C"],
    );
    // Rows coming from another section land at the drop place
    assert.deepStrictEqual(reorderedRowKeys(["A", "B"], ["X"], "B", false), [
      "A",
      "X",
      "B",
    ]);
    // No target row: at the end
    assert.deepStrictEqual(reorderedRowKeys(["A", "B"], ["X"], null, false), [
      "A",
      "B",
      "X",
    ]);
  });

  test("the LWC copy of validateOrgGroupName agrees with the extension copy", () => {
    // The LWC bundle cannot run in the extension test host: the synced copy is
    // lifted out of the component source, like orgConnectionState
    const source = readModuleFile("orgManager", "orgManager.js");
    const body = extractFunction(source, "validateOrgGroupName");
    const lwcValidate = new Function(
      `${body}; return validateOrgGroupName;`,
    )() as typeof validateOrgGroupName;
    const cases: [string, string[], string | undefined][] = [
      ["", [], undefined],
      ["   ", [], undefined],
      ["x".repeat(41), [], undefined],
      ["MYCOMPANY", ["MyCompany"], undefined],
      ["MyCompany", ["MyCompany"], "MyCompany"],
      ["MyCompany CRM", ["Other"], undefined],
    ];
    for (const [name, existing, current] of cases) {
      assert.strictEqual(
        lwcValidate(name, existing, current),
        validateOrgGroupName(name, existing, current),
        `LWC and extension disagree on "${name}"`,
      );
    }
  });

  test("suggestOrgGroups targets an existing group by its exact name, case-insensitively", () => {
    const orgs: SalesforceOrg[] = [
      {
        username: "p@x.com",
        instanceUrl: "https://mycompany.my.salesforce.com",
      },
      {
        username: "u@x.com",
        instanceUrl: "https://mycompany--uat.sandbox.my.salesforce.com",
      },
    ];
    const state = createOrgGroup(emptyOrgGroupsState(), "MYCOMPANY");
    const suggestions = suggestOrgGroups(orgs, state);
    assert.strictEqual(suggestions.length, 1);
    assert.strictEqual(suggestions[0].group, "MYCOMPANY");
    assert.strictEqual(suggestions[0].domain, "mycompany");
  });
});

const ACME_ORGS: SalesforceOrg[] = [
  { username: "p@acme.com", instanceUrl: "https://acme.my.salesforce.com" },
  {
    username: "u@acme.com",
    instanceUrl: "https://acme--uat.sandbox.my.salesforce.com",
  },
];
const ACME_DEV: SalesforceOrg = {
  username: "d@acme.com",
  instanceUrl: "https://acme--dev.sandbox.my.salesforce.com",
};

suite("orgGroupsUtils automatic grouping Test Suite", () => {
  test("builds a group per My Domain with two orgs or more, remembering the domain", () => {
    const orgs: SalesforceOrg[] = [
      ...ACME_ORGS,
      {
        username: "solo@x.com",
        instanceUrl: "https://lonely.my.salesforce.com",
      },
    ];
    const next = applyAutomaticOrgGroups(orgs, emptyOrgGroupsState());
    assert.deepStrictEqual(next.groups, [
      { name: "acme", collapsed: false, domain: "acme" },
    ]);
    assert.deepStrictEqual(next.assignments, {
      "p@acme.com": "acme",
      "u@acme.com": "acme",
    });
  });

  test("a second run changes nothing", () => {
    const once = applyAutomaticOrgGroups(ACME_ORGS, emptyOrgGroupsState());
    assert.deepStrictEqual(applyAutomaticOrgGroups(ACME_ORGS, once), once);
  });

  test("a new org of the project joins the group the user renamed", () => {
    const built = applyAutomaticOrgGroups(ACME_ORGS, emptyOrgGroupsState());
    const renamed = renameOrgGroup(built, "acme", "Acme CRM");
    const next = applyAutomaticOrgGroups([...ACME_ORGS, ACME_DEV], renamed);
    assert.deepStrictEqual(
      next.groups.map((g) => g.name),
      ["Acme CRM"],
    );
    assert.strictEqual(next.assignments["d@acme.com"], "Acme CRM");
  });

  test("a deleted group is not built again, even with a new org", () => {
    const built = applyAutomaticOrgGroups(ACME_ORGS, emptyOrgGroupsState());
    const deleted = deleteOrgGroup(built, "acme");
    const next = applyAutomaticOrgGroups([...ACME_ORGS, ACME_DEV], deleted);
    assert.deepStrictEqual(next.groups, []);
    assert.deepStrictEqual(next.assignments, {});
  });

  test("an org the user moved stays where the user put it", () => {
    let state = applyAutomaticOrgGroups(ACME_ORGS, emptyOrgGroupsState());
    state = createOrgGroup(state, "Mine");
    state = assignOrgsToGroup(state, ["p@acme.com"], "Mine");
    state = assignOrgsToGroup(state, ["u@acme.com"], "");
    const next = applyAutomaticOrgGroups(ACME_ORGS, state);
    assert.strictEqual(next.assignments["p@acme.com"], "Mine");
    assert.strictEqual(next.assignments["u@acme.com"], undefined);
  });

  test("a name held by a group of another project leaves the orgs ungrouped", () => {
    const state = createOrgGroup(emptyOrgGroupsState(), "acme", "other");
    const next = applyAutomaticOrgGroups(ACME_ORGS, state);
    assert.deepStrictEqual(
      next.groups.map((g) => g.name),
      ["acme"],
    );
    assert.deepStrictEqual(next.assignments, {});
  });

  test("a group named after the domain, saved without it, takes it and the orgs", () => {
    const state = createOrgGroup(emptyOrgGroupsState(), "ACME");
    const next = applyAutomaticOrgGroups(ACME_ORGS, state);
    assert.deepStrictEqual(next.groups, [
      { name: "ACME", collapsed: false, domain: "acme" },
    ]);
    assert.strictEqual(next.assignments["u@acme.com"], "ACME");
  });
});

suite("orgGroupsUtils org order Test Suite", () => {
  test("normalizeOrgGroupsState reads a state saved before the org order existed", () => {
    const normalized = normalizeOrgGroupsState({
      version: 1,
      groups: [{ name: "A", collapsed: false }],
      assignments: {},
    });
    assert.deepStrictEqual(normalized.orgOrder, {});
  });

  test("normalizeOrgGroupsState keeps the order of known sections only, lowercased and without duplicates", () => {
    const normalized = normalizeOrgGroupsState({
      version: 1,
      groups: [{ name: "MyCompany", collapsed: false }],
      assignments: {},
      orgOrder: {
        mycompany: ["B@x.com", "a@x.com", "b@x.com", 7],
        "": ["c@x.com"],
        Gone: ["d@x.com"],
        Empty: [],
      },
    });
    assert.deepStrictEqual(normalized.orgOrder, {
      MyCompany: ["b@x.com", "a@x.com"],
      "": ["c@x.com"],
    });
  });

  test("setOrgGroupOrder stores the order of a section, and an empty list resets it", () => {
    const state = stateWith([{ name: "A" }]);
    const ordered = setOrgGroupOrder(state, "A", ["B@x.com", "a@x.com"]);
    assert.deepStrictEqual(ordered.orgOrder, { A: ["b@x.com", "a@x.com"] });
    const ungrouped = setOrgGroupOrder(ordered, "", ["c@x.com"]);
    assert.deepStrictEqual(ungrouped.orgOrder[""], ["c@x.com"]);
    assert.deepStrictEqual(setOrgGroupOrder(ungrouped, "A", []).orgOrder, {
      "": ["c@x.com"],
    });
  });

  test("setOrgGroupOrder ignores an unknown group", () => {
    const state = stateWith([{ name: "A" }]);
    assert.strictEqual(setOrgGroupOrder(state, "Gone", ["a@x.com"]), state);
  });

  test("assignOrgsToGroup takes the moved orgs out of the order of their old section and applies the new one", () => {
    const state = {
      ...stateWith([{ name: "A" }, { name: "B" }], {
        "a@x.com": "A",
        "b@x.com": "A",
        "c@x.com": "B",
      }),
      orgOrder: { A: ["b@x.com", "a@x.com"], B: ["c@x.com"] },
    };
    const moved = assignOrgsToGroup(state, ["b@x.com"], "B", [
      "b@x.com",
      "c@x.com",
    ]);
    assert.deepStrictEqual(moved.orgOrder, {
      A: ["a@x.com"],
      B: ["b@x.com", "c@x.com"],
    });
    // Without an order the target section keeps its own
    const plain = assignOrgsToGroup(state, ["a@x.com"], "B");
    assert.deepStrictEqual(plain.orgOrder, { A: ["b@x.com"], B: ["c@x.com"] });
  });

  test("renaming a group keeps its org order, deleting it drops the order", () => {
    const state = {
      ...stateWith([{ name: "A" }]),
      orgOrder: { A: ["a@x.com"] },
    };
    assert.deepStrictEqual(renameOrgGroup(state, "A", "Z").orgOrder, {
      Z: ["a@x.com"],
    });
    assert.deepStrictEqual(deleteOrgGroup(state, "A").orgOrder, {});
  });

  test("a forgotten org leaves every custom order", () => {
    const state = {
      ...stateWith([{ name: "A" }]),
      orgOrder: { A: ["a@x.com", "b@x.com"], "": ["c@x.com"] },
    };
    const pruned = pruneOrgGroupAssignments(state, ["A@x.com", "c@x.com"]);
    assert.deepStrictEqual(pruned.orgOrder, { A: ["b@x.com"] });
  });
});

suite("orgGroupsUtils project group Test Suite", () => {
  const orgs: SalesforceOrg[] = [
    {
      username: "p@acme.com",
      instanceUrl: "https://mycompany.my.salesforce.com",
    },
    {
      username: "u@acme.com",
      instanceUrl: "https://mycompany--uat.sandbox.my.salesforce.com",
    },
    {
      username: "o@other.com",
      instanceUrl: "https://other--dev.sandbox.my.salesforce.com",
    },
  ];

  test("the group that remembers the project's My Domain is the project group, even renamed", () => {
    let state = applyAutomaticOrgGroups(orgs, emptyOrgGroupsState());
    state = renameOrgGroup(state, "mycompany", "My company CRM");
    assert.strictEqual(
      findProjectOrgGroup(state, orgs, new Set(["mycompany"])),
      "My company CRM",
    );
  });

  test("without a remembered domain, the group holding the most orgs of the project wins", () => {
    let state = createOrgGroup(
      createOrgGroup(emptyOrgGroupsState(), "Mine"),
      "Theirs",
    );
    state = assignOrgsToGroup(state, ["p@acme.com", "u@acme.com"], "Mine");
    state = assignOrgsToGroup(state, ["o@other.com"], "Theirs");
    assert.strictEqual(
      findProjectOrgGroup(state, orgs, new Set(["mycompany"])),
      "Mine",
    );
  });

  test("an automatic group emptied of the project's orgs is not the project group", () => {
    let state = applyAutomaticOrgGroups(orgs, emptyOrgGroupsState());
    state = createOrgGroup(state, "Mine");
    state = assignOrgsToGroup(state, ["p@acme.com", "u@acme.com"], "Mine");
    assert.strictEqual(
      findProjectOrgGroup(state, orgs, new Set(["mycompany"])),
      "Mine",
    );
  });

  test("no project open, or no org of the project grouped, means no project group", () => {
    const state = applyAutomaticOrgGroups(orgs, emptyOrgGroupsState());
    assert.strictEqual(findProjectOrgGroup(state, orgs, new Set()), null);
    assert.strictEqual(
      findProjectOrgGroup(emptyOrgGroupsState(), orgs, new Set(["mycompany"])),
      null,
    );
  });

  test("dragging the groups records the user's order, and a reset forgets it", () => {
    const state = createOrgGroup(
      createOrgGroup(emptyOrgGroupsState(), "A"),
      "B",
    );
    assert.strictEqual(state.groupsOrderedByUser, false);
    assert.strictEqual(
      reorderOrgGroups(state, ["B", "A"]).groupsOrderedByUser,
      true,
    );
    assert.strictEqual(emptyOrgGroupsState().groupsOrderedByUser, false);
    assert.strictEqual(
      normalizeOrgGroupsState({ version: 1, groups: [], assignments: {} })
        .groupsOrderedByUser,
      false,
    );
    assert.strictEqual(
      normalizeOrgGroupsState({ ...reorderOrgGroups(state, ["B", "A"]) })
        .groupsOrderedByUser,
      true,
    );
  });

  test("the LWC orders the project group along the pipeline", () => {
    const source = readModuleFile("orgManager", "orgManager.js");
    const body = extractFunction(source, "sortProjectOrgs");
    const sortProjectOrgs = new Function(
      `${body}; return sortProjectOrgs;`,
    )() as (orgs: any[]) => any[];
    const rows = [
      { username: "scratch", colorKind: "scratch" },
      { username: "integ", colorKind: "major", majorLevel: 50 },
      { username: "dev", colorKind: "sandbox" },
      { username: "de", colorKind: "dev" },
      { username: "prod", colorKind: "production" },
      { username: "uat", colorKind: "major", majorLevel: 70 },
      { username: "qa", colorKind: "sandbox" },
      { username: "preprod", colorKind: "major", majorLevel: 90 },
    ];
    assert.deepStrictEqual(
      sortProjectOrgs(rows).map((row) => row.username),
      ["prod", "preprod", "uat", "integ", "dev", "qa", "de", "scratch"],
    );
  });

  test("the LWC lists the project group first until the user ordered the groups", () => {
    const source = readModuleFile("orgManager", "orgManager.js");
    const body = extractFunction(source, "displayedGroupNames");
    const displayedGroupNames = new Function(
      `${body}; return displayedGroupNames;`,
    )() as (
      names: string[],
      projectGroup: string | null,
      orderedByUser: boolean,
    ) => string[];
    assert.deepStrictEqual(displayedGroupNames(["A", "B", "C"], "C", false), [
      "C",
      "A",
      "B",
    ]);
    assert.deepStrictEqual(displayedGroupNames(["A", "B", "C"], "C", true), [
      "A",
      "B",
      "C",
    ]);
    assert.deepStrictEqual(displayedGroupNames(["A", "B"], null, false), [
      "A",
      "B",
    ]);
    assert.deepStrictEqual(displayedGroupNames(["A", "B"], "gone", false), [
      "A",
      "B",
    ]);
  });
});
