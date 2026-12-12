import { CacheManager } from "./cache-manager";
import { shortenOrgHost } from "./orgColorUtils";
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

// The only two functions that touch persistence: if org groups ever move to a
// file shared with the CLI, this pair is the whole change.
export function readOrgGroupsState(): OrgGroupsState {
  return normalizeOrgGroupsState(CacheManager.getPreference(ORG_GROUPS_PREF));
}

export async function writeOrgGroupsState(state: OrgGroupsState): Promise<void> {
  await CacheManager.setPreference(ORG_GROUPS_PREF, state);
}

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
  // lowercased name -> the exact stored name, so a case-mismatched assignment
  // (externally damaged or synced state) is canonicalized instead of stamping a
  // groupName that matches no section
  const exactNameByLower = new Map<string, string>();
  const groups: OrgGroupDefinition[] = [];
  for (const group of (raw as OrgGroupsState).groups) {
    if (typeof group !== "object" || group === null || typeof group.name !== "string") {
      continue;
    }
    const name = group.name.trim();
    if (name.length === 0 || name.length > ORG_GROUP_NAME_MAX_LENGTH) {
      continue;
    }
    const lower = name.toLowerCase();
    if (exactNameByLower.has(lower)) {
      continue;
    }
    exactNameByLower.set(lower, name);
    groups.push({ name: name, collapsed: group.collapsed === true });
  }
  const assignments: Record<string, string> = {};
  for (const [username, groupName] of Object.entries((raw as OrgGroupsState).assignments)) {
    if (typeof groupName !== "string") {
      continue;
    }
    const exactName = exactNameByLower.get(groupName.toLowerCase());
    if (exactName) {
      assignments[normalizeUsername(username)] = exactName;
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

// Build group suggestions for the orgs that are not grouped yet. Display-only:
// the user reviews and applies them explicitly, nothing is written here.
export function suggestOrgGroups(
  orgs: SalesforceOrg[],
  state: OrgGroupsState,
): OrgGroupSuggestion[] {
  const orgsByUsername = new Map<string, SalesforceOrg>();
  for (const org of orgs) {
    if (org.username) {
      orgsByUsername.set(normalizeUsername(org.username), org);
    }
  }
  const buckets = new Map<string, { usernames: string[]; reason: "mydomain" | "devhub" }>();
  for (const org of orgs) {
    if (!org.username || groupOfUsername(state, org.username) !== "") {
      continue;
    }
    const { key, reason } = orgGroupKeyForOrg(org, orgsByUsername);
    if (!key || !reason) {
      continue;
    }
    const bucket = buckets.get(key) || { usernames: [], reason: reason };
    bucket.usernames.push(org.username);
    if (reason === "mydomain") {
      bucket.reason = "mydomain";
    }
    buckets.set(key, bucket);
  }
  const existingByLower = new Map(state.groups.map((group) => [group.name.toLowerCase(), group.name]));
  const suggestions: OrgGroupSuggestion[] = [];
  for (const [key, bucket] of buckets.entries()) {
    const existingName = existingByLower.get(key.toLowerCase());
    if (bucket.usernames.length < 2 && !existingName) {
      continue;
    }
    suggestions.push({
      group: existingName || key,
      usernames: bucket.usernames,
      reason: bucket.reason,
      domain: key,
    });
  }
  suggestions.sort((a, b) => {
    if (a.usernames.length !== b.usernames.length) {
      return b.usernames.length - a.usernames.length;
    }
    return a.group.localeCompare(b.group);
  });
  return suggestions;
}

// What group would this org naturally belong to? Sandboxes share their
// production's My Domain prefix; scratch orgs inherit their Dev Hub's key
// (their own host is generated and names nothing); hosts that name a
// Salesforce instance or a trial signup rather than a customer yield null.
export function orgGroupKeyForOrg(
  org: SalesforceOrg,
  orgsByUsername: Map<string, SalesforceOrg>,
): { key: string | null; reason: "mydomain" | "devhub" | null } {
  const isScratch =
    org.isScratch === true ||
    /\.scratch\.my\.salesforce\.com/i.test(org.instanceUrl || "");
  if (isScratch) {
    const devHub = org.devHubUsername
      ? orgsByUsername.get(normalizeUsername(org.devHubUsername))
      : undefined;
    // Depth 1 only: a Dev Hub is never a scratch org, so its key comes from
    // its own host, never from another Dev Hub lookup.
    const hubKey = devHub && !devHub.isScratch ? keyFromHost(devHub.instanceUrl) : null;
    return hubKey ? { key: hubKey, reason: "devhub" } : { key: null, reason: null };
  }
  const key = keyFromHost(org.instanceUrl);
  return key ? { key: key, reason: "mydomain" } : { key: null, reason: null };
}

// Hosts that name a Salesforce instance, not a customer (eu11, cs42, ap5...)
const LEGACY_INSTANCE_HOST_REGEX =
  /^(cs|na|eu|ap|um|usa|jp|in|ca|au|uk|de|sg|br|il|gs|r)\d+$/;

function keyFromHost(instanceUrl: string | undefined): string | null {
  const host = shortenOrgHost(instanceUrl || "");
  if (!host || host === "login" || host === "test" || host === "www") {
    return null;
  }
  let key = host;
  const doubleDashIndex = key.indexOf("--");
  if (doubleDashIndex > 0) {
    // Sandbox: the part before the first "--" is the production's My Domain
    key = key.slice(0, doubleDashIndex);
  }
  else if (key.endsWith("-dev-ed")) {
    key = key.slice(0, -"-dev-ed".length);
    if (/^orgfarm-[0-9a-f]+$/.test(key)) {
      // A signup org with no custom My Domain names nothing
      return null;
    }
  }
  if (LEGACY_INSTANCE_HOST_REGEX.test(key)) {
    return null;
  }
  // A key too long to be a group name is skipped rather than cut: a cut key
  // would bucket two different My Domains together under the same prefix
  return key && key.length <= ORG_GROUP_NAME_MAX_LENGTH ? key : null;
}
