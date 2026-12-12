import * as assert from "assert";
import {
  assignOrgsToGroup,
  createOrgGroup,
  decorateOrgsWithGroups,
  deleteOrgGroup,
  emptyOrgGroupsState,
  groupOfUsername,
  normalizeOrgGroupsState,
  orgGroupKeyForOrg,
  OrgGroupsState,
  pruneOrgGroupAssignments,
  renameOrgGroup,
  reorderOrgGroups,
  setOrgGroupCollapsed,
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
    groups: groups.map((g) => ({ name: g.name, collapsed: g.collapsed === true })),
    assignments: assignments,
  };
}

suite("orgGroupsUtils state Test Suite", () => {
  test("normalizeOrgGroupsState yields the empty state for undefined", () => {
    assert.deepStrictEqual(normalizeOrgGroupsState(undefined), emptyOrgGroupsState());
  });

  test("normalizeOrgGroupsState yields the empty state for null", () => {
    assert.deepStrictEqual(normalizeOrgGroupsState(null), emptyOrgGroupsState());
  });

  test("normalizeOrgGroupsState yields the empty state for a string", () => {
    assert.deepStrictEqual(normalizeOrgGroupsState("nope"), emptyOrgGroupsState());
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
    const state = stateWith([{ name: "Old", collapsed: true }], { "a@x.com": "Old" });
    const next = renameOrgGroup(state, "Old", "New");
    assert.deepStrictEqual(
      next.groups.map((g) => `${g.name}:${g.collapsed}`),
      ["New:true"],
    );
    assert.deepStrictEqual(next.assignments, { "a@x.com": "New" });
  });

  test("renameOrgGroup applies a case-only rename", () => {
    const state = stateWith([{ name: "MyCompany" }], { "a@x.com": "MyCompany" });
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
  });

  test("assignOrgsToGroup assigns and re-assigns usernames", () => {
    const state = stateWith([{ name: "A" }, { name: "B" }], { "a@x.com": "A" });
    const next = assignOrgsToGroup(state, ["a@x.com", "b@x.com"], "B");
    assert.deepStrictEqual(next.assignments, { "a@x.com": "B", "b@x.com": "B" });
  });

  test("assignOrgsToGroup ungroups with null", () => {
    const state = stateWith([{ name: "A" }], { "a@x.com": "A", "b@x.com": "A" });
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
    const state = stateWith([{ name: "A" }], { "a@x.com": "A", "b@x.com": "A" });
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
    assert.strictEqual(validateOrgGroupName("x".repeat(41), []), "orgGroupNameTooLong");
  });

  test("validateOrgGroupName rejects a duplicate in another case", () => {
    assert.strictEqual(
      validateOrgGroupName("MYCOMPANY", ["MyCompany"]),
      "orgGroupNameDuplicate",
    );
  });

  test("validateOrgGroupName allows renaming a group to its own name", () => {
    assert.strictEqual(validateOrgGroupName("MyCompany", ["MyCompany"], "MyCompany"), null);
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
      keyOf({ username: "p@x.com", instanceUrl: "https://mycompany.my.salesforce.com" }),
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
        instanceUrl: "https://orgfarm-d6b52e0a37-dev-ed.develop.my.salesforce.com",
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
          instanceUrl: "https://flow-power-3821-dev-ed.scratch.my.salesforce.com",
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
          instanceUrl: "https://flow-power-3821-dev-ed.scratch.my.salesforce.com",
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
      { username: "one@x.com", instanceUrl: `https://${prefix}-one.my.salesforce.com` },
      { username: "two@x.com", instanceUrl: `https://${prefix}-two.my.salesforce.com` },
    ];
    assert.deepStrictEqual(suggestOrgGroups(orgs, emptyOrgGroupsState()), []);
  });

  test("suggestOrgGroups drops a singleton bucket", () => {
    const orgs: SalesforceOrg[] = [
      { username: "solo@x.com", instanceUrl: "https://lonely.my.salesforce.com" },
    ];
    assert.deepStrictEqual(suggestOrgGroups(orgs, emptyOrgGroupsState()), []);
  });

  test("suggestOrgGroups keeps a singleton whose target group already exists", () => {
    const orgs: SalesforceOrg[] = [
      { username: "solo@x.com", instanceUrl: "https://mycompany.my.salesforce.com" },
    ];
    const state = createOrgGroup(emptyOrgGroupsState(), "MyCompany");
    const suggestions = suggestOrgGroups(orgs, state);
    assert.strictEqual(suggestions.length, 1);
    assert.strictEqual(suggestions[0].group, "MyCompany");
    assert.deepStrictEqual(suggestions[0].usernames, ["solo@x.com"]);
  });

  test("suggestOrgGroups never re-proposes an already grouped org", () => {
    const orgs: SalesforceOrg[] = [
      { username: "p@x.com", instanceUrl: "https://mycompany.my.salesforce.com" },
      { username: "u@x.com", instanceUrl: "https://mycompany--uat.sandbox.my.salesforce.com" },
    ];
    let state = createOrgGroup(emptyOrgGroupsState(), "Elsewhere");
    state = assignOrgsToGroup(state, ["p@x.com"], "Elsewhere");
    const suggestions = suggestOrgGroups(orgs, state);
    assert.deepStrictEqual(suggestions, []);
  });

  test("suggestOrgGroups sorts buckets by descending count then name", () => {
    const orgs: SalesforceOrg[] = [
      { username: "b1@x.com", instanceUrl: "https://beta.my.salesforce.com" },
      { username: "b2@x.com", instanceUrl: "https://beta--uat.sandbox.my.salesforce.com" },
      { username: "a1@x.com", instanceUrl: "https://acme.my.salesforce.com" },
      { username: "a2@x.com", instanceUrl: "https://acme--uat.sandbox.my.salesforce.com" },
      { username: "a3@x.com", instanceUrl: "https://acme--dev.sandbox.my.salesforce.com" },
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
    const reconcileSelection = new Function(`${body}; return reconcileSelection;`)() as (
      selectionByGroup: Record<string, string[]>,
      orgs: { username?: string; groupName?: string }[],
    ) => { selectionByGroup: Record<string, string[]>; selectedRowKeys: string[] };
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
    assert.deepStrictEqual(result.selectedRowKeys.sort(), ["b@x.com", "c@x.com"]);
  });

  test("the LWC drop-order computation inserts the dragged group before the target", () => {
    // Lifted out of orgManager.js like the other webview contract helpers
    const source = readModuleFile("orgManager", "orgManager.js");
    const body = extractFunction(source, "reorderedGroupNames");
    const reorderedGroupNames = new Function(
      `${body}; return reorderedGroupNames;`,
    )() as (names: string[], dragged: string, target: string) => string[];
    // Drop C before A
    assert.deepStrictEqual(reorderedGroupNames(["A", "B", "C"], "C", "A"), ["C", "A", "B"]);
    // Drop A before C
    assert.deepStrictEqual(reorderedGroupNames(["A", "B", "C"], "A", "C"), ["B", "A", "C"]);
    // Drop onto the Ungrouped section (""), pinned last, puts the group last
    assert.deepStrictEqual(reorderedGroupNames(["A", "B", "C"], "A", ""), ["B", "C", "A"]);
    // Dropping a group onto itself changes nothing
    assert.deepStrictEqual(reorderedGroupNames(["A", "B", "C"], "B", "B"), ["A", "B", "C"]);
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
      { username: "p@x.com", instanceUrl: "https://mycompany.my.salesforce.com" },
      { username: "u@x.com", instanceUrl: "https://mycompany--uat.sandbox.my.salesforce.com" },
    ];
    const state = createOrgGroup(emptyOrgGroupsState(), "MYCOMPANY");
    const suggestions = suggestOrgGroups(orgs, state);
    assert.strictEqual(suggestions.length, 1);
    assert.strictEqual(suggestions[0].group, "MYCOMPANY");
    assert.strictEqual(suggestions[0].reason, "mydomain");
    assert.strictEqual(suggestions[0].domain, "mycompany");
  });
});
