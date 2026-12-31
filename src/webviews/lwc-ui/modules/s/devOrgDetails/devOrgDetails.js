/* eslint-disable */
// LWC: ignore parsing errors for import/export, handled by LWC compiler
// @ts-nocheck
// eslint-env es6
import { LightningElement, api, track } from "lwc";
import {
  getInitials,
  getUserAvatarClass,
  getUsernameInitials,
} from "s/avatarUtils";
import { formatShortDate } from "s/dateUtils";
import { SharedMixin } from "s/sharedMixin";

// Missing Pull Requests shown at first: the newest ones
const SHOWN_MISSING_PULL_REQUESTS = 8;

/**
 * Details window of a development org of the DevOps Pipeline (a developer sandbox or a scratch
 * org registered by sfdx-hardis). Driven by its props, it only raises events: the pipeline sends
 * the matching messages to the extension, which runs sfdx-hardis.
 *
 * Events: close, refresh, backpromote, openorg, connectorg, save ({ orgId, targetBranch, owner,
 * users }, with isDefault and tags when they changed), register (the same with the username of the
 * org in place of orgId), remove ({ orgId }).
 *
 * With registration in place of devOrg, the window is the form that registers an org.
 *
 * Open (a working login on this computer) or Connect (none) shows once the extension checked the
 * login, after the window opened.
 */
export default class DevOrgDetails extends SharedMixin(LightningElement) {
  // The org, as sf hardis:project:dev-org:list describes it (sanitized by the extension)
  @api devOrg = null;
  // Registering an org: { targetBranch, orgs (null while they are read), error, defaultOrgNames
  // (name of the default org by branch), supportsTags }. Null when the window shows devOrg
  @api registration = null;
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
  @track showsAllMissing = false;
  @track editUsername = "";
  @track editTargetBranch = "";
  @track editOwner = "";
  @track editUsers = "";
  @track editTags = [];
  @track editTagsText = "";
  @track editIsDefault = false;
  // An error of the form (or removal) opened before is not the one of this one
  @track changeAsked = false;

  connectedCallback() {
    super.connectedCallback();
    if (this.isRegistering) {
      this._openForm({ targetBranch: this.registration.targetBranch });
    }
  }

  // ---- Header ----

  get isRegistering() {
    return !!this.registration;
  }

  get title() {
    return this.isRegistering
      ? this.i18n.menuRegisterDevOrg
      : this.devOrg?.name || "";
  }

  get isScratch() {
    return this.devOrg?.orgType === "scratch";
  }

  // The colors and the clouds of the lists of the diagram
  get headerClass() {
    return `slds-modal__header dev-org-header${this.isScratch ? " scratch" : ""}`;
  }

  get cloudTileClass() {
    return `hardis-tile dev-org-cloud${this.isScratch ? " scratch" : ""}`;
  }

  get cloudClass() {
    return `hardis-glyph hardis-glyph-cloud${this.isStale ? "-off" : ""}`;
  }

  get subtitle() {
    if (!this.devOrg) {
      return "";
    }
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
    return this.isRegistering
      ? this.registration.supportsTags === true
      : Array.isArray(this.devOrg?.tags);
  }

  get tags() {
    return this.devOrg?.tags || [];
  }

  // The tags of the project, and those of the org that are not in the list anymore
  get tagOptions() {
    return [...new Set([...(this.allowedTags || []), ...this.tags])].map(
      (tag) => {
        const isPicked = this.editTags.includes(tag);
        return {
          label: tag,
          value: tag,
          pressed: String(isPicked),
          className: `dev-org-tag-choice${isPicked ? " on" : ""}`,
        };
      },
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

  // Without the protocol: the tooltip has the whole address
  get instanceUrlLabel() {
    return this.instanceUrl.replace(/^https?:\/\//, "").replace(/\/$/, "");
  }

  get peopleGroups() {
    const owner = this.devOrg?.owner;
    return [
      {
        key: "owner",
        title: this.i18n.devOrgOwner,
        people: owner?.email ? [this._person(owner)] : [],
      },
      {
        key: "users",
        title: this.i18n.devOrgUsers,
        people: (this.devOrg?.users || []).map((user) => this._person(user)),
      },
    ].map((group) => ({ ...group, isEmpty: group.people.length === 0 }));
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

  get dates() {
    const devOrg = this.devOrg || {};
    const notSet = this.i18n.devOrgNotSet;
    return [
      ["activity", this.i18n.devOrgLastActivity, devOrg.lastActivityAt, notSet],
      [
        "backpromote",
        this.i18n.devOrgLastBackpromote,
        devOrg.lastBackpromote?.date,
        this.i18n.devOrgNever,
      ],
      ["registered", this.i18n.devOrgRegisteredAt, devOrg.registeredAt, notSet],
      // Only scratch orgs expire
      ["expiration", this.i18n.devOrgExpiration, devOrg.expirationDate, ""],
    ]
      .map(([key, label, value, otherwise]) => ({
        key,
        label,
        value: this._formatDate(value) || otherwise,
      }))
      .filter((date) => date.value !== "");
  }

  // ---- Missing Pull Requests ----

  get behindNotComputed() {
    return !this.devOrg?.behind;
  }

  get isUpToDate() {
    const behind = this.devOrg?.behind;
    return !!behind && behind.count === 0 && !behind.cutOff;
  }

  get calloutClass() {
    if (this.behindNotComputed) {
      return "hardis-note dev-org-callout";
    }
    return `hardis-note dev-org-callout ${this.isUpToDate ? "success" : "warning"}`;
  }

  get calloutTitle() {
    const behind = this.devOrg?.behind;
    if (!behind) {
      return this.i18n.devOrgBehindNotComputedTitle;
    }
    if (this.isUpToDate) {
      return this.i18n.devOrgUpToDateTitle;
    }
    return behind.count === 1 && !behind.cutOff
      ? this.i18n.devOrgToBringOne
      : this.t("devOrgToBring", {
          count: `${behind.count}${behind.cutOff ? "+" : ""}`,
        });
  }

  get calloutText() {
    if (this.behindNotComputed) {
      return this.i18n.devOrgBehindNotComputed;
    }
    // The button is off until then: say why where it is
    if (this.connectionChecked && !this.connectedUsername) {
      return this.i18n.devOrgBackpromoteNotConnected;
    }
    const counted = { branch: this.targetBranch, date: this.roadStartDate };
    return this.isUpToDate
      ? this.t("devOrgUpToDate", counted)
      : this.t("devOrgToBringDesc", counted);
  }

  get backpromoteClass() {
    return this.behindNotComputed || this.isUpToDate
      ? ""
      : "hardis-btn-tinted-blue";
  }

  // The day sfdx-hardis counts the Pull Requests from
  get roadStartDate() {
    return this._formatDate(
      this.devOrg?.startDate || this.devOrg?.lastBackpromote?.date,
    );
  }

  // The last backpromote is not where the count starts when it is older than the registration, or
  // from another branch
  get roadStartLabel() {
    const last = this.devOrg?.lastBackpromote;
    const startDate = this.devOrg?.startDate || last?.date;
    if (last?.date && last.date === startDate) {
      return this.t("devOrgRoadStart", { branch: last.parentBranch || "" });
    }
    return last?.date
      ? this.i18n.devOrgRoadStartRegistered
      : this.i18n.devOrgRoadStartNever;
  }

  // Oldest first. The older ones wait behind a link when there are many
  get roadPullRequests() {
    const newestFirst = this.missingPullRequests;
    const shown = this.showsAllMissing
      ? newestFirst
      : newestFirst.slice(0, SHOWN_MISSING_PULL_REQUESTS);
    return [...shown].reverse();
  }

  get hiddenMissingCount() {
    return this.missingPullRequests.length - this.roadPullRequests.length;
  }

  get hiddenMissingLabel() {
    return this.t("devOrgSeeOlder", { count: this.hiddenMissingCount });
  }

  get missingPullRequests() {
    const pullRequests = this.devOrg?.behind?.pullRequests || [];
    return pullRequests.map((pullRequest, index) => ({
      key: `${pullRequest.number}-${index}`,
      label: `#${pullRequest.number} ${pullRequest.title || ""}`.trim(),
      url: pullRequest.url,
      mergedDate: this._formatDate(pullRequest.mergedAt),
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

  get showCutOffAlone() {
    return this.showCutOff && !this.hasMissingPullRequests;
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

  // ---- Form that registers an org ----

  get orgOptions() {
    return (this.registration?.orgs || []).map((org) => ({
      label: org.alias ? `${org.alias} (${org.username})` : org.username,
      value: org.username,
    }));
  }

  get orgChoiceDisabled() {
    return this.changing || this.orgOptions.length === 0;
  }

  get orgPlaceholder() {
    return this.registration?.orgs || this.registration?.error
      ? ""
      : this.i18n.devOrgRegisterOrgsLoading;
  }

  // Why there is nothing to choose
  get orgsNote() {
    if (this.registration?.error) {
      return this.registration.error;
    }
    return this.registration?.orgs?.length === 0
      ? this.i18n.devOrgRegisterNoOrg
      : null;
  }

  get ownerHelp() {
    return this.isRegistering
      ? this.i18n.devOrgRegisterOwnerHelp
      : this.i18n.devOrgOwnerHelp;
  }

  // The default org of the branch is shared by the team: name the one that would lose its place
  get defaultHint() {
    if (this._openedForm?.isDefault) {
      return this.i18n.devOrgDefaultHint;
    }
    const current =
      this.registration?.defaultOrgNames?.[this.editTargetBranch] || "";
    return current
      ? `${this.i18n.devOrgDefaultHint} ${this.t("devOrgDefaultReplaces", {
          name: current,
          branch: this.editTargetBranch,
        })}`
      : this.i18n.devOrgDefaultHelp;
  }

  get saveDisabled() {
    return (
      !this.editTargetBranch ||
      this.changing ||
      (this.isRegistering && !this.editUsername)
    );
  }

  get saveLabel() {
    if (this.isRegistering) {
      return this.changing
        ? this.i18n.devOrgRegistering
        : this.i18n.devOrgRegisterButton;
    }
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

  handleShowAllMissing() {
    this.showsAllMissing = true;
  }

  handleEdit() {
    this._openForm(this.devOrg || {});
  }

  handleOrgChange(event) {
    this.editUsername = event.detail.value;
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

  handleTagClick(event) {
    const tag = event.currentTarget.dataset.tag;
    this.editTags = this.editTags.includes(tag)
      ? this.editTags.filter((picked) => picked !== tag)
      : [...this.editTags, tag];
  }

  handleTagsTextChange(event) {
    this.editTagsText = event.detail.value;
  }

  handleDefaultChange(event) {
    this.editIsDefault = event.target.checked === true;
  }

  handleCancel() {
    if (this.isRegistering) {
      this.handleClose();
      return;
    }
    this.mode = "view";
  }

  handleSave() {
    if (this.saveDisabled || (!this.devOrg && !this.isRegistering)) {
      return;
    }
    this.changeAsked = true;
    this.dispatchEvent(
      new CustomEvent(this.isRegistering ? "register" : "save", {
        detail: {
          ...(this.isRegistering
            ? { username: this.editUsername }
            : { orgId: this.devOrg.orgId }),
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

  // The form, on an org to edit or on nothing but a target branch to register one
  _openForm(devOrg) {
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

  // The picture of a person is found by name, like in the lists of Pull Requests
  _person(person) {
    const name = person.name && person.name !== person.email ? person.name : "";
    return {
      key: person.email,
      name,
      email: person.email,
      emailClass: name ? "dev-org-person-email muted" : "dev-org-person-email",
      initials: name ? getInitials(name) : getUsernameInitials(person.email),
      avatarClass: getUserAvatarClass(name || person.email),
    };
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
