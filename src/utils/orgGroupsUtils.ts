import { CacheManager } from "./cache-manager";
import { myDomainKeyOfUrl } from "./orgColorUtils";
import { SalesforceOrg } from "./orgUtils";

// Org groups: named, user-level groups of authenticated orgs shown as sections
// in the Orgs Manager panel. They are built automatically from the My Domain of
// each org every time the org list loads, and the user can add groups of their
// own and drag orgs between groups. An org the user placed by hand is never
// moved again by the automatic grouping. The whole state is ONE object stored under a single
// preference key, written atomically on every change (two keys could be left
// inconsistent by the globalState echo failure documented in cache-manager.ts).
export const ORG_GROUPS_PREF = "orgGroups";
export const ORG_GROUPS_STATE_VERSION = 1;
export const ORG_GROUP_NAME_MAX_LENGTH = 40;

export type OrgGroupDefinition = {
  name: string; // display name: the My Domain key, or what the user renamed it to
  collapsed: boolean; // view state, persisted with the group
  // The My Domain key the group gathers: a renamed group keeps receiving the new
  // orgs of its project. Absent when no key is known for the group.
  domain?: string;
};

export type OrgGroupsState = {
  version: number;
  groups: OrgGroupDefinition[]; // ordered: the panel renders sections in this order
  assignments: Record<string, string>; // lowercased username -> group name
  // My Domain keys of the groups the user deleted: never grouped again automatically
  dismissedDomains: string[];
  // Lowercased usernames the user put in Ungrouped: the automatic grouping leaves them there
  keptUngrouped: string[];
  // The order the user dragged the orgs of a section into: group name ("" for
  // Ungrouped) -> lowercased usernames. A section with no entry, and the orgs
  // missing from its entry, keep the default order of the panel.
  orgOrder: Record<string, string[]>;
  // The user dragged the groups into their own order: the group of the opened
  // project is no longer moved to the top
  groupsOrderedByUser: boolean;
};

export type OrgGroupSuggestion = {
  group: string;
  usernames: string[];
  domain: string;
};

// The only two functions that touch persistence: if org groups ever move to a
// file shared with the CLI, this pair is the whole change.
export function readOrgGroupsState(): OrgGroupsState {
  return normalizeOrgGroupsState(CacheManager.getPreference(ORG_GROUPS_PREF));
}

export async function writeOrgGroupsState(
  state: OrgGroupsState,
): Promise<void> {
  await CacheManager.setPreference(ORG_GROUPS_PREF, state);
}

export function emptyOrgGroupsState(): OrgGroupsState {
  return {
    version: ORG_GROUPS_STATE_VERSION,
    groups: [],
    assignments: {},
    dismissedDomains: [],
    keptUngrouped: [],
    orgOrder: {},
    groupsOrderedByUser: false,
  };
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
  const usedDomains = new Set<string>();
  for (const group of (raw as OrgGroupsState).groups) {
    if (
      typeof group !== "object" ||
      group === null ||
      typeof group.name !== "string"
    ) {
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
    const definition: OrgGroupDefinition = {
      name: name,
      collapsed: group.collapsed === true,
    };
    // One group per domain: a second claim on the same key is dropped
    const domain = normalizeDomain(group.domain);
    if (domain && !usedDomains.has(domain)) {
      usedDomains.add(domain);
      definition.domain = domain;
    }
    groups.push(definition);
  }
  const rawDismissed = (raw as OrgGroupsState).dismissedDomains;
  const dismissedDomains = Array.isArray(rawDismissed)
    ? [...new Set(rawDismissed.map(normalizeDomain).filter(Boolean))]
    : [];
  const rawKept = (raw as OrgGroupsState).keptUngrouped;
  const keptUngrouped = Array.isArray(rawKept)
    ? [
        ...new Set(
          rawKept
            .filter((username) => typeof username === "string")
            .map(normalizeUsername)
            .filter(Boolean),
        ),
      ]
    : [];
  const assignments: Record<string, string> = {};
  for (const [username, groupName] of Object.entries(
    (raw as OrgGroupsState).assignments,
  )) {
    if (typeof groupName !== "string") {
      continue;
    }
    const exactName = exactNameByLower.get(groupName.toLowerCase());
    if (exactName) {
      assignments[normalizeUsername(username)] = exactName;
    }
  }
  // Added after version 1 shipped: a state without it reads as no custom order
  const orgOrder: Record<string, string[]> = {};
  const rawOrder = (raw as OrgGroupsState).orgOrder;
  if (
    typeof rawOrder === "object" &&
    rawOrder !== null &&
    !Array.isArray(rawOrder)
  ) {
    for (const [groupName, usernames] of Object.entries(rawOrder)) {
      const exactName =
        groupName === "" ? "" : exactNameByLower.get(groupName.toLowerCase());
      if (exactName === undefined || !Array.isArray(usernames)) {
        continue;
      }
      const ordered = [
        ...new Set(
          usernames
            .filter((username) => typeof username === "string")
            .map(normalizeUsername)
            .filter(Boolean),
        ),
      ];
      if (ordered.length > 0) {
        orgOrder[exactName] = ordered;
      }
    }
  }
  return {
    version: ORG_GROUPS_STATE_VERSION,
    groups: groups,
    assignments: assignments,
    dismissedDomains: dismissedDomains,
    // An org cannot be both in a group and kept ungrouped: the group wins
    keptUngrouped: keptUngrouped.filter((username) => !assignments[username]),
    orgOrder: orgOrder,
    groupsOrderedByUser: (raw as OrgGroupsState).groupsOrderedByUser === true,
  };
}

export function normalizeUsername(username: string): string {
  return (username || "").trim().toLowerCase();
}

export function groupOfUsername(
  state: OrgGroupsState,
  username: string,
): string {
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

export function createOrgGroup(
  state: OrgGroupsState,
  name: string,
  domain?: string,
): OrgGroupsState {
  const definition: OrgGroupDefinition = {
    name: name.trim(),
    collapsed: false,
  };
  const normalizedDomain = normalizeDomain(domain);
  if (normalizedDomain) {
    definition.domain = normalizedDomain;
  }
  return { ...state, groups: [...state.groups, definition] };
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
  const orgOrder: Record<string, string[]> = {};
  for (const [groupName, usernames] of Object.entries(state.orgOrder)) {
    orgOrder[groupName === name ? trimmed : groupName] = usernames;
  }
  return {
    ...state,
    groups: state.groups.map((group) =>
      group.name === name ? { ...group, name: trimmed } : group,
    ),
    assignments: assignments,
    orgOrder: orgOrder,
  };
}

// The orgs go back to Ungrouped and stay there, and the group's domain is
// dismissed so the automatic grouping does not build it again at the next load
export function deleteOrgGroup(
  state: OrgGroupsState,
  name: string,
): OrgGroupsState {
  const assignments: Record<string, string> = {};
  const released: string[] = [];
  for (const [username, groupName] of Object.entries(state.assignments)) {
    if (groupName !== name) {
      assignments[username] = groupName;
    } else {
      released.push(username);
    }
  }
  const deleted = state.groups.find((group) => group.name === name);
  const dismissedDomains =
    deleted?.domain && !state.dismissedDomains.includes(deleted.domain)
      ? [...state.dismissedDomains, deleted.domain]
      : state.dismissedDomains;
  const orgOrder = { ...state.orgOrder };
  delete orgOrder[name];
  return {
    ...state,
    groups: state.groups.filter((group) => group.name !== name),
    assignments: assignments,
    dismissedDomains: dismissedDomains,
    keptUngrouped: [...new Set([...state.keptUngrouped, ...released])],
    orgOrder: orgOrder,
  };
}

// group null or "" ungroups, and keeps the orgs ungrouped: the automatic grouping
// no longer moves them. An unknown target group leaves the state unchanged:
// groups are only ever created through createOrgGroup / applyOrgGroupSuggestions,
// never as a side effect of an assignment (a stale panel in another window must
// not resurrect a deleted group). `order`, when given, is the new order of the
// target section (the orgs were dropped at a precise place in it).
export function assignOrgsToGroup(
  state: OrgGroupsState,
  usernames: string[],
  group: string | null,
  order?: string[],
): OrgGroupsState {
  const target = group || "";
  if (target !== "" && !state.groups.some((g) => g.name === target)) {
    return state;
  }
  const assignments = { ...state.assignments };
  const kept = new Set(state.keptUngrouped);
  const moved = new Set<string>();
  for (const username of usernames) {
    const key = normalizeUsername(username);
    if (!key) {
      continue;
    }
    moved.add(key);
    if (target === "") {
      delete assignments[key];
      kept.add(key);
    } else {
      assignments[key] = target;
      kept.delete(key);
    }
  }
  // A moved org leaves the custom order of the section it came from
  const orgOrder: Record<string, string[]> = {};
  for (const [groupName, ordered] of Object.entries(state.orgOrder)) {
    const remaining =
      groupName === target ? ordered : ordered.filter((key) => !moved.has(key));
    if (remaining.length > 0) {
      orgOrder[groupName] = remaining;
    }
  }
  const next = {
    ...state,
    assignments: assignments,
    keptUngrouped: [...kept],
    orgOrder: orgOrder,
  };
  return order ? setOrgGroupOrder(next, target, order) : next;
}

// The order the user dragged the orgs of a section into ("" is Ungrouped). An
// empty list resets the section to the default order of the panel. An unknown
// group leaves the state unchanged.
export function setOrgGroupOrder(
  state: OrgGroupsState,
  group: string,
  usernames: string[],
): OrgGroupsState {
  if (group !== "" && !state.groups.some((g) => g.name === group)) {
    return state;
  }
  const ordered = [
    ...new Set(usernames.map(normalizeUsername).filter(Boolean)),
  ];
  const orgOrder = { ...state.orgOrder };
  if (ordered.length > 0) {
    orgOrder[group] = ordered;
  } else {
    delete orgOrder[group];
  }
  return { ...state, orgOrder: orgOrder };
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

export function reorderOrgGroups(
  state: OrgGroupsState,
  orderedNames: string[],
): OrgGroupsState {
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
  return { ...state, groups: reordered, groupsOrderedByUser: true };
}

export function pruneOrgGroupAssignments(
  state: OrgGroupsState,
  removedUsernames: string[],
): OrgGroupsState {
  const assignments = { ...state.assignments };
  const removed = new Set(removedUsernames.map(normalizeUsername));
  for (const username of removed) {
    delete assignments[username];
  }
  const orgOrder: Record<string, string[]> = {};
  for (const [groupName, ordered] of Object.entries(state.orgOrder)) {
    const remaining = ordered.filter((username) => !removed.has(username));
    if (remaining.length > 0) {
      orgOrder[groupName] = remaining;
    }
  }
  return {
    ...state,
    assignments: assignments,
    keptUngrouped: state.keptUngrouped.filter(
      (username) => !removed.has(username),
    ),
    orgOrder: orgOrder,
  };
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

// The automatic grouping, run on every load of the org list: each ungrouped org
// joins the group of its My Domain, created when it does not exist yet (from
// two orgs on). A renamed group keeps its domain, a deleted one stays dismissed,
// and an org already grouped or kept ungrouped by the user is never moved. Returns the state unchanged (same
// content) when there is nothing to do: the caller writes only on a change.
export function applyAutomaticOrgGroups(
  orgs: SalesforceOrg[],
  state: OrgGroupsState,
): OrgGroupsState {
  let next = state;
  for (const suggestion of suggestOrgGroups(orgs, next)) {
    let target = findGroupForDomain(next, suggestion.domain);
    if (!target) {
      // A group of another project already holds that name: leave the orgs alone
      if (
        validateOrgGroupName(
          suggestion.group,
          next.groups.map((group) => group.name),
        )
      ) {
        continue;
      }
      next = createOrgGroup(next, suggestion.group, suggestion.domain);
      target = next.groups[next.groups.length - 1];
    } else if (!target.domain) {
      const adopted = target.name;
      next = {
        ...next,
        groups: next.groups.map((group) =>
          group.name === adopted
            ? { ...group, domain: suggestion.domain }
            : group,
        ),
      };
    }
    next = assignOrgsToGroup(next, suggestion.usernames, target.name);
  }
  return next;
}

// The groups the automatic grouping would build or extend for the orgs that are
// not grouped yet. Nothing is written here.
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
  const dismissed = new Set(state.dismissedDomains);
  const kept = new Set(state.keptUngrouped);
  const buckets = new Map<string, string[]>();
  for (const org of orgs) {
    if (
      !org.username ||
      groupOfUsername(state, org.username) !== "" ||
      kept.has(normalizeUsername(org.username))
    ) {
      continue;
    }
    const { key } = orgGroupKeyForOrg(org, orgsByUsername);
    if (!key || dismissed.has(key)) {
      continue;
    }
    const usernames = buckets.get(key) || [];
    usernames.push(org.username);
    buckets.set(key, usernames);
  }
  const suggestions: OrgGroupSuggestion[] = [];
  for (const [key, usernames] of buckets.entries()) {
    const existing = findGroupForDomain(state, key);
    if (usernames.length < 2 && !existing) {
      continue;
    }
    suggestions.push({
      group: existing?.name || key,
      usernames: usernames,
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

// The group of the opened sfdx-hardis project: the one that remembers one of
// its My Domains (it survives a rename) and still holds orgs of the project,
// else the group holding the most orgs of these My Domains. An automatic group
// whose orgs were all moved out stays stored but the panel hides it, so it is
// never the project group. Null when no project is open or none of its orgs is grouped.
export function findProjectOrgGroup(
  state: OrgGroupsState,
  orgs: SalesforceOrg[],
  projectDomains: Set<string>,
): string | null {
  if (projectDomains.size === 0) {
    return null;
  }
  const orgsByUsername = new Map<string, SalesforceOrg>();
  for (const org of orgs) {
    if (org.username) {
      orgsByUsername.set(normalizeUsername(org.username), org);
    }
  }
  const counts = new Map<string, number>();
  for (const org of orgs) {
    const group = org.username ? groupOfUsername(state, org.username) : "";
    if (!group) {
      continue;
    }
    const { key } = orgGroupKeyForOrg(org, orgsByUsername);
    if (key && projectDomains.has(key)) {
      counts.set(group, (counts.get(group) || 0) + 1);
    }
  }
  const byDomain = state.groups.find(
    (group) =>
      group.domain &&
      projectDomains.has(group.domain) &&
      (counts.get(group.name) || 0) > 0,
  );
  if (byDomain) {
    return byDomain.name;
  }
  let best: string | null = null;
  let bestCount = 0;
  // Ties go to the group listed first
  for (const group of state.groups) {
    const count = counts.get(group.name) || 0;
    if (count > bestCount) {
      best = group.name;
      bestCount = count;
    }
  }
  return best;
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
    const hubKey =
      devHub && !devHub.isScratch ? keyFromHost(devHub.instanceUrl) : null;
    return hubKey
      ? { key: hubKey, reason: "devhub" }
      : { key: null, reason: null };
  }
  const key = keyFromHost(org.instanceUrl);
  return key ? { key: key, reason: "mydomain" } : { key: null, reason: null };
}

// The My Domain of an org host, as a group key. A key too long to be a group
// name is skipped rather than cut: a cut key would bucket two different My
// Domains together under the same prefix
function keyFromHost(instanceUrl: string | undefined): string | null {
  const key = myDomainKeyOfUrl(instanceUrl);
  return key && key.length <= ORG_GROUP_NAME_MAX_LENGTH ? key : null;
}

function normalizeDomain(domain: unknown): string {
  return typeof domain === "string" ? domain.trim().toLowerCase() : "";
}

// The group that gathers a domain: the one that remembers it, else a group
// named after it that has no domain yet
function findGroupForDomain(
  state: OrgGroupsState,
  domain: string,
): OrgGroupDefinition | undefined {
  return (
    state.groups.find((group) => group.domain === domain) ||
    state.groups.find(
      (group) => !group.domain && group.name.toLowerCase() === domain,
    )
  );
}
