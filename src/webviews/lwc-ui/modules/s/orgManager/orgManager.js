import { LightningElement, api, track } from "lwc";
import { SharedMixin } from "s/sharedMixin";
import { getAvatarClass, getUsernameInitials } from "s/avatarUtils";
import { getOrgKindPillClass } from "s/pillUtils";

// Connection state of an org row, computed in ONE place so the Connected pill,
// the row actions and the removal recommendations can never disagree.
// "pending": the row arrived before the org was probed (two-phase load).
// Same rule as isOrgConnected in src/utils/orgConnectionUtils.ts, which webview code cannot
// import: change both together.
function orgConnectionState(org) {
  if (org.connectionStatusPending) {
    return "pending";
  }
  const scratchStatus = (org.status || "").toString().toLowerCase();
  if (scratchStatus === "expired" || scratchStatus === "deleted") {
    return "disconnected";
  }
  const status = (org.connectedStatus || "").toString().trim().toLowerCase();
  if (status) {
    return status === "connected" || status === "authorized"
      ? "connected"
      : "disconnected";
  }
  // A scratch org is never probed: `sf org list` asks its Dev Hub instead, and
  // the answer lands in `status`, not in `connectedStatus`. Without this every
  // scratch org reads as disconnected while the CLI shows it Active, and its
  // Open action is replaced by Reconnect.
  return scratchStatus === "active" ? "connected" : "disconnected";
}

// Group name validation, answering an i18n key or null. Kept in sync with the
// extension copy in src/utils/orgGroupsUtils.ts: change both together (the
// agreement is asserted by src/test/suite/orgGroupsUtils.test.ts).
function validateOrgGroupName(name, existingNames, currentName) {
  const trimmed = (name || "").trim();
  if (trimmed.length === 0) {
    return "orgGroupNameEmpty";
  }
  if (trimmed.length > 40) {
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

// The username normalization of the group assignments, mirroring
// normalizeUsername in src/utils/orgGroupsUtils.ts
function normalizeOrgUsername(username) {
  return (username || "").trim().toLowerCase();
}

// Drops from the selection every username whose row is no longer in that
// section: after a group round trip the rows re-bucket, and a selection kept on
// moved rows would leave "Forget selected" armed with zero visible checkbox.
function reconcileSelection(selectionByGroup, orgs) {
  const groupOfRow = new Map(
    (orgs || []).map((org) => [org.username, org.groupName || ""]),
  );
  const reconciled = {};
  const selectedRowKeys = [];
  for (const [group, usernames] of Object.entries(selectionByGroup || {})) {
    const kept = (usernames || []).filter(
      (username) => groupOfRow.get(username) === group,
    );
    if (kept.length > 0) {
      reconciled[group] = kept;
      selectedRowKeys.push(...kept);
    }
  }
  return { selectionByGroup: reconciled, selectedRowKeys: selectedRowKeys };
}

// The order of the rows in every section: the default org, the default Dev
// Hub, then production orgs, Developer Edition orgs (typed "other"), sandboxes
// and scratch orgs. Inside each type the rows keep the order of `sf org list`
// (by instance URL). Contract-tested by
// src/test/suite/orgGroupsUtils.test.ts.
function sortOrgsByImportance(orgs) {
  const typeRank = { production: 0, other: 1, sandbox: 2, scratch: 3 };
  const rankOf = (org) => {
    const type =
      org.orgType ||
      (org.isScratch ? "scratch" : org.isSandbox ? "sandbox" : "other");
    return typeRank[type] ?? typeRank.other;
  };
  const roleOf = (org) =>
    org.isDefaultUsername ? 0 : org.isDefaultDevHubUsername ? 1 : 2;
  return (orgs || [])
    .map((org, index) => ({ org, index }))
    .sort(
      (a, b) =>
        roleOf(a.org) - roleOf(b.org) ||
        rankOf(a.org) - rankOf(b.org) ||
        a.index - b.index,
    )
    .map((entry) => entry.org);
}

// The order of the rows in the group of the opened project, where the pipeline
// is known: production, the major orgs from the closest to production (preprod,
// uat, integration...), the other sandboxes, Developer Edition orgs, then
// scratch orgs. Equal rows keep the order they came in. Contract-tested by
// src/test/suite/orgGroupsUtils.test.ts.
function sortProjectOrgs(orgs) {
  const kindRank = {
    production: 0,
    major: 1,
    sandbox: 2,
    unknownSandbox: 2,
    dev: 3,
    scratch: 4,
  };
  const rankOf = (org) => kindRank[org.colorKind] ?? 3;
  return (orgs || [])
    .map((org, index) => ({ org, index }))
    .sort(
      (a, b) =>
        rankOf(a.org) - rankOf(b.org) ||
        (b.org.majorLevel || 0) - (a.org.majorLevel || 0) ||
        a.index - b.index,
    )
    .map((entry) => entry.org);
}

// The group order after dropping `dragged` on the section of `target`: the
// dragged group lands before the target, or just under it when `after` is set,
// and last when dropped on the Ungrouped section ("", pinned last). The caller
// reads `after` from the half of the section the pointer is over, the way a row
// drop does: without it, putting a group under another meant aiming at the NEXT
// section, which is out of reach when that section is collapsed to its header.
// Contract-tested by src/test/suite/orgGroupsUtils.test.ts.
function reorderedGroupNames(names, dragged, target, after) {
  if (dragged === target || !names.includes(dragged)) {
    return [...names];
  }
  const without = names.filter((name) => name !== dragged);
  if (target === "" || !without.includes(target)) {
    return [...without, dragged];
  }
  without.splice(without.indexOf(target) + (after ? 1 : 0), 0, dragged);
  return without;
}

// The groups in the order the panel shows them: the group of the opened
// project first, until the user drags the groups into their own order.
// Contract-tested by src/test/suite/orgGroupsUtils.test.ts.
function displayedGroupNames(names, projectGroup, orderedByUser) {
  if (orderedByUser || !projectGroup || !names.includes(projectGroup)) {
    return [...names];
  }
  return [projectGroup, ...names.filter((name) => name !== projectGroup)];
}

// The rows of a section in the order the user dragged them into: the orgs
// listed in `order` (lowercased usernames) first, in that order, then the
// others in the default order they came in. Contract-tested by
// src/test/suite/orgGroupsUtils.test.ts.
function applyCustomOrder(rows, order) {
  if (!Array.isArray(order) || order.length === 0) {
    return rows;
  }
  const rank = new Map(order.map((username, index) => [username, index]));
  const rankOf = (row) => {
    const key = (row.username || "").trim().toLowerCase();
    return rank.has(key) ? rank.get(key) : order.length;
  };
  return rows
    .map((row, index) => ({ row, index }))
    .sort((a, b) => rankOf(a.row) - rankOf(b.row) || a.index - b.index)
    .map((entry) => entry.row);
}

// The keys of a section after dropping the `moving` rows on the row
// `targetKey`: before it, or after it when `after` is set. A null target
// drops them at the end. Contract-tested by src/test/suite/orgGroupsUtils.test.ts.
function reorderedRowKeys(keys, moving, targetKey, after) {
  const movingSet = new Set(moving);
  const without = keys.filter((key) => !movingSet.has(key));
  const ordered = [...keys.filter((key) => movingSet.has(key))];
  for (const key of moving) {
    if (!ordered.includes(key)) {
      ordered.push(key);
    }
  }
  let at = without.length;
  if (targetKey !== null && without.includes(targetKey)) {
    at = without.indexOf(targetKey) + (after ? 1 : 0);
  } else if (targetKey !== null && movingSet.has(targetKey)) {
    // Dropped on one of the rows being moved: they stay where they were
    return [...keys];
  }
  without.splice(at, 0, ...ordered);
  return without;
}

export default class OrgManager extends SharedMixin(LightningElement) {
  @track orgs = [];
  @track columns = [];
  @track tableColumns = [];
  tableColumnsHaveGrip = false;
  @track sections = [];
  @track selectedRowKeys = [];
  @track viewAll = false;
  @track draftValues = [];
  @track validationErrors = [];
  @track loading = false;
  @track groupModal = null;
  orgGroups = {
    version: 1,
    groups: [],
    assignments: {},
    orgOrder: {},
    groupsOrderedByUser: false,
  };
  // The group of the opened sfdx-hardis project, tagged and listed first
  projectGroup = null;
  selectionByGroup = {};
  draftsByGroup = {};
  collapsedByGroup = {};
  internalCommands = [];

  get isLoading() {
    return this.loading === true;
  }

  get isInitialLoading() {
    return this.loading === true && (!this.orgs || this.orgs.length === 0);
  }

  get hasSelection() {
    return this.selectedRowKeys && this.selectedRowKeys.length > 0;
  }

  get hasAliasChanges() {
    return this.draftValues && this.draftValues.length > 0;
  }

  get hasValidationErrors() {
    return this.validationErrors && this.validationErrors.length > 0;
  }

  get hasNoOrgs() {
    return !this.isLoading && (this.orgs || []).length === 0;
  }

  get hasGroupModal() {
    return this.groupModal !== null;
  }

  @api
  initialize(data) {
    data = data || {};
    // Update loading flag if provided (used for spinner during initial load and refresh)
    if (Object.prototype.hasOwnProperty.call(data, "loading")) {
      this.loading = data.loading === true;
    }
    if (Object.prototype.hasOwnProperty.call(data, "orgGroups")) {
      this.acceptOrgGroups(data.orgGroups);
    }
    if (Object.prototype.hasOwnProperty.call(data, "projectGroup")) {
      this.projectGroup = data.projectGroup || null;
    }
    const columns = [
      {
        label: this.t("instanceUrlLabel"),
        fieldName: "instanceUrl",
        type: "url",
        typeAttributes: {
          label: { fieldName: "instanceLabel" },
          target: "_blank",
        },
        cellAttributes: { class: { fieldName: "rowClass" } },
      },
      {
        label: this.t("typeLabel"),
        fieldName: "typeLabel",
        type: "typePill",
        typeAttributes: {
          label: { fieldName: "typeLabel" },
          pillClass: { fieldName: "typePillClass" },
          tooltip: { fieldName: "typeTooltip" },
        },
        initialWidth: 115,
        cellAttributes: { class: { fieldName: "rowClass" } },
      },
      {
        label: this.t("usernameLabel"),
        fieldName: "username",
        type: "avatarText",
        typeAttributes: {
          initials: { fieldName: "usernameInitials" },
          avatarClass: { fieldName: "usernameAvatarClass" },
        },
        cellAttributes: { class: { fieldName: "rowClass" } },
      },
      {
        // "API" over values like 67.0: the full label never fit the column
        label: this.t("orgApiColumnLabel"),
        fieldName: "apiVersion",
        type: "text",
        initialWidth: 75,
        cellAttributes: { class: { fieldName: "rowClass" } },
      },
      {
        label: this.t("aliasLabel"),
        fieldName: "alias",
        type: "text",
        editable: true,
        // Wide enough for a full alias (helios-integration, INTEGRATION):
        // people find their org by its alias, the username shrinks first
        initialWidth: 165,
        cellAttributes: { class: { fieldName: "rowClass" } },
      },
      {
        label: this.t("connectedLabel"),
        fieldName: "connectedLabel",
        type: "statusPill",
        typeAttributes: {
          label: { fieldName: "connectedLabel" },
          pillClass: { fieldName: "connectedPillClass" },
        },
        initialWidth: 135,
        cellAttributes: { class: { fieldName: "rowClass" } },
      },
      {
        label: this.t("roleLabel"),
        fieldName: "defaultLabel",
        type: "statusPill",
        typeAttributes: {
          label: { fieldName: "defaultLabel" },
          pillClass: { fieldName: "rolePillClass" },
        },
        initialWidth: 130,
        cellAttributes: { class: { fieldName: "rowClass" } },
      },
      {
        // No header label: "Actions" never fit the narrow column, and each row
        // button already carries its own accessible name
        label: "",
        type: "action",
        fieldName: "rowActions",
        typeAttributes: {
          rowActions: { fieldName: "rowActions" },
        },
        initialWidth: 60,
        cellAttributes: { class: { fieldName: "rowClass" } },
      },
    ];
    // No wrap / clip text menu on the headers: it cut every label short
    for (const column of columns) {
      column.hideDefaultActions = true;
    }
    // New columns redraw every table and close an open row menu: they are
    // replaced only when they changed (the language)
    if (JSON.stringify(columns) !== JSON.stringify(this.columns)) {
      this.columns = columns;
      this.refreshTableColumns();
    }
    // Only refresh the org rows when the payload includes them; a loading-only
    // update should keep the existing rows visible underneath the spinner.
    if (!Object.prototype.hasOwnProperty.call(data, "orgs")) {
      return;
    }
    this.orgs = data.orgs || [];
    // Normalize rows: compute connected label/variant and ensure username exists as key
    this.orgs = this.orgs.map((o) => ({
      ...o,
      username: o.username || o.loginUrl || o.instanceUrl,
      alias: o.alias || "",
      apiVersion: o.apiVersion || o.instanceApiVersion || "",
      groupName: o.groupName || "",
      // The host without its Salesforce suffix (mycompany--uat rather than
      // mycompany--uat.sandbox.my.salesforce.com): the part that tells orgs
      // apart is the one a narrow column keeps. The link opens the full URL.
      // Type column: the colors of the window coloring (typePill cell type)
      typeLabel: o.typeLabel || o.orgType || "",
      typePillClass: getOrgKindPillClass(o.colorKind),
      typeTooltip: o.typeTooltip || "",
      instanceLabel:
        o.instanceHost ||
        (o.instanceUrl || "").replace(/^https?:\/\//, "").replace(/\/$/, ""),
      // Connected column: the rows arrive before the orgs are probed
      // ("pending" state), with a pulsing "Checking..." pill until the
      // complete list replaces them.
      connectedLabel:
        orgConnectionState(o) === "pending"
          ? this.t("checking")
          : orgConnectionState(o) === "connected"
            ? this.t("connectedLabel")
            : this.t("disconnectedStatus"),
      // Pill CSS class for the Connected column (statusPill cell type)
      connectedPillClass:
        orgConnectionState(o) === "pending"
          ? "hardis-pill hardis-status-running"
          : orgConnectionState(o) === "connected"
            ? "hardis-pill hardis-status-success"
            : "hardis-pill hardis-status-failed",
      // Initials avatar for the username column (avatarText cell type). The
      // color variant is stable per username (hash of the name).
      usernameInitials: getUsernameInitials(
        o.username || o.loginUrl || o.instanceUrl,
      ),
      usernameAvatarClass: getAvatarClass(
        o.username || o.loginUrl || o.instanceUrl,
      ),
      // Compute row actions for the Actions column: Open (connected), Reconnect (disconnected), Remove (always)
      rowActions: (() => {
        const connectionState = orgConnectionState(o);
        const isConnected = connectionState === "connected";
        const isScratch =
          (o.orgType || "").toString().toLowerCase() === "scratch";
        const isSandbox =
          (o.orgType || "").toString().toLowerCase() === "sandbox";
        const actions = [];
        if (connectionState === "pending") {
          // Status not known yet: only the actions that need no connection
          actions.push({
            label: this.t("removeLabel"),
            name: "remove",
            variant: "destructive",
            iconName: "utility:delete",
          });
          return actions;
        }
        if (isConnected) {
          actions.push({
            label: this.t("openLabel"),
            name: "open",
            iconName: "utility:new_window",
          });
          if (!o.isDefaultUsername) {
            actions.push({
              label: this.t("setAsDefaultOrg"),
              name: "setDefault",
              iconName: "utility:check",
            });
          }
          if (o.isDevHub && !o.isDefaultDevHubUsername) {
            actions.push({
              label: this.t("setAsDefaultDevHub"),
              name: "setDefaultDevHub",
              iconName: "utility:check",
            });
          }
          // Org operations for non-scratch orgs
          if (!isScratch) {
            actions.push({
              label: this.t("freezeUsers"),
              name: "freezeUsers",
              iconName: "utility:lock",
            });
            actions.push({
              label: this.t("unfreezeUsers"),
              name: "unfreezeUsers",
              iconName: "utility:unlock",
            });
            actions.push({
              label: this.t("purgeObsoleteFlowsVersions"),
              name: "purgeFlows",
              iconName: "utility:recycle_bin_full",
            });
          }
          // External Client App credentials rotation (all org types)
          actions.push({
            label: this.t("rotateExtClientAppCredentials"),
            name: "rotateExtClientAppCredentials",
            iconName: "utility:key",
          });
          // Scratch org operations
          if (isScratch) {
            actions.push({
              label: this.t("deleteScratchOrgs"),
              name: "deleteScratchOrg",
              iconName: "utility:delete",
            });
          }
          // Sandbox-specific operations
          if (isSandbox) {
            actions.push({
              label: this.t("activateInvalidUserEmailsInSandbox"),
              name: "activateInvalidEmails",
              iconName: "utility:email",
            });
            actions.push({
              label: this.t("sandboxRefreshBefore"),
              name: "sandboxRefreshBefore",
              iconName: "utility:refresh",
            });
            actions.push({
              label: this.t("sandboxRefreshAfter"),
              name: "sandboxRefreshAfter",
              iconName: "utility:refresh",
            });
          }
        } else {
          actions.push({
            label: this.t("reconnectLabel"),
            name: "reconnect",
            iconName: "utility:link",
          });
        }
        // The keyboard way to do what a drag does
        if ((this.orgGroups.groups || []).length > 0) {
          actions.push({
            label: this.t("orgGroupMoveAction"),
            name: "moveToGroup",
            iconName: "utility:move",
          });
        }
        actions.push({
          label: this.t("removeLabel"),
          name: "remove",
          variant: "destructive",
          iconName: "utility:delete",
        });
        return actions;
      })(),
      // CSS class used by cellAttributes to highlight default org rows
      rowClass:
        o.isDefaultUsername || o.isDefaultDevHubUsername
          ? "org-default-row"
          : "",
      defaultLabel: o.isDefaultUsername
        ? this.t("defaultOrgLabel")
        : o.isDefaultDevHubUsername
          ? this.t("devHub")
          : "",
      // Pill CSS class for the Role column (statusPill cell type)
      rolePillClass: o.isDefaultUsername
        ? "hardis-pill hardis-status-success"
        : "hardis-pill hardis-status-unknown",
    }));
    // The default org and Dev Hub first, then production, Developer Edition,
    // sandbox, scratch.
    // The bucketing into sections is stable, so each section keeps this order
    this.orgs = sortOrgsByImportance(this.orgs);

    // A push (the probed rows a few seconds after opening, a refresh) keeps
    // what the user is doing on the rows still listed: their selection and the
    // aliases being edited
    const reconciled = reconcileSelection(this.selectionByGroup, this.orgs);
    this.selectionByGroup = reconciled.selectionByGroup;
    this.selectedRowKeys = reconciled.selectedRowKeys;
    const groupOfRow = new Map(
      this.orgs.map((org) => [org.username, org.groupName || ""]),
    );
    const draftsByGroup = {};
    for (const [group, drafts] of Object.entries(this.draftsByGroup)) {
      const kept = (drafts || []).filter(
        (draft) => groupOfRow.get(draft.username) === group,
      );
      if (kept.length > 0) {
        draftsByGroup[group] = kept;
      }
    }
    this.draftsByGroup = draftsByGroup;
    this.refreshFlatDraftValues();
    if (this.draftValues.length === 0) {
      this.validationErrors = [];
    }
    this.rebuildSections();
  }

  @api
  handleMessage(messageType, data) {
    switch (messageType) {
      case "refreshOrgs":
        this.handleRefresh(data && data.all === true);
        break;
      case "orgGroupsUpdated": {
        this.acceptOrgGroups(data && data.orgGroups);
        if (
          data &&
          Object.prototype.hasOwnProperty.call(data, "projectGroup")
        ) {
          this.projectGroup = data.projectGroup || null;
        }
        this.restampRowGroups();
        // Rows re-bucketed: a selection kept on moved rows would arm "Forget
        // selected" with zero visible checkbox
        const reconciled = reconcileSelection(this.selectionByGroup, this.orgs);
        this.selectionByGroup = reconciled.selectionByGroup;
        this.selectedRowKeys = reconciled.selectedRowKeys;
        this.rebuildSections();
        break;
      }
      case "commandResult":
        this.handleCommandResult(data);
        break;
      default:
        console.log("Unknown message type:", messageType, data);
    }
  }

  // ---- Group sections ----

  // Keeps the group state and seeds the collapse map from the stored flags
  acceptOrgGroups(state) {
    const groups = state && Array.isArray(state.groups) ? state.groups : [];
    this.orgGroups = {
      version: 1,
      groups: groups,
      assignments: (state && state.assignments) || {},
      orgOrder: (state && state.orgOrder) || {},
      groupsOrderedByUser: !!(state && state.groupsOrderedByUser),
    };
    // The Ungrouped section has no stored flag: its local collapse state is kept
    const ungroupedCollapsed = this.collapsedByGroup[""] === true;
    this.collapsedByGroup = { "": ungroupedCollapsed };
    for (const group of groups) {
      this.collapsedByGroup[group.name] = group.collapsed === true;
    }
  }

  // Re-stamps groupName on the rows the panel already holds: a group round
  // trip never reloads the org list
  restampRowGroups() {
    const assignments = this.orgGroups.assignments || {};
    const canMove = (this.orgGroups.groups || []).length > 0;
    this.orgs = (this.orgs || []).map((org) => ({
      ...org,
      groupName: assignments[normalizeOrgUsername(org.username)] || "",
      // The first group created, or the last one deleted, adds or removes the
      // Move to group action of every row
      rowActions: this.withMoveAction(org.rowActions || [], canMove),
    }));
  }

  withMoveAction(rowActions, canMove) {
    const actions = rowActions.filter(
      (action) => action.name !== "moveToGroup",
    );
    if (!canMove) {
      return actions;
    }
    const moveAction = {
      label: this.t("orgGroupMoveAction"),
      name: "moveToGroup",
      iconName: "utility:move",
    };
    // Just above Remove, which stays last
    const removeIndex = actions.findIndex((action) => action.name === "remove");
    const at = removeIndex === -1 ? actions.length : removeIndex;
    return [...actions.slice(0, at), moveAction, ...actions.slice(at)];
  }

  // Builds the section model: the groups in their stored order, then the
  // Ungrouped section (the orgs no group gathered) pinned last. An automatic
  // group with no org in the current list is not shown (it comes back with its
  // orgs); a group the user created stays, so orgs can be dragged into it.
  rebuildSections() {
    if ((this.orgs || []).length === 0) {
      // The empty state replaces the sections: no Ungrouped header over nothing
      this.sections = [];
      return;
    }
    const rowsByGroup = new Map();
    for (const org of this.orgs || []) {
      const name = org.groupName || "";
      rowsByGroup.set(name, [...(rowsByGroup.get(name) || []), org]);
    }
    const byName = new Map(
      (this.orgGroups.groups || []).map((group) => [group.name, group]),
    );
    const definitions = this.groupNames
      .map((name) => byName.get(name))
      .filter((group) => rowsByGroup.has(group.name) || !group.domain)
      .map((group) => ({ name: group.name, canEdit: true }));
    const hasGroups = definitions.length > 0;
    definitions.push({ name: "", canEdit: false });
    // The grip as soon as a row can go somewhere: another section, or another
    // place in its own section
    const canDrag =
      hasGroups || [...rowsByGroup.values()].some((rows) => rows.length > 1);
    if (canDrag !== this.tableColumnsHaveGrip) {
      this.tableColumnsHaveGrip = canDrag;
      this.refreshTableColumns();
    }
    const orgOrder = this.orgGroups.orgOrder || {};
    const sections = [];
    for (const definition of definitions) {
      const isProjectGroup =
        definition.name !== "" && definition.name === this.projectGroup;
      const defaultRows = rowsByGroup.get(definition.name) || [];
      const rows = applyCustomOrder(
        isProjectGroup ? sortProjectOrgs(defaultRows) : defaultRows,
        orgOrder[definition.name],
      );
      const hasCustomOrder = (orgOrder[definition.name] || []).length > 0;
      const collapsed = this.collapsedByGroup[definition.name] === true;
      const drafts = this.draftsByGroup[definition.name] || [];
      sections.push({
        key: definition.name === "" ? "__ungrouped__" : definition.name,
        showDragHandle: definition.canEdit,
        name: definition.name,
        label:
          definition.name === ""
            ? this.t("orgGroupUngrouped")
            : definition.name,
        countLabel:
          rows.length === 1
            ? this.t("orgGroupCountOne")
            : this.t("orgGroupCount", { count: rows.length }),
        canEdit: definition.canEdit,
        isUngrouped: definition.name === "",
        isProjectGroup: isProjectGroup,
        resetOrderDisabled: !hasCustomOrder,
        sectionClass: this.sectionClassFor(definition.name),
        expanded: !collapsed,
        chevronIcon: collapsed ? "utility:chevronright" : "utility:chevrondown",
        toggleTitle: collapsed
          ? this.t("orgGroupToggleExpand")
          : this.t("orgGroupToggleCollapse"),
        isEmpty: rows.length === 0,
        emptyHint:
          definition.name === ""
            ? this.t("orgGroupUngroupedEmptyHint")
            : this.t("orgGroupEmptyHint"),
        rows: rows,
        draftValues: drafts,
        selectedRows: this.selectionByGroup[definition.name] || [],
        hideCheckboxColumn: drafts.length > 0,
      });
    }
    this.sections = sections;
  }

  // The grip column only when there is another section to drop a row on
  refreshTableColumns() {
    this.tableColumns = this.tableColumnsHaveGrip
      ? [
          {
            label: "",
            fieldName: "username",
            type: "dragHandle",
            typeAttributes: { tooltip: this.t("orgGroupDragOrgTooltip") },
            initialWidth: 36,
            hideDefaultActions: true,
          },
          ...this.columns,
        ]
      : this.columns;
  }

  sectionClassFor(name) {
    let sectionClass = "org-group-section";
    if (name !== "" && name === this.projectGroup) {
      sectionClass += " org-group-section-project";
    }
    if (this.dropTargetGroup === name) {
      sectionClass += " org-group-drop-target";
    }
    if (this.groupDropTarget === name) {
      sectionClass += " org-group-drop-slot";
    }
    return sectionClass;
  }

  handleToggleGroup(event) {
    const name = event.currentTarget.dataset.group || "";
    const collapsed = !(this.collapsedByGroup[name] === true);
    this.collapsedByGroup[name] = collapsed;
    const section = this.sections.find((entry) => entry.name === name);
    if (section) {
      section.expanded = !collapsed;
      section.chevronIcon = collapsed
        ? "utility:chevronright"
        : "utility:chevrondown";
      section.toggleTitle = collapsed
        ? this.t("orgGroupToggleExpand")
        : this.t("orgGroupToggleCollapse");
    }
    if (name !== "") {
      // The Ungrouped section has no stored definition: its collapse stays local
      window.sendMessageToVSCode({
        type: "setOrgGroupCollapsed",
        data: { name: name, collapsed: collapsed },
      });
    }
  }

  // ---- Drag and drop: group sections to reorder, org rows to move ----

  draggedGroupName = null;
  draggedUsername = null;
  dropTargetGroup = null;
  // Where a dragged group section would land: the section it goes next to, and
  // whether it goes under it. Separate from dropTargetGroup, which highlights
  // the whole section an org row would move into.
  groupDropTarget = null;
  groupDropAfter = false;
  // The row an org was dropped on, from the table's "rowdrop" event, which
  // fires just before the drop reaches the section
  pendingRowDrop = null;

  handleGroupDragStart(event) {
    this.draggedGroupName = event.currentTarget.dataset.group || "";
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", this.draggedGroupName);
  }

  handleRowDragStart(event) {
    this.draggedUsername = (event.detail && event.detail.key) || null;
  }

  handleRowDrop(event) {
    this.pendingRowDrop = event.detail || null;
  }

  handleGroupDragOver(event) {
    if (!this.draggedGroupName && !this.draggedUsername) {
      return;
    }
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    if (this.draggedGroupName) {
      const over = event.currentTarget.dataset.group || "";
      if (over === this.draggedGroupName) {
        this.setGroupDropTarget(null, false);
        return;
      }
      const others = this.groupNames.filter(
        (name) => name !== this.draggedGroupName,
      );
      if (others.length === 0) {
        this.setGroupDropTarget(null, false);
        return;
      }
      // The slot the group would take, 0 to others.length
      const rect = event.currentTarget.getBoundingClientRect();
      const lowerHalf = event.clientY > rect.top + rect.height / 2;
      const index = others.indexOf(over);
      const slot =
        over === "" || index < 0 ? others.length : index + (lowerHalf ? 1 : 0);
      // Always the line UNDER a section, except for the very first slot: one
      // line, always in the same place for a given slot
      if (slot === 0) {
        this.setGroupDropTarget(others[0], false);
      } else {
        this.setGroupDropTarget(others[slot - 1], true);
      }
      return;
    }
    if (this.draggedUsername) {
      // An org dragged inside its own section is reordered, which its row
      // marker shows: the section highlight is for a move to another group
      const target = event.currentTarget.dataset.group || "";
      const row = (this.orgs || []).find(
        (org) => org.username === this.draggedUsername,
      );
      this.setDropTarget(
        row && (row.groupName || "") === target ? null : target,
      );
    }
  }

  setGroupDropTarget(name, after) {
    if (this.groupDropTarget === name && this.groupDropAfter === after) {
      return;
    }
    this.groupDropTarget = name;
    this.groupDropAfter = after;
    this.refreshSectionClasses();
  }

  // Rebuilds the array rather than mutating sectionClass on its items: an
  // in-place mutation left the section the pointer had just left showing its
  // old marker, so two drop lines appeared at once.
  refreshSectionClasses() {
    this.sections = this.sections.map((section) => ({
      ...section,
      sectionClass: this.sectionClassFor(section.name),
      dropLineAbove:
        this.groupDropTarget === section.name && !this.groupDropAfter,
      dropLineBelow:
        this.groupDropTarget === section.name && this.groupDropAfter,
    }));
  }

  setDropTarget(name) {
    if (this.dropTargetGroup === name) {
      return;
    }
    this.dropTargetGroup = name;
    this.refreshSectionClasses();
  }

  handleGroupDragEnd() {
    this.draggedGroupName = null;
    this.draggedUsername = null;
    this.setGroupDropTarget(null, false);
    this.setDropTarget(null);
    for (const table of this.template.querySelectorAll("s-hardis-datatable")) {
      table.clearRowDropMarker();
    }
  }

  handleGroupDrop(event) {
    event.preventDefault();
    const draggedGroup = this.draggedGroupName;
    const draggedUsername = this.draggedUsername;
    const rowDrop = this.pendingRowDrop;
    const dropAfter = this.groupDropAfter;
    const dropTarget = this.groupDropTarget;
    this.pendingRowDrop = null;
    this.handleGroupDragEnd();
    const target = event.currentTarget.dataset.group || "";
    if (draggedUsername) {
      this.dropOrgs(draggedUsername, target, rowDrop);
      return;
    }
    if (!draggedGroup || !dropTarget) {
      return;
    }
    // The slot the line showed, not the section the pointer happened to be on
    const names = reorderedGroupNames(
      this.groupNames,
      draggedGroup,
      dropTarget,
      dropAfter,
    );
    if (JSON.stringify(names) === JSON.stringify(this.groupNames)) {
      return;
    }
    // Optimistic local reorder for snappiness; the extension persists and
    // pushes the confirmed state right after
    const byName = new Map(
      this.orgGroups.groups.map((group) => [group.name, group]),
    );
    this.orgGroups = {
      ...this.orgGroups,
      groups: names.map((name) => byName.get(name)).filter(Boolean),
      groupsOrderedByUser: true,
    };
    this.rebuildSections();
    window.sendMessageToVSCode({
      type: "reorderOrgGroups",
      data: { names: names },
    });
  }

  // A dragged row that is part of the selection takes the whole selection
  // along. Dropped on a row, the orgs land just before or after it: in their
  // own section that reorders it, in another one it also moves them there.
  dropOrgs(draggedUsername, target, rowDrop) {
    const usernames = (this.selectedRowKeys || []).includes(draggedUsername)
      ? [...this.selectedRowKeys]
      : [draggedUsername];
    const moving = new Set(usernames);
    const sameSection = (this.orgs || []).every(
      (org) => !moving.has(org.username) || (org.groupName || "") === target,
    );
    if (!rowDrop) {
      if (!sameSection) {
        this.moveRowsToGroup(usernames, target);
      }
      return;
    }
    const section = this.sections.find((entry) => entry.name === target);
    const keys = (section ? section.rows : []).map((row) => row.username);
    const order = reorderedRowKeys(keys, usernames, rowDrop.key, rowDrop.after);
    if (!sameSection) {
      this.moveRowsToGroup(usernames, target, order);
      return;
    }
    if (JSON.stringify(order) === JSON.stringify(keys)) {
      return;
    }
    this.setSectionOrder(target, order);
  }

  moveRowsToGroup(usernames, target, order) {
    const moving = new Set(usernames);
    const changed = (this.orgs || []).some(
      (org) => moving.has(org.username) && (org.groupName || "") !== target,
    );
    if (!changed) {
      return;
    }
    // Optimistic local move; the extension persists and pushes the confirmed state
    this.orgs = (this.orgs || []).map((org) =>
      moving.has(org.username) ? { ...org, groupName: target } : org,
    );
    if (order) {
      this.orgGroups = {
        ...this.orgGroups,
        orgOrder: {
          ...(this.orgGroups.orgOrder || {}),
          [target]: order.map(normalizeOrgUsername),
        },
      };
    }
    const reconciled = reconcileSelection(this.selectionByGroup, this.orgs);
    this.selectionByGroup = reconciled.selectionByGroup;
    this.selectedRowKeys = reconciled.selectedRowKeys;
    this.rebuildSections();
    const data = { usernames: usernames, group: target };
    if (order) {
      data.order = order;
    }
    window.sendMessageToVSCode({ type: "moveOrgsToGroup", data: data });
  }

  // The rows of a section in the given order, or [] for the default order
  setSectionOrder(group, usernames) {
    const orgOrder = { ...(this.orgGroups.orgOrder || {}) };
    if (usernames.length > 0) {
      orgOrder[group] = usernames.map(normalizeOrgUsername);
    } else {
      delete orgOrder[group];
    }
    // Optimistic local reorder; the extension persists and pushes the confirmed state
    this.orgGroups = { ...this.orgGroups, orgOrder: orgOrder };
    this.rebuildSections();
    window.sendMessageToVSCode({
      type: "setOrgGroupOrder",
      data: { group: group, usernames: usernames },
    });
  }

  handleResetOrderClick(event) {
    this.setSectionOrder(event.currentTarget.dataset.group || "", []);
  }

  handleResetAllGroupsClick() {
    // The confirmation is owned by the extension (native dialog)
    window.sendMessageToVSCode({ type: "resetOrgGroups", data: {} });
  }

  // ---- Group modal (create / rename / move) ----

  // The groups as the panel lists them, which is also the order a group drop
  // records: the first drag keeps exactly what the user sees
  get groupNames() {
    return displayedGroupNames(
      (this.orgGroups.groups || []).map((group) => group.name),
      this.projectGroup,
      this.orgGroups.groupsOrderedByUser === true,
    );
  }

  openMoveModal(row) {
    const current = row.groupName || "";
    const options = [
      ...this.groupNames.map((name) => ({ label: name, value: name })),
      { label: this.t("orgGroupUngrouped"), value: "" },
    ].filter((option) => option.value !== current);
    this.groupModal = {
      isMove: true,
      title: this.t("orgGroupModalMoveOrgTitle", {
        org: row.alias || row.username,
      }),
      username: row.username,
      options: options,
      targetValue: options.length > 0 ? options[0].value : "",
      error: "",
    };
  }

  handleGroupModalTargetChange(event) {
    this.groupModal = { ...this.groupModal, targetValue: event.detail.value };
  }

  handleNewGroupClick() {
    this.groupModal = {
      title: this.t("orgGroupModalNewTitle"),
      currentName: "",
      nameValue: "",
      error: "",
    };
  }

  handleRenameGroupClick(event) {
    const name = event.currentTarget.dataset.group || "";
    this.groupModal = {
      title: this.t("orgGroupModalRenameTitle", { group: name }),
      currentName: name,
      nameValue: name,
      error: "",
    };
  }

  handleDeleteGroupClick(event) {
    // The confirmation is owned by the extension (native dialog)
    window.sendMessageToVSCode({
      type: "deleteOrgGroup",
      data: { name: event.currentTarget.dataset.group || "" },
    });
  }

  handleGroupModalNameChange(event) {
    const value = event.target.value;
    this.groupModal = { ...this.groupModal, nameValue: value };
    this.refreshGroupModalError();
  }

  refreshGroupModalError() {
    const modal = this.groupModal;
    if (!modal) {
      return;
    }
    const errorKey = validateOrgGroupName(
      modal.nameValue,
      this.groupNames,
      modal.currentName,
    );
    this.groupModal = {
      ...modal,
      error: errorKey ? this.t(errorKey) : "",
    };
  }

  get groupModalHasError() {
    return !!(this.groupModal && this.groupModal.error);
  }

  handleGroupModalCancel() {
    this.groupModal = null;
  }

  handleGroupModalConfirm() {
    const modal = this.groupModal;
    if (!modal) {
      return;
    }
    if (modal.isMove) {
      this.groupModal = null;
      this.moveRowsToGroup([modal.username], modal.targetValue || "");
      return;
    }
    const errorKey = validateOrgGroupName(
      modal.nameValue,
      this.groupNames,
      modal.currentName,
    );
    if (errorKey) {
      this.groupModal = { ...modal, error: this.t(errorKey) };
      return;
    }
    const name = (modal.nameValue || "").trim();
    window.sendMessageToVSCode(
      modal.currentName
        ? {
            type: "renameOrgGroup",
            data: { name: modal.currentName, newName: name },
          }
        : { type: "createOrgGroup", data: { name: name } },
    );
    this.groupModal = null;
  }

  // ---- Existing panel actions ----

  handleConnect() {
    window.sendMessageToVSCode({
      type: "runCommand",
      data: { command: "sf hardis:org:select" },
    });
  }

  handleRefresh(all = false) {
    // If called as an event handler the first argument will be an Event object.
    // Treat a non-boolean `all` argument as "no explicit flag" and fall back to the UI toggle.
    const explicitAll = typeof all === "boolean" ? all : undefined;
    const allFlag = explicitAll === true ? true : this.viewAll === true;
    // Always send a boolean for `all` so the backend can rely on `data.all === true` checks
    window.sendMessageToVSCode({
      type: "refreshOrgsFromUi",
      data: { all: !!allFlag },
    });
  }

  handleViewAllToggle(event) {
    this.viewAll = event.target.checked === true;
    // Immediately refresh to reflect the new view mode
    this.handleRefresh(this.viewAll === true);
  }

  get hasRecommended() {
    return this.recommendedUsernames.length > 0;
  }

  // Return an array of usernames considered "recommended" for removal:
  // disconnected, deleted, expired, or production orgs
  get recommendedUsernames() {
    const now = Date.now();
    return (this.orgs || [])
      .filter((o) => {
        const connectionState = orgConnectionState(o);
        if (connectionState === "pending") {
          // Not probed yet: never recommend removing an org on an unknown status
          return false;
        }
        const connected = connectionState === "connected";
        const deleted =
          o.deleted === true ||
          o.isDeleted === true ||
          (o.status || "").toString().toLowerCase().includes("deleted") ||
          (o.connectedStatus || "")
            .toString()
            .toLowerCase()
            .includes("deleted");
        let expired = false;
        try {
          if (o.expirationDate) {
            const exp = new Date(o.expirationDate).getTime();
            if (!isNaN(exp) && exp < now) expired = true;
          }
        } catch (e) {
          // ignore date parse errors ^^
        }
        const isProduction =
          (o.orgType || "").toString().toLowerCase() === "production";
        return !connected || deleted || expired || isProduction;
      })
      .map((o) => o.username)
      .filter(Boolean);
  }

  handleRemoveRecommended() {
    const recommendedUsernames = this.recommendedUsernames || [];

    window.sendMessageToVSCode({
      type: "removeRecommended",
      data: { usernames: recommendedUsernames },
    });
  }

  handleRowSelection(event) {
    const group = event.currentTarget.dataset.group || "";
    const selectedRows = event.detail.selectedRows || [];
    this.selectionByGroup[group] = selectedRows.map((r) => r.username);
    // The datatable already renders what the user clicked: feeding the
    // selection back here re-renders it mid-interaction and the next click
    // lands on a table that just dropped its checkmarks. section.selectedRows
    // is only set by rebuildSections, for renders that replace the rows.
    this.selectedRowKeys = this.collectSelectedUsernames();
  }

  collectSelectedUsernames() {
    const usernames = [];
    for (const groupUsernames of Object.values(this.selectionByGroup)) {
      usernames.push(...groupUsernames);
    }
    return usernames;
  }

  handleForgetSelected() {
    const usernames = this.collectSelectedUsernames();
    if (!usernames || usernames.length === 0) return;

    window.sendMessageToVSCode({ type: "forgetOrgs", data: { usernames } });
  }

  handleRowAction(event) {
    const actionName = event.detail.action.name;
    const row = event.detail.row;
    if (actionName === "moveToGroup") {
      this.openMoveModal(row);
      return;
    }
    // Handle Actions column events (open, reconnect, remove)
    if (actionName === "open") {
      const internalCommand = {
        command: `sf org open --target-org ${row.username}`,
        commandId: Math.random(),
        progressMessage: `Opening org ${row.username}...`,
        callback: () => {
          // After opening the org, refresh the list to update connected status
          this.handleRefresh(this.viewAll === true);
        },
      };
      this.requestRunInternalCommand(internalCommand);
    } else if (actionName === "setDefault") {
      const internalCommand = {
        command: `sf config set target-org ${row.username}`,
        commandId: Math.random(),
        progressMessage: `Setting org ${row.username} as default org...`,
        callback: () => {
          // After opening the org, refresh the list to update connected status
          this.handleRefresh(this.viewAll === true);
        },
      };
      this.requestRunInternalCommand(internalCommand);
    } else if (actionName === "setDefaultDevHub") {
      const internalCommand = {
        command: `sf config set target-dev-hub ${row.username}`,
        commandId: Math.random(),
        progressMessage: `Setting org ${row.username} as default Dev Hub...`,
        callback: () => {
          // After opening the org, refresh the list to update connected status
          this.handleRefresh(this.viewAll === true);
        },
      };
      this.requestRunInternalCommand(internalCommand);
    } else if (actionName === "freezeUsers") {
      window.sendMessageToVSCode({
        type: "runCommand",
        data: {
          command: `sf hardis:org:user:freeze --target-org ${row.username}`,
        },
      });
    } else if (actionName === "unfreezeUsers") {
      window.sendMessageToVSCode({
        type: "runCommand",
        data: {
          command: `sf hardis:org:user:unfreeze --target-org ${row.username}`,
        },
      });
    } else if (actionName === "purgeFlows") {
      window.sendMessageToVSCode({
        type: "runCommand",
        data: {
          command: `sf hardis:org:purge:flow --target-org ${row.username}`,
        },
      });
    } else if (actionName === "deleteScratchOrg") {
      window.sendMessageToVSCode({
        type: "runCommand",
        data: {
          command: `sf hardis:scratch:delete --target-org ${row.username}`,
        },
      });
    } else if (actionName === "activateInvalidEmails") {
      window.sendMessageToVSCode({
        type: "runCommand",
        data: {
          command: `sf hardis:org:user:activateinvalid --target-org ${row.username}`,
        },
      });
    } else if (actionName === "sandboxRefreshBefore") {
      window.sendMessageToVSCode({
        type: "runCommand",
        data: {
          command: `sf hardis:org:refresh:before-refresh --target-org ${row.username}`,
        },
      });
    } else if (actionName === "sandboxRefreshAfter") {
      window.sendMessageToVSCode({
        type: "runCommand",
        data: {
          command: `sf hardis:org:refresh:after-refresh --target-org ${row.username}`,
        },
      });
    } else if (actionName === "rotateExtClientAppCredentials") {
      window.sendMessageToVSCode({
        type: "runCommand",
        data: {
          command: `sf hardis:org:ext-client-app:rotate-credentials --target-org ${row.username}`,
        },
      });
    } else if (actionName === "reconnect") {
      window.sendMessageToVSCode({
        type: "connectOrg",
        data: { username: row.username, instanceUrl: row.instanceUrl },
      });
    } else if (actionName === "remove") {
      window.sendMessageToVSCode({
        type: "forgetOrgs",
        data: { usernames: [row.username] },
      });
    }
  }

  handleDraftValuesChange(event) {
    const group = event.currentTarget.dataset.group || "";
    const newDrafts = event.detail.draftValues;
    const groupDrafts = [...(this.draftsByGroup[group] || [])];
    for (const newDraft of newDrafts) {
      const existingDraftIndex = groupDrafts.findIndex(
        (draft) => draft.username === newDraft.username,
      );

      // Only include the alias field in draft values to avoid highlighting other columns
      const cleanDraft = {
        username: newDraft.username,
        alias: newDraft.alias,
      };

      if (existingDraftIndex !== -1) {
        // Update existing draft
        groupDrafts[existingDraftIndex] = cleanDraft;
      } else {
        // Add new draft
        groupDrafts.push(cleanDraft);
      }
    }
    this.setGroupDrafts(group, groupDrafts);
  }

  handleCancelAliasChanges(event) {
    const group = event.currentTarget.dataset.group || "";
    this.setGroupDrafts(group, []);
    this.validationErrors = [];
  }

  handleSaveAliases(event) {
    const group = event.currentTarget.dataset.group || "";
    // Clear previous validation errors
    this.validationErrors = [];

    // Get draft values from the event (native datatable behavior)
    const draftValues =
      event.detail.draftValues || this.draftsByGroup[group] || [];

    // Validate all alias changes before submitting
    const validationErrors = [];
    const validatedChanges = [];

    for (const draft of draftValues) {
      const alias = (draft.alias || "").trim();
      const username = draft.username;

      // Skip empty aliases (they will be unset)
      if (!alias) {
        validatedChanges.push({ username, alias: "" });
        continue;
      }

      // Validate alias compliance with Salesforce CLI requirements
      const validationError = this.validateAlias(alias);
      if (validationError) {
        validationErrors.push({
          username: username,
          alias: alias,
          error: validationError,
        });
        continue;
      }

      validatedChanges.push({ username, alias });
    }

    // If there are validation errors, store them and don't proceed
    if (validationErrors.length > 0) {
      this.validationErrors = validationErrors;
      return;
    }

    // All validations passed, update the orgs data directly for immediate display
    const updatedOrgs = this.orgs.map((org) => {
      const change = validatedChanges.find(
        (entry) => entry.username === org.username,
      );
      if (change) {
        return { ...org, alias: change.alias };
      }
      return org;
    });
    this.orgs = updatedOrgs;

    // Clear the drafts of that table and send to VS Code to save aliases
    this.setGroupDrafts(group, []);
    this.rebuildSections();
    window.sendMessageToVSCode({
      type: "saveAliases",
      data: {
        aliasChanges: validatedChanges,
      },
    });
  }

  validateAlias(alias) {
    // Salesforce CLI alias validation rules

    // Check length (1-64 characters)
    if (alias.length < 1 || alias.length > 64) {
      return this.t("aliasLengthError");
    }

    // Check if it starts with a letter or underscore
    if (!/^[a-zA-Z_]/.test(alias)) {
      return this.t("aliasStartError");
    }

    // Check if it contains only valid characters (letters, numbers, underscores, hyphens)
    if (!/^[a-zA-Z0-9_-]+$/.test(alias)) {
      return this.t("aliasCharError");
    }

    return null; // No validation errors
  }

  // Store the alias drafts of a group table, and lock its row selection while drafts are pending
  setGroupDrafts(group, drafts) {
    this.draftsByGroup[group] = drafts;
    const section = this.sections.find((entry) => entry.name === group);
    if (section) {
      section.draftValues = drafts;
      section.hideCheckboxColumn = drafts.length > 0;
    }
    this.refreshFlatDraftValues();
  }

  refreshFlatDraftValues() {
    const flat = [];
    for (const drafts of Object.values(this.draftsByGroup)) {
      flat.push(...drafts);
    }
    this.draftValues = flat;
  }

  requestRunInternalCommand(internalCommand) {
    window.sendMessageToVSCode({
      type: "runInternalCommand",
      data: JSON.parse(JSON.stringify(internalCommand)),
    });
    this.internalCommands.push(internalCommand);
  }

  /* jscpd:ignore-start */
  handleCommandResult(data) {
    if (data && data.command && data.commandId) {
      // If found in internalCommands: Execute callback of the command, then remove it from internalCommands
      const cmdIndex = this.internalCommands.findIndex(
        (cmd) => cmd.commandId === data.commandId,
      );
      if (cmdIndex !== -1) {
        const cmd = this.internalCommands[cmdIndex];
        if (cmd.callback && typeof cmd.callback === "function") {
          try {
            cmd.callback(data);
          } catch (e) {
            // ignore callback errors
          }
        }
        // Delete the command from the internal list to avoid unbounded growth
        this.internalCommands.splice(cmdIndex, 1);
      }
    }
  }
  /* jscpd:ignore-end */
}
