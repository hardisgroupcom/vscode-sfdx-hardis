import * as assert from "assert";
import {
  assignOrgsToGroup,
  createOrgGroup,
  decorateOrgsWithGroups,
  deleteOrgGroup,
  emptyOrgGroupsState,
  groupOfUsername,
  normalizeOrgGroupsState,
  OrgGroupsState,
  pruneOrgGroupAssignments,
  renameOrgGroup,
  reorderOrgGroups,
  setOrgGroupCollapsed,
  validateOrgGroupName,
} from "../../utils/orgGroupsUtils";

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
