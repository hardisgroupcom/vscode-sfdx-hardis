import { LightningElement, api, track } from "lwc";
import { SharedMixin } from "s/sharedMixin";
import { getAvatarClass, getUsernameInitials } from "s/avatarUtils";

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

// The group order after dropping `dragged` on the section of `target`: the
// dragged group lands before the target, or last when dropped on the Ungrouped
// section (""). Contract-tested by src/test/suite/orgGroupsUtils.test.ts.
function reorderedGroupNames(names, dragged, target) {
  if (dragged === target || !names.includes(dragged)) {
    return [...names];
  }
  const without = names.filter((name) => name !== dragged);
  if (target === "" || !without.includes(target)) {
    return [...without, dragged];
  }
  without.splice(without.indexOf(target), 0, dragged);
  return without;
}

const NEW_GROUP_OPTION = "__new__";
const SECTION_CLASS = "org-group-section";
const SECTION_DROP_CLASS = "org-group-section org-group-drop-target";

export default class OrgManager extends SharedMixin(LightningElement) {
  @track orgs = [];
  @track columns = [];
  @track sections = [];
  @track selectedRowKeys = [];
  @track viewAll = false;
  @track draftValues = [];
  @track validationErrors = [];
  @track loading = false;
  @track groupModal = null;
  @track suggestionModal = null;
  orgGroups = { version: 1, groups: [], assignments: {} };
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

  get hasUngroupedOrgs() {
    return (this.orgs || []).some((org) => !org.groupName);
  }

  get selectionCountLabel() {
    return this.t("orgGroupCount", { count: this.selectedRowKeys.length });
  }

  get hasGroupModal() {
    return this.groupModal !== null;
  }

  get hasSuggestionModal() {
    return this.suggestionModal !== null;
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
    this.columns = [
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
        fieldName: "orgType",
        type: "text",
        initialWidth: 100,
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
        label: this.t("apiVersionLabel"),
        fieldName: "apiVersion",
        type: "text",
        cellAttributes: { class: { fieldName: "rowClass" } },
      },
      {
        label: this.t("aliasLabel"),
        fieldName: "alias",
        type: "text",
        editable: true,
        initialWidth: 120,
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
        initialWidth: 150,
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
        label: this.t("actionsLabel"),
        type: "action",
        fieldName: "rowActions",
        typeAttributes: {
          rowActions: { fieldName: "rowActions" },
        },
        cellAttributes: { class: { fieldName: "rowClass" } },
      },
    ];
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
      // strip protocol for display (label) and remove trailing slash
      instanceLabel: (o.instanceUrl || "")
        .replace(/^https?:\/\//, "")
        .replace(/\/$/, ""),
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
        const moveToGroupAction = {
          label: this.t("orgGroupMoveAction"),
          name: "moveToGroup",
          iconName: "utility:move",
        };
        if (connectionState === "pending") {
          // Status not known yet: only the actions that need no connection
          actions.push(moveToGroupAction);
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
        actions.push(moveToGroupAction);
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
    // If a default org or a default dev hub exists, move them to the top of the
    // list (inside its section, each stays first: the bucketing is stable)
    const prioritized = [];
    // find default org
    const defaultOrg = this.orgs.find((r) => r.isDefaultUsername === true);
    if (defaultOrg) prioritized.push(defaultOrg);
    // find default dev hub (different from default org)
    const defaultDevHub = this.orgs.find(
      (r) =>
        r.isDefaultDevHubUsername === true &&
        r.username !== (defaultOrg && defaultOrg.username),
    );
    if (defaultDevHub) prioritized.push(defaultDevHub);
    if (prioritized.length > 0) {
      const prioritizedUsernames = new Set(prioritized.map((r) => r.username));
      const rest = this.orgs.filter(
        (r) => !prioritizedUsernames.has(r.username),
      );
      this.orgs = [...prioritized, ...rest];
    }

    this.selectedRowKeys = [];
    this.selectionByGroup = {};
    this.draftValues = [];
    this.draftsByGroup = {};
    this.validationErrors = [];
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
        this.restampRowGroups();
        // Rows re-bucketed: a selection kept on moved rows would arm "Forget
        // selected" with zero visible checkbox
        const reconciled = reconcileSelection(this.selectionByGroup, this.orgs);
        this.selectionByGroup = reconciled.selectionByGroup;
        this.selectedRowKeys = reconciled.selectedRowKeys;
        this.rebuildSections();
        break;
      }
      case "orgGroupSuggestions":
        this.openSuggestionModal(data && data.suggestions);
        break;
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
    const groups =
      state && Array.isArray(state.groups) ? state.groups : [];
    this.orgGroups = {
      version: 1,
      groups: groups,
      assignments: (state && state.assignments) || {},
    };
    this.collapsedByGroup = {};
    for (const group of groups) {
      this.collapsedByGroup[group.name] = group.collapsed === true;
    }
  }

  // Re-stamps groupName on the rows the panel already holds: a group round
  // trip never reloads the org list
  restampRowGroups() {
    const assignments = this.orgGroups.assignments || {};
    this.orgs = (this.orgs || []).map((org) => ({
      ...org,
      groupName: assignments[normalizeOrgUsername(org.username)] || "",
    }));
  }

  // Builds the section model: the groups in their stored order, then the
  // Ungrouped section. With no group at all, one headerless section renders
  // exactly the single table the panel always had.
  rebuildSections() {
    const groups = this.orgGroups.groups || [];
    const hasGroups = groups.length > 0;
    const definitions = groups.map((group) => ({
      name: group.name,
      canEdit: true,
    }));
    definitions.push({ name: "", canEdit: false });
    const sections = [];
    for (const definition of definitions) {
      const rows = (this.orgs || []).filter(
        (org) => (org.groupName || "") === definition.name,
      );
      if (definition.name === "" && hasGroups && rows.length === 0) {
        // No empty Ungrouped section: it holds nothing to move
        continue;
      }
      const collapsed = this.collapsedByGroup[definition.name] === true;
      const drafts = this.draftsByGroup[definition.name] || [];
      sections.push({
        key: definition.name === "" ? "__ungrouped__" : definition.name,
        sectionClass: SECTION_CLASS,
        showDragHandle: hasGroups && definition.canEdit,
        name: definition.name,
        label:
          definition.name === ""
            ? this.t("orgGroupUngrouped")
            : definition.name,
        countLabel: this.t("orgGroupCount", { count: rows.length }),
        showHeader: hasGroups,
        canEdit: hasGroups && definition.canEdit,
        showUngroupedDesc: hasGroups && definition.name === "",
        expanded: !collapsed,
        chevronIcon: collapsed ? "utility:chevronright" : "utility:chevrondown",
        toggleTitle: collapsed
          ? this.t("orgGroupToggleExpand")
          : this.t("orgGroupToggleCollapse"),
        isEmpty: rows.length === 0,
        rows: rows,
        draftValues: drafts,
        selectedRows: this.selectionByGroup[definition.name] || [],
        hideCheckboxColumn: drafts.length > 0,
      });
    }
    this.sections = sections;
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

  // ---- Drag and drop reordering of the group sections ----

  draggedGroupName = null;

  handleGroupDragStart(event) {
    this.draggedGroupName = event.currentTarget.dataset.group || "";
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", this.draggedGroupName);
  }

  handleGroupDragOver(event) {
    if (!this.draggedGroupName) {
      return;
    }
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    const target = event.currentTarget.dataset.group || "";
    for (const section of this.sections) {
      section.sectionClass =
        section.name === target && target !== this.draggedGroupName
          ? SECTION_DROP_CLASS
          : SECTION_CLASS;
    }
  }

  handleGroupDragLeave(event) {
    const target = event.currentTarget.dataset.group || "";
    const section = this.sections.find((entry) => entry.name === target);
    if (section) {
      section.sectionClass = SECTION_CLASS;
    }
  }

  handleGroupDragEnd() {
    this.draggedGroupName = null;
    for (const section of this.sections) {
      section.sectionClass = SECTION_CLASS;
    }
  }

  handleGroupDrop(event) {
    event.preventDefault();
    const dragged = this.draggedGroupName;
    this.handleGroupDragEnd();
    if (!dragged) {
      return;
    }
    const target = event.currentTarget.dataset.group || "";
    const names = reorderedGroupNames(this.groupNames, dragged, target);
    if (JSON.stringify(names) === JSON.stringify(this.groupNames)) {
      return;
    }
    // Optimistic local reorder for snappiness; the extension persists and
    // pushes the confirmed state right after
    const byName = new Map(this.orgGroups.groups.map((group) => [group.name, group]));
    this.orgGroups = {
      ...this.orgGroups,
      groups: names.map((name) => byName.get(name)).filter(Boolean),
    };
    this.rebuildSections();
    window.sendMessageToVSCode({
      type: "reorderOrgGroups",
      data: { names: names },
    });
  }

  // ---- Group modal (create / rename / move) ----

  get groupNames() {
    return (this.orgGroups.groups || []).map((group) => group.name);
  }

  handleNewGroupClick() {
    this.groupModal = {
      intent: "create",
      isMoveIntent: false,
      title: this.t("orgGroupModalNewTitle"),
      currentName: "",
      usernames: [],
      nameValue: "",
      selectValue: "",
      showNameInput: true,
      error: "",
      options: [],
    };
  }

  handleRenameGroupClick(event) {
    const name = event.currentTarget.dataset.group || "";
    this.groupModal = {
      intent: "rename",
      isMoveIntent: false,
      title: this.t("orgGroupModalRenameTitle", { group: name }),
      currentName: name,
      usernames: [],
      nameValue: name,
      selectValue: "",
      showNameInput: true,
      error: "",
      options: [],
    };
  }

  handleDeleteGroupClick(event) {
    // The confirmation is owned by the extension (native dialog)
    window.sendMessageToVSCode({
      type: "deleteOrgGroup",
      data: { name: event.currentTarget.dataset.group || "" },
    });
  }

  handleGroupSelectionClick() {
    this.openMoveModal(this.collectSelectedUsernames());
  }

  openMoveModal(usernames) {
    if (!usernames || usernames.length === 0) {
      return;
    }
    const options = [
      { label: this.t("orgGroupUngroupOption"), value: "" },
      ...this.groupNames.map((name) => ({ label: name, value: name })),
      { label: this.t("orgGroupNewOption"), value: NEW_GROUP_OPTION },
    ];
    this.groupModal = {
      intent: "move",
      isMoveIntent: true,
      title: this.t("orgGroupModalMoveTitle", { count: usernames.length }),
      currentName: "",
      usernames: usernames,
      nameValue: "",
      selectValue: "",
      showNameInput: false,
      error: "",
      options: options,
    };
  }

  handleGroupModalNameChange(event) {
    const value = event.target.value;
    this.groupModal = { ...this.groupModal, nameValue: value };
    this.refreshGroupModalError();
  }

  handleGroupModalSelectChange(event) {
    const value = event.detail.value;
    this.groupModal = {
      ...this.groupModal,
      selectValue: value,
      showNameInput: value === NEW_GROUP_OPTION,
      error: "",
    };
    if (value === NEW_GROUP_OPTION) {
      this.refreshGroupModalError();
    }
  }

  refreshGroupModalError() {
    const modal = this.groupModal;
    if (!modal || !modal.showNameInput) {
      return;
    }
    const errorKey = validateOrgGroupName(
      modal.nameValue,
      this.groupNames,
      modal.intent === "rename" ? modal.currentName : undefined,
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
    if (modal.showNameInput) {
      const errorKey = validateOrgGroupName(
        modal.nameValue,
        this.groupNames,
        modal.intent === "rename" ? modal.currentName : undefined,
      );
      if (errorKey) {
        this.groupModal = { ...modal, error: this.t(errorKey) };
        return;
      }
    }
    const name = (modal.nameValue || "").trim();
    if (modal.intent === "create") {
      window.sendMessageToVSCode({
        type: "createOrgGroup",
        data: { name: name },
      });
    } else if (modal.intent === "rename") {
      window.sendMessageToVSCode({
        type: "renameOrgGroup",
        data: { name: modal.currentName, newName: name },
      });
    } else if (modal.intent === "move") {
      if (modal.selectValue === NEW_GROUP_OPTION) {
        // One atomic message: the extension creates the group and assigns
        window.sendMessageToVSCode({
          type: "applyOrgGroupSuggestions",
          data: {
            suggestions: [{ group: name, usernames: modal.usernames }],
          },
        });
      } else {
        window.sendMessageToVSCode({
          type: "assignOrgsToGroup",
          data: {
            usernames: modal.usernames,
            group: modal.selectValue === "" ? null : modal.selectValue,
          },
        });
      }
    }
    this.groupModal = null;
  }

  // ---- Suggestions ----

  handleSuggestGroupsClick() {
    window.sendMessageToVSCode({ type: "suggestOrgGroups", data: {} });
  }

  openSuggestionModal(suggestions) {
    if (!Array.isArray(suggestions) || suggestions.length === 0) {
      return;
    }
    this.suggestionModal = {
      rows: suggestions.map((suggestion, index) => ({
        id: `suggestion-${index}`,
        group: suggestion.group,
        usernames: suggestion.usernames,
        countLabel: this.t("orgGroupCount", {
          count: suggestion.usernames.length,
        }),
        reasonLabel:
          suggestion.reason === "devhub"
            ? this.t("orgGroupSuggestionReasonDevHub")
            : this.t("orgGroupSuggestionReasonMyDomain", {
                domain: suggestion.domain,
              }),
        checked: true,
      })),
    };
  }

  handleSuggestionCheckboxChange(event) {
    const id = event.currentTarget.dataset.id;
    const checked = event.target.checked === true;
    this.suggestionModal = {
      rows: this.suggestionModal.rows.map((row) =>
        row.id === id ? { ...row, checked: checked } : row,
      ),
    };
  }

  handleSuggestionCancel() {
    this.suggestionModal = null;
  }

  handleSuggestionApply() {
    const picked = (this.suggestionModal?.rows || [])
      .filter((row) => row.checked)
      .map((row) => ({ group: row.group, usernames: row.usernames }));
    this.suggestionModal = null;
    if (picked.length === 0) {
      return;
    }
    window.sendMessageToVSCode({
      type: "applyOrgGroupSuggestions",
      data: { suggestions: picked },
    });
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
    } else if (actionName === "moveToGroup") {
      this.openMoveModal([row.username]);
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
    this.draftsByGroup[group] = groupDrafts;
    const section = this.sections.find((entry) => entry.name === group);
    if (section) {
      section.draftValues = groupDrafts;
      section.hideCheckboxColumn = groupDrafts.length > 0;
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

  handleCancelAliasChanges(event) {
    const group = event.currentTarget.dataset.group || "";
    this.draftsByGroup[group] = [];
    const section = this.sections.find((entry) => entry.name === group);
    if (section) {
      section.draftValues = [];
      section.hideCheckboxColumn = false;
    }
    this.refreshFlatDraftValues();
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
    this.draftsByGroup[group] = [];
    const section = this.sections.find((entry) => entry.name === group);
    if (section) {
      section.draftValues = [];
      section.hideCheckboxColumn = false;
    }
    this.refreshFlatDraftValues();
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
