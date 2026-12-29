/* eslint-disable */
// LWC: ignore parsing errors for import/export, handled by LWC compiler
// @ts-nocheck
// eslint-env es6
import { LightningElement, api, track } from "lwc";
import { formatShortDate } from "s/dateUtils";
import { SharedMixin } from "s/sharedMixin";

/**
 * Details window of a development org of the DevOps Pipeline (a developer sandbox or a scratch
 * org registered by sfdx-hardis). Driven by its props, it only raises events: the pipeline sends
 * the matching messages to the extension, which runs sfdx-hardis.
 *
 * Events: close, refresh, backpromote, openorg, connectorg, save ({ orgId, targetBranch, owner,
 * users }, with isDefault and tags when they changed), remove ({ orgId }).
 *
 * Open (a working login on this computer) or Connect (none) shows once the extension checked the
 * login, after the window opened.
 */
export default class DevOrgDetails extends SharedMixin(LightningElement) {
  // The org, as sf hardis:project:dev-org:list describes it (sanitized by the extension)
  @api devOrg = null;
  // Major branches of the pipeline: the target branches the Edit form offers
  @api majorBranches = [];
  // Username of a working login to the org on this computer, null when there is none
  @api connectedUsername = null;
  // The login was checked (Open, Connect and Backpromote wait for it)
  @api connectionChecked = false;
  // sfdx-hardis lists again the merged Pull Requests
  @api refreshing = false;
  // Days without activity after which an org is stale (devOrgsStaleDays)
  @api staleDays = 0;
  // Tags of the project (devOrgsTags). Empty when any tag is accepted
  @api allowedTags = [];
  // sfdx-hardis saves or removes the org
  @api changing = false;
  // Why the last save or removal failed, null when it did not
  @api changeError = null;

  // "view", "edit" or "confirmRemove"
  @track mode = "view";
  @track editTargetBranch = "";
  @track editOwner = "";
  @track editUsers = "";
  @track editTags = [];
  @track editTagsText = "";
  @track editIsDefault = false;
  // An error of the form (or removal) opened before is not the one of this one
  @track changeAsked = false;

  // ---- Header ----

  get title() {
    return this.devOrg?.name || "";
  }

  get subtitle() {
    return this.t("devOrgDetailsSubtitle", {
      type: this.typeLabel,
      branch: this.devOrg?.targetBranch || "",
    });
  }

  get typeLabel() {
    const type = this.devOrg?.orgType;
    if (type === "scratch") {
      return this.i18n.devOrgTypeScratch;
    }
    if (type === "developer") {
      return this.i18n.devOrgTypeDeveloper;
    }
    return this.i18n.devOrgTypeSandbox;
  }

  get isViewMode() {
    return this.mode === "view";
  }

  get isEditMode() {
    return this.mode === "edit";
  }

  get isConfirmRemoveMode() {
    return this.mode === "confirmRemove";
  }

  get isStale() {
    return this.devOrg?.stale === true;
  }

  get staleBadgeLabel() {
    return this.staleDays > 0
      ? this.t("devOrgStaleBadge", { days: this.staleDays })
      : this.i18n.devOrgStaleBadgeShort;
  }

  get isMine() {
    return this.devOrg?.isMine === true;
  }

  get isDefault() {
    return this.devOrg?.isDefault === true;
  }

  get defaultTitle() {
    return this.t("devOrgDefaultTitle", { branch: this.targetBranch });
  }

  // ---- Properties ----

  // Older sfdx-hardis versions know neither tags nor default orgs
  get supportsTags() {
    return Array.isArray(this.devOrg?.tags);
  }

  get tags() {
    return this.devOrg?.tags || [];
  }

  get hasTags() {
    return this.tags.length > 0;
  }

  // The tags of the project, and those of the org that are not in the list anymore
  get tagOptions() {
    return [...new Set([...(this.allowedTags || []), ...this.tags])].map(
      (tag) => ({ label: tag, value: tag }),
    );
  }

  get hasTagOptions() {
    return (this.allowedTags || []).length > 0;
  }

  get targetBranch() {
    return this.devOrg?.targetBranch || "";
  }

  get instanceUrl() {
    return this.devOrg?.instanceUrl || "";
  }

  get hasInstanceUrl() {
    return !!this.instanceUrl;
  }

  // Owner and users show their email; the name is the tooltip of the email
  get ownerLabel() {
    return this.devOrg?.owner?.email || this.i18n.devOrgNotSet;
  }

  get ownerName() {
    return this._nameTooltip(this.devOrg?.owner);
  }

  get users() {
    return (this.devOrg?.users || []).map((person) => ({
      key: person.email,
      label: person.email,
      name: this._nameTooltip(person),
    }));
  }

  get hasUsers() {
    return this.users.length > 0;
  }

  get featureBranches() {
    return (this.devOrg?.featureBranches || []).map((branch) => ({
      key: branch.name,
      name: branch.name,
      title: this.t("devOrgFeatureBranchSeen", {
        date: this._formatDate(branch.lastSeen),
      }),
    }));
  }

  get hasFeatureBranches() {
    return this.featureBranches.length > 0;
  }

  get registeredAtLabel() {
    return (
      this._formatDate(this.devOrg?.registeredAt) || this.i18n.devOrgNotSet
    );
  }

  get lastActivityLabel() {
    return (
      this._formatDate(this.devOrg?.lastActivityAt) || this.i18n.devOrgNotSet
    );
  }

  get lastBackpromoteLabel() {
    const last = this.devOrg?.lastBackpromote;
    if (!last || !last.date) {
      return this.i18n.devOrgNever;
    }
    return this.t("devOrgLastBackpromoteValue", {
      date: this._formatDate(last.date),
      branch: last.parentBranch || "",
    });
  }

  get hasExpiration() {
    return !!this.devOrg?.expirationDate;
  }

  get expirationLabel() {
    return this._formatDate(this.devOrg?.expirationDate);
  }

  // ---- Missing Pull Requests ----

  get behindNotComputed() {
    return !this.devOrg?.behind;
  }

  get isUpToDate() {
    const behind = this.devOrg?.behind;
    return !!behind && behind.count === 0 && !behind.cutOff;
  }

  get upToDateLabel() {
    return this.t("devOrgUpToDate", {
      branch: this.devOrg?.targetBranch || "",
    });
  }

  get missingDescription() {
    return this.t("devOrgMissingPullRequestsDesc", {
      branch: this.devOrg?.targetBranch || "",
    });
  }

  get missingCountLabel() {
    const behind = this.devOrg?.behind;
    if (!behind) {
      return "";
    }
    return `${behind.count}${behind.cutOff ? "+" : ""}`;
  }

  get missingPullRequests() {
    const pullRequests = this.devOrg?.behind?.pullRequests || [];
    return pullRequests.map((pullRequest, index) => ({
      key: `${pullRequest.number}-${index}`,
      label: `#${pullRequest.number} ${pullRequest.title || ""}`.trim(),
      url: pullRequest.url,
      mergedLabel: this.t("devOrgMergedOn", {
        date: this._formatDate(pullRequest.mergedAt),
      }),
      sourceBranch: pullRequest.sourceBranch,
      vehicle: pullRequest.vehicle === true,
      hasCarried:
        pullRequest.vehicle === true &&
        Array.isArray(pullRequest.carried) &&
        pullRequest.carried.length > 0,
      carriedNotComputed:
        pullRequest.vehicle === true && !Array.isArray(pullRequest.carried),
      carried: (pullRequest.carried || []).map((carried, carriedIndex) => ({
        key: `${carried.number}-${carriedIndex}`,
        label: `#${carried.number} ${carried.title || ""}`.trim(),
        url: carried.url,
      })),
    }));
  }

  get hasMissingPullRequests() {
    return this.missingPullRequests.length > 0;
  }

  get showCutOff() {
    return this.devOrg?.behind?.cutOff === true;
  }

  get computedAtLabel() {
    const computedAt = this.devOrg?.behind?.computedAt;
    return computedAt
      ? this.t("devOrgBehindComputedAt", { date: this._formatDate(computedAt) })
      : "";
  }

  // ---- Buttons ----

  get isCheckingConnection() {
    return !this.connectionChecked;
  }

  get showOpenButton() {
    return this.connectionChecked && !!this.connectedUsername;
  }

  get showConnectButton() {
    return this.connectionChecked && !this.connectedUsername;
  }

  get openTitle() {
    return this.t("devOrgOpenTitle", {
      username: this.connectedUsername || "",
    });
  }

  get backpromoteDisabled() {
    return !this.connectedUsername;
  }

  get backpromoteTitle() {
    if (this.connectedUsername) {
      return this.t("devOrgBackpromoteTitle", {
        branch: this.devOrg?.targetBranch || "",
      });
    }
    return this.connectionChecked
      ? this.i18n.devOrgBackpromoteNotConnected
      : this.i18n.devOrgBackpromoteChecking;
  }

  get refreshLabel() {
    return this.refreshing
      ? this.i18n.devOrgRefreshing
      : this.i18n.devOrgRefresh;
  }

  get removeConfirmLabel() {
    return this.t("devOrgRemoveConfirm", { name: this.title });
  }

  get branchOptions() {
    const branches = [...(this.majorBranches || [])];
    return branches.map((branch) => ({ label: branch, value: branch }));
  }

  get saveDisabled() {
    return !this.editTargetBranch || this.changing;
  }

  get saveLabel() {
    return this.changing ? this.i18n.devOrgSaving : this.i18n.save;
  }

  get confirmRemoveLabel() {
    return this.changing
      ? this.i18n.devOrgRemoving
      : this.i18n.devOrgRemoveConfirmButton;
  }

  get shownChangeError() {
    return this.changeAsked && !this.changing ? this.changeError : null;
  }

  // ---- Handlers ----

  handleClose() {
    this.dispatchEvent(new CustomEvent("close"));
  }

  handleRefresh() {
    if (this.refreshing) {
      return;
    }
    this.dispatchEvent(new CustomEvent("refresh"));
  }

  handleBackpromote() {
    if (!this.connectedUsername) {
      return;
    }
    this.dispatchEvent(new CustomEvent("backpromote"));
  }

  handleOpenOrg() {
    if (!this.showOpenButton) {
      return;
    }
    this.dispatchEvent(new CustomEvent("openorg"));
  }

  handleConnectOrg() {
    if (!this.showConnectButton) {
      return;
    }
    this.dispatchEvent(new CustomEvent("connectorg"));
  }

  handleEdit() {
    const devOrg = this.devOrg || {};
    this.editTargetBranch = (this.majorBranches || []).includes(
      devOrg.targetBranch,
    )
      ? devOrg.targetBranch
      : "";
    this.editOwner = this._formatPerson(devOrg.owner);
    this.editUsers = (devOrg.users || [])
      .map((person) => this._formatPerson(person))
      .join(", ");
    this.editTags = [...this.tags];
    this.editTagsText = this.tags.join(", ");
    this.editIsDefault = this.isDefault;
    // What the form opened with: the list can be read again meanwhile
    this._openedForm = {
      targetBranch: this.targetBranch,
      tags: [...this.tags],
      isDefault: this.isDefault,
    };
    this.changeAsked = false;
    this.mode = "edit";
  }

  handleTargetBranchChange(event) {
    this.editTargetBranch = event.detail.value;
    // An org is the default one of a branch: it does not follow the org to another branch
    this.editIsDefault =
      this._openedForm.isDefault &&
      this.editTargetBranch === this._openedForm.targetBranch;
  }

  handleOwnerChange(event) {
    this.editOwner = event.detail.value;
  }

  handleUsersChange(event) {
    this.editUsers = event.detail.value;
  }

  handleTagsChange(event) {
    this.editTags = event.detail.value;
  }

  handleTagsTextChange(event) {
    this.editTagsText = event.detail.value;
  }

  handleDefaultChange(event) {
    this.editIsDefault = event.target.checked === true;
  }

  handleCancel() {
    this.mode = "view";
  }

  handleSave() {
    if (!this.editTargetBranch || !this.devOrg || this.changing) {
      return;
    }
    this.changeAsked = true;
    this.dispatchEvent(
      new CustomEvent("save", {
        detail: {
          orgId: this.devOrg.orgId,
          targetBranch: this.editTargetBranch,
          owner: this.editOwner || "",
          users: this.editUsers || "",
          ...(this.supportsTags ? this._changedTagsAndDefault() : {}),
        },
      }),
    );
  }

  handleRemove() {
    this.changeAsked = false;
    this.mode = "confirmRemove";
  }

  handleConfirmRemove() {
    if (!this.devOrg || this.changing) {
      return;
    }
    this.changeAsked = true;
    this.dispatchEvent(
      new CustomEvent("remove", { detail: { orgId: this.devOrg.orgId } }),
    );
  }

  handleOpenUrl(event) {
    event.preventDefault();
    const url = event.currentTarget?.dataset?.url;
    if (url && typeof window !== "undefined" && window.sendMessageToVSCode) {
      window.sendMessageToVSCode({ type: "openExternal", data: { url } });
    }
  }

  // ---- Private ----

  // The name of a person when it says more than the email, else nothing
  _nameTooltip(person) {
    return person?.name && person.name !== person.email ? person.name : "";
  }

  // The list shown can be older than the registry: what was not changed here is not sent, not to
  // write an old value over the change of somebody else
  _changedTagsAndDefault() {
    const opened = this._openedForm;
    const isMoved = this.editTargetBranch !== opened.targetBranch;
    const tags = this.hasTagOptions
      ? this.editTags
      : (this.editTagsText || "")
          .split(",")
          .map((tag) => tag.trim())
          .filter(Boolean);
    const sameTags =
      tags.length === opened.tags.length &&
      tags.every((tag) => opened.tags.includes(tag));
    return {
      ...(this.editIsDefault !== opened.isDefault ||
      (isMoved && this.editIsDefault)
        ? { isDefault: this.editIsDefault }
        : {}),
      ...(sameTags ? {} : { tags: tags.join(", ") }),
    };
  }

  _formatPerson(person) {
    if (!person || !person.email) {
      return "";
    }
    return person.name && person.name !== person.email
      ? `${person.name} <${person.email}>`
      : person.email;
  }

  _formatDate(value) {
    return formatShortDate(value, this.locale || "en");
  }
}
