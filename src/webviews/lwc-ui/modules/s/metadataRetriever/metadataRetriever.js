import { LightningElement, api, track } from "lwc";
import { SharedMixin } from "s/sharedMixin";
import { getAvatarClass, getInitials } from "s/avatarUtils";
import { getMetadataTypePillClass } from "s/pillUtils";

/**
 * LWC to retrieve and search metadata from a Salesforce org
 * Supports two modes: Recent Changes (SourceMember) and All Metadata (Metadata API)
 */

// Configuration - Base URL for metadata type documentation
// Modify this URL to change where metadata type links point to
const METADATA_DOC_BASE_URL =
  "https://sf-explorer.github.io/sf-doc-to-json/#/cloud/all/object/";

// Presets are surfaced inside the metadata type list (right after "All").
// Their option value is prefixed so we can tell a preset selection apart from
// a single metadata type selection.
const PRESET_VALUE_PREFIX = "preset::";

// Change operation of a component in "Recent Changes" mode, displayed as a
// colored icon in front of the metadata name (hues in global-theme.css).
const OPERATION_MARKERS = {
  created: {
    iconName: "utility:add",
    cellClass: "hardis-op-created",
    labelKey: "operationCreated",
  },
  modified: {
    iconName: "utility:edit",
    cellClass: "hardis-op-modified",
    labelKey: "operationModified",
  },
  updated: {
    iconName: "utility:edit",
    cellClass: "hardis-op-modified",
    labelKey: "operationModified",
  },
  deleted: {
    iconName: "utility:delete",
    cellClass: "hardis-op-deleted",
    labelKey: "operationDeleted",
  },
};

// "All Metadata" mode has no change operation to display
const NO_OPERATION_MARKER = { iconName: "", cellClass: "", labelKey: "" };

// Day of the hidden feature, compared as a calendar day
const FEATURE_DAY = Date.UTC(2026, 11, 11);
const MS_PER_DAY = 24 * 60 * 60 * 1000;

// "Local" column marker: a green check when the component already exists in
// the local project, a red cross when it is known to be missing, nothing when
// the local files were not checked.
function localFileMarker(localFileExists) {
  if (localFileExists === true) {
    return { iconName: "utility:check", cellClass: "hardis-op-local-yes" };
  }
  if (localFileExists === false) {
    return { iconName: "utility:close", cellClass: "hardis-op-local-no" };
  }
  return { iconName: "", cellClass: "" };
}

export default class MetadataRetriever extends SharedMixin(LightningElement) {
  // Panel-level loading state (true until init data arrives from backend)
  @track panelLoading = true;
  @track loadError = null;

  @api orgs = [];
  @api metadataTypes = [];
  // Presets are groups of metadata types defined in .sfdx-hardis.yml
  @api metadataPresets = [];
  @track selectedPreset = ""; // "" = no preset (single metadata type mode)
  @track queryProgress = null; // { current, total, metadataType } while a preset query runs
  @track selectedOrg = null;
  @track queryMode = "recentChanges"; // "recentChanges" or "allMetadata"
  @track metadataType = "All";
  @track packageFilter = "All";
  @track packageOptions = [
    { label: "All", value: "All" },
    { label: "Local", value: "Local" },
  ];
  @track metadataName = "";
  @track lastUpdatedBy = "";
  // Names of the users whose changes are hidden (ex: Automated Process), in both modes
  @track hiddenUsers = [];
  @track dateFrom = "";
  @track dateTo = "";
  @track searchTerm = "";
  @track hasSearched = false;
  @track checkLocalFiles = false;
  @track checkLocalAvailable = true;
  // Retrieve mode: auto | fullActiveOnly | full | off. Not persisted, every opening starts on Auto
  @track retrieveMode = "auto";
  @track isLoadingOrgs = false;
  @track isLoadingPackages = false;
  @track isLoading = false;
  @track metadata = [];
  @track filteredMetadata = [];
  @track error = null;
  @track selectedRows = [];
  @track selectedRowKeys = [];
  @track showFeature = false;
  @track featureId = null;
  @track featureTitle;
  @track featureText;

  get imgFeatureLogo() {
    return this.getImageUrl("featureLogo");
  }

  // jscpd:ignore-start
  // Panel-level three-state render getters
  get isPanelLoading() {
    return this.panelLoading === true && !this.loadError;
  }

  get hasPanelError() {
    return !!this.loadError;
  }

  get isPanelReady() {
    return this.panelLoading !== true && !this.loadError;
  }
  // jscpd:ignore-end

  // Local package selector (sfdx-project.json packageDirectories)
  @track localPackageOptions = [];
  @track selectedLocalPackage = null;
  @track initialLocalPackage = null;
  @track isRetrieving = false;

  // Folder selector for metadata types that require a folder
  // (Report, Dashboard, EmailTemplate, Document)
  @track folderOptions = [];
  @track selectedFolder = "";
  @track isLoadingFolders = false;

  // Performance optimization properties
  searchDebounceTimer = null;
  cachedDateFrom = null;
  cachedDateTo = null;

  // Datatable columns - computed based on mode
  get columns() {
    // Build columns step by step so we can insert the Change icon column
    const cols = [];

    // Metadata Type, as a colored pill linking to the type documentation.
    // The hue groups the types by family (Apex, UI, automation, data model,
    // security, integration, analytics, experience, settings) so a long
    // result list can be scanned by color instead of read type by type.
    cols.push({
      label: this.t("metadataTypeLabel"),
      fieldName: "MemberType",
      type: "typePill",
      sortable: true,
      wrapText: false,
      initialWidth: 220,
      typeAttributes: {
        label: { fieldName: "MemberType" },
        pillClass: { fieldName: "MemberTypePillClass" },
        url: { fieldName: "MemberTypeUrl" },
        tooltip: { fieldName: "MemberTypeTitle" },
      },
    });

    // Metadata Name. In Recent Changes mode the name carries the change
    // operation as a colored icon (created / modified / deleted), instead of
    // an extra emoji column competing with the metadata type pill.
    cols.push({
      label: this.t("metadataNameLabel"),
      fieldName: "MemberName",
      type: "button",
      sortable: true,
      wrapText: false,
      typeAttributes: {
        label: { fieldName: "MemberName" },
        title: { fieldName: "MemberNameTitle" },
        name: "open",
        variant: "base",
      },
      cellAttributes: {
        alignment: "left",
        class: { fieldName: "OperationCellClass" },
        iconName: { fieldName: "OperationIconName" },
        iconPosition: "left",
        iconAlternativeText: { fieldName: "OperationLabel" },
      },
    });

    // Last Updated By
    cols.push({
      label: this.t("lastUpdatedByLabel"),
      fieldName: "LastModifiedByName",
      type: "avatarText",
      sortable: true,
      wrapText: true,
      initialWidth: 165,
      typeAttributes: {
        initials: { fieldName: "lastModifiedInitials" },
        avatarClass: { fieldName: "lastModifiedAvatarClass" },
      },
    });

    // Last Updated Date
    cols.push({
      label: this.t("lastUpdatedDateColumn"),
      fieldName: "LastModifiedDate",
      type: "date",
      sortable: true,
      typeAttributes: {
        year: "numeric",
        month: "short",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
      },
      initialWidth: 165,
      cellAttributes: {
        class: "hardis-date-cell",
      },
    });

    // Local file existence column (centered) - only when the user enabled the toggle
    if (this.checkLocalFiles) {
      cols.push({
        label: this.t("localColumn"),
        fieldName: "LocalFileIcon",
        type: "text",
        cellAttributes: {
          alignment: "center",
          class: { fieldName: "LocalFileCellClass" },
          iconName: { fieldName: "LocalFileIconName" },
        },
        initialWidth: 60,
      });
    }

    cols.push({
      type: "action",
      typeAttributes: { rowActions: this.getRowActions.bind(this) },
    });

    return cols;
  }

  // Row actions menu. The dependencies actions are on every row: sf hardis:doc:metadata-deps
  // finds any metadata type by its API name (deleted rows included: the org gives the answer)
  getRowActions(row, doneCallback) {
    const actions = [
      {
        label: this.t("downloadLabel"),
        name: "download",
        iconName: "utility:download",
      },
      {
        label: this.t("findWhereUsedLabel"),
        name: "findUsage",
        iconName: "utility:hierarchy",
      },
      {
        label: this.t("seeWhatItUsesLabel"),
        name: "findUses",
        iconName: "utility:arrowdown",
      },
    ];
    // The org does not give the user of every component
    if (row.LastModifiedByName) {
      actions.push({
        label: this.t("hideChangesByUser", { user: row.LastModifiedByName }),
        name: "hideUser",
        iconName: "utility:hide",
      });
    }
    doneCallback(actions);
  }

  get hasHiddenUsers() {
    return this.hiddenUsers.length > 0;
  }

  // Chips displayed under the filters, a click on one shows the changes again
  get hiddenUserChips() {
    return this.hiddenUsers.map((user) => ({
      name: user,
      tooltip: this.t("showChangesByUser", { user }),
    }));
  }

  get orgOptions() {
    if (!this.orgs || !Array.isArray(this.orgs)) {
      return [];
    }
    const formatLabel = (org) => {
      if (org.alias) return org.alias;
      if (org.instanceUrl) {
        return org.instanceUrl
          .replace(/^https?:\/\//i, "")
          .replace(/\/$/, "")
          .replace(/\.my\.salesforce\.com$/i, "");
      }
      return org.username;
    };

    const sortedOrgs = [...this.orgs].sort((a, b) => {
      const nameA = formatLabel(a).toLowerCase();
      const nameB = formatLabel(b).toLowerCase();
      return nameA.localeCompare(nameB);
    });

    const sortedOrgsValues = sortedOrgs.map((org) => ({
      label: formatLabel(org),
      value: org.username,
    }));

    if (this.isLoadingOrgs) {
      sortedOrgsValues.push({ label: this.t("loadingLabel"), value: "" });
    }

    return sortedOrgsValues;
  }

  get metadataTypeOptions() {
    // In All Metadata mode, don't include "All" option
    const options =
      this.queryMode === "allMetadata"
        ? []
        : [{ label: this.t("allLabel"), value: "All" }];
    // Presets (groups of metadata types defined in .sfdx-hardis.yml) are listed
    // right after "All" so the user can pick a whole group from the same field
    // instead of a separate combobox. Their value is prefixed to distinguish
    // them from single metadata types.
    if (this.metadataPresets && Array.isArray(this.metadataPresets)) {
      for (const preset of this.metadataPresets) {
        options.push({
          label: `⭐ ${preset.label}`,
          value: `${PRESET_VALUE_PREFIX}${preset.id}`,
        });
      }
    }
    if (this.metadataTypes && Array.isArray(this.metadataTypes)) {
      // Strip non-combobox properties (e.g. inFolder) before passing to
      // the typeahead so it doesn't complain about unknown options.
      const cleaned = this.metadataTypes.map((mt) => ({
        label: mt.label,
        value: mt.value,
      }));
      return options.concat(cleaned);
    }
    return options;
  }

  // --- Metadata presets (groups of metadata types) ---------------------------

  get selectedPresetObject() {
    if (!this.selectedPreset || !Array.isArray(this.metadataPresets)) {
      return null;
    }
    return (
      this.metadataPresets.find(
        (preset) => preset.id === this.selectedPreset,
      ) || null
    );
  }

  get isPresetSelected() {
    return this.selectedPresetObject !== null;
  }

  get selectedPresetTypes() {
    const preset = this.selectedPresetObject;
    return preset && Array.isArray(preset.types) ? preset.types : [];
  }

  // Pills displayed under the filters to show what the preset contains
  get presetTypePills() {
    return this.selectedPresetTypes.map((type) => ({
      key: type,
      label: type,
    }));
  }

  get presetSummaryLabel() {
    return this.t("presetTypesIncluded", {
      count: this.selectedPresetTypes.length,
    });
  }

  // The metadata type field is mandatory in All Metadata mode when neither a
  // single type nor a preset is selected.
  get metadataTypeRequired() {
    return this.isAllMetadataMode && !this.isPresetSelected;
  }

  get metadataTypePlaceholder() {
    return this.t("selectMetadataType");
  }

  get hasQueryProgress() {
    return this.isLoading && this.queryProgress !== null;
  }

  get queryProgressLabel() {
    if (!this.queryProgress) {
      return "";
    }
    return this.t("queryProgressLabel", {
      current: this.queryProgress.current,
      total: this.queryProgress.total,
      metadataType: this.queryProgress.metadataType,
    });
  }

  // True when the currently selected metadata type requires a folder
  // (Report, Dashboard, EmailTemplate, Document).
  get isFolderedType() {
    if (
      !this.metadataType ||
      this.metadataType === "All" ||
      !this.metadataTypes ||
      !Array.isArray(this.metadataTypes)
    ) {
      return false;
    }
    const found = this.metadataTypes.find(
      (mt) => mt && mt.value === this.metadataType,
    );
    return !!(found && found.inFolder === true);
  }

  // Show the folder combobox only when needed: All Metadata mode and a
  // foldered type is selected.
  get showFolderSelector() {
    return this.isAllMetadataMode && this.isFolderedType;
  }

  get folderSelectorOptions() {
    const opts = [];
    if (this.isLoadingFolders) {
      opts.push({ label: this.t("loadingLabel"), value: "" });
      return opts;
    }
    if (Array.isArray(this.folderOptions)) {
      opts.push(...this.folderOptions);
    }
    return opts;
  }

  get folderSelectorPlaceholder() {
    return this.t("selectFolder");
  }

  get queryModeOptions() {
    return [
      { label: this.t("recentChangesLabel"), value: "recentChanges" },
      { label: this.t("allMetadataLabel"), value: "allMetadata" },
    ];
  }

  get isRecentChangesMode() {
    return this.queryMode === "recentChanges";
  }

  get isAllMetadataMode() {
    return this.queryMode === "allMetadata";
  }

  // Template-friendly properties (avoid inline expressions in HTML)
  get checkLocalDisabled() {
    return !this.checkLocalAvailable;
  }

  get checkLocalTooltip() {
    return this.checkLocalAvailable
      ? this.t("checkLocalFilesTooltip")
      : this.t("noProjectJsonFound");
  }

  get retrieveModeOptions() {
    return [
      {
        label: this.t("retrieveModeAuto"),
        value: "auto",
        description: this.t("retrieveModeAutoDescription"),
      },
      {
        label: this.t("retrieveModeFullActiveOnly"),
        value: "fullActiveOnly",
        description: this.t("retrieveModeFullActiveOnlyDescription"),
      },
      {
        label: this.t("retrieveModeFull"),
        value: "full",
        description: this.t("retrieveModeFullDescription"),
      },
      {
        label: this.t("retrieveModeOff"),
        value: "off",
        description: this.t("retrieveModeOffDescription"),
      },
    ];
  }

  get retrieveModeTooltip() {
    const selected = this.retrieveModeOptions.find(
      (option) => option.value === this.retrieveMode,
    );
    return selected ? selected.description : "";
  }

  // The CRUD Metadata API deployability note is for the modes that read everything with it. Auto only
  // reads Profiles that way, and a warning displayed by default would be read by nobody
  get showCrudApiWarning() {
    return (
      this.retrieveMode === "full" || this.retrieveMode === "fullActiveOnly"
    );
  }

  get hasResults() {
    return this.filteredMetadata && this.filteredMetadata.length > 0;
  }

  // Show results area when there are displayed results OR when metadata was loaded
  // from the backend (even if client-side filtering currently hides all rows). This
  // ensures the "search in results" input and retrieve actions remain accessible
  // so the user can refine or clear client-side filters.
  get showResultsArea() {
    return this.hasResults || this.hasMetadataLoaded;
  }

  // True when any metadata records have been loaded from the backend
  // even if client-side filters reduce displayed rows to zero. This
  // lets the UI keep the "search in results" input and actions visible
  // so users can refine the client-side search.
  get hasMetadataLoaded() {
    return this.metadata && this.metadata.length > 0;
  }

  get noResults() {
    // Only show the No Results state when a search has been performed
    return (
      this.hasSearched &&
      !this.isLoading &&
      this.filteredMetadata &&
      this.filteredMetadata.length === 0
    );
  }

  get hasError() {
    return this.error !== null;
  }

  get canSearch() {
    if (this.selectedOrg === null) {
      return false;
    }
    // A preset always provides its own metadata types
    if (this.isPresetSelected) {
      return true;
    }
    // In All Metadata mode, require a specific metadata type
    if (
      this.queryMode === "allMetadata" &&
      (this.metadataType === "All" || !this.metadataType)
    ) {
      return false;
    }
    // For foldered types in All Metadata mode, require a folder selection
    if (
      this.queryMode === "allMetadata" &&
      this.isFolderedType &&
      !this.selectedFolder
    ) {
      return false;
    }
    return true;
  }

  get cannotSearch() {
    return !this.canSearch;
  }

  get hasSelectedRows() {
    return this.selectedRows && this.selectedRows.length > 0;
  }

  get retrieveSelectedLabel() {
    const count = this.selectedRows ? this.selectedRows.length : 0;
    return count > 0
      ? this.t("retrieveSelectedItems", { count: count })
      : this.t("retrieveSelectedSingle");
  }

  get noSearchPerformedDescHtml() {
    return this.t("noSearchPerformedDesc");
  }

  get resultsFoundLabel() {
    return this.t("resultsFound", { count: this.filteredMetadata.length });
  }

  connectedCallback() {
    super.connectedCallback();
    // Notify VS Code that the component is initialized
    this.isLoadingOrgs = true;
    window.sendMessageToVSCode({ type: "listOrgs" });
    // Bind a debounced visibility check for the floating retrieve button
    this._visibilityDebounceTimer = null;
    this._boundDoDebouncedCheck = () => {
      // Debounce: wait a small time before performing the expensive DOM checks
      if (this._visibilityDebounceTimer) {
        clearTimeout(this._visibilityDebounceTimer);
      }
      this._visibilityDebounceTimer = setTimeout(() => {
        this.checkRetrieveButtonVisibility();
        this._visibilityDebounceTimer = null;
      }, 120); // 120ms debounce to avoid layout thrashing during scroll/resize
    };

    // Listen to global scroll/resize events to detect when the main button goes off-screen
    window.addEventListener("scroll", this._boundDoDebouncedCheck, true);
    window.addEventListener("resize", this._boundDoDebouncedCheck);
    // Initial evaluation after the UI has rendered
    setTimeout(() => this._boundDoDebouncedCheck(), 50);
  }

  disconnectedCallback() {
    // Clean up listeners
    if (this._boundDoDebouncedCheck) {
      window.removeEventListener("scroll", this._boundDoDebouncedCheck, true);
      window.removeEventListener("resize", this._boundDoDebouncedCheck);
      this._boundDoDebouncedCheck = null;
    }
    if (this._visibilityDebounceTimer) {
      clearTimeout(this._visibilityDebounceTimer);
      this._visibilityDebounceTimer = null;
    }
  }

  @api
  initialize(data) {
    data = data || {};

    // jscpd:ignore-start
    // Handle panel-level loading/error state
    if (Object.prototype.hasOwnProperty.call(data, "loading")) {
      this.panelLoading = data.loading === true;
      if (this.panelLoading) {
        this.loadError = null;
      }
    }
    if (Object.prototype.hasOwnProperty.call(data, "loadError")) {
      this.loadError = data.loadError || null;
    }
    // jscpd:ignore-end

    // First call only carries {loading:true} — guard all content fields
    if (!Object.prototype.hasOwnProperty.call(data, "orgs")) {
      return;
    }

    // Update packageOptions labels with translations
    this.packageOptions = [
      { label: this.t("allLabel"), value: "All" },
      { label: this.t("localLabel"), value: "Local" },
    ];

    if (Object.prototype.hasOwnProperty.call(data, "orgs")) {
      if (data.orgs && Array.isArray(data.orgs)) {
        this.orgs = data.orgs;
        // Set default org if provided or use first available
        if (data.selectedOrgUsername) {
          this.selectedOrg = data.selectedOrgUsername;
        } else if (this.orgs.length > 0) {
          this.selectedOrg = this.orgs[0].username;
        }
        window.sendMessageToVSCode({
          type: "listMetadataTypes",
          data: { username: this.selectedOrg },
        });
      }
    }
    if (Object.prototype.hasOwnProperty.call(data, "metadataTypes")) {
      if (data.metadataTypes && Array.isArray(data.metadataTypes)) {
        this.metadataTypes = data.metadataTypes;
      }
    }
    // Metadata presets defined in .sfdx-hardis.yml (+ extension defaults)
    if (Object.prototype.hasOwnProperty.call(data, "metadataPresets")) {
      if (data.metadataPresets && Array.isArray(data.metadataPresets)) {
        this.metadataPresets = data.metadataPresets;
      }
    }
    // Backend can indicate whether local file checking is available
    if (Object.prototype.hasOwnProperty.call(data, "checkLocalAvailable")) {
      if (typeof data.checkLocalAvailable === "boolean") {
        this.checkLocalAvailable = data.checkLocalAvailable;
        if (!this.checkLocalAvailable) {
          this.checkLocalFiles = false; // force-uncheck
        }
      }
    }

    // Local packages from sfdx-project.json
    if (Object.prototype.hasOwnProperty.call(data, "localPackageOptions")) {
      if (data.localPackageOptions && Array.isArray(data.localPackageOptions)) {
        this.localPackageOptions = data.localPackageOptions;
      }
    }
    if (Object.prototype.hasOwnProperty.call(data, "defaultLocalPackage")) {
      if (data.defaultLocalPackage) {
        this.selectedLocalPackage = data.defaultLocalPackage;
        this.initialLocalPackage = data.defaultLocalPackage;
      } else if (
        this.localPackageOptions &&
        Array.isArray(this.localPackageOptions) &&
        this.localPackageOptions.length > 0
      ) {
        this.selectedLocalPackage = this.localPackageOptions[0].value;
        this.initialLocalPackage = this.selectedLocalPackage;
      }
    }
  }

  handleRetry() {
    this.loadError = null;
    this.panelLoading = true;
    window.sendMessageToVSCode({ type: "retryInit" });
  }

  // Show the selector only when the retrieve action is visible
  get showLocalPackageSelector() {
    return (
      this.hasSelectedRows &&
      this.localPackageOptions &&
      Array.isArray(this.localPackageOptions) &&
      this.localPackageOptions.length > 1
    );
  }

  get localPackageDisabled() {
    return this.isRetrieving === true;
  }

  handleLocalPackageChange(event) {
    if (this.isRetrieving === true) {
      return;
    }
    this.selectedLocalPackage = event.detail.value;
  }

  handleOrgChange(event) {
    this.selectedOrg = event.detail.value;
    // When org changes, clear any current results and selections
    this.metadata = [];
    this.filteredMetadata = [];
    this.selectedRows = [];
    this.selectedRowKeys = [];
    this.error = null;
    this.isLoading = false;
    // Reset search state when switching orgs
    this.hasSearched = false;
    // Reset folder list (cache is per-org on the backend)
    this.selectedFolder = "";
    this.folderOptions = [];

    // When org changes, lazy-load installed package namespaces for that org
    this.isLoadingPackages = true;
    window.sendMessageToVSCode({
      type: "listPackages",
      data: { username: this.selectedOrg },
    });
    // Reset package filter to All
    this.packageFilter = "All";
    // When org changes, lazy-load available metadatas for that org
    window.sendMessageToVSCode({
      type: "listMetadataTypes",
      data: { username: this.selectedOrg },
    });
  }

  handleCheckLocalChange(event) {
    if (!this.checkLocalAvailable) {
      this.checkLocalFiles = false;
      return;
    }
    // lightning-input toggle may expose the boolean on event.target.checked or event.detail.checked
    const newVal =
      event.target?.checked === true ||
      event.detail?.checked === true ||
      event.detail?.value === true;
    this.checkLocalFiles = newVal;

    // If the user just enabled the toggle and we already performed a search,
    // re-run the server query to request annotated results (LocalFileExists).
    if (newVal === true && this.hasSearched && this.canSearch) {
      // small timeout to allow UI to update toggle state before triggering search
      setTimeout(() => this.handleSearch(), 50);
    }
  }

  handleRetrieveModeChange(event) {
    this.retrieveMode = event.detail.value;
  }

  handleQueryModeChange(event) {
    this.queryMode = event.detail.value;
    // Reset metadata type when switching to All Metadata mode (force user to select)
    if (this.queryMode === "allMetadata") {
      if (this.metadataType === "All") {
        this.metadataType = "";
      }
    } else {
      // Reset to "All" when switching back to Recent Changes mode
      if (!this.metadataType) {
        this.metadataType = "All";
      }
    }
    // Clear results when switching modes
    this.metadata = [];
    this.filteredMetadata = [];
    this.selectedRows = [];
    this.selectedRowKeys = [];
    // Reset folder state when switching modes
    this.selectedFolder = "";
    this.folderOptions = [];
    // If the user just switched to All Metadata mode while a foldered type
    // (Report, Dashboard, EmailTemplate, Document) is already selected,
    // request the folder list so the combobox is populated. Backend caches
    // per org for 1 day, so this is cheap on subsequent switches.
    this.requestMetadataFoldersIfNeeded();
    // Reset search state when switching query modes
    this.hasSearched = false;
  }

  // Request the folder list when a foldered type is selected in All Metadata
  // mode for a chosen org. Backend caches per org for 1 day.
  requestMetadataFoldersIfNeeded() {
    if (this.isAllMetadataMode && this.isFolderedType && this.selectedOrg) {
      this.isLoadingFolders = true;
      window.sendMessageToVSCode({
        type: "listMetadataFolders",
        data: {
          username: this.selectedOrg,
          metadataType: this.metadataType,
        },
      });
    }
  }

  handleRowSelection(event) {
    const currentlySelectedRows = event.detail.selectedRows;
    const currentlySelectedKeys = currentlySelectedRows.map(
      (row) => row.uniqueKey,
    );

    // Get keys of currently visible rows in the datatable
    const visibleKeys = this.filteredMetadata.map((row) => row.uniqueKey);

    // Remove unselected visible keys from master list
    this.selectedRowKeys = this.selectedRowKeys.filter(
      (key) => !visibleKeys.includes(key),
    );

    // Add newly selected keys
    this.selectedRowKeys = [...this.selectedRowKeys, ...currentlySelectedKeys];

    // Update selectedRows to include all selected items from metadata (not just filtered)
    this.selectedRows = this.metadata.filter((row) =>
      this.selectedRowKeys.includes(row.uniqueKey),
    );

    // Update floating retrieve button visibility after selection changes
    // Use a timeout to ensure DOM updates are applied before measuring
    setTimeout(() => this.checkRetrieveButtonVisibility(), 0);
  }

  // Open .sfdx-hardis.yml to create or update presets. Defaults are written in
  // the file when it does not declare any preset yet.
  handleManagePresets() {
    window.sendMessageToVSCode({
      type: "openMetadataPresetsConfig",
      data: {},
    });
  }

  handleMetadataTypeChange(event) {
    const value = event.detail.value;
    this.metadataType = value;
    // A preset is encoded in the same list with a prefixed value. Derive the
    // selected preset (or clear it when a single metadata type is chosen).
    if (value && value.startsWith(PRESET_VALUE_PREFIX)) {
      this.selectedPreset = value.slice(PRESET_VALUE_PREFIX.length);
    } else {
      this.selectedPreset = "";
    }
    // Reset folder selection whenever the metadata type changes
    this.selectedFolder = "";
    this.folderOptions = [];
    // If the newly selected type requires a folder (All Metadata mode only),
    // request the folder list from the backend. The backend caches per org
    // for 1 day.
    this.requestMetadataFoldersIfNeeded();
    this.applyFilters();
  }

  handleFolderChange(event) {
    this.selectedFolder = event.detail.value || "";
  }

  handlePackageChange(event) {
    this.packageFilter = event.detail.value;
    // Update filters immediately
    this.applyFilters();
  }

  handleMetadataNameChange(event) {
    this.metadataName = event.target.value;
    this.applyFilters();
  }

  handleLastUpdatedByChange(event) {
    this.lastUpdatedBy = event.target.value;
    // Easter egg: show modal when user types 'Masha' (case-insensitive)
    try {
      const v = (this.lastUpdatedBy || "").toString().trim();
      if (v.toLowerCase() === "masha") {
        // random feature id for element attributes
        this.featureId = Math.random().toString(36).slice(2, 10);
        const message = buildFeatureMessage(new Date());
        this.featureTitle = message.title;
        this.featureText = message.text;
        this.showFeature = true;
        // Add keydown listener to close on ESC
        this._boundFeatureKeydown = (e) => {
          if (e.key === "Escape") {
            this.hideFeature();
          }
        };
        window.addEventListener("keydown", this._boundFeatureKeydown);
      }
    } catch (e) {
      // ignore
    }

    this.applyFilters();
  }

  hideFeature() {
    this.showFeature = false;
    this.featureId = null;
    if (this._boundFeatureKeydown) {
      window.removeEventListener("keydown", this._boundFeatureKeydown);
      this._boundFeatureKeydown = null;
    }
  }

  handleDateFromChange(event) {
    this.dateFrom = event.target.value;
    this.applyFilters();
  }

  handleDateToChange(event) {
    this.dateTo = event.target.value;
    this.applyFilters();
  }

  handleSearchChange(event) {
    this.searchTerm = event.target.value;
    // Debounce the filter application
    if (this.searchDebounceTimer) {
      clearTimeout(this.searchDebounceTimer);
    }
    this.searchDebounceTimer = setTimeout(() => {
      this.applyFilters();
      // Force re-render of datatable to restore selection state
      this.selectedRowKeys = [...this.selectedRowKeys];
      this.searchDebounceTimer = null;
    }, 300);
  }

  handleSearch() {
    if (!this.canSearch) {
      return;
    }

    this.isLoading = true;
    this.error = null;
    // Mark that a search has been performed
    this.hasSearched = true;
    // Clear existing metadata and client-side text filter to ensure a fresh server search
    this.metadata = [];
    this.filteredMetadata = [];
    // Clear client-side search term and any pending debounce
    this.searchTerm = "";
    if (this.searchDebounceTimer) {
      clearTimeout(this.searchDebounceTimer);
      this.searchDebounceTimer = null;
    }
    this.selectedRows = [];
    this.selectedRowKeys = [];
    this.queryProgress = null;

    // Send filter criteria to VS Code with query mode.
    // metadataTypes (preset) takes precedence over metadataType (single selection).
    window.sendMessageToVSCode({
      type: "queryMetadata",
      data: {
        username: this.selectedOrg,
        queryMode: this.queryMode,
        presetId: this.selectedPreset || null,
        metadataTypes: this.isPresetSelected ? this.selectedPresetTypes : null,
        metadataType:
          !this.isPresetSelected &&
          this.metadataType &&
          this.metadataType !== "All"
            ? this.metadataType
            : null,
        metadataName: this.metadataName || null,
        packageFilter:
          this.packageFilter && this.packageFilter !== "All"
            ? this.packageFilter
            : null,
        lastUpdatedBy: this.isRecentChangesMode
          ? this.lastUpdatedBy || null
          : null,
        dateFrom: this.isRecentChangesMode ? this.dateFrom || null : null,
        dateTo: this.isRecentChangesMode ? this.dateTo || null : null,
        checkLocalFiles: this.checkLocalFiles || false,
        folder:
          this.isAllMetadataMode && this.isFolderedType && this.selectedFolder
            ? this.selectedFolder
            : null,
      },
    });
  }

  handleRetrieveSelected() {
    if (!this.hasSelectedRows) {
      return;
    }

    // Send selected metadata to VS Code for bulk retrieval
    window.sendMessageToVSCode({
      type: "retrieveSelectedMetadata",
      data: {
        username: this.selectedOrg,
        localPackage: this.selectedLocalPackage,
        retrieveMode: this.retrieveMode,
        metadata: this.selectedRows.map((row) => ({
          memberType: row.MemberType,
          memberName: row.MemberName,
          deleted: row.IsDeleted === true,
        })),
      },
    });
  }

  handleClearFilters() {
    this.selectedPreset = "";
    this.metadataType = "All";
    this.metadataName = "";
    this.lastUpdatedBy = "";
    this.hiddenUsers = [];
    this.dateFrom = "";
    this.dateTo = "";
    this.searchTerm = "";
    this.packageFilter = "All";
    this.selectedFolder = "";
    this.folderOptions = [];
    this.selectedRows = [];
    this.selectedRowKeys = [];
    this.applyFilters();
  }

  handleViewHistory() {
    window.sendMessageToVSCode({
      type: "openRetrieveFolder",
      data: {},
    });
  }

  applyFilters() {
    if (!this.metadata || this.metadata.length === 0) {
      this.filteredMetadata = [];
      return;
    }

    // Cache date objects to avoid creating new ones for every item
    let fromDate = null;
    if (this.dateFrom) {
      fromDate = new Date(this.dateFrom);
      if (!isNaN(fromDate.getTime())) {
        fromDate.setHours(0, 0, 0, 0);
      } else {
        fromDate = null;
      }
    }

    let toDate = null;
    if (this.dateTo) {
      toDate = new Date(this.dateTo);
      if (!isNaN(toDate.getTime())) {
        toDate.setHours(23, 59, 59, 999);
      } else {
        toDate = null;
      }
    }

    // Cache lowercase strings to avoid multiple toLowerCase() calls
    const metadataNameLower = this.metadataName
      ? this.metadataName.toLowerCase()
      : null;
    const userLower = this.lastUpdatedBy
      ? this.lastUpdatedBy.toLowerCase()
      : null;
    const searchLower = this.searchTerm ? this.searchTerm.toLowerCase() : null;

    // Cache preset types so the lookup is done once for the whole pass
    const presetTypes = this.isPresetSelected ? this.selectedPresetTypes : null;

    // Single pass filtering
    this.filteredMetadata = this.metadata.filter((item) => {
      // Apply preset filter (a preset accepts several metadata types)
      if (presetTypes) {
        if (!presetTypes.includes(item.MemberType)) {
          return false;
        }
      } else if (this.metadataType && this.metadataType !== "All") {
        // Apply single metadata type filter
        if (item.MemberType !== this.metadataType) {
          return false;
        }
      }

      // Apply metadata name filter
      if (metadataNameLower) {
        if (
          !item.MemberName ||
          !item.MemberName.toLowerCase().includes(metadataNameLower)
        ) {
          return false;
        }
      }

      // Apply last updated by filter
      if (userLower) {
        if (
          !item.LastModifiedByName ||
          !item.LastModifiedByName.toLowerCase().includes(userLower)
        ) {
          return false;
        }
      }

      // Hide the changes of the users picked in the row menu
      if (this.hiddenUsers.includes(item.LastModifiedByName)) {
        return false;
      }

      // Apply date range filters
      if (fromDate && item.LastModifiedDate) {
        const itemDate = new Date(item.LastModifiedDate);
        if (itemDate < fromDate) {
          return false;
        }
      }

      if (toDate && item.LastModifiedDate) {
        const itemDate = new Date(item.LastModifiedDate);
        if (itemDate > toDate) {
          return false;
        }
      }

      // Apply package filter (client-side)
      if (this.packageFilter && this.packageFilter !== "All") {
        const pf = this.packageFilter;
        const fullName = item.MemberName || "";
        const compName = fullName.includes(".")
          ? fullName.split(".").pop() || fullName
          : fullName;
        if (pf === "Local") {
          // Local = ends with official suffix AND has only one __ (no namespace prefix)
          const doubleUnderscoreCount = (compName.match(/__/g) || []).length;

          if (doubleUnderscoreCount === 0) {
            // No __ at all -> local (standard metadata)
            return true;
          }

          if (doubleUnderscoreCount === 1) {
            // One __: check if it's an official suffix
            const officialSuffixes = [
              "__c",
              "__r",
              "__x",
              "__s",
              "__mdt",
              "__b",
            ];
            const hasOfficialSuffix = officialSuffixes.some((suffix) =>
              compName.endsWith(suffix),
            );
            if (hasOfficialSuffix) {
              return true; // local
            }
            // One __ but no official suffix (e.g., CodeBuilder__something) -> packaged
            return false;
          }

          // Multiple __ -> packaged
          return false;
        } else {
          // Component segment must start with namespace__ pattern
          const nsPattern = `${pf}__`;
          if (!compName.startsWith(nsPattern)) {
            return false; // not this namespace -> exclude
          }
        }
      }

      // Apply search term filter (searches across all fields)
      if (searchLower) {
        const matchesSearch =
          (item.MemberType &&
            item.MemberType.toLowerCase().includes(searchLower)) ||
          (item.MemberName &&
            item.MemberName.toLowerCase().includes(searchLower)) ||
          (item.LastModifiedByName &&
            item.LastModifiedByName.toLowerCase().includes(searchLower));
        if (!matchesSearch) {
          return false;
        }
      }

      return true;
    });
  }

  handleRowAction(event) {
    // datatable action events provide event.detail.action (with a name)
    // button-icon columns provide event.detail.name directly
    const row = event.detail.row || event.detail.payload;
    const actionName =
      (event.detail.action && event.detail.action.name) ||
      event.detail.name ||
      null;

    if (actionName === "download") {
      // support legacy 'retrieve' and new 'download' name
      this.handleRetrieve(row);
      return;
    }

    if (actionName === "findUsage" || actionName === "findUses") {
      this.handleFindUsage(row, actionName === "findUses" ? "uses" : "used-by");
      return;
    }

    if (actionName === "hideUser") {
      this.handleHideUser(row.LastModifiedByName);
      return;
    }

    if (actionName === "open") {
      // user clicked the metadata name button -> request extension to open file
      window.sendMessageToVSCode({
        type: "openMetadataFile",
        data: { metadataType: row.MemberType, metadataName: row.MemberName },
      });
      return;
    }
  }

  // Opens the Metadata Dependencies panel on this component, in the selected org:
  // what uses it (used-by) or what it uses (uses)
  handleFindUsage(row, direction) {
    window.sendMessageToVSCode({
      type: "runVsCodeCommand",
      data: {
        command: "vscode-sfdx-hardis.showMetadataDependencies",
        args: [
          {
            type: row.MemberType,
            name: row.MemberName,
            username: this.selectedOrg,
            direction,
          },
        ],
      },
    });
  }

  handleHideUser(user) {
    // A hidden change must not stay ticked, it would be retrieved without being seen
    this.selectedRows = this.selectedRows.filter(
      (row) => row.LastModifiedByName !== user,
    );
    this.selectedRowKeys = this.selectedRows.map((row) => row.uniqueKey);
    this.updateHiddenUsers([...this.hiddenUsers, user]);
    setTimeout(() => this.checkRetrieveButtonVisibility(), 0);
  }

  handleShowUser(event) {
    const user = event.currentTarget.dataset.user;
    this.updateHiddenUsers(this.hiddenUsers.filter((name) => name !== user));
  }

  updateHiddenUsers(users) {
    this.hiddenUsers = users;
    this.applyFilters();
    // The filters run on the results in the order of the org: keep the sort of the table
    if (this.sortBy) {
      this.sortData(this.sortBy, this.sortDirection);
    }
  }

  handleRetrieve(row) {
    window.sendMessageToVSCode({
      type: "retrieveMetadata",
      data: {
        username: this.selectedOrg,
        localPackage: this.selectedLocalPackage,
        retrieveMode: this.retrieveMode,
        memberType: row.MemberType,
        memberName: row.MemberName,
        deleted: row.IsDeleted === true,
      },
    });
  }

  @api
  handleMessage(type, data) {
    if (type === "initialize") {
      this.initialize(data);
    } else if (type === "listOrgsResults") {
      this.handleOrgResults(data);
    } else if (type === "listPackagesResults") {
      this.handleListPackagesResults(data);
    } else if (type === "listMetadataTypesResults") {
      this.handleListMetadataTypesResults(data);
    } else if (type === "listMetadataPresetsResults") {
      this.handleListMetadataPresetsResults(data);
    } else if (type === "listMetadataFoldersResults") {
      this.handleListMetadataFoldersResults(data);
    } else if (type === "queryProgress") {
      this.handleQueryProgress(data);
    } else if (type === "queryResults") {
      this.handleQueryResults(data);
    } else if (type === "queryError") {
      this.handleQueryError(data);
    } else if (type === "postRetrieveLocalCheck") {
      this.handlePostRetrieveLocalCheck(data);
    } else if (type === "retrieveState") {
      this.handleRetrieveState(data);
    }
  }

  handleRetrieveState(data) {
    if (data && typeof data.isRetrieving === "boolean") {
      this.isRetrieving = data.isRetrieving;
    }
  }

  handlePostRetrieveLocalCheck(data) {
    // data.files contains annotated records with MemberType, MemberName, LocalFileExists
    const updates = new Map();
    for (const f of data.files) {
      const key = `${f.MemberType}::${f.MemberName}`;
      updates.set(key, f.LocalFileExists);
    }

    // Update existing metadata entries if present
    let changed = false;
    this.metadata = this.metadata.map((row) => {
      const key = `${row.MemberType}::${row.MemberName}`;
      if (updates.has(key)) {
        const exists = updates.get(key);
        changed = true;
        const marker = localFileMarker(exists === true);
        return {
          ...row,
          LocalFileIconName: marker.iconName,
          LocalFileCellClass: marker.cellClass,
        };
      }
      return row;
    });

    // Also unselect any rows that were successfully retrieved (present in data.files)
    try {
      const keysToRemove = new Set();
      for (const f of [...data.files, ...(data.deletedFiles || [])]) {
        const k = `${f.MemberType || f.memberType}::${f.MemberName || f.memberName}`;
        keysToRemove.add(k);
      }

      if (this.selectedRowKeys && this.selectedRowKeys.length > 0) {
        const beforeCount = this.selectedRowKeys.length;
        this.selectedRowKeys = this.selectedRowKeys.filter(
          (k) => !keysToRemove.has(k),
        );
        // Recompute selectedRows based on remaining selectedRowKeys
        this.selectedRows = this.metadata.filter((row) =>
          this.selectedRowKeys.includes(row.uniqueKey),
        );
        if (this.selectedRowKeys.length !== beforeCount) {
          changed = true;
        }
      }
    } catch (e) {
      // non-fatal
    }

    if (changed) {
      // Re-apply client-side filters to refresh the datatable
      this.applyFilters();
      // Re-evaluate floating button visibility since selection/rows might have changed
      setTimeout(() => this.checkRetrieveButtonVisibility(), 0);
    }
  }

  handleOrgResults(data) {
    this.isLoadingOrgs = false;
    if (data && data.orgs && Array.isArray(data.orgs)) {
      this.orgs = data.orgs;
      // Set default org if provided or use first available
      if (data.selectedOrgUsername) {
        this.selectedOrg = data.selectedOrgUsername;
        // Trigger package loading for the selected org
        this.isLoadingPackages = true;
        window.sendMessageToVSCode({
          type: "listPackages",
          data: { username: this.selectedOrg },
        });
      }
    }
  }

  handleListPackagesResults(data) {
    this.isLoadingPackages = false;
    if (data && data.packages && Array.isArray(data.packages)) {
      this.packageOptions = data.packages;
    } else {
      // Fallback to default options
      this.packageOptions = [
        { label: "All", value: "All" },
        { label: "Local", value: "Local" },
      ];
    }
  }

  handleListMetadataTypesResults(data) {
    if (data && data.metadataTypes && Array.isArray(data.metadataTypes)) {
      this.metadataTypes = data.metadataTypes;
    }
  }

  handleListMetadataPresetsResults(data) {
    if (data && Array.isArray(data.metadataPresets)) {
      this.metadataPresets = data.metadataPresets;
      // The selected preset may have been renamed or removed from the config file
      if (this.selectedPreset && !this.isPresetSelected) {
        this.selectedPreset = "";
        // Reset the metadata type field, which was displaying the stale preset
        this.metadataType = this.isAllMetadataMode ? "" : "All";
        this.applyFilters();
      }
    }
  }

  handleQueryProgress(data) {
    if (data && data.total) {
      this.queryProgress = {
        current: data.current,
        total: data.total,
        metadataType: data.metadataType,
      };
    }
  }

  handleListMetadataFoldersResults(data) {
    this.isLoadingFolders = false;
    // Ignore late responses for a different metadata type than the one
    // currently selected (e.g. user changed type while folders were loading).
    if (!data || data.metadataType !== this.metadataType) {
      return;
    }
    if (Array.isArray(data.folders)) {
      this.folderOptions = data.folders;
    } else {
      this.folderOptions = [];
    }
  }

  handleQueryResults(data) {
    this.isLoading = false;
    this.queryProgress = null;
    if (data && data.records && Array.isArray(data.records)) {
      // Transform records - handle both SourceMember (nested) and Metadata API (flat) formats
      this.metadata = data.records.map((record) => {
        // Operation set by the backend in "Recent Changes" mode
        // (created/modified/deleted). Absent in "All Metadata" mode, where the
        // name then simply carries no operation icon.
        const opVal = (record.Operation || "").toString().toLowerCase();
        const operation = OPERATION_MARKERS[opVal] || NO_OPERATION_MARKER;
        const localFile = localFileMarker(record.LocalFileExists);

        // Handle both SourceMember format (LastModifiedBy.Name) and Metadata API format (lastModifiedByName)
        const lastModifiedByName =
          record.LastModifiedByName ||
          (record.LastModifiedBy ? record.LastModifiedBy.Name : "") ||
          "";

        return {
          MemberName: record.MemberName,
          MemberType: record.MemberType,
          MemberTypeUrl: `${METADATA_DOC_BASE_URL}${record.MemberType}`,
          MemberTypeTitle: `View ${record.MemberType} documentation`,
          // Colored pill classes, stable per metadata type family
          MemberTypePillClass: getMetadataTypePillClass(record.MemberType),
          MemberNameTitle: `Open metadata for ${record.MemberType} ${record.MemberName}`,
          LastModifiedDate: record.LastModifiedDate,
          LastModifiedByName: lastModifiedByName,
          // Initials avatar for the "Last Updated By" column (avatarText cell type).
          // The color variant is stable per name (hash of the name). Left empty when
          // the name is unknown so the cell only shows the (empty) name text.
          lastModifiedInitials: getInitials(lastModifiedByName),
          lastModifiedAvatarClass: lastModifiedByName
            ? getAvatarClass(lastModifiedByName)
            : "",
          uniqueKey: `${record.MemberType}::${record.MemberName}`,
          // Change operation, shown as a colored icon in front of the name
          OperationIconName: operation.iconName,
          OperationCellClass: `metadata-name-button ${operation.cellClass}`,
          OperationLabel: operation.labelKey ? this.t(operation.labelKey) : "",
          // True for a component deleted in the org: the retrieval has to
          // delete the local file instead of downloading it
          IsDeleted: opVal === "deleted",
          // Local file indicator (only filled when the user checks local files)
          LocalFileIcon: "",
          LocalFileIconName: localFile.iconName,
          LocalFileCellClass: localFile.cellClass,
        };
      });
      this.applyFilters();
    } else {
      this.metadata = [];
      this.filteredMetadata = [];
    }
  }

  handleQueryError(data) {
    this.isLoading = false;
    this.queryProgress = null;
    this.error =
      data && data.message
        ? data.message
        : "An error occurred while querying metadata";
    this.metadata = [];
    this.filteredMetadata = [];
  }

  handleSort(event) {
    const { fieldName, sortDirection } = event.detail;
    this.sortBy = fieldName;
    this.sortDirection = sortDirection;
    this.sortData(fieldName, sortDirection);
  }

  sortData(fieldName, direction) {
    const parseData = JSON.parse(JSON.stringify(this.filteredMetadata));
    const keyValue = (a) => {
      return a[fieldName];
    };
    const isReverse = direction === "asc" ? 1 : -1;
    parseData.sort((x, y) => {
      x = keyValue(x) ? keyValue(x) : "";
      y = keyValue(y) ? keyValue(y) : "";
      return isReverse * ((x > y) - (y > x));
    });
    this.filteredMetadata = parseData;
  }

  // Show/hide the floating retrieve button depending on whether the main button
  // is visible in the viewport and whether there are selected rows.
  checkRetrieveButtonVisibility() {
    try {
      const floating = this.template.querySelector(
        '[data-id="retrieve-button-floating"]',
      );
      const mainBtn = this.template.querySelector(
        '[data-id="retrieve-button"]',
      );

      if (!floating) {
        return;
      }

      // If no selected rows, always hide floating button
      if (!this.hasSelectedRows) {
        floating.classList.remove("visible");
        return;
      }

      // If main button is not present in DOM, show floating button
      if (!mainBtn) {
        floating.classList.add("visible");
        return;
      }

      // Check if main button is fully visible in the viewport
      const rect = mainBtn.getBoundingClientRect();
      const viewportHeight =
        window.innerHeight || document.documentElement.clientHeight;
      const isFullyVisible = rect.top >= 0 && rect.bottom <= viewportHeight;

      if (isFullyVisible) {
        floating.classList.remove("visible");
      } else {
        floating.classList.add("visible");
      }
    } catch (e) {
      // In case of any unexpected DOM issues, hide the floating button to be safe
      try {
        const floating = this.template.querySelector(
          '[data-id="retrieve-button-floating"]',
        );
        if (floating) {
          floating.classList.remove("visible");
        }
      } catch (e2) {
        // swallow
      }
    }
  }
}

// Counts calendar days in local time, so the hour and daylight saving do not matter
function buildFeatureMessage(now) {
  const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  const daysLeft = (FEATURE_DAY - today) / MS_PER_DAY;
  const daysCount = Math.abs(daysLeft);
  const daysLabel = daysCount === 1 ? "1 day" : `${daysCount} days`;
  if (daysLeft < 0) {
    return {
      title: "Finally together ❤️",
      text: `Sharing space for ${daysLabel} 🥰`,
    };
  }
  if (daysLeft === 0) {
    return {
      title: "I miss you ❤️",
      text: "Can't wait to live with you today 🥰",
    };
  }
  return {
    title: "I miss you ❤️",
    text: `Can't wait to live with you in ${daysLabel} 🥰`,
  };
}
