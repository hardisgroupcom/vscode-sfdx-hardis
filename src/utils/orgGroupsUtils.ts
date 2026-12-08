import { SalesforceOrg } from "./orgUtils";

// Org groups: named, user-level groups of authenticated orgs shown as sections
// in the Orgs Manager panel. The whole state is ONE object stored under a single
// preference key, written atomically on every change (two keys could be left
// inconsistent by the globalState echo failure documented in cache-manager.ts).
export const ORG_GROUPS_PREF = "orgGroups";
export const ORG_GROUPS_STATE_VERSION = 1;
export const ORG_GROUP_NAME_MAX_LENGTH = 40;

export type OrgGroupDefinition = {
  name: string; // display name, exactly as the user typed it
  collapsed: boolean; // view state, persisted with the group
};

export type OrgGroupsState = {
  version: number;
  groups: OrgGroupDefinition[]; // ordered: the panel renders sections in this order
  assignments: Record<string, string>; // lowercased username -> group name
};

export type OrgGroupSuggestion = {
  group: string;
  usernames: string[];
  reason: "mydomain" | "devhub";
  domain: string;
};

export function emptyOrgGroupsState(): OrgGroupsState {
  return { version: ORG_GROUPS_STATE_VERSION, groups: [], assignments: {} };
}

// Migration + repair: never throws, anything unreadable yields the empty state.
// A future version bump migrates here, in one place.
export function normalizeOrgGroupsState(raw: unknown): OrgGroupsState {
  if (
    typeof raw !== "object" ||
    raw === null ||
    (raw as OrgGroupsState).version !== ORG_GROUPS_STATE_VERSION ||
    !Array.isArray((raw as OrgGroupsState).groups) ||
    typeof (raw as OrgGroupsState).assignments !== "object" ||
    (raw as OrgGroupsState).assignments === null
  ) {
    return emptyOrgGroupsState();
  }
  const seen = new Set<string>();
  const groups: OrgGroupDefinition[] = [];
  for (const group of (raw as OrgGroupsState).groups) {
    if (typeof group !== "object" || group === null || typeof group.name !== "string") {
      continue;
    }
    const lower = group.name.toLowerCase();
    if (seen.has(lower)) {
      continue;
    }
    seen.add(lower);
    groups.push({ name: group.name, collapsed: group.collapsed === true });
  }
  const assignments: Record<string, string> = {};
  for (const [username, groupName] of Object.entries((raw as OrgGroupsState).assignments)) {
    if (typeof groupName === "string" && seen.has(groupName.toLowerCase())) {
      assignments[normalizeUsername(username)] = groupName;
    }
  }
  return { version: ORG_GROUPS_STATE_VERSION, groups: groups, assignments: assignments };
}

export function normalizeUsername(username: string): string {
  return (username || "").trim().toLowerCase();
}

export function groupOfUsername(state: OrgGroupsState, username: string): string {
  return state.assignments[normalizeUsername(username)] || "";
}

export function decorateOrgsWithGroups(
  orgs: SalesforceOrg[],
  state: OrgGroupsState,
): (SalesforceOrg & { groupName: string })[] {
  return orgs.map((org) => ({
    ...org,
    groupName: org.username ? groupOfUsername(state, org.username) : "",
  }));
}

export function createOrgGroup(state: OrgGroupsState, name: string): OrgGroupsState {
  return {
    ...state,
    groups: [...state.groups, { name: name.trim(), collapsed: false }],
  };
}

export function renameOrgGroup(
  state: OrgGroupsState,
  name: string,
  newName: string,
): OrgGroupsState {
  const trimmed = newName.trim();
  const assignments: Record<string, string> = {};
  for (const [username, groupName] of Object.entries(state.assignments)) {
    assignments[username] = groupName === name ? trimmed : groupName;
  }
  return {
    ...state,
    groups: state.groups.map((group) =>
      group.name === name ? { ...group, name: trimmed } : group,
    ),
    assignments: assignments,
  };
}

export function deleteOrgGroup(state: OrgGroupsState, name: string): OrgGroupsState {
  const assignments: Record<string, string> = {};
  for (const [username, groupName] of Object.entries(state.assignments)) {
    if (groupName !== name) {
      assignments[username] = groupName;
    }
  }
  return {
    ...state,
    groups: state.groups.filter((group) => group.name !== name),
    assignments: assignments,
  };
}

// group null or "" ungroups. An unknown target group leaves the state unchanged:
// groups are only ever created through createOrgGroup / applyOrgGroupSuggestions,
// never as a side effect of an assignment (a stale panel in another window must
// not resurrect a deleted group).
export function assignOrgsToGroup(
  state: OrgGroupsState,
  usernames: string[],
  group: string | null,
): OrgGroupsState {
  const target = group || "";
  if (target !== "" && !state.groups.some((g) => g.name === target)) {
    return state;
  }
  const assignments = { ...state.assignments };
  for (const username of usernames) {
    const key = normalizeUsername(username);
    if (!key) {
      continue;
    }
    if (target === "") {
      delete assignments[key];
    }
    else {
      assignments[key] = target;
    }
  }
  return { ...state, assignments: assignments };
}

export function setOrgGroupCollapsed(
  state: OrgGroupsState,
  name: string,
  collapsed: boolean,
): OrgGroupsState {
  if (!state.groups.some((group) => group.name === name)) {
    return state;
  }
  return {
    ...state,
    groups: state.groups.map((group) =>
      group.name === name ? { ...group, collapsed: collapsed } : group,
    ),
  };
}

export function reorderOrgGroups(state: OrgGroupsState, orderedNames: string[]): OrgGroupsState {
  const byName = new Map(state.groups.map((group) => [group.name, group]));
  const reordered: OrgGroupDefinition[] = [];
  for (const name of orderedNames) {
    const group = byName.get(name);
    if (group) {
      reordered.push(group);
      byName.delete(name);
    }
  }
  // Groups missing from the given order keep their relative order, after the named ones
  for (const group of state.groups) {
    if (byName.has(group.name)) {
      reordered.push(group);
    }
  }
  return { ...state, groups: reordered };
}

export function pruneOrgGroupAssignments(
  state: OrgGroupsState,
  removedUsernames: string[],
): OrgGroupsState {
  const assignments = { ...state.assignments };
  for (const username of removedUsernames) {
    delete assignments[normalizeUsername(username)];
  }
  return { ...state, assignments: assignments };
}

// Returns an i18n KEY (the caller translates) or null when the name is valid.
// Kept in sync with the LWC copy in orgManager.js: change both together.
export function validateOrgGroupName(
  name: string,
  existingNames: string[],
  currentName?: string,
): string | null {
  const trimmed = (name || "").trim();
  if (trimmed.length === 0) {
    return "orgGroupNameEmpty";
  }
  if (trimmed.length > ORG_GROUP_NAME_MAX_LENGTH) {
    return "orgGroupNameTooLong";
  }
  const lower = trimmed.toLowerCase();
  const currentLower = (currentName || "").trim().toLowerCase();
  for (const existing of existingNames) {
    const existingLower = existing.trim().toLowerCase();
    if (existingLower === lower && existingLower !== currentLower) {
      return "orgGroupNameDuplicate";
    }
  }
  return null;
}
