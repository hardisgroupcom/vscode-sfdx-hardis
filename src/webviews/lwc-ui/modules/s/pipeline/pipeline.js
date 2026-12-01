/* eslint-disable */
// LWC: ignore parsing errors for import/export, handled by LWC compiler
// @ts-nocheck
// eslint-env es6
import { LightningElement, api, track } from "lwc";
import { SharedMixin } from "s/sharedMixin";
import { getAvatarClass, getInitials } from "s/avatarUtils";
import {
  getActionTypeLabel,
  getActionTypeIconName,
  getActionTypePillClass,
  getActionWhenPillClass,
  getEffectiveActionContext,
} from "s/deploymentActionUtils";
import { getTicketStatusPillClass } from "s/pillUtils";
import {
  applyModalState,
  buildPullRequestJourney,
  captureModalState,
  journeyBranchPath,
  lookupState,
  resetModalLoadingFlags,
  runningJobRows,
  safeWebUrl,
  jobDurationKey,
  formatDuration,
} from "s/pullRequestUtils";
import {
  receiveBrowserforceCatalog,
  receiveBrowserforceValidation,
  requestBrowserforceCatalog,
  requestBrowserforceValidation,
} from "s/browserforceHostUtils";
import { countMarkdownMatches } from "s/markdownUtils";
import {
  buildExternalTestProviderRows,
  externalTestBadgeOfBranch,
  externalTestBadgeOfPullRequest,
} from "s/externalTestUtils";
import {
  firstMatchOf,
  locateMatch,
  normalizeSearchQuery,
  stepMatch,
} from "s/searchUtils";

// Where the major branch deployment check is explained and set up
const MAJOR_BRANCH_CHECK_DOC_URL =
  "https://sfdx-hardis.cloudity.com/salesforce-devops-setup-major-branch-check/";

// How often the jobs of the Pull Request shown are read again: while one is going on, and
// while nothing is, to notice the one a new commit or a merge starts
const RUNNING_JOBS_POLL_ACTIVE_MS = 20000;
const RUNNING_JOBS_POLL_IDLE_MS = 60000;
// Answers in a row the git provider may fail to give before a job shown as running is dropped
const RUNNING_JOBS_MAX_UNKNOWN = 3;

// Characters an action id or a branch name may hold to be passed to a command line
const SAFE_ACTION_ID = /^[\w .:@/+-]+$/;
const SAFE_BRANCH_NAME = /^[\w./-]+$/;
// Characters a version tag may hold to be passed to a command line (v1.5.0-rc.3)
const SAFE_RELEASE_TAG = /^[\w.+-]+$/;
// Org branch under which sfdx-hardis records the actions tried in a developer org
const DEV_SANDBOXES_BRANCH = "dev-sandboxes";
// A Pull Request whose description names a gate list may declare external tests there
const EXTERNAL_TEST_GATES_IN_TEXT = /externalTestsP(?:re|ost)Deploy/;

export default class Pipeline extends SharedMixin(LightningElement) {
  @track prButtonInfo;
  // External tests tab of a Pull Request (sfdx-hardis external tests): the gates that apply to it
  // (external-test:list), the schema of a gate for the editor, and their latest results
  // (external-test:check). externalTestCheckedAt is -1 when the results could not be read.
  externalTestGates = null;
  externalTestSchemas = null;
  // The test tools the project declares, from external-test:list (null when sfdx-hardis does not say)
  externalTestDeclaredProviders = null;
  externalTestCheck = null;
  externalTestCheckedAt = 0;
  externalTestGatesLoading = false;
  externalTestCheckLoading = false;
  // Gates started in the command runner from the tab, until sfdx-hardis says the run ended
  @track externalTestRunningIds = [];
  // Answer of the extension to the last save or delete of a gate, handed to the tab
  externalTestSaveOutcome = null;
  // One counter per request kind: a Check clicked while the gates are listed again must not drop
  // the list
  _externalTestGatesRequestId = 0;
  _externalTestCheckRequestId = 0;
  // Test run statuses of the DevOps Pipeline, by "pr:<number>" and "branch:<name>"
  @track externalTestBadges = {};
  // The results behind the pill of each major branch (external-test:check --branch), shown in the
  // External tests tab of its window: { result, checkedAt } by branch name
  @track externalTestBranchChecks = {};
  externalTestBranchCheckLoading = false;
  _externalTestBranchCheckRequestId = 0;
  // Gates of the branch window started in the command runner, until sfdx-hardis says the run ended
  @track externalTestBranchRunningIds = [];
  // Asked once the pipeline is drawn, and again after a refresh that is not the timer's
  _externalTestBadgesWanted = true;
  // Test tools of the project in the header (externalTestProviders), with their connection: asked
  // once the pipeline is drawn, and again after a refresh that is not the timer's
  @track externalTestProviderIcons = [];
  _externalTestProvidersWanted = true;
  enableDeploymentApexTestClasses = false;
  @track gitAuthenticated = false;
  @track connectedLabel = "Connect to Git";
  @track connectedVariant = "neutral";
  @track connectedIconName = "utility:link";
  @track ticketAuthenticated = false;
  @track ticketConnectedLabel = "Connect to Ticketing";
  @track ticketConnectedVariant = "neutral";
  @track ticketConnectedIconName = "utility:link";
  @track ticketProviderName = "";
  @track ticketProviderKey = "";
  @track currentBranchPullRequest = null;
  @track autoFixPullRequest = null;
  @track openPullRequests = [];
  // View of the switch above the diagram: "majorBranches", "featureBranches" or "devOrgs". The
  // panel always opens on the feature branches.
  @track diagramView = "featureBranches";
  // Release versions drawn on the diagram (Versions toggle of the diagram toolbar): off by default,
  // saved in the extension settings
  showReleaseVersions = false;
  _showReleaseVersionsRead = false;
  // The versions are loaded on demand: "notLoaded", "loading", "loaded" or "failed"
  releaseVersionsStatus = "notLoaded";
  // Details window of a development org
  @track showDevOrgModal = false;
  @track selectedDevOrg = null;
  // Username of the selected org among the orgs authenticated on this computer (Backpromote)
  @track devOrgConnectionUsername = null;
  @track devOrgConnectionChecked = false;
  // sfdx-hardis lists again the Pull Requests merged into the target branches (Refresh)
  @track devOrgsRefreshing = false;
  _devOrgConnectionRequestId = 0;
  devOrgsByNodeName = new Map();
  // Branch modal: promotion and major-to-major Pull Requests are the vehicles that move the
  // User Stories, not stories themselves, so they are hidden unless this toggle is on
  @track modalShowPromotionPrs = false;
  // Branch modal: ids (key-field) and numbers of the stories ticked for the next promotion
  @track modalSelectedPrIds = [];
  modalSelectedPrNumbers = [];
  // Answer of the extension to the "Select from a list" box of the Pull Request list
  prListExtractedTickets = null;
  // Branch modal: the unfiltered list behind the current view (the branch window, or the go-live
  // selected in the combobox), so the toggles can be applied again without reloading anything
  @track modalSourcePullRequests = [];
  @track mermaidZoomLevel = 1;
  @track mermaidLoading = true;
  @track mermaidRefreshing = false;
  @track prLoading = true;
  @track loadError = null;
  @track projectApexScripts = [];
  // Custom functions of the project: they are action types, so the deployment action editor
  // needs them to label a type and to render the fields of its declared inputs
  @track customFunctions = [];
  @track projectSfdmuWorkspaces = [];
  @track projectSchedulableClasses = [];
  @track projectOnlySchedulableClasses = [];
  @track schedulableClassesLoading = false;
  @track schedulableClassesRequestId = null;
  @track projectBatchableClasses = [];
  @track projectOnlyBatchableClasses = [];
  @track batchableClassesLoading = false;
  @track batchableClassesRequestId = null;
  @track projectCommunities = [];
  @track communitiesLoading = false;
  @track projectUserAccessPolicies = [];
  @track userAccessPoliciesLoading = false;
  // Agents of the project sources, for the agent deployment action types
  @track projectAgents = { values: [], authoringBundles: [] };
  @track agentsLoading = false;
  // Editor of a "browser" deployment action: the Browserforce catalog and the check of a value
  @track browserforceCatalog = null;
  @track browserforceCatalogLoading = false;
  @track browserforceValidation = null;
  _browserforceCatalogRequestId = null;
  _browserforceValidationRequestId = null;
  @track communitiesRequestId = null;
  agentsRequestId = null;
  _refreshTimer = null;
  // When the git provider was last asked whether the current branch has a Pull Request
  _lastPullRequestCheckAt = 0;
  _isVisible = true;
  _isAutoRefresh = false;
  _mermaidZoomStep = 0.1;
  _mermaidMinZoomLevel = 1;
  _isMermaidPanning = false;
  _panStartX = 0;
  _panStartY = 0;
  _panScrollLeft = 0;
  _panScrollTop = 0;
  _suppressNextMermaidClick = false;
  _mermaidViewportBottomGap = 24;
  _mermaidViewportMinHeight = 220;
  prColumns = [
    {
      key: "number",
      label: "#",
      fieldName: "numberLabel",
      type: "button",
      typeAttributes: {
        label: { fieldName: "numberLabel" },
        name: "view_pr",
        variant: "base",
      },
      initialWidth: 80,
      wrapText: true,
    },
    {
      key: "title",
      label: "Title",
      fieldName: "title",
      type: "button",
      typeAttributes: {
        label: { fieldName: "title" },
        name: "view_pr",
        variant: "base",
      },
      initialWidth: 420,
      wrapText: true,
    },
    // Jobs status column: colored pill (dot + localized label), clickable to
    // the CI job (or the PR page as fallback)
    {
      key: "status",
      label: "",
      fieldName: "jobsStatusLabel",
      type: "statusPill",
      initialWidth: 110,
      wrapText: false,
      typeAttributes: {
        label: { fieldName: "jobsStatusLabel" },
        pillClass: { fieldName: "statusPillClass" },
        url: { fieldName: "jobsStatusUrl" },
      },
    },
    {
      key: "author",
      label: "Author",
      fieldName: "authorLabel",
      type: "avatarText",
      wrapText: false,
      typeAttributes: {
        initials: { fieldName: "authorInitials" },
        avatarClass: { fieldName: "authorAvatarClass" },
      },
    },
    {
      key: "source",
      label: "Source",
      fieldName: "sourceBranch",
      type: "branchChip",
      wrapText: false,
    },
    {
      key: "target",
      label: "Target",
      fieldName: "targetBranch",
      type: "branchChip",
      wrapText: false,
    },
  ];

  // Datatable column definition for the pull request link (branch mode only).
  _pullRequestColumn() {
    return {
      key: "pullRequest",
      label: this.prButtonInfo?.pullRequestLabel || this.i18n.pullRequestLabel,
      fieldName: "prLabel",
      type: "button",
      typeAttributes: {
        label: { fieldName: "prLabel" },
        name: "view_pr",
        variant: "base",
      },
      wrapText: true,
    };
  }

  pipelineData;
  repoInfo;
  error;
  currentDiagram = "";
  lastDiagram = "";
  hasWarnings = false;
  warnings = [];
  showOnlyMajor = false;
  showPRModal = false;
  // Pull Requests explorer: the modal opened by the search button, with a lookup on top
  explorerMode = false;
  // A Pull Request is being read for the modal
  prViewLoading = false;
  // The window was opened by the click itself, before the Pull Request was read: it shows what
  // the panel already holds about it, and is closed again when there is no such Pull Request
  prViewPending = false;
  // The pending window was given the Pull Request itself, not only its number
  pendingHasPullRequest = false;
  // Windows left to open a Pull Request, most recent last: { label, state }. Back restores one
  // without reading anything again, so the stories ticked for a promotion are still ticked
  @track _modalStack = [];
  _stackPushedForRequest = false;
  // Id of the last Pull Request asked to the extension: the answer to an older one is dropped,
  // and so is any answer once the window was closed or left through the breadcrumb
  _prViewRequestId = 0;
  // The request replaces the windows of the breadcrumb once its Pull Request is there
  _clearStackOnAnswer = false;
  // Validation and deployment runs of the Pull Request shown, read by sfdx-hardis from its
  // comments (null until they are known)
  modalWorkflows = null;
  // True when the installed sfdx-hardis cannot return the runs: the Workflows tab is hidden
  workflowsUnavailable = false;
  // Jobs the git provider says are still running or queued for the Pull Request shown and on
  // the branches of its path (null until they are known)
  modalRunningJobs = null;
  _runningJobsRequestId = 0;
  _runningJobsTimer = null;
  _runningJobsPaused = false;
  // Seconds each finished job of the Pull Request took, by kind and job URL (jobDurationKey).
  // Null for a job asked for that has no duration to give
  jobDurations = {};
  _jobDurationsStale = false;
  _runningJobsUnknownCount = 0;
  // Holder mutated in place, so that filling it while rendering renders nothing again
  _journeyMemo = {};
  // True when the files the jobs published as artifacts can be downloaded by sfdx-hardis
  artifactsSupported = false;
  // Answers of sf hardis:git:artifacts:download, by job URL
  jobArtifacts = {};
  // Branch checked out in the workspace, where the actions of the Pull Request are read and written
  modalCheckout = null;
  // Search bar of a Pull Request (see MODAL_STATE_DEFAULTS): open or not, what is typed, what is
  // searched once the typing pauses, the current match counted across the tabs, and the filter
  modalSearchOpen = false;
  modalSearchInput = "";
  modalSearchQuery = "";
  modalSearchIndex = 0;
  modalSearchFilter = false;
  _searchDebounce = null;
  // Holder mutated in place, so that counting while rendering renders nothing again
  _searchCountsMemo = {};
  // Subject, status and assignee of the tickets of the window are being read
  ticketDetailsLoading = false;
  _ticketDetailsRequestId = 0;
  _ticketSourcePrs = [];
  _ticketRequestedIds = [];
  modalMode = "branch"; // "branch" or "singlePR"
  // Show the job status column in the PR modal only for a single PR or a "+N
  // more" group (not for a major branch's pending-promotion / go-live PRs).
  showJobStatusColumn = false;
  // True for the single feature branch / "+N more" group modals, whose PRs are
  // not enriched with tickets/deployment actions — so those tabs are hidden.
  isFeaturePrModal = false;
  modalBranchName = "";
  // Last deployment check of the major branch of the window against its org (null unless the
  // project enables enableMajorBranchDeploymentCheck): { found, status, webUrl, ... }
  modalMajorBranchCheck = null;
  // Release version of the versioned major branch of the window (null unless the branch declares
  // releaseVersioning, empty until the CLI listed the versions): { current, history, next }
  modalReleaseVersion = null;
  modalPullRequests = [];
  modalTickets = [];
  modalActions = [];
  // Tab the PR modal opens on. Set to "actions" by a deployment actions deep link.
  modalActiveTabValue = "prs";
  // Status of the deployment actions in each org branch, from sfdx-hardis
  // (null while loading, or when the installed CLI cannot provide it)
  modalActionStatuses = null;
  actionStatusesLoading = false;
  // Id of the last statuses request: a late answer to an older one (another window) is ignored
  actionStatusRequestId = 0;
  // Mark as done running in the background, then waiting for the new statuses
  markingDoneKeys = [];
  // Rows whose status details are shown, and the Backpromotes rows by Pull Request
  expandedActionRowIds = [];
  // Total pills switched off, one list per mode of the switch: the Status mode
  // and the Next promotion mode do not count the same things. A window always
  // opens with every pill on
  hiddenActionStatusKeys = [];
  hiddenActionForecastKeys = [];
  // "Next promotion" mode of the Deployment Actions tab: what the promotion to the
  // merge target of the branch will do with each action, computed by sfdx-hardis
  promotionMode = false;
  actionForecast = null;
  actionForecastLoading = false;
  actionBackpromotes = {};
  actionBackpromotesLoading = [];
  markDoneRefreshingKeys = [];
  // Tab to activate the next time the single PR modal opens (consumed on open).
  _nextModalTab = null;
  // True when the single-PR modal shows a Pull Request between two major
  // branches: its deployment actions are the ones of the feature Pull
  // Requests it carries, listed read-only with their author and Pull Request
  @track modalIsMajorPr = false;
  // True for a promotion Pull Request (promotion/ branch declaring the stories it carries)
  @track modalIsPromotionPr = false;
  // Declared Pull Request numbers that could not be loaded from the git provider
  @track modalPromotionUnresolved = [];
  // Deep link received before the pull request data is available, applied as soon
  // as the current branch pull request is known (see _maybeApplyPendingDeepLink).
  _pendingDeepLink = null;
  branchPullRequestsMap = new Map();
  // Map of "+N more" group node name -> group descriptor (target branch + PRs),
  // used to open the PR modal when a group node or its aggregated link is clicked.
  featureBranchGroupsMap = new Map();

  // Go-lives selector state (top branches only, e.g. main/prod)
  modalIsTopBranch = false;
  modalGoLives = []; // combobox options [{ label, value }]
  modalGoLivesLoading = false;
  modalGoLivePrsLoading = false;
  isLoadingReleaseDetails = false;
  selectedGoLiveId = "";
  _goLivesRequestId = null;
  _goLivePrsRequestId = null;
  _topBranchNames = new Set();

  // Apex tests modal state (per-PR)
  availableApexTestClasses = [];
  deploymentApexTestClasses = [];
  _deploymentApexTestClassesOriginal = [];
  apexTestsMode = "view"; // 'view' | 'edit'
  apexTestsByLineRows = [];

  // Column set for the Apex test datatables (test class + PR link).
  _apexTestClassColumns() {
    return [
      // Apex class names are technical identifiers: same monospace chip as
      // the git branch names of the Pull Requests tab
      {
        key: "apexTestClass",
        label: this.i18n.apexTestClassLabel,
        fieldName: "apexTestClass",
        type: "branchChip",
        wrapText: false,
      },
      this._pullRequestColumn(),
    ];
  }

  get apexTestsByLineColumns() {
    return this._apexTestClassColumns();
  }

  get hasApexTestsByLineRows() {
    return (
      Array.isArray(this.apexTestsByLineRows) &&
      this.apexTestsByLineRows.length > 0
    );
  }

  get isApexTestsEditMode() {
    return this.apexTestsMode === "edit";
  }

  get isApexTestsViewMode() {
    return this.apexTestsMode === "view";
  }

  get errorLoadingPipelineMsg() {
    return this.t("errorLoadingPipeline", { error: this.error });
  }

  get apexTestsConfiguredForPrMsg() {
    return this.t("apexTestsConfiguredForPr", { prLabel: this.prLabel });
  }

  get readOnlyBranchModeMsg() {
    return this.t("readOnlyBranchModeApexTests", { prLabel: this.prLabel });
  }

  get hasSelectedApexTests() {
    return (
      Array.isArray(this.deploymentApexTestClasses) &&
      this.deploymentApexTestClasses.length > 0
    );
  }

  get apexTestsSelectedRows() {
    const rows = [];
    const list = Array.isArray(this.deploymentApexTestClasses)
      ? this.deploymentApexTestClasses
      : [];
    // Determine current PR info when in single PR modal
    let currentPr = null;
    if (
      this.modalMode === "singlePR" &&
      Array.isArray(this.modalPullRequests) &&
      this.modalPullRequests.length === 1
    ) {
      currentPr = this.modalPullRequests[0];
    }
    for (const apexTestClass of list) {
      const row = {
        id: `apexTest-${apexTestClass}`,
        apexTestClass: apexTestClass,
      };
      if (currentPr) {
        row.prLabel = `#${currentPr.number || ""} - ${currentPr.title || ""}`;
        row.prWebUrl = currentPr.webUrl || "";
      } else {
        row.prLabel = "";
        row.prWebUrl = "";
      }
      rows.push(row);
    }
    rows.sort((a, b) =>
      (a.apexTestClass || "").localeCompare(b.apexTestClass || ""),
    );
    return rows;
  }

  get apexTestsSelectedColumns() {
    return this._apexTestClassColumns();
  }

  // Deployment action modal state
  @track showDeploymentActionModal = false;
  @track currentDeploymentAction = null;
  @track isDeploymentActionEditMode = false;

  // Dynamically compute the icon URL for the PR button
  get prButtonIconUrl() {
    if (!this.prButtonInfo || !this.prButtonInfo.icon) return null;
    // The icons are copied to /resources/git-icons in the webview root
    return `/resources/git-icons/${this.prButtonInfo.icon}.svg`;
  }

  // Compute the git provider icon URL (falls back to generic link icon when missing)
  get gitProviderIconUrl() {
    const key =
      (this.prButtonInfo && this.prButtonInfo.icon) ||
      this.repoPlatformLabel ||
      "";
    return this.getImageUrl((key || "").toLowerCase(), "git");
  }

  get ticketProviderIconUrl() {
    // The icon key travels apart from the displayed name: "Azure Boards" is a
    // brand name, "azureboards" is the file shipped in resources
    const key = (
      this.ticketProviderKey ||
      this.ticketProviderName ||
      ""
    ).toLowerCase();
    return this.getImageUrl(key, "ticket");
  }

  // CSS classes to toggle colored vs greyed appearance
  get gitProviderIconClass() {
    return `provider-icon ${this.gitAuthenticated ? "provider-colored" : "provider-grey"}`;
  }

  get ticketProviderIconClass() {
    return `provider-icon ${this.ticketAuthenticated ? "provider-colored" : "provider-grey"}`;
  }

  get hasCurrentBranchPullRequest() {
    return !!this.currentBranchPullRequest;
  }

  get hasAutoFixPullRequest() {
    return !!this.autoFixPullRequest;
  }

  get currentPrCardClasses() {
    return `hardis-card clickable${this.hasCurrentBranchPullRequest ? "" : " disabled"}`;
  }

  get mermaidViewportClass() {
    return this.isMermaidZoomed
      ? "mermaid-viewport mermaid-viewport-zoomed"
      : "mermaid-viewport";
  }

  get isMermaidZoomed() {
    return this.mermaidZoomLevel > this._mermaidMinZoomLevel;
  }

  get isMermaidUnzoomed() {
    return this.mermaidZoomLevel <= this._mermaidMinZoomLevel;
  }

  get isMermaidLoading() {
    return this.mermaidLoading === true && !this.loadError;
  }

  // Manual refresh of an already-rendered diagram: keep the diagram visible and
  // overlay a spinner on top of it (distinct from isMermaidLoading, which
  // replaces the empty area during the very first load).
  get isMermaidRefreshing() {
    return this.mermaidRefreshing === true && !this.loadError;
  }

  get isPrLoading() {
    return this.prLoading === true;
  }

  get hasError() {
    return !!this.loadError;
  }

  handleRetry() {
    this.loadError = null;
    this.mermaidLoading = true;
    this.prLoading = true;
    window.sendMessageToVSCode({ type: "retryInit" });
  }

  handleShowPipelineConfig() {
    window.sendMessageToVSCode({
      type: "runVsCodeCommand",
      data: {
        command: "vscode-sfdx-hardis.showPipelineConfig",
        args: [],
      },
    });
  }

  @api
  initialize(data) {
    data = data || {};

    // Handle staged loading flags first — always processed regardless of payload type.
    if (Object.prototype.hasOwnProperty.call(data, "mermaidLoading")) {
      this.mermaidLoading = data.mermaidLoading === true;
      if (this.mermaidLoading) {
        this.loadError = null;
      }
    }
    if (Object.prototype.hasOwnProperty.call(data, "prLoading")) {
      this.prLoading = data.prLoading === true;
    }
    if (Object.prototype.hasOwnProperty.call(data, "mermaidRefreshing")) {
      this.mermaidRefreshing = data.mermaidRefreshing === true;
    }
    if (Object.prototype.hasOwnProperty.call(data, "loadError")) {
      this.loadError = data.loadError || null;
    }
    // Deep link (ex: the "Update the Deployment Actions of your Pull Request" button
    // at the end of hardis:work:save). It arrives with the very first payload, before
    // the pull requests are loaded, so it is kept until the data is there.
    if (Object.prototype.hasOwnProperty.call(data, "deepLink")) {
      this._pendingDeepLink = data.deepLink || null;
    }
    // The saved value of the Versions toggle is read once: a later payload may have been built
    // before a click. The extension then tells when the setting changes elsewhere.
    if (
      !this._showReleaseVersionsRead &&
      Object.prototype.hasOwnProperty.call(data, "showReleaseVersions")
    ) {
      this._showReleaseVersionsRead = true;
      this.showReleaseVersions = data.showReleaseVersions === true;
    }
    if (Object.prototype.hasOwnProperty.call(data, "releaseVersionsStatus")) {
      this.releaseVersionsStatus = data.releaseVersionsStatus || "notLoaded";
    }

    // When only flag fields are present (step-1 or error-only payload), stop here.
    if (!Object.prototype.hasOwnProperty.call(data, "pipelineData")) {
      return;
    }

    // Diagram data has arrived — the first-load spinner is no longer needed.
    // The refresh overlay (mermaidRefreshing) is NOT cleared here: it is driven
    // explicitly per payload (step 2 turns it on while git data loads, step 3 and
    // refresh completions turn it off), so it can stay on over the rendered
    // no-PR diagram between steps 2 and 3.
    this.mermaidLoading = false;

    // Full data payload — update all content fields.
    this._isAutoRefresh = false;

    if (Object.prototype.hasOwnProperty.call(data, "pipelineData")) {
      this.pipelineData = data.pipelineData;
    }
    if (Object.prototype.hasOwnProperty.call(data, "repoPlatformLabel")) {
      this.repoPlatformLabel = data.repoPlatformLabel || "Git";
    }
    if (Object.prototype.hasOwnProperty.call(data, "prButtonInfo")) {
      this.prButtonInfo = data.prButtonInfo;
    }
    this.warnings = (this.pipelineData && this.pipelineData.warnings) || [];
    this.hasWarnings = this.warnings.length > 0;
    this.showOnlyMajor = false;
    if (
      Object.prototype.hasOwnProperty.call(
        data,
        "enableDeploymentApexTestClasses",
      )
    ) {
      this.enableDeploymentApexTestClasses =
        !!data.enableDeploymentApexTestClasses;
    }
    if (
      Object.prototype.hasOwnProperty.call(data, "availableApexTestClasses")
    ) {
      this.availableApexTestClasses = Array.isArray(
        data.availableApexTestClasses,
      )
        ? data.availableApexTestClasses
        : [];
    }

    // Store branch PR data for modal display
    this.branchPullRequestsMap = new Map();
    this._topBranchNames = new Set();
    if (this.pipelineData && this.pipelineData.orgs) {
      for (const org of this.pipelineData.orgs) {
        if (org.isTopBranch) {
          this._topBranchNames.add(org.name);
        }
        if (
          org.pullRequestsInBranchSinceLastMerge &&
          org.pullRequestsInBranchSinceLastMerge.length > 0
        ) {
          this.branchPullRequestsMap.set(
            org.name,
            org.pullRequestsInBranchSinceLastMerge,
          );
        }
      }
    }

    // Store "+N more" feature-branch groups (node name -> descriptor) so a click
    // on the group node or its aggregated link opens a modal listing its PRs.
    this.featureBranchGroupsMap = new Map();
    if (
      this.pipelineData &&
      Array.isArray(this.pipelineData.featureBranchGroups)
    ) {
      for (const group of this.pipelineData.featureBranchGroups) {
        if (group && group.nodeName) {
          this.featureBranchGroupsMap.set(group.nodeName, group);
        }
      }
    }
    // Development orgs: each org by its node for a click on the diagram. A view that has no
    // diagram anymore falls back to the feature branches.
    if (
      (this.diagramView === "devOrgs" &&
        (!this.pipelineData?.mermaidDiagramDevOrgs || !this.devOrgsEnabled)) ||
      (this.diagramView === "majorBranches" &&
        !this.pipelineData?.mermaidDiagramMajor)
    ) {
      this.diagramView = "featureBranches";
    }
    this.devOrgsByNodeName = new Map();
    for (const devOrg of this.pipelineData?.devOrgs || []) {
      if (devOrg && devOrg.nodeName) {
        this.devOrgsByNodeName.set(devOrg.nodeName, devOrg);
      }
    }
    this._refreshOpenDevOrg();

    // Select diagram based on the feature branches toggle or the Feature branches / Dev orgs switch
    this.currentDiagram = this._selectDiagram();
    this.error = undefined;
    this.lastDiagram = "";

    if (Object.prototype.hasOwnProperty.call(data, "gitAuthenticated")) {
      this.gitAuthenticated = data.gitAuthenticated ?? false;
    }
    this.connectedLabel = this.gitAuthenticated
      ? this.t("connectedTo", { platform: this.repoPlatformLabel })
      : this.t("connectTo", { platform: this.repoPlatformLabel });
    this.connectedIconName = this.gitAuthenticated
      ? "utility:check"
      : "utility:link";

    // Update ticketing authentication state
    if (Object.prototype.hasOwnProperty.call(data, "ticketAuthenticated")) {
      this.ticketAuthenticated = data.ticketAuthenticated ?? false;
    }
    if (Object.prototype.hasOwnProperty.call(data, "ticketProviderName")) {
      this.ticketProviderName = data.ticketProviderName || "Ticketing";
    }
    if (Object.prototype.hasOwnProperty.call(data, "ticketProviderKey")) {
      this.ticketProviderKey = data.ticketProviderKey || "";
    }
    this.ticketConnectedLabel = this.ticketAuthenticated
      ? this.t("connectedTo", { platform: this.ticketProviderName })
      : this.t("connectTo", { platform: this.ticketProviderName });
    this.ticketConnectedIconName = this.ticketAuthenticated
      ? "utility:check"
      : "utility:link";
    this.ticketConnectedVariant = this.ticketAuthenticated
      ? "success"
      : "neutral";

    if (Object.prototype.hasOwnProperty.call(data, "openPullRequests")) {
      this.openPullRequests = this._mapPrsWithIcons(
        data.openPullRequests || [],
      );
      // ensure reactivity for computed label
      this.openPullRequests = Array.isArray(this.openPullRequests)
        ? this.openPullRequests
        : [];
    }
    // Store current branch PR
    if (
      Object.prototype.hasOwnProperty.call(data, "currentBranchPullRequest")
    ) {
      this.currentBranchPullRequest = data.currentBranchPullRequest || null;
    }
    if (Object.prototype.hasOwnProperty.call(data, "autoFixPullRequest")) {
      this.autoFixPullRequest = data.autoFixPullRequest || null;
    }
    // Store project resources
    if (Object.prototype.hasOwnProperty.call(data, "customFunctions")) {
      this.customFunctions = data.customFunctions || [];
    }
    if (Object.prototype.hasOwnProperty.call(data, "projectApexScripts")) {
      this.projectApexScripts = data.projectApexScripts || [];
    }
    if (Object.prototype.hasOwnProperty.call(data, "projectSfdmuWorkspaces")) {
      this.projectSfdmuWorkspaces = data.projectSfdmuWorkspaces || [];
    }
    if (
      Object.prototype.hasOwnProperty.call(data, "projectSchedulableClasses")
    ) {
      this.projectSchedulableClasses = data.projectSchedulableClasses || [];
    }
    if (Object.prototype.hasOwnProperty.call(data, "projectCommunities")) {
      this.projectCommunities = data.projectCommunities || [];
    }
    // adjust columns to fit the available width immediately
    setTimeout(() => this.adjustPrColumns(), 50);
    // Render the Mermaid diagram after a brief delay to ensure DOM is ready
    setTimeout(() => this.renderMermaid(), 0);
    console.log("Pipeline data initialized:", this.pipelineData);
    // Update panel title with PR count
    this._updatePanelTitle();
    // Start auto-refresh timer
    this._startAutoRefresh();
    // The external test statuses of the open Pull Requests and the branches, read in the background
    if (!this.prLoading && this._externalTestBadgesWanted) {
      this._externalTestBadgesWanted = false;
      this._requestExternalTestBadges();
    }
    // The test tools of the header: nothing is started when the project declares none
    if (!this.prLoading && this._externalTestProvidersWanted) {
      this._externalTestProvidersWanted = false;
      window.sendMessageToVSCode({
        type: "loadExternalTestProviders",
        data: {},
      });
    }
    // The diagram and the Pull Requests are there: the versions can be listed, if somebody
    // wants to see them
    if (!this.prLoading && this._releaseVersionsWanted) {
      this._requestReleaseVersions();
    }
    // Apply a pending deep link now that the pull requests are known
    this._maybeApplyPendingDeepLink();
  }

  /**
   * Opens the deployment actions of the current branch pull request when the panel
   * was opened by a deep link. Waits for the pull request loading stage to complete,
   * since the current branch pull request is only known at that point.
   */
  _maybeApplyPendingDeepLink() {
    if (!this._pendingDeepLink || this.prLoading) {
      return;
    }
    const deepLink = this._pendingDeepLink;
    this._pendingDeepLink = null;
    if (deepLink.focus === "explorer") {
      this.handleOpenExplorer();
      return;
    }
    // A Pull Request link of another panel
    if (deepLink.focus === "pullRequest" && deepLink.prNumber > 0) {
      this.openPullRequestView({
        prNumber: deepLink.prNumber,
        tab: deepLink.tab || null,
      });
      return;
    }
    if (
      deepLink.focus !== "deploymentActions" ||
      !this.currentBranchPullRequest
    ) {
      // No pull request to focus (ex: no git provider authenticated): leave the
      // pipeline panel on its home view rather than opening an empty modal.
      return;
    }
    this._nextModalTab = "actions";
    this.showSinglePRModal(this.currentBranchPullRequest);
  }

  get prLabel() {
    return this.prButtonInfo?.pullRequestLabel || this.i18n.pullRequestLabel;
  }

  // Major branch names, offered when restricting a deployment action to some target orgs
  get majorBranchNames() {
    const orgs = this.pipelineData?.orgs;
    if (!Array.isArray(orgs)) {
      return [];
    }
    return orgs.map((org) => org.name).filter(Boolean);
  }

  get showApexTestsTab() {
    return this.enableDeploymentApexTestClasses === true;
  }

  get modalApexTestsTabLabel() {
    let count = 0;
    if (this.canEditApexTestsInModal) {
      count = Array.isArray(this.deploymentApexTestClasses)
        ? this.deploymentApexTestClasses.length
        : 0;
    } else {
      const rows = Array.isArray(this.apexTestsByLineRows)
        ? this.apexTestsByLineRows
        : [];
      const uniq = new Set();
      for (const row of rows) {
        const name = String(row?.apexTestClass || "").trim();
        if (!name) {
          continue;
        }
        uniq.add(name.toLowerCase());
      }
      count = uniq.size;
    }
    return this.t("apexTestsTab", { count });
  }

  get canEditApexTestsInModal() {
    return this.modalMode === "singlePR" && this.modalPullRequests.length === 1;
  }

  normalizeApexTestClasses(list) {
    const raw = Array.isArray(list) ? list : [];
    const seen = new Set();
    const out = [];
    // jscpd:ignore-start
    for (const item of raw) {
      const v = String(item || "").trim();
      if (!v) {
        continue;
      }
      const key = v.toLowerCase();
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
      out.push(v);
    }
    // jscpd:ignore-end
    return out;
  }

  handleApexTestsSelectChange(event) {
    const value = event?.detail?.value;
    this.deploymentApexTestClasses = this.normalizeApexTestClasses(value);
  }

  handleEditApexTests() {
    if (!this.canEditApexTestsInModal) {
      return;
    }
    this._deploymentApexTestClassesOriginal = Array.isArray(
      this.deploymentApexTestClasses,
    )
      ? [...this.deploymentApexTestClasses]
      : [];
    this.apexTestsMode = "edit";
  }

  handleCancelApexTestsEdit() {
    this.deploymentApexTestClasses = Array.isArray(
      this._deploymentApexTestClassesOriginal,
    )
      ? [...this._deploymentApexTestClassesOriginal]
      : [];
    this.apexTestsMode = "view";
  }

  handleSaveApexTests() {
    if (!this.canEditApexTestsInModal) {
      return;
    }
    const pr = this.modalPullRequests[0];
    const deploymentApexTestClasses = this.normalizeApexTestClasses(
      this.deploymentApexTestClasses,
    );
    // Optimistically switch back to view mode
    this._deploymentApexTestClassesOriginal = [...deploymentApexTestClasses];
    this.deploymentApexTestClasses = [...deploymentApexTestClasses];
    this.apexTestsMode = "view";
    window.sendMessageToVSCode({
      type: "saveDeploymentApexTestClasses",
      data: {
        prNumber: pr.number,
        deploymentApexTestClasses: deploymentApexTestClasses,
        warning: this.notOwnPrWarning,
      },
    });
  }

  // Map PRs to include a computed jobsIconName used by datatable cellAttributes
  _mapPrsWithIcons(prs) {
    if (!Array.isArray(prs)) return [];
    return prs.map((pr) => {
      const copy = Object.assign({}, pr);
      // set image src for pre-colored SVG based on normalized status
      const key = (pr.jobsStatus || "unknown").toString().toLowerCase();
      const normalized = ["running", "pending", "success", "failed"].includes(
        key,
      )
        ? key
        : "unknown";
      // Localized status label + pill CSS classes for the statusPill cell type
      const labelMap = {
        running: this.t("jobStatusRunning"),
        pending: this.t("jobStatusPending"),
        success: this.t("jobStatusSuccess"),
        failed: this.t("jobStatusFailed"),
        unknown: this.t("jobStatusUnknown"),
      };
      copy.jobsStatusLabel = labelMap[normalized] || labelMap.unknown;
      copy.numberLabel = pr.number > 0 ? `#${pr.number}` : "";
      copy.statusPillClass = `hardis-pill hardis-status-${normalized}`;
      // URL for the clickable job status: prefer the CI job URL, fall back to
      // the pull request page (mirrors the diagram link behavior).
      copy.jobsStatusUrl =
        Array.isArray(pr.jobs) && pr.jobs[0] && pr.jobs[0].webUrl
          ? pr.jobs[0].webUrl
          : pr.webUrl || "";

      // Initials avatar for the author column (avatarText cell type). The
      // color variant is stable per author (hash of the name).
      copy.authorInitials = getInitials(copy.authorLabel) || "?";
      copy.authorAvatarClass = getAvatarClass(copy.authorLabel);

      // Compact merge date: "Aug 15, 18:30" (adds the year when not current)
      // so the column stays on a single line.
      copy.mergeDateFormatted = this._formatCompactDate(pr.mergeDate);

      // Merge conflicts: the provider says this open Pull Request no longer merges into its
      // target branch. Only "conflicts" is marked: "unknown" means the provider has not
      // answered yet (or does not answer at all), never that the merge is clean, and a merged
      // Pull Request has no verdict, so most rows stay empty.
      const hasMergeConflicts = pr.mergeStatus === "conflicts";
      copy.mergeConflictLabel = hasMergeConflicts
        ? this.t("legendMergeConflicts")
        : "";
      copy.mergeConflictTooltip = hasMergeConflicts
        ? this.t("mergeConflictsTooltip")
        : "";
      copy.mergeConflictPillClass = hasMergeConflicts
        ? "hardis-pill hardis-status-failed"
        : "";
      copy.mergeConflictIcon = hasMergeConflicts ? "utility:warning" : "";
      copy.mergeConflictUrl = hasMergeConflicts ? pr.webUrl || "" : "";

      // Promotion branches: a story already shipped through a promotion branch, or
      // brought into the window by one, gets a pill pointing to that promotion
      copy.promotionLabel = "";
      copy.promotionPillClass = "";
      copy.promotionUrl = "";
      if (
        Array.isArray(pr.alreadyDeployedVia) &&
        pr.alreadyDeployedVia.length > 0
      ) {
        const promotion = pr.alreadyDeployedVia[0];
        copy.promotionLabel = this.t("prAlreadyDeployedViaPromotion", {
          branch: promotion.sourceBranch || `#${promotion.number}`,
        });
        copy.promotionPillClass = "hardis-pill hardis-status-success";
        copy.promotionUrl = promotion.webUrl || "";
      } else if (pr.carriedByPullRequest) {
        copy.promotionLabel = this.t("prCarriedByPromotion", {
          branch:
            pr.carriedByPullRequest.sourceBranch ||
            `#${pr.carriedByPullRequest.number}`,
        });
        copy.promotionPillClass = "hardis-pill hardis-status-pending";
        copy.promotionUrl = pr.carriedByPullRequest.webUrl || "";
      } else if (pr.isPromotion) {
        copy.promotionLabel = this.t("prIsPromotion", {
          count: (pr.promotionPullRequests || []).length,
        });
        copy.promotionPillClass = "hardis-pill hardis-status-running";
        copy.promotionUrl = pr.webUrl || "";
      }

      // Manual cherry-picks (detectManualCherryPicks): reached the next branch by hand, or flagged
      const cherryPick = this._cherryPickInfo(pr);
      copy.cherryPickLabel = cherryPick ? cherryPick.label : "";
      copy.cherryPickTitle = cherryPick ? cherryPick.title : "";
      copy.cherryPickPillClass = cherryPick ? cherryPick.pillClass : "";

      return copy;
    });
  }

  // How a story relates to a cherry-pick made by hand, as sfdx-hardis found it: null when it does
  // not. A story found in the next branch is listed there; partial and probable matches stay put.
  _cherryPickInfo(pr) {
    const moved = pr && pr.manualCherryPick;
    if (moved && moved.targetBranch) {
      const sha = (moved.targetCommit || "").substring(0, 7);
      const release = moved.releasePullRequest
        ? `#${moved.releasePullRequest}${moved.releaseBranch ? " " + moved.releaseBranch : ""}`
        : "";
      return {
        label: this.t("prManualCherryPick", { branch: moved.targetBranch }),
        title: release
          ? this.t("prManualCherryPickReleaseTooltip", {
              branch: moved.targetBranch,
              sha,
              release,
            })
          : this.t("prManualCherryPickTooltip", {
              branch: moved.targetBranch,
              sha,
            }),
        pillClass: "hardis-pill hardis-status-info",
      };
    }
    const partial = pr && pr.partiallyCherryPicked;
    if (partial && partial.targetBranch) {
      return {
        label: this.t("prPartiallyCherryPicked", {
          branch: partial.targetBranch,
        }),
        title: this.t("prPartiallyCherryPickedTooltip", {
          branch: partial.targetBranch,
          found: partial.foundCommits,
          total: partial.totalCommits,
          sha: (partial.targetCommit || "").substring(0, 7),
        }),
        pillClass: "hardis-pill hardis-status-pending",
      };
    }
    const probable = pr && pr.probablyCherryPicked;
    if (probable && probable.targetBranch) {
      return {
        label: this.t("prProbablyCherryPicked", {
          branch: probable.targetBranch,
        }),
        title: this.t("prProbablyCherryPickedTooltip", {
          branch: probable.targetBranch,
          sha: (probable.targetCommit || "").substring(0, 7),
          subject: probable.subject || "",
        }),
        pillClass: "hardis-pill hardis-status-unknown",
      };
    }
    return null;
  }

  _formatCompactDate(value) {
    if (!value) {
      return "";
    }
    try {
      const date = new Date(value);
      if (isNaN(date.getTime())) {
        return value;
      }
      const sameYear = date.getFullYear() === new Date().getFullYear();
      const options = sameYear
        ? { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }
        : { year: "numeric", month: "short", day: "numeric" };
      return new Intl.DateTimeFormat(undefined, options).format(date);
    } catch (e) {
      return value;
    }
  }

  connectedCallback() {
    super.connectedCallback();
    this.connectedLabel = this.i18n.connectToGit;
    this.ticketConnectedLabel = this.i18n.connectToTicketing;
    this._translatePrColumnLabels();
    this._boundAdjust = this._handleWindowResize.bind(this);
    this._boundVisibilityChange = this._handleVisibilityChange.bind(this);
    this._boundMermaidMouseMove = this._handleMermaidMouseMove.bind(this);
    this._boundMermaidMouseUp = this._handleMermaidMouseUp.bind(this);
    this._boundSearchShortcut = this._handleSearchShortcut.bind(this);
    if (typeof window !== "undefined" && window.addEventListener) {
      window.addEventListener("resize", this._boundAdjust);
      // Captured before VS Code sees it: Ctrl+F in a Pull Request goes to its search bar
      window.addEventListener("keydown", this._boundSearchShortcut, true);
      document.addEventListener(
        "visibilitychange",
        this._boundVisibilityChange,
      );
      window.addEventListener("mousemove", this._boundMermaidMouseMove);
      window.addEventListener("mouseup", this._boundMermaidMouseUp);
    }
    this._isVisible = !document.hidden;
  }

  _translatePrColumnLabels() {
    const labelMap = {
      title: this.i18n.titleLabel,
      author: this.i18n.authorLabel,
      source: this.i18n.sourceLabel,
      target: this.i18n.targetLabel,
    };
    this.prColumns = this.prColumns.map((col) => {
      if (col.key && labelMap[col.key]) {
        return Object.assign({}, col, { label: labelMap[col.key] });
      }
      return col;
    });
  }

  disconnectedCallback() {
    if (
      typeof window !== "undefined" &&
      window.removeEventListener &&
      this._boundAdjust
    ) {
      window.removeEventListener("resize", this._boundAdjust);
    }
    if (
      typeof window !== "undefined" &&
      window.removeEventListener &&
      this._boundVisibilityChange
    ) {
      document.removeEventListener(
        "visibilitychange",
        this._boundVisibilityChange,
      );
    }
    if (
      typeof window !== "undefined" &&
      window.removeEventListener &&
      this._boundMermaidMouseMove
    ) {
      window.removeEventListener("mousemove", this._boundMermaidMouseMove);
    }
    if (
      typeof window !== "undefined" &&
      window.removeEventListener &&
      this._boundMermaidMouseUp
    ) {
      window.removeEventListener("mouseup", this._boundMermaidMouseUp);
    }
    if (
      typeof window !== "undefined" &&
      window.removeEventListener &&
      this._boundSearchShortcut
    ) {
      window.removeEventListener("keydown", this._boundSearchShortcut, true);
    }
    clearTimeout(this._searchDebounce);
    // Clean up auto-refresh timer
    this._stopAutoRefresh();
    this._stopRunningJobsPoll();
  }

  _handleWindowResize() {
    this.adjustPrColumns();
    const mermaidSvg = this.template.querySelector(".mermaid svg");
    this._applyMermaidZoom(mermaidSvg);
  }

  handleMermaidZoomIn() {
    this._setMermaidZoom(this.mermaidZoomLevel + this._mermaidZoomStep);
  }

  handleMermaidZoomOut() {
    if (this.isMermaidUnzoomed) {
      return;
    }
    this._setMermaidZoom(this.mermaidZoomLevel - this._mermaidZoomStep);
  }

  handleMermaidWheel(event) {
    if (!event || event.ctrlKey !== true) {
      return;
    }

    const viewport = this.template.querySelector(".mermaid-viewport");
    if (!viewport) {
      return;
    }

    event.preventDefault();
    event.stopPropagation();

    const rect = viewport.getBoundingClientRect();
    const focusPoint = {
      x:
        (viewport.scrollLeft + (event.clientX - rect.left)) /
        Math.max(viewport.scrollWidth, 1),
      y:
        (viewport.scrollTop + (event.clientY - rect.top)) /
        Math.max(viewport.scrollHeight, 1),
    };
    const zoomDelta =
      event.deltaY < 0 ? this._mermaidZoomStep : -this._mermaidZoomStep;
    this._setMermaidZoom(this.mermaidZoomLevel + zoomDelta, focusPoint);
  }

  _setMermaidZoom(nextZoomLevel, focusPoint) {
    const viewport = this.template.querySelector(".mermaid-viewport");
    const previousCenterX =
      focusPoint?.x != null
        ? focusPoint.x
        : viewport
          ? (viewport.scrollLeft + viewport.clientWidth / 2) /
            Math.max(viewport.scrollWidth, 1)
          : 0;
    const previousCenterY =
      focusPoint?.y != null
        ? focusPoint.y
        : viewport
          ? (viewport.scrollTop + viewport.clientHeight / 2) /
            Math.max(viewport.scrollHeight, 1)
          : 0;

    const normalizedZoomLevel = Math.max(
      this._mermaidMinZoomLevel,
      Number(nextZoomLevel.toFixed(1)),
    );
    this.mermaidZoomLevel = normalizedZoomLevel;
    this._handleMermaidMouseUp();

    requestAnimationFrame(() => {
      const mermaidSvg = this.template.querySelector(".mermaid svg");
      this._applyMermaidZoom(mermaidSvg);
      const refreshedViewport =
        this.template.querySelector(".mermaid-viewport");
      if (!refreshedViewport) {
        return;
      }
      if (this.isMermaidZoomed) {
        refreshedViewport.scrollLeft = Math.max(
          0,
          previousCenterX * refreshedViewport.scrollWidth -
            refreshedViewport.clientWidth / 2,
        );
        refreshedViewport.scrollTop = Math.max(
          0,
          previousCenterY * refreshedViewport.scrollHeight -
            refreshedViewport.clientHeight / 2,
        );
      } else {
        refreshedViewport.scrollLeft = 0;
        refreshedViewport.scrollTop = 0;
      }
    });
  }

  handleMermaidMouseDown(event) {
    if (!this.isMermaidZoomed || event.button !== 0) {
      return;
    }
    const viewport = this.template.querySelector(".mermaid-viewport");
    if (!viewport) {
      return;
    }
    this._isMermaidPanning = true;
    this._suppressNextMermaidClick = false;
    this._panStartX = event.clientX;
    this._panStartY = event.clientY;
    this._panScrollLeft = viewport.scrollLeft;
    this._panScrollTop = viewport.scrollTop;
    viewport.classList.add("is-panning");
    event.preventDefault();
  }

  _handleMermaidMouseMove(event) {
    if (!this._isMermaidPanning || !this.isMermaidZoomed) {
      return;
    }
    const viewport = this.template.querySelector(".mermaid-viewport");
    if (!viewport) {
      return;
    }
    const deltaX = event.clientX - this._panStartX;
    const deltaY = event.clientY - this._panStartY;
    if (Math.abs(deltaX) > 2 || Math.abs(deltaY) > 2) {
      this._suppressNextMermaidClick = true;
    }
    viewport.scrollLeft = this._panScrollLeft - deltaX;
    viewport.scrollTop = this._panScrollTop - deltaY;
  }

  _handleMermaidMouseUp() {
    if (!this._isMermaidPanning) {
      return;
    }
    this._isMermaidPanning = false;
    const viewport = this.template.querySelector(".mermaid-viewport");
    if (viewport) {
      viewport.classList.remove("is-panning");
    }
  }

  _applyMermaidZoom(mermaidSvg) {
    if (!mermaidSvg) {
      return;
    }

    const viewport = this.template.querySelector(".mermaid-viewport");
    if (!viewport) {
      return;
    }

    const availableHeight = this._getAvailableMermaidViewportHeight(viewport);

    const viewBox = mermaidSvg.viewBox && mermaidSvg.viewBox.baseVal;
    const baseWidth =
      (viewBox && viewBox.width) ||
      (typeof mermaidSvg.getBBox === "function"
        ? mermaidSvg.getBBox().width
        : 0) ||
      mermaidSvg.clientWidth ||
      1;
    const baseHeight =
      (viewBox && viewBox.height) ||
      (typeof mermaidSvg.getBBox === "function"
        ? mermaidSvg.getBBox().height
        : 0) ||
      mermaidSvg.clientHeight ||
      1;

    const availableWidth = Math.max(viewport.clientWidth, 1);
    const fitScale = Math.min(
      availableWidth / Math.max(baseWidth, 1),
      availableHeight / Math.max(baseHeight, 1),
    );
    const scale = fitScale * (this.mermaidZoomLevel || 1);
    const renderedHeight = Math.ceil(baseHeight * scale);

    mermaidSvg.style.maxWidth = "none";
    mermaidSvg.style.width = `${Math.ceil(baseWidth * scale)}px`;
    mermaidSvg.style.height = `${Math.ceil(baseHeight * scale)}px`;
    mermaidSvg.style.display = "block";

    if (this.isMermaidZoomed) {
      viewport.style.height = `${Math.floor(availableHeight)}px`;
    } else {
      viewport.style.height = `${Math.min(Math.floor(availableHeight), renderedHeight)}px`;
    }
    // The bubbles are sized for the scale just set: drawn again at every fit
    this._drawNodeCountBubbles(mermaidSvg);
    this._placeDiagramToolbar(mermaidSvg);
  }

  _getAvailableMermaidViewportHeight(viewport) {
    if (!viewport || typeof window === "undefined") {
      return this._mermaidViewportMinHeight;
    }
    const viewportTop = viewport.getBoundingClientRect().top;
    return Math.max(
      this._mermaidViewportMinHeight,
      window.innerHeight - viewportTop - this._mermaidViewportBottomGap,
    );
  }

  adjustPrColumns() {
    try {
      const dt = this.template.querySelector("s-hardis-datatable");
      // fallback container
      const container =
        this.template.querySelector(".pipeline-card-spacing") ||
        this.template.querySelector(".pipeline-container");
      const rect = dt
        ? dt.getBoundingClientRect()
        : container
          ? container.getBoundingClientRect()
          : null;
      // Prefer datatable's clientWidth when available (excludes scrollbar)
      // Subtract extra padding to account for internal padding and prevent horizontal scrollbar
      const rawWidth =
        dt && dt.clientWidth
          ? dt.clientWidth
          : rect && rect.width
            ? rect.width
            : null;
      // Reserve space for internal padding/margins to prevent scrollbar
      const available = rawWidth ? Math.max(rawWidth - 5, 600) : 800;

      // Minimum widths
      const minNumber = 80;
      const minStatus = 110;
      const minAuthor = 150;
      const minSource = 220;
      const minTarget = 140;

      // Sum of minimums
      const sumMin =
        minNumber + minStatus + minAuthor + minSource + minTarget + 120; // 120 is a sensible minimum for title
      // We'll compute float widths first, then convert to integers and distribute rounding
      const absMin = {
        number: 40,
        status: 90,
        author: 80,
        source: 80,
        target: 60,
        title: 80,
      };

      // Start with desired (float) widths based on minima
      let desired = {
        number: minNumber,
        status: minStatus,
        author: minAuthor,
        source: minSource,
        target: minTarget,
        title: Math.max(
          120,
          available -
            (minNumber + minStatus + minAuthor + minSource + minTarget),
        ),
      };

      // If available is smaller than the sum of sensible minima, scale the sensible minima down
      if (available < sumMin) {
        const scale = available / sumMin;
        desired.number = Math.max(absMin.number, minNumber * scale);
        desired.status = Math.max(absMin.status, minStatus * scale);
        desired.author = Math.max(absMin.author, minAuthor * scale);
        desired.source = Math.max(absMin.source, minSource * scale);
        desired.target = Math.max(absMin.target, minTarget * scale);
        // title gets remaining space (but at least its absMin)
        desired.title = Math.max(
          absMin.title,
          available -
            (desired.number +
              desired.status +
              desired.author +
              desired.source +
              desired.target),
        );
      }

      // Now convert floats to integer widths while ensuring the total equals available (rounded)
      const availInt = Math.round(available);
      // Prefer title early so remainder distribution favours it
      const cols = ["number", "title", "status", "author", "source", "target"];
      const intWidths = {};
      // floor each desired
      cols.forEach((k) => {
        intWidths[k] = Math.floor(desired[k]);
      });
      let sumInt = cols.reduce((s, k) => s + intWidths[k], 0);
      let remainder = availInt - sumInt;

      if (remainder !== 0) {
        // compute fractional parts to distribute remainder fairly
        const fracs = cols.map((k) => ({
          key: k,
          frac: desired[k] - Math.floor(desired[k]),
        }));
        // If we need to add pixels, give to highest fractional parts first (prefer title)
        if (remainder > 0) {
          // prefer title first, then by fractional part
          fracs.sort((a, b) => {
            if (a.key === "title" && b.key !== "title") return -1;
            if (b.key === "title" && a.key !== "title") return 1;
            return b.frac - a.frac;
          });
          let i = 0;
          while (remainder > 0) {
            const idx = i % fracs.length;
            intWidths[fracs[idx].key] += 1;
            remainder -= 1;
            i += 1;
          }
        }
        // If we need to remove pixels, remove from smallest fractional parts or columns above their absMin
        else if (remainder < 0) {
          fracs.sort((a, b) => a.frac - b.frac);
          let i = 0;
          remainder = -remainder;
          while (remainder > 0) {
            const key = fracs[i % fracs.length].key;
            if (intWidths[key] > absMin[key]) {
              intWidths[key] -= 1;
              remainder -= 1;
            }
            i += 1;
            // safeguard: if we've looped and can't remove more because all at absMin, break
            if (i > fracs.length * 3) {
              break;
            }
          }
        }
      }

      // Final safety: if sum still differs, force-adjust title as last resort
      let finalSum = cols.reduce((s, k) => s + intWidths[k], 0);
      const diff = Math.round(available) - finalSum;
      if (diff !== 0) {
        intWidths.title = Math.max(absMin.title, intWidths.title + diff);
      }

      // Map to variables used later
      const numberW = intWidths.number;
      const statusW = intWidths.status;
      const titleW = intWidths.title;
      const authorW = intWidths.author;
      const sourceW = intWidths.source;
      const targetW = intWidths.target;

      const newCols = this.prColumns.map((c) => {
        const copy = Object.assign({}, c);
        // Prefer explicit `key` property for robust identification
        const k = copy.key || copy.fieldName;
        if (k === "number") copy.initialWidth = numberW;
        else if (k === "title") copy.initialWidth = titleW;
        else if (k === "status") copy.initialWidth = statusW;
        else if (k === "author") copy.initialWidth = authorW;
        else if (k === "source") copy.initialWidth = sourceW;
        else if (k === "target") copy.initialWidth = targetW;
        return copy;
      });
      // reassign to trigger reactivity
      this.prColumns = newCols;
    } catch (e) {
      // silently ignore measurement errors
      // console.warn('adjustPrColumns error', e);
    }
  }

  get openPrTabLabel() {
    const count = this.openPullRequests ? this.openPullRequests.length : 0;
    const prLabelPlural = this.prButtonInfo?.pullRequestLabel
      ? this.prButtonInfo.pullRequestLabel + "s"
      : this.i18n.pullRequests;
    return count > 0
      ? this.t("openPrTabLabelWithCount", { prLabel: prLabelPlural, count })
      : this.t("openPrTabLabel", { prLabel: prLabelPlural });
  }

  get currentPRCardTitle() {
    const prLabel =
      this.prButtonInfo?.pullRequestLabel || this.i18n.pullRequestLabel;
    return this.t("myPrCardTitle", { prLabel });
  }

  get currentPRDescription() {
    if (!this.currentBranchPullRequest) {
      return this.i18n.connectGitToSeePrDetails;
    }
    if (this.currentBranchPullRequest.number === -1) {
      return this.t("prNotCreatedYet", {
        prLabel: this.prButtonInfo.pullRequestLabel,
      });
    }
    return this.t("prClickToManageActions", {
      num: this.currentBranchPullRequest.number,
      title: this.currentBranchPullRequest.title || "",
    });
  }

  get autoFixPRCardTitle() {
    return this.i18n.myPrAutofixCardTitle;
  }

  get autoFixPRDescription() {
    if (!this.autoFixPullRequest) {
      return "";
    }
    return this.t("myPrAutofixCardDescription", {
      num: this.autoFixPullRequest.number || "",
      prLabel: this.prLabel,
    });
  }

  openPrPage() {
    if (
      this.prButtonInfo &&
      this.prButtonInfo.url &&
      typeof window !== "undefined" &&
      window.sendMessageToVSCode
    ) {
      window.sendMessageToVSCode({
        type: "openExternal",
        data: { url: this.prButtonInfo.url },
      });
    }
  }

  openCloudityDocs() {
    window.sendMessageToVSCode({
      type: "openExternal",
      data: "https://sfdx-hardis.cloudity.com/salesforce-devops-home/",
    });
  }

  configureAuth() {
    window.sendMessageToVSCode({
      type: "runCommand",
      data: {
        command: "sf hardis:project:configure:auth",
      },
    });
    console.log("Configure Auth button clicked");
  }

  handleToggleMajor(event) {
    this.showOnlyMajor = event.target.checked;
    // Expect the backend to provide both diagrams in pipelineData
    if (this.pipelineData) {
      if (this.showOnlyMajor && this.pipelineData.mermaidDiagramMajor) {
        this.currentDiagram = this.pipelineData.mermaidDiagramMajor;
      } else {
        this.currentDiagram = this.pipelineData.mermaidDiagram;
      }
      setTimeout(() => this.renderMermaid(), 0);
    }
  }

  renderedCallback() {
    if (this.pipelineData && this.currentDiagram) {
      if (this.currentDiagram !== this.lastDiagram) {
        this.renderMermaid();
      }
    }
  }

  renderMermaid() {
    const mermaidDiv = this.template.querySelector(".mermaid");
    const debugDiv = this.template.querySelector(".mermaid-debug");
    // Only set error if pipelineData.orgs exists and has length
    if (!mermaidDiv) {
      if (
        this.pipelineData &&
        this.pipelineData.orgs &&
        this.pipelineData.orgs.length
      ) {
        this.error = "Mermaid container not found in template.";
        if (debugDiv) debugDiv.textContent = this.error;
      } else {
        this.error = undefined;
        if (debugDiv) debugDiv.textContent = "";
      }
      return;
    }
    if (!window.mermaid) {
      this.error = "Mermaid library is not loaded.";
      if (debugDiv) debugDiv.textContent = this.error;
      return;
    }

    // Always expect markdown code block, always strip it
    let diagramRaw = this.currentDiagram || "";
    this.lastDiagram = diagramRaw;
    let diagram = diagramRaw.replace(/^```mermaid[\s\r\n]*/i, "");
    diagram = diagram.replace(/```$/i, "");
    // Remove all leading blank lines after code block
    diagram = diagram.replace(/^[\s\r\n]+/, "");
    diagram = diagram.trim();
    if (!this.showReleaseVersions) {
      diagram = this._withoutReleaseVersions(diagram);
    }

    if (debugDiv) {
      debugDiv.textContent = diagram || "[Empty diagram string]";
    }
    console.log("Mermaid diagram string passed to render:", diagram);

    mermaidDiv.innerHTML = "";
    if (!diagram) {
      this.error = "Diagram string is empty.";
      if (debugDiv) debugDiv.textContent = this.error;
      return;
    }

    window.mermaid
      .render("graphDiv", diagram)
      .then(({ svg }) => {
        mermaidDiv.innerHTML = svg;
        this.error = undefined;
        console.log("Mermaid diagram rendered successfully");

        // Catch clicks on Nodes
        const mermaidSvg = this.template.querySelector(".mermaid svg");
        if (mermaidSvg) {
          this._applyMermaidZoom(mermaidSvg);
          this._decorateMermaidNodes(mermaidSvg);
          this._bindPullRequestPills(mermaidSvg);
          mermaidSvg.addEventListener("click", (event) => {
            if (this._suppressNextMermaidClick) {
              this._suppressNextMermaidClick = false;
              event.preventDefault();
              event.stopPropagation();
              return;
            }
            const target = event.target;
            // The External tests pill of a branch: its window, on the results behind the pill
            const externalTestPill = target.closest(".hardis-node-testrun-box");
            if (externalTestPill?.getAttribute("data-branch")) {
              this.handleShowBranchPRs(
                externalTestPill.getAttribute("data-branch"),
                "externalTests",
              );
              return;
            }
            // The chip of the Pull Requests a development org misses: its backpromote
            const backpromoteChip = target.closest(".hardis-chip-backpromote");
            if (backpromoteChip) {
              this.handleBackpromoteDevOrgChip(
                backpromoteChip.getAttribute("data-dev-org"),
              );
              return;
            }

            const mermaidNode = target.closest("g.node");
            if (!mermaidNode) {
              return;
            }
            const targetId = mermaidNode.getAttribute("id") || "";
            const nodeIdentifier = this._extractNodeIdentifier(targetId);

            // The "+" node of a target branch with no development org: register one
            if (nodeIdentifier && nodeIdentifier.endsWith("DevOrgAdd")) {
              this.handleAddDevOrgNode(nodeIdentifier);
              return;
            }

            // A development org (checked first: its node id ends with "Org" too)
            if (
              nodeIdentifier &&
              nodeIdentifier.endsWith("DevOrg") &&
              this.devOrgsByNodeName.has(nodeIdentifier)
            ) {
              this.handleOpenDevOrgNode(nodeIdentifier);
              return;
            }

            if (nodeIdentifier && nodeIdentifier.endsWith("Org")) {
              this.handleOpenOrgNode(nodeIdentifier);
              return;
            }

            // "+N more" group node -> modal with all PRs targeting that branch
            if (nodeIdentifier && nodeIdentifier.endsWith("FeaturesGroup")) {
              this.handleShowFeatureBranchGroup(nodeIdentifier);
              return;
            }

            if (nodeIdentifier && nodeIdentifier.endsWith("Branch")) {
              const branchName =
                this._resolveBranchNameFromNode(nodeIdentifier);
              // A click on the version chip of a branch opens its window on the Release version tab
              const onVersionChip = !!(
                target.closest && target.closest(".hardis-version-chip")
              );
              this.handleShowBranchOrFeaturePRs(
                branchName,
                onVersionChip ? "releaseVersion" : null,
              );
            }
          });

          // Make the aggregated "+N more" links clickable (open the PR modal).
          this._bindFeatureGroupEdgeClicks(mermaidSvg);
        }

        // Apply animation classes to links with running/pending PRs
        // Find all edge paths and check if they need animation based on link styling
        setTimeout(() => this.applyLinkAnimations(), 100);
      })
      .catch((error) => {
        this.error = error?.message || "Mermaid rendering error";
        mermaidDiv.innerHTML = "";
        if (debugDiv) debugDiv.textContent = this.error + "\n" + diagram;
        console.error("Mermaid rendering error:", error);
      });
  }

  applyLinkAnimations() {
    // Apply CSS animations to any Mermaid link containing running/pending emojis
    // The key insight: edge labels and edge paths are in SEPARATE sibling groups
    // We need to match them by index position
    const mermaidSvg = this.template.querySelector(".mermaid svg");
    if (!mermaidSvg) {
      console.warn("Mermaid SVG not found for animation");
      return;
    }

    // Find the edgeLabels group (contains all edge label text)
    const edgeLabelsGroup = mermaidSvg.querySelector("g.edgeLabels");
    if (!edgeLabelsGroup) {
      console.warn("No edgeLabels group found");
      return;
    }

    // Find the edgePaths group (contains all edge path elements)
    const edgePathsGroup = mermaidSvg.querySelector("g.edgePaths");
    if (!edgePathsGroup) {
      console.warn("No edgePaths group found");
      return;
    }

    // Get all individual edge labels and paths
    const edgeLabels = edgeLabelsGroup.querySelectorAll("g.edgeLabel");
    const edgePaths = edgePathsGroup.querySelectorAll("path.flowchart-link");

    if (edgeLabels.length === 0 || edgePaths.length === 0) {
      console.warn("No edge labels or paths found");
      return;
    }

    if (edgeLabels.length !== edgePaths.length) {
      console.warn(
        `Mismatch: ${edgeLabels.length} labels but ${edgePaths.length} paths`,
      );
    }

    // Match labels to paths by index
    const maxIndex = Math.min(edgeLabels.length, edgePaths.length);

    for (let i = 0; i < maxIndex; i++) {
      const label = edgeLabels[i];
      const path = edgePaths[i];

      // The orange chip of the Pull Requests to backpromote is no job status: its dotted line
      // to a development org never moves
      if (label.querySelector(".hardis-chip-backpromote")) {
        continue;
      }

      // Status is carried by the chip CSS classes emitted by the mermaid
      // builder (hardis-status-*); keep the legacy emoji check as fallback.
      const labelText = label.textContent || "";
      const hasRunning =
        !!label.querySelector(".hardis-status-running") ||
        labelText.includes("⚙️");
      const hasPending =
        !!label.querySelector(".hardis-status-pending") ||
        labelText.includes("⏳");

      if (hasRunning || hasPending) {
        // Apply the same animation class based on job status (running vs pending)
        // Both git PR jobs and deployment jobs use identical animations
        const animationClass = hasRunning
          ? "edge-animation-fast"
          : "edge-animation-slow";
        path.classList.add(animationClass);
        // Force browser to recognize the class change
        void path.offsetWidth;
      }
    }
  }

  // Bind a click handler on each aggregated "+N more" link so clicking it opens
  // the same PR modal as its group node. The group's edgeIndex matches the SVG
  // edge order (declaration order), the same index correspondence relied on by
  // applyLinkAnimations(). Only meaningful for the full diagram (feature
  // branches shown), where the group edges exist.
  _bindFeatureGroupEdgeClicks(mermaidSvg) {
    if (
      this.currentDiagram !== this.pipelineData?.mermaidDiagram ||
      !mermaidSvg
    ) {
      return;
    }
    if (
      !this.featureBranchGroupsMap ||
      this.featureBranchGroupsMap.size === 0
    ) {
      return;
    }
    const edgePathsGroup = mermaidSvg.querySelector("g.edgePaths");
    const edgeLabelsGroup = mermaidSvg.querySelector("g.edgeLabels");
    if (!edgePathsGroup) {
      return;
    }
    const edgePaths = edgePathsGroup.querySelectorAll("path.flowchart-link");
    const edgeLabels = edgeLabelsGroup
      ? edgeLabelsGroup.querySelectorAll("g.edgeLabel")
      : [];
    for (const group of this.featureBranchGroupsMap.values()) {
      const idx = group.edgeIndex;
      if (typeof idx !== "number" || idx < 0 || idx >= edgePaths.length) {
        continue;
      }
      const bindClick = (element) => {
        if (!element) {
          return;
        }
        element.style.cursor = "pointer";
        element.addEventListener("click", (event) => {
          event.preventDefault();
          event.stopPropagation();
          this.handleShowFeatureBranchGroup(group.nodeName);
        });
      };
      // The thin path is the primary target; the label gives a larger hit area.
      bindClick(edgePaths[idx]);
      if (idx < edgeLabels.length) {
        bindClick(edgeLabels[idx]);
      }
    }
  }

  @api
  handleMessage(messageType, data) {
    switch (messageType) {
      case "windowFocused":
        this._checkForNewPullRequest();
        break;
      case "refreshPipeline":
        this.refreshPipeline();
        // A retried or closed action changes its status: reload it in the open modal
        if (this.showPRModal) {
          this._requestActionStatuses();
          this._requestRunningJobs();
        }
        break;
      case "devOrgsRefreshing":
        this.devOrgsRefreshing = data?.refreshing === true;
        break;
      case "devOrgConnection":
        this.handleDevOrgConnection(data);
        break;
      case "devOrgConnectionChanged":
        // A login ended: the open details window checks its org again
        if (this.showDevOrgModal && this.selectedDevOrg) {
          this._requestDevOrgConnection();
        }
        break;
      case "openPullRequestsUpdated":
        // allow dynamic updates from extension host
        this.openPullRequests = this._mapPrsWithIcons(data || []);
        setTimeout(() => this.adjustPrColumns(), 50);
        this._updatePanelTitle();
        break;
      case "returnGetPrInfoForModal":
        this.handleReturnGetPrInfoForModal(data);
        break;
      case "returnDeploymentActionStatuses":
        this.handleReturnDeploymentActionStatuses(data);
        break;
      case "returnSearchPullRequests":
        this.handleReturnSearchPullRequests(data);
        break;
      case "returnTicketDetails":
        this.handleReturnTicketDetails(data);
        break;
      case "customFunctionsLoaded":
        // The catalog of custom functions, read in the background after the pipeline
        this.customFunctions = Array.isArray(data) ? data : [];
        break;
      case "releaseVersionsStatus":
        this.releaseVersionsStatus = data?.status || "notLoaded";
        break;
      case "releaseVersionsLoaded":
        this.handleReleaseVersionsLoaded(data);
        break;
      case "showReleaseVersionsChanged":
        this._setShowReleaseVersions(data?.value === true);
        break;
      case "openPullRequestView":
        // A Pull Request link of another panel, while this panel is already loaded
        if (data?.prNumber > 0) {
          this.openPullRequestView({
            prNumber: data.prNumber,
            tab: data.tab || null,
          });
        }
        break;
      case "deploymentActionMarkDoneResult":
        this.handleDeploymentActionMarkDoneResult(data);
        break;
      case "returnDeploymentActionBackpromotes":
        this.handleReturnDeploymentActionBackpromotes(data);
        break;
      case "returnJobDurations":
        this.handleReturnJobDurations(data);
        break;
      case "returnPullRequestRunningJobs":
        this.handleReturnPullRequestRunningJobs(data);
        break;
      case "returnJobArtifacts":
        // The files of a job, asked by one of the run lists of the Pull Request view
        if (data?.jobUrl) {
          this.jobArtifacts = { ...this.jobArtifacts, [data.jobUrl]: data };
        }
        break;
      case "returnSchedulableClasses":
        this.handleReturnSchedulableClasses(data);
        break;
      case "ticketIdsFromText":
        // Handed to the Pull Request list, which keeps only the answer to its last request
        this.prListExtractedTickets = data || null;
        break;
      case "returnBatchableClasses":
        this.handleReturnBatchableClasses(data);
        break;
      case "returnCommunities":
        this.handleReturnCommunities(data);
        break;
      case "returnUserAccessPolicies":
        this.handleReturnUserAccessPolicies(data);
        break;
      case "returnAgents":
        this.handleReturnAgents(data);
        break;
      case "returnBrowserforceCatalog":
        this.handleReturnBrowserforceCatalog(data);
        break;
      case "returnBrowserforceValidation":
        this.handleReturnBrowserforceValidation(data);
        break;
      case "returnGoLives":
        this.handleReturnGoLives(data);
        break;
      case "returnGoLivePullRequests":
        this.handleReturnGoLivePullRequests(data);
        break;
      case "returnExternalTestGates":
        this.handleReturnExternalTestGates(data);
        break;
      case "returnExternalTestCheck":
        this.handleReturnExternalTestCheck(data);
        break;
      case "returnExternalTestBadge":
        this.handleReturnExternalTestBadge(data);
        break;
      case "returnExternalTestProviders":
        this.handleReturnExternalTestProviders(data);
        break;
      case "externalTestGateSaved":
        this.handleExternalTestGateSaved(data);
        break;
      case "externalTestCompleted":
        this.handleExternalTestCompleted();
        break;
      default:
        console.log("Unknown message type:", messageType, data);
    }
  }

  handleLoadSchedulableClasses() {
    this.schedulableClassesLoading = true;
    const requestId = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    this.schedulableClassesRequestId = requestId;
    window.sendMessageToVSCode({
      type: "loadSchedulableClasses",
      data: { requestId },
    });
  }

  handleReturnSchedulableClasses(data) {
    if (
      this.schedulableClassesRequestId &&
      data?.requestId &&
      data.requestId !== this.schedulableClassesRequestId
    ) {
      return;
    }
    this.projectSchedulableClasses = Array.isArray(data?.values)
      ? data.values
      : [];
    this.projectOnlySchedulableClasses = Array.isArray(data?.projectOnlyValues)
      ? data.projectOnlyValues
      : [];
    this.schedulableClassesLoading = false;
  }

  handleLoadBatchableClasses() {
    this.batchableClassesLoading = true;
    const requestId = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    this.batchableClassesRequestId = requestId;
    window.sendMessageToVSCode({
      type: "loadBatchableClasses",
      data: { requestId },
    });
  }

  handleReturnBatchableClasses(data) {
    if (
      this.batchableClassesRequestId &&
      data?.requestId &&
      data.requestId !== this.batchableClassesRequestId
    ) {
      return;
    }
    this.projectBatchableClasses = Array.isArray(data?.values)
      ? data.values
      : [];
    this.projectOnlyBatchableClasses = Array.isArray(data?.projectOnlyValues)
      ? data.projectOnlyValues
      : [];
    this.batchableClassesLoading = false;
  }

  handleLoadCommunities() {
    this.communitiesLoading = true;
    const requestId = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    this.communitiesRequestId = requestId;
    window.sendMessageToVSCode({
      type: "loadCommunities",
      data: { requestId },
    });
  }

  handleReturnCommunities(data) {
    if (
      this.communitiesRequestId &&
      data?.requestId &&
      data.requestId !== this.communitiesRequestId
    ) {
      return;
    }
    this.projectCommunities = Array.isArray(data?.values) ? data.values : [];
    this.communitiesLoading = false;
  }

  handleLoadUserAccessPolicies() {
    this.userAccessPoliciesLoading = true;
    const requestId = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    this.userAccessPoliciesRequestId = requestId;
    window.sendMessageToVSCode({
      type: "loadUserAccessPolicies",
      data: { requestId },
    });
  }

  handleReturnUserAccessPolicies(data) {
    if (
      this.userAccessPoliciesRequestId &&
      data?.requestId &&
      data.requestId !== this.userAccessPoliciesRequestId
    ) {
      return;
    }
    this.projectUserAccessPolicies = Array.isArray(data?.values)
      ? data.values
      : [];
    this.userAccessPoliciesLoading = false;
  }

  handleLoadAgents() {
    this.agentsLoading = true;
    const requestId = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    this.agentsRequestId = requestId;
    window.sendMessageToVSCode({
      type: "loadAgents",
      data: { requestId },
    });
  }

  handleReturnAgents(data) {
    if (
      this.agentsRequestId &&
      data?.requestId &&
      data.requestId !== this.agentsRequestId
    ) {
      return;
    }
    this.projectAgents = {
      values: Array.isArray(data?.values) ? data.values : [],
      authoringBundles: Array.isArray(data?.authoringBundles)
        ? data.authoringBundles
        : [],
    };
    this.agentsLoading = false;
  }

  // --- Browserforce (editor of a "browser" deployment action) -----------------

  handleLoadBrowserforceCatalog() {
    requestBrowserforceCatalog(this);
  }

  handleReturnBrowserforceCatalog(data) {
    receiveBrowserforceCatalog(this, data);
  }

  handleValidateBrowserforceConfig(event) {
    requestBrowserforceValidation(this, event);
  }

  handleReturnBrowserforceValidation(data) {
    receiveBrowserforceValidation(this, data);
  }

  handleShowInstalledPackages() {
    window.sendMessageToVSCode({
      type: "runVsCodeCommand",
      data: {
        command: "vscode-sfdx-hardis.showInstalledPackages",
        args: [],
      },
    });
  }

  handleRefresh() {
    // Only the Refresh button reads the development orgs again before their hour is over
    this.refreshPipeline(false, true);
    // Reset auto-refresh timer when manually refreshed
    this._startAutoRefresh();
  }

  // Added refreshPipeline method
  refreshPipeline(isAutoRefresh = false, manual = false) {
    this._isAutoRefresh = isAutoRefresh;
    if (!isAutoRefresh) {
      this._externalTestBadgesWanted = true;
      this._externalTestProvidersWanted = true;
    }
    // Manual refresh: overlay a spinner on the already-rendered diagram (keeping
    // it visible). If no diagram is shown yet, fall back to the full first-load
    // spinner. Auto-refresh (interval): keep current content visible, no spinner.
    if (!isAutoRefresh) {
      const hasDiagram = !!(
        this.pipelineData &&
        this.pipelineData.orgs &&
        this.pipelineData.orgs.length
      );
      if (hasDiagram) {
        this.mermaidRefreshing = true;
      } else {
        this.mermaidLoading = true;
      }
    }
    // A manual refresh also lists the release versions again when they were asked for (the timer
    // reuses the last answer)
    window.sendMessageToVSCode({
      type: "refreshPipeline",
      data: { manual: manual === true },
    });
    console.log(
      "Pipeline refresh event dispatched",
      isAutoRefresh ? "(auto)" : "(manual)",
    );
  }

  // Quick action methods
  handleNewUserStory() {
    window.sendMessageToVSCode({
      type: "runCommand",
      data: {
        command: "sf hardis:work:new",
      },
    });
  }

  handlePullFromOrg() {
    // legacy: pull from org -> replaced by metadata retriever command
    window.sendMessageToVSCode({
      type: "showMetadataRetriever",
      data: {},
    });
  }

  handleOpenMetadataRetriever() {
    window.sendMessageToVSCode({
      type: "showMetadataRetriever",
      data: {},
    });
  }

  handleSaveUserStory() {
    window.sendMessageToVSCode({
      type: "runCommand",
      data: {
        command: "sf hardis:work:save",
      },
    });
  }

  handleBackpromote() {
    window.sendMessageToVSCode({
      type: "runVsCodeCommand",
      data: {
        command: "vscode-sfdx-hardis.showBackpromote",
      },
    });
  }

  // Package XML handlers
  handleShowPackageXml() {
    window.sendMessageToVSCode({
      type: "showPackageXml",
      data: {
        packageType: "deploy",
        filePath: "manifest/package.xml",
        title: "Package XML - All Deployable Elements",
      },
    });
  }

  handleShowNoOverwrite() {
    window.sendMessageToVSCode({
      type: "showPackageXml",
      data: {
        packageType: "no-overwrite",
        filePath: "manifest/package-no-overwrite.xml",
        fallbackFilePath: "manifest/packageDeployOnce.xml",
        title: "No Overwrite Package - Protected Metadata",
      },
    });
  }

  handleShowDestructiveChanges() {
    window.sendMessageToVSCode({
      type: "showPackageXml",
      data: {
        packageType: "destructive",
        filePath: "manifest/destructiveChanges.xml",
        title: "Destructive Changes - Metadata to Delete",
      },
    });
  }

  // The Org Initialization panel: the steps that set up new scratch orgs and sandboxes
  handleShowOrgInit() {
    window.sendMessageToVSCode({
      type: "runVsCodeCommand",
      data: {
        command: "vscode-sfdx-hardis.showOrgInit",
      },
    });
  }

  // The Replacement Rules panel: values, secrets and XML removals applied before each deployment
  handleShowReplacementRules() {
    window.sendMessageToVSCode({
      type: "runVsCodeCommand",
      data: {
        command: "vscode-sfdx-hardis.showReplacementRules",
      },
    });
  }

  // The DORA metrics panel: it exports the report from its own menu
  handleShowDoraMetrics() {
    window.sendMessageToVSCode({
      type: "runVsCodeCommand",
      data: {
        command: "vscode-sfdx-hardis.showDoraMetrics",
      },
    });
  }

  // The Scratch Org Pool panel, for a project that has a pool (poolConfig.storageService)
  get showScratchOrgPool() {
    return this.pipelineData?.scratchOrgPoolEnabled === true;
  }

  handleShowScratchOrgPool() {
    window.sendMessageToVSCode({
      type: "runVsCodeCommand",
      data: {
        command: "vscode-sfdx-hardis.showScratchOrgPool",
      },
    });
  }

  // ---- Development orgs (sf hardis:project:dev-org:*) ----

  // The project keeps a list of development orgs (enableDevOrgsRegistry is not false)
  get devOrgsEnabled() {
    return this.pipelineData?.devOrgsEnabled === true;
  }

  get majorBranchesViewClass() {
    return this._viewClass("majorBranches");
  }

  get featureBranchesViewClass() {
    return this._viewClass("featureBranches");
  }

  get devOrgsViewClass() {
    return this._viewClass("devOrgs");
  }

  get majorBranchesViewPressed() {
    return String(this.diagramView === "majorBranches");
  }

  get featureBranchesViewPressed() {
    return String(this.diagramView === "featureBranches");
  }

  get devOrgsViewPressed() {
    return String(this.diagramView === "devOrgs");
  }

  // Legend entry of the development org nodes: only while they are drawn
  get showDevOrgsLegend() {
    return (
      !!this.pipelineData?.mermaidDiagramDevOrgs &&
      this.currentDiagram === this.pipelineData.mermaidDiagramDevOrgs
    );
  }

  get showDevOrgsMenu() {
    return this.devOrgsEnabled;
  }

  get devOrgsDashboardUrl() {
    return this.pipelineData?.devOrgsDashboardUrl || "";
  }

  get showDevOrgsDashboard() {
    return this.devOrgsEnabled && !!this.devOrgsDashboardUrl;
  }

  get devOrgsStaleDays() {
    return this.pipelineData?.devOrgsStaleDays || 0;
  }

  // Target branches offered by the Edit form of the details window: the target branches of the
  // project (every major branch when it declares none), and the branch the org targets now
  get devOrgMajorBranches() {
    const majorBranches = (this.pipelineData?.orgs || [])
      .map((org) => org.name)
      .filter((name) => !!name);
    const targets = this.pipelineData?.devOrgTargetBranches || [];
    const branches = targets.length > 0 ? [...targets] : [...majorBranches];
    const current = this.selectedDevOrg?.targetBranch;
    if (
      current &&
      majorBranches.includes(current) &&
      !branches.includes(current)
    ) {
      branches.push(current);
    }
    return branches;
  }

  handleShowMajorBranchesView() {
    this._setDiagramView("majorBranches");
  }

  handleShowFeatureBranchesView() {
    this._setDiagramView("featureBranches");
  }

  handleShowDevOrgsView() {
    this._setDiagramView("devOrgs");
  }

  // Versions toggle: saved in the extension settings, and the first time it is turned on the
  // versions are listed in the background
  handleToggleVersions() {
    const value = !this.showReleaseVersions;
    this._setShowReleaseVersions(value);
    window.sendMessageToVSCode({
      type: "saveShowReleaseVersions",
      data: { value },
    });
  }

  handleReleasesTabActive() {
    this._requestReleaseVersions();
  }

  // The versions arrived after the pipeline: the diagram is drawn again only if it shows them
  handleReleaseVersionsLoaded(data) {
    this.releaseVersionsStatus = data?.status || "notLoaded";
    if (!data?.pipelineData) {
      return;
    }
    this.pipelineData = data.pipelineData;
    this.currentDiagram = this._selectDiagram();
    this.lastDiagram = this.showReleaseVersions ? "" : this.currentDiagram;
    if (this.showPRModal && this.modalReleaseVersion) {
      this.modalReleaseVersion = this._releaseVersionOfBranch(
        this.modalBranchName,
      );
    }
    // Not every answer changes the template: renderedCallback may not run
    setTimeout(() => {
      if (this.currentDiagram !== this.lastDiagram) {
        this.renderMermaid();
      }
    }, 0);
  }

  // "+" node: register an org on its branch; the org, the owner and the users are asked in the
  // command runner
  handleAddDevOrgNode(nodeName) {
    const slot = (this.pipelineData?.devOrgAddNodes || []).find(
      (node) => node.nodeName === nodeName,
    );
    if (!slot || !/^[\w./-]+$/.test(slot.branch || "")) {
      return;
    }
    window.sendMessageToVSCode({
      type: "runCommand",
      data: {
        command: `sf hardis:project:dev-org:register --target-branch ${slot.branch}`,
      },
    });
  }

  // Interactive: the owner, the users and the target branch are asked in the command runner
  handleRegisterDevOrg() {
    window.sendMessageToVSCode({
      type: "runCommand",
      data: { command: "sf hardis:project:dev-org:register" },
    });
  }

  handleOpenDevOrgsDashboard() {
    if (!this.devOrgsDashboardUrl) {
      return;
    }
    window.sendMessageToVSCode({
      type: "openExternal",
      data: { url: this.devOrgsDashboardUrl },
    });
  }

  handleOpenDevOrgNode(nodeIdentifier) {
    const devOrg = this.devOrgsByNodeName.get(nodeIdentifier);
    if (!devOrg) {
      return;
    }
    this.selectedDevOrg = devOrg;
    this.showDevOrgModal = true;
    this._requestDevOrgConnection();
  }

  handleDevOrgConnection(data) {
    if (
      !data ||
      data.requestId !== this._devOrgConnectionRequestId ||
      !this.selectedDevOrg ||
      data.orgId !== this.selectedDevOrg.orgId
    ) {
      return;
    }
    // Open and Backpromote need a working login, Connect shows otherwise
    this.devOrgConnectionUsername =
      data.connected === true ? data.username || null : null;
    this.devOrgConnectionChecked = true;
  }

  handleCloseDevOrgModal() {
    this.showDevOrgModal = false;
    this.selectedDevOrg = null;
    this._devOrgConnectionRequestId += 1;
  }

  handleDevOrgRefresh() {
    if (this.devOrgsRefreshing) {
      return;
    }
    this.devOrgsRefreshing = true;
    window.sendMessageToVSCode({ type: "refreshDevOrgs", data: {} });
  }

  // The chip on the line of an org: the Backpromote panel on that org, from its target branch.
  // VS Code finds the org among the ones connected here; else the panel asks for it.
  handleBackpromoteDevOrgChip(nodeName) {
    const devOrg = this.devOrgsByNodeName.get(nodeName);
    if (!devOrg) {
      return;
    }
    window.sendMessageToVSCode({
      type: "backpromoteDevOrg",
      data: { orgId: devOrg.orgId, parentBranch: devOrg.targetBranch },
    });
  }

  // Opens the Backpromote panel on that org, from its target branch
  handleDevOrgBackpromote() {
    const devOrg = this.selectedDevOrg;
    if (!devOrg || !this.devOrgConnectionUsername) {
      return;
    }
    window.sendMessageToVSCode({
      type: "runVsCodeCommand",
      data: {
        command: "vscode-sfdx-hardis.showBackpromote",
        args: [
          {
            targetOrgUsername: this.devOrgConnectionUsername,
            parentBranch: devOrg.targetBranch,
          },
        ],
      },
    });
  }

  // Opens the org in the browser with the login VS Code found working
  handleDevOrgOpen() {
    const devOrg = this.selectedDevOrg;
    if (!devOrg || !this.devOrgConnectionUsername) {
      return;
    }
    window.sendMessageToVSCode({
      type: "openDevOrg",
      data: { orgId: devOrg.orgId },
    });
  }

  // Logs in to the org in the command runner. The window stays open and switches to Open when
  // the login ends (devOrgConnectionChanged).
  handleDevOrgConnect() {
    const devOrg = this.selectedDevOrg;
    if (!devOrg || !this.devOrgConnectionChecked) {
      return;
    }
    window.sendMessageToVSCode({
      type: "connectDevOrg",
      data: { orgId: devOrg.orgId },
    });
  }

  // The Edit form: sfdx-hardis writes it in the command runner, the pipeline reloads after
  handleDevOrgSave(event) {
    const detail = event?.detail || {};
    window.sendMessageToVSCode({
      type: "registerDevOrg",
      data: {
        orgId: detail.orgId,
        targetBranch: detail.targetBranch,
        owner: detail.owner,
        users: detail.users,
      },
    });
    this.handleCloseDevOrgModal();
  }

  handleDevOrgRemove(event) {
    const orgId = event?.detail?.orgId;
    if (!orgId) {
      return;
    }
    window.sendMessageToVSCode({ type: "removeDevOrg", data: { orgId } });
    this.handleCloseDevOrgModal();
  }

  // Open, Connect and Backpromote wait for VS Code to check the login to the org of the window
  _requestDevOrgConnection() {
    this.devOrgConnectionUsername = null;
    this.devOrgConnectionChecked = false;
    this._devOrgConnectionRequestId += 1;
    window.sendMessageToVSCode({
      type: "getDevOrgConnection",
      data: {
        requestId: this._devOrgConnectionRequestId,
        orgId: this.selectedDevOrg.orgId,
      },
    });
  }

  _setDiagramView(view) {
    if (view === this.diagramView) {
      return;
    }
    this.diagramView = view;
    this.currentDiagram = this._selectDiagram();
    setTimeout(() => this.renderMermaid(), 0);
  }

  _viewClass(view) {
    return this.diagramView === view ? "hardis-seg on" : "hardis-seg";
  }

  // The view of the switch: the major branches alone, with the feature branches, or with the
  // dev orgs
  _selectDiagram() {
    const data = this.pipelineData || {};
    if (this.diagramView === "devOrgs" && data.mermaidDiagramDevOrgs) {
      return data.mermaidDiagramDevOrgs;
    }
    if (this.diagramView === "majorBranches" && data.mermaidDiagramMajor) {
      return data.mermaidDiagramMajor;
    }
    return data.mermaidDiagram;
  }

  // New data while the details window is open: it shows the org as read now, and closes when
  // the org left the list
  _refreshOpenDevOrg() {
    if (!this.showDevOrgModal || !this.selectedDevOrg) {
      return;
    }
    const orgId = this.selectedDevOrg.orgId;
    const updated = (this.pipelineData?.devOrgs || []).find(
      (devOrg) => devOrg.orgId === orgId,
    );
    if (updated) {
      this.selectedDevOrg = updated;
    } else if (this.pipelineData?.devOrgsLoaded) {
      this.handleCloseDevOrgModal();
    }
  }

  // Promotion branches (sfdx-hardis enablePromotionBranches): a major branch with a merge
  // target can be promoted story by story with hardis:project:promotion:create, the only
  // supported way to assemble a promotion branch
  get showCreatePromotionButton() {
    // Only the window of a major branch: the feature-branch modal and the "+N more" group modal
    // also run with modalMode "branch", and a promotion can only be assembled from a major branch
    // that has a merge target
    return (
      this.modalMode === "branch" &&
      !this.modalIsTopBranch &&
      !this.isFeaturePrModal &&
      this._isMajorBranchName(this.modalBranchName) &&
      this.hasBranchPullRequests &&
      this.pipelineData?.promotionBranches?.enabled === true &&
      this._isPromotionSourceAllowed(this.modalBranchName)
    );
  }

  // allowedPromotionSteps: the steps a release manager may assemble, from the sfdx-hardis
  // project config. sfdx-hardis requires the list to use the feature, so an empty one means
  // the project has not written it yet: the button stays, and the command answers with the
  // error that names the setting and links to the documentation. Hiding it there would leave
  // a release manager with a feature that is on and nothing to click.
  get _promotionAllowedSteps() {
    const steps = this.pipelineData?.promotionBranches?.allowedSteps;
    return Array.isArray(steps) ? steps : [];
  }

  // A promotion can start from this branch when a step names it as a source AND the target of
  // that step is reachable: a merge target of the branch, or any of them when the step leaves
  // the target out. A step whose target is not a merge target of its source cannot be resolved
  // by the command either, so offering it here would only lead to an error.
  _isPromotionSourceAllowed(branchName) {
    const steps = this._promotionAllowedSteps;
    if (steps.length === 0) {
      return true;
    }
    const source = (branchName || "").toLowerCase();
    const mergeTargets = this._mergeTargetsOf(branchName);
    return steps.some(
      (step) =>
        (step.source || "").toLowerCase() === source &&
        (!step.target || mergeTargets.includes(step.target.toLowerCase())),
    );
  }

  _mergeTargetsOf(branchName) {
    const source = (branchName || "").toLowerCase();
    return (this.pipelineData?.links || [])
      .filter(
        (link) =>
          link.type === "gitMerge" &&
          (link.source || "").toLowerCase() === source,
      )
      .map((link) => (link.target || "").toLowerCase());
  }

  // The targets allowed from a branch, when the steps name them. A step without a target
  // allows every merge target of the branch, so it contributes nothing here and the
  // command asks for the target itself.
  _allowedPromotionTargets(branchName) {
    const source = (branchName || "").toLowerCase();
    return this._promotionAllowedSteps
      .filter(
        (step) => (step.source || "").toLowerCase() === source && !!step.target,
      )
      .map((step) => step.target);
  }

  _isMajorBranchName(branchName) {
    const name = (branchName || "").toLowerCase();
    return this._majorBranchNames().includes(name);
  }

  get createPromotionLabel() {
    if (this.modalSelectedPrCount > 0) {
      return this.t("createPromotionFromBranchSelected", {
        branch: this.modalBranchName,
        count: this.modalSelectedPrCount,
      });
    }
    return this.t("createPromotionFromBranch", {
      branch: this.modalBranchName,
    });
  }

  get createPromotionTitle() {
    return this.t("createPromotionFromBranchHelp", {
      branch: this.modalBranchName,
    });
  }

  handleCreatePromotion() {
    // The ticked stories preselect the prompt of the command, the user confirms there
    const selection =
      this.modalSelectedPrNumbers.length > 0
        ? ` --pull-requests ${this.modalSelectedPrNumbers.join(",")}`
        : "";
    // A single allowed target leaves nothing to choose: pass it rather than prompt for it
    const allowedTargets = this._allowedPromotionTargets(this.modalBranchName);
    const target =
      allowedTargets.length === 1
        ? ` --target-branch ${allowedTargets[0]}`
        : "";
    window.sendMessageToVSCode({
      type: "runCommand",
      data: {
        command: `sf hardis:project:promotion:create --source-branch ${this.modalBranchName}${target}${selection}`,
      },
    });
  }

  handlePreviewReleaseNotes() {
    window.sendMessageToVSCode({
      type: "runCommand",
      data: {
        command: `sf hardis:doc:release-notes --mode prepare --source-branch ${this.modalBranchName}`,
      },
    });
  }

  handleGenerateReleaseNotes() {
    let command = `sf hardis:doc:release-notes --mode post --target-branch ${this.modalBranchName}`;
    // On a top branch, target the selected go-live merge commit so the notes
    // scope to that specific release instead of the whole branch.
    if (this.modalIsTopBranch && this.selectedGoLiveId) {
      command += ` --merge-commit ${this.selectedGoLiveId}`;
    }
    window.sendMessageToVSCode({
      type: "runCommand",
      data: { command },
    });
  }

  handleGitConnect() {
    if (this.gitAuthenticated) {
      // Already connected - prompt user for action
      window.sendMessageToVSCode({
        type: "promptGitProviderAction",
        data: {
          providerName: this.repoPlatformLabel || "Git",
          repoUrl: this.repoInfo?.webUrl || null,
        },
      });
    } else {
      // Not connected - initiate connection
      window.sendMessageToVSCode({
        type: "connectToGit",
        data: {},
      });
    }
  }

  handleTicketConnect() {
    if (this.ticketAuthenticated) {
      // Already connected - prompt user for action
      window.sendMessageToVSCode({
        type: "promptTicketProviderAction",
        data: {
          providerName: this.ticketProviderName || "Ticketing",
        },
      });
    } else {
      // Not connected - initiate connection
      window.sendMessageToVSCode({
        type: "connectToTicketing",
        data: {},
      });
    }
  }

  _handleVisibilityChange() {
    this._isVisible = !document.hidden;
    console.log(
      "Pipeline visibility changed:",
      this._isVisible ? "visible" : "hidden",
    );
    // Restart timer with appropriate interval when visibility changes
    this._startAutoRefresh();
    // A diagram drawn while the panel was hidden is fitted again, with its bubbles
    if (this._isVisible) {
      this._applyMermaidZoom(this.template.querySelector(".mermaid svg"));
    }
    if (this._isVisible) {
      this._checkForNewPullRequest();
    }
    // The running jobs were not asked for while nobody looked
    if (this._isVisible && this._runningJobsPaused) {
      this._requestRunningJobs();
    }
  }

  /**
   * Ask whether the current branch got its Pull Request, when somebody comes
   * back to the panel: the tab is shown again, or VS Code gets the focus back.
   *
   * A Pull Request is created in the browser. The My Pull Request card kept
   * saying it did not exist until the next tick of the timer, up to a minute
   * later, and coming back to the tab restarted that minute.
   *
   * Git providers count their calls, so this is as cheap as it can be: it only
   * runs while the card says the Pull Request does not exist, it costs one
   * call, not a reload of the pipeline, and never more than one every 30
   * seconds. The pipeline is reloaded once, when the answer is yes. In every
   * other state the timer is the only thing that reloads, as before.
   */
  _checkForNewPullRequest() {
    const MIN_INTERVAL_MS = 30000;
    if (!this.gitAuthenticated || !this._isVisible) {
      return;
    }
    if (this.currentBranchPullRequest?.number !== -1) {
      return;
    }
    // A load already under way answers the question
    if (this.mermaidLoading || this.mermaidRefreshing || this.prLoading) {
      return;
    }
    if (Date.now() - this._lastPullRequestCheckAt < MIN_INTERVAL_MS) {
      return;
    }
    this._lastPullRequestCheckAt = Date.now();
    window.sendMessageToVSCode({
      type: "checkCurrentBranchPullRequest",
      data: {},
    });
  }

  _startAutoRefresh() {
    // Clear existing timer
    this._stopAutoRefresh();

    // Only auto-refresh if git is authenticated
    if (!this.gitAuthenticated) {
      console.log("Auto-refresh disabled: git not authenticated");
      return;
    }

    // Set interval based on visibility: 1 minute if visible, 5 minutes if not
    const interval = this._isVisible ? 60000 : 600000; // 60s or 600s (10min)

    this._refreshTimer = setInterval(() => {
      console.log("Auto-refreshing pipeline (visible:", this._isVisible, ")");
      this.refreshPipeline(true);
    }, interval);

    console.log(
      `Auto-refresh started: ${interval / 1000}s interval (visible: ${this._isVisible})`,
    );
  }

  _stopAutoRefresh() {
    if (this._refreshTimer) {
      clearInterval(this._refreshTimer);
      this._refreshTimer = null;
      console.log("Auto-refresh stopped");
    }
  }

  _updatePanelTitle() {
    const prCount = this.openPullRequests ? this.openPullRequests.length : 0;
    const baseTitle = this.i18n.devOpsPipeline;
    const title = prCount > 0 ? `${baseTitle} (${prCount})` : baseTitle;

    window.sendMessageToVSCode({
      type: "updatePanelTitle",
      data: { title: title },
    });
  }

  // Route a branch node click: major branches open the branch PR modal; feature
  // branches (one PR each) open that PR directly in single-PR mode.
  handleShowBranchOrFeaturePRs(branchName, tab = null) {
    const isMajorBranch =
      this.pipelineData &&
      Array.isArray(this.pipelineData.orgs) &&
      this.pipelineData.orgs.some((org) => org.name === branchName);
    if (isMajorBranch) {
      this.handleShowBranchPRs(branchName, tab);
      return;
    }
    // Feature branch: find its pull request by source branch. The node name is a
    // sanitized form of the branch (slashes become underscores), so compare
    // against the sanitized source branch as well as the raw value.
    const pr = (this.openPullRequests || []).find(
      (pullRequest) =>
        pullRequest.sourceBranch === branchName ||
        this._sanitizeBranchName(pullRequest.sourceBranch) === branchName,
    );
    if (pr) {
      // The same Pull Request view as everywhere else, with its tickets, actions and runs
      this.openPullRequestView({ pr });
      return;
    }
    // Fallback: show the (possibly empty) branch modal.
    this.handleShowBranchPRs(branchName);
  }

  // Mirror of the backend sanitizeNodeName() so a feature node identifier can be
  // matched back to its pull request source branch.
  _sanitizeBranchName(branchName) {
    if (!branchName) {
      return "";
    }
    return branchName
      .replace(/[^a-zA-Z0-9_-]/g, "_")
      .replace(/_{2,}/g, "_")
      .replace(/^_+|_+$/g, "")
      .replace(/-+/g, "-");
  }

  // Open a modal listing all pull requests targeting the branch behind a
  // "+N more" group node (both the folded and still-visible ones).
  handleShowFeatureBranchGroup(nodeIdentifier) {
    const group = this.featureBranchGroupsMap.get(nodeIdentifier);
    if (!group) {
      return;
    }
    this._resetPromotionModalState();
    this.modalMode = "branch";
    this.modalBranchName = group.targetBranch || "";
    this.showJobStatusColumn = true;
    this.isFeaturePrModal = true;
    // Group nodes are never top branches, so no go-lives selector.
    this.modalIsTopBranch = false;
    this.modalGoLives = [];
    this.selectedGoLiveId = "";
    this.modalGoLivePrsLoading = false;
    this.isLoadingReleaseDetails = false;
    this._populateModalFromPrs(group.pullRequests || []);
    this.modalActiveTabValue = "prs";
    this.showPRModal = true;
  }

  // Every promotion-related piece of modal state, cleared whenever a modal opens or closes: a
  // feature-branch or group modal must never inherit the source list or the ticked stories of the
  // branch window that was open before it
  _resetPromotionModalState() {
    this._modalStack = [];
    this._stackPushedForRequest = false;
    this.explorerMode = false;
    this.modalSourcePullRequests = [];
    this.modalSelectedPrIds = [];
    this.modalSelectedPrNumbers = [];
    this.modalShowPromotionPrs = false;
  }

  handleShowBranchPRs(branchName, tab = null) {
    console.log("Showing PRs for branch:", branchName);
    this._resetPromotionModalState();
    this.modalBranchName = branchName;
    const prs = this._visibleBranchPullRequests(branchName);
    // Major branch PR lists (pending promotion / go-lives) don't show job status
    // and keep the tickets / deployment actions tabs.
    this.showJobStatusColumn = false;
    this.isFeaturePrModal = false;

    // Top branches (no merge target, e.g. main/prod) show their go-lives in a
    // selector. The PRs already loaded correspond to the latest go-live; the
    // selector and other go-lives are loaded lazily.
    this.modalIsTopBranch = this._topBranchNames.has(branchName);
    this.modalGoLives = [];
    this.selectedGoLiveId = "";
    this.modalGoLivePrsLoading = false;
    this.isLoadingReleaseDetails = false;
    if (this.modalIsTopBranch) {
      this._loadGoLives(branchName);
    }

    this.modalMajorBranchCheck = this._majorBranchCheckOfBranch(branchName);
    this.modalReleaseVersion = this._releaseVersionOfBranch(branchName);
    this._populateModalFromPrs(prs);
    this.modalActiveTabValue =
      tab === "releaseVersion" && this.modalReleaseVersion
        ? "releaseVersion"
        : tab === "externalTests" && this.showBranchExternalTestsTab
          ? "externalTests"
          : "prs";
    this.showPRModal = true;
  }

  // The release version of a versioned major branch as its window shows it: null when the branch
  // is not versioned, empty until the versions are loaded. The history of the branch is filtered
  // from the history of the project, whose entries name branches in their git form (release/uat)
  _releaseVersionOfBranch(branchName) {
    if (!this.releaseVersioningDeclared) {
      return null;
    }
    const org = (this.pipelineData?.orgs || []).find(
      (o) => o.name === branchName,
    );
    if (!org || org.releaseVersioning !== true) {
      return null;
    }
    const gitName = this._gitBranchName(branchName).toLowerCase();
    const history = (this.pipelineData?.releaseVersionHistory || []).filter(
      (entry) =>
        entry &&
        entry.branchName &&
        this._gitBranchName(entry.branchName).toLowerCase() === gitName,
    );
    return {
      current: org.releaseVersion || null,
      next: Array.isArray(org.nextOnPromotion) ? org.nextOnPromotion : [],
      history,
    };
  }

  // A branch named after its config file writes each / as __ (release__uat is release/uat)
  _gitBranchName(branchName) {
    return (branchName || "").replace(/__/g, "/");
  }

  // The last deployment check of a major branch as its window shows it: null when the project
  // did not enable the feature, { found: false } when no check was found
  _majorBranchCheckOfBranch(branchName) {
    if (this.pipelineData?.majorBranchDeploymentCheckEnabled !== true) {
      return null;
    }
    const org = (this.pipelineData?.orgs || []).find(
      (o) => o.name === branchName,
    );
    if (!org) {
      return null;
    }
    const check = org.majorBranchCheck;
    if (!check || !check.status) {
      return { found: false };
    }
    return { found: true, ...check };
  }

  // The running jobs of a major branch check make its node pulse: the node names of these branches
  _runningMajorBranchCheckNodeNames() {
    const names = new Set();
    if (this.pipelineData?.majorBranchDeploymentCheckEnabled !== true) {
      return names;
    }
    for (const org of this.pipelineData?.orgs || []) {
      const status = org.majorBranchCheck?.status;
      if (status === "running" || status === "pending") {
        names.add(`${this._sanitizeBranchName(org.name)}Branch`);
      }
    }
    return names;
  }

  // The Pull Requests a branch still owns: the ones a promotion carried away are listed in the
  // branch they reached instead (see _filterModalPullRequests)
  _visibleBranchPullRequests(branchName) {
    this.modalSourcePullRequests =
      this.branchPullRequestsMap.get(branchName) || [];
    return this._filterModalPullRequests(this.modalSourcePullRequests);
  }

  // Every list shown in a branch modal goes through here, whatever its origin (branch window or
  // selected go-live): a story a promotion carried away is listed in the branch it reached only,
  // and the vehicles toggle applies the same way to both
  _filterModalPullRequests(pullRequests) {
    let prs = Array.isArray(pullRequests) ? pullRequests : [];
    prs = prs.filter((pr) => pr.promotedAway !== true);
    if (!this.modalShowPromotionPrs) {
      prs = prs.filter((pr) => !this._isPromotionOrMajorPr(pr));
    }
    return prs;
  }

  _majorBranchNames() {
    return (this.pipelineData?.orgs || [])
      .map((org) => (org.name || "").toLowerCase())
      .filter(Boolean);
  }

  // A Pull Request that moves other Pull Requests rather than carrying work of its own: a merge
  // between two major branches, or a promotion. Retrofit, feature, fix and every other branch type
  // carry their own change and stay listed.
  // Same rule as utils/pipeline/promotionBranchUtils.ts isVehiclePullRequest.
  _isPromotionOrMajorPr(pr) {
    const source = (pr.sourceBranch || "").toLowerCase();
    const target = (pr.targetBranch || "").toLowerCase();
    // A merge between two major branches is plumbing in every pipeline, promotion branches or not
    const majors = this._majorBranchNames();
    if (majors.includes(source) && majors.includes(target)) {
      return true;
    }
    // A backpromote/<parent>/<sandbox> branch carries a sandbox merge, never a story
    if (/^backpromote\/.+\/[^/]+$/.test(source)) {
      return true;
    }
    // A promotion only exists as such when the project enabled the feature: without it, a
    // promotion/ branch is an ordinary branch, exactly as the deployment jobs treat it
    if (this.pipelineData?.promotionBranches?.enabled !== true) {
      return false;
    }
    if (pr.isPromotion === true) {
      return true;
    }
    // A squashed release branch whose stories detectManualCherryPicks found: it moves them
    if (pr.carriesManualCherryPicks === true) {
      return true;
    }
    // <YYYY-MM-DD>-<HHMM> where HHMM is a time of day, with -<n> when the name was taken,
    // or the <YYYY-MM-DD>-<counter> names of the first releases (no second counter then)
    return /^promotion\/[^/]+\/[^/]+\/\d{4}-\d{2}-\d{2}-(?:([01]\d|2[0-3])[0-5]\d(?:-\d+)?|\d+)$/.test(
      source,
    );
  }

  // How many merges and promotions the window holds: the chip of the list says it, and hides at 0
  get modalVehicleCount() {
    if (this.modalMode !== "branch" || !this.modalBranchName) {
      return 0;
    }
    return (this.modalSourcePullRequests || []).filter(
      (pr) => pr.promotedAway !== true && this._isPromotionOrMajorPr(pr),
    ).length;
  }

  handleToggleModalPromotionPrs(event) {
    this.modalShowPromotionPrs = event.detail?.shown === true;
    this.modalSelectedPrIds = [];
    this.modalSelectedPrNumbers = [];
    this._populateModalFromPrs(
      this._filterModalPullRequests(this.modalSourcePullRequests),
    );
  }

  // Stories that can be ticked for the next promotion from this branch: merged into the branch
  // itself (a story brought here by a promotion is promoted through that promotion), not yet
  // carried away, and not a vehicle
  _isSelectableForPromotion(pr) {
    // A branch window holds the stories merged into the branch AND the ones that arrived through
    // its child branches (a story merged into integration reaches uat through the integration ->
    // uat merge, and is waiting in uat for the next promotion). Testing targetBranch against the
    // modal branch would leave nothing selectable on any branch that has children.
    return (
      pr.promotedAway !== true &&
      !this._isPromotionOrMajorPr(pr) &&
      typeof pr.number === "number" &&
      pr.number > 0 &&
      (pr.manualCherryPickCopy !== true || this._promotionNumberOf(pr) !== null)
    );
  }

  // The number the promotion command knows a ticked row by. A story listed here because it was
  // cherry-picked by hand is not a row of this branch for sfdx-hardis: what it lists is the
  // squashed release Pull Request that brought it, so that one is passed. A story picked straight
  // onto the branch has no Pull Request to pass: it is chosen in the prompt of the command.
  _promotionNumberOf(pr) {
    if (pr.manualCherryPickCopy !== true) {
      return pr.number;
    }
    const moved = pr.manualCherryPick || {};
    const release = parseInt(moved.releasePullRequest, 10);
    const releaseBranch = (moved.releaseBranch || "").toLowerCase();
    if (
      !Number.isInteger(release) ||
      release <= 0 ||
      this._majorBranchNames().includes(releaseBranch) ||
      releaseBranch.startsWith("promotion/")
    ) {
      return null;
    }
    return release;
  }

  // The checkboxes exist to feed the promotion: they go away with the button, so a branch the
  // project does not allow a promotion from offers nothing to tick either
  get modalHideCheckboxColumn() {
    return !this.showCreatePromotionButton;
  }

  get modalSelectedPrCount() {
    return this.modalSelectedPrNumbers.length;
  }

  get promotionSelectionHint() {
    return this.t("promotionSelectionHint");
  }

  get modalPrsSelectable() {
    return !this.modalHideCheckboxColumn;
  }

  // The rows of the Pull Requests tab, each one saying whether it can be ticked
  get modalPrListRows() {
    // Built once per list: a new array at each render would redraw every row
    if (this._prListSource !== this.modalPullRequests) {
      this._prListSource = this.modalPullRequests;
      this._prListRows = (this.modalPullRequests || []).map((pr) => ({
        ...pr,
        selectable: this._isSelectableForPromotion(pr),
      }));
    }
    return this._prListRows;
  }

  // The list pasted in "Select from a list": the extension reads its ticket ids with the
  // ticketing provider of the project, and answers with ticketIdsFromText
  handlePrListExtractTickets(event) {
    window.sendMessageToVSCode({
      type: "extractTicketIdsFromText",
      data: {
        requestId: event.detail?.requestId,
        text: event.detail?.text || "",
      },
    });
  }

  handleModalPrSelect(event) {
    const numbers = (event.detail && event.detail.numbers) || [];
    const eligible = (this.modalPullRequests || []).filter(
      (row) =>
        numbers.includes(row.number) && this._isSelectableForPromotion(row),
    );
    this.modalSelectedPrIds = eligible.map((row) => row.id);
    // Two stories brought by the same release Pull Request pass its number once
    this.modalSelectedPrNumbers = [
      ...new Set(eligible.map((row) => this._promotionNumberOf(row))),
    ];
  }

  // Builds the modal content (PR list, tickets, actions, Apex tests by line)
  // from a list of pull requests. Shared by branch open and go-live selection.
  _populateModalFromPrs(prs) {
    const pullRequests = Array.isArray(prs) ? prs : [];
    this.modalPullRequests = this._mapPrsWithIcons(pullRequests);
    // Aggregate all tickets from all PRs
    this.modalTickets = this._aggregateTicketsFromPRs(pullRequests);
    this._requestTicketDetails(pullRequests);

    // Aggregate all deployment actions from all PRs
    this.modalActions = this._aggregateActionsFromPRs(pullRequests);
    this._resetActionFilters();
    this.actionForecast = null;
    this.actionForecastLoading = false;
    this._requestActionStatuses();

    // Per-line breakdown for Apex tests (read-only in branch mode)
    const rows = [];
    for (const pr of pullRequests) {
      const classes =
        pr &&
        pr.deploymentApexTestClasses &&
        Array.isArray(pr.deploymentApexTestClasses)
          ? pr.deploymentApexTestClasses
          : [];

      const normalized = this.normalizeApexTestClasses(classes);

      for (const apexTestClass of normalized) {
        rows.push({
          id: `apexTests-${pr.number || pr.id || "pr"}-${apexTestClass}`,
          prLabel: `#${pr.number || ""} - ${pr.title || ""}`,
          prWebUrl: pr.webUrl || "",
          prNumber: pr.number,
          apexTestClass: apexTestClass,
        });
      }
    }

    // stable order by class then PR number
    rows.sort((a, b) => {
      const classCmp = (a.apexTestClass || "").localeCompare(
        b.apexTestClass || "",
      );
      if (classCmp !== 0) {
        return classCmp;
      }

      const aNum = parseInt((a.prLabel || "").replace(/^#(\d+).*/, "$1"));
      const bNum = parseInt((b.prLabel || "").replace(/^#(\d+).*/, "$1"));
      if (!isNaN(aNum) && !isNaN(bNum)) {
        return aNum - bNum;
      }
      return (a.prLabel || "").localeCompare(b.prLabel || "");
    });

    this.apexTestsByLineRows = rows;
    this.deploymentApexTestClasses = [];
    this._deploymentApexTestClassesOriginal = [];
    this.apexTestsMode = "view";
  }

  // A window always opens with every Total pill on
  _resetActionFilters() {
    this.hiddenActionStatusKeys = [];
    this.hiddenActionForecastKeys = [];
  }

  // --- Go-lives selector (top branches) ---

  _loadGoLives(branchName) {
    this.modalGoLivesLoading = true;
    const requestId = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    this._goLivesRequestId = requestId;
    window.sendMessageToVSCode({
      type: "loadGoLives",
      data: { requestId, branchName },
    });
  }

  handleReturnGoLives(data) {
    if (
      this._goLivesRequestId &&
      data?.requestId &&
      data.requestId !== this._goLivesRequestId
    ) {
      return;
    }
    // Ignore stale responses for a branch the modal no longer shows
    if (data?.branchName && data.branchName !== this.modalBranchName) {
      return;
    }
    const goLives = Array.isArray(data?.goLives) ? data.goLives : [];
    this.modalGoLives = goLives.map((g) => ({
      label: this._formatGoLiveLabel(g),
      value: g.id,
    }));
    // Preselect the latest go-live (its PRs are already displayed)
    if (this.modalGoLives.length > 0 && !this.selectedGoLiveId) {
      this.selectedGoLiveId = this.modalGoLives[0].value;
    }
    this.modalGoLivesLoading = false;
  }

  _formatGoLiveLabel(goLive) {
    const date = goLive?.mergeDate
      ? new Date(goLive.mergeDate).toLocaleDateString()
      : "";
    const prPart = goLive?.prNumber ? `#${goLive.prNumber}` : "";
    const title = goLive?.title || "";
    return [date, prPart, title].filter(Boolean).join(" - ");
  }

  // Combobox options for the go-lives selector.
  // While the list is still loading, returns a single disabled placeholder.
  // Once loaded, returns the real list.
  get goLivesComboboxOptions() {
    if (this.modalGoLivesLoading) {
      return [{ label: this.i18n.loadingReleases, value: "__loading__" }];
    }
    return this.modalGoLives;
  }

  // The combobox is disabled while the go-lives list is loading or while a
  // selected release is being loaded (to prevent double-clicks mid-flight).
  get isGoLivesComboboxDisabled() {
    return this.modalGoLivesLoading || this.isLoadingReleaseDetails;
  }

  handleGoLiveChange(event) {
    const mergeCommitId = event.detail.value;
    if (
      !mergeCommitId ||
      mergeCommitId === this.selectedGoLiveId ||
      mergeCommitId === "__loading__"
    ) {
      return;
    }
    this.selectedGoLiveId = mergeCommitId;
    this.isLoadingReleaseDetails = true;
    this.modalGoLivePrsLoading = true;
    const requestId = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    this._goLivePrsRequestId = requestId;
    window.sendMessageToVSCode({
      type: "loadGoLivePullRequests",
      data: {
        requestId,
        branchName: this.modalBranchName,
        mergeCommitId,
      },
    });
  }

  handleReturnGoLivePullRequests(data) {
    if (
      this._goLivePrsRequestId &&
      data?.requestId &&
      data.requestId !== this._goLivePrsRequestId
    ) {
      return;
    }
    // Ignore responses for a selection/branch that is no longer current
    if (
      (data?.branchName && data.branchName !== this.modalBranchName) ||
      (data?.mergeCommitId && data.mergeCommitId !== this.selectedGoLiveId)
    ) {
      return;
    }
    // The go-live list is a view of the same branch modal: the toggles apply to it too
    this.modalSourcePullRequests = data?.pullRequests || [];
    this._populateModalFromPrs(
      this._filterModalPullRequests(this.modalSourcePullRequests),
    );
    this.modalGoLivePrsLoading = false;
    this.isLoadingReleaseDetails = false;
  }

  handleOpenOrgNode(nodeIdentifier) {
    const org = this._findOrgByNodeName(nodeIdentifier);
    if (!org) {
      return;
    }
    if (typeof window !== "undefined" && window.sendMessageToVSCode) {
      window.sendMessageToVSCode({
        type: "openOrg",
        data: {
          branchName: org.name,
          alias: org.alias,
          instanceUrl: org.instanceUrl,
          nodeName: nodeIdentifier,
        },
      });
    }
  }

  _findOrgByNodeName(nodeIdentifier) {
    if (!this.pipelineData || !Array.isArray(this.pipelineData.orgs)) {
      return null;
    }
    return (
      this.pipelineData.orgs.find((org) => org.nodeName === nodeIdentifier) ||
      null
    );
  }

  _resolveBranchNameFromNode(nodeIdentifier) {
    const sanitizedBranch = nodeIdentifier.replace(/(Branch|Org)$/i, "");
    const orgMatch = this._findOrgByNodeName(`${sanitizedBranch}Org`);
    if (orgMatch && orgMatch.name) {
      return orgMatch.name;
    }
    return sanitizedBranch;
  }

  _extractNodeIdentifier(nodeId) {
    if (!nodeId) {
      return "";
    }
    // Mermaid >=11.x prefixes node IDs with the graph id passed to render()
    // (e.g. "graphDiv-flowchart-preprodBranch-9"). Strip everything up to and
    // including "flowchart-" so we always get the original node name.
    return nodeId.replace(/^.*flowchart-/, "").replace(/-\d+$/, "");
  }

  _decorateMermaidNodes(mermaidSvg) {
    if (!mermaidSvg) {
      return;
    }
    const nodes = mermaidSvg.querySelectorAll("g.node");
    const runningCheckNodes = this._runningMajorBranchCheckNodeNames();
    this._drawNodeCountBubbles(mermaidSvg);
    this._placeDiagramToolbar(mermaidSvg);
    nodes.forEach((node) => {
      node.style.cursor = "pointer";
      node.setAttribute("tabindex", "0");
      // A major branch whose deployment check is running pulses (pipeline.css), its running dot
      // staying the indicator when motion is reduced
      if (runningCheckNodes.has(this._extractNodeIdentifier(node.id))) {
        node.classList.add("hardis-node-check-running");
      }
    });
  }

  // The count bubbles of every node, for the scale the diagram has now. A diagram drawn while the
  // panel had no width (hidden tab, automatic reload in the background) got a scale clamped to
  // its minimum, and bubbles about three times too big that stayed so: nothing is drawn without a
  // width, and every fit (resize, zoom, panel shown again) draws them again. The version chips
  // under the nodes are measured here for the same reason.
  _drawNodeCountBubbles(mermaidSvg) {
    const viewport = this.template.querySelector(".mermaid-viewport");
    if (!mermaidSvg || !viewport || viewport.clientWidth <= 1) {
      return;
    }
    mermaidSvg
      .querySelectorAll(".hardis-count-bubble")
      .forEach((bubble) => bubble.remove());
    const svgScale = this._getMermaidEffectiveScale(mermaidSvg);
    const externalTestBranches = this._externalTestBranchesByNode();
    mermaidSvg.querySelectorAll("g.node").forEach((node) => {
      this._drawNodeCountBubble(node, svgScale);
      this._drawNodeVersionChip(node);
      this._drawNodeExternalTestChip(node, externalTestBranches);
    });
  }

  // The view switch and the Versions toggle sit inside the top left corner of the "Git Branches"
  // group: the pipeline climbs from integration (bottom left) to production (top right), so that
  // corner is empty whatever the view. They stay in the corner of the diagram (pipeline.css) while
  // it is zoomed (it moves under them), or when the group is too narrow for them beside its title.
  _placeDiagramToolbar(mermaidSvg) {
    const toolbar = this.template.querySelector(".pipeline-diagram-toolbar");
    if (!toolbar) {
      return;
    }
    toolbar.style.top = "";
    toolbar.style.left = "";
    const container = toolbar.parentElement;
    const group =
      mermaidSvg && !this.isMermaidZoomed
        ? mermaidSvg.querySelector('g.cluster[id$="GitBranches"]')
        : null;
    const frame = group ? group.querySelector("rect") : null;
    if (!container || !frame) {
      return;
    }
    const inset = 12;
    const frameBox = frame.getBoundingClientRect();
    const containerBox = container.getBoundingClientRect();
    const toolbarBox = toolbar.getBoundingClientRect();
    const title = group.querySelector(".cluster-label");
    const titleBox = title ? title.getBoundingClientRect() : null;
    const left = frameBox.left + inset;
    const right = left + toolbarBox.width;
    // Too narrow for the group itself: the corner of the diagram
    if (frameBox.width <= 0 || right + inset > frameBox.right) {
      return;
    }
    // Beside the title, or under it when the group is too narrow for both on one line
    const besideTitle = !(
      titleBox &&
      titleBox.width > 0 &&
      right + inset > titleBox.left
    );
    const top = besideTitle
      ? frameBox.top + inset
      : titleBox.bottom + inset / 2;
    toolbar.style.left = `${Math.round(left - containerBox.left)}px`;
    toolbar.style.top = `${Math.round(top - containerBox.top)}px`;
  }

  // Effective on-screen scale of the mermaid SVG: _applyMermaidZoom shrinks
  // the whole SVG to fit the viewport (typically 0.5-0.8x on real pipelines),
  // so anything drawn in SVG units must compensate to stay readable.
  _getMermaidEffectiveScale(mermaidSvg) {
    try {
      const viewBox = mermaidSvg.viewBox && mermaidSvg.viewBox.baseVal;
      const styledWidth = parseFloat(mermaidSvg.style.width);
      if (viewBox && viewBox.width > 0 && styledWidth > 0) {
        return styledWidth / viewBox.width;
      }
    } catch (e) {
      // fall through to neutral scale
    }
    return 1;
  }

  // Draw the open-PR counter of a branch node as a notification-style bubble
  // half inside / half outside the node's top-right corner. The count travels
  // as a hidden ".hardis-node-count" marker in the HTML label (emitted by
  // BranchStrategyMermaidBuilder): it cannot be shown in the label itself
  // because foreignObject clips any HTML overflowing the label box, while SVG
  // elements appended to the node group are not clipped.
  _drawNodeCountBubble(node, svgScale) {
    const marker = node.querySelector(".hardis-node-count");
    if (!marker) {
      return;
    }
    const count = marker.getAttribute("data-count");
    if (!count || count === "0" || node.querySelector(".hardis-count-bubble")) {
      return;
    }
    const box = this._getNodeShapeBox(node);
    if (!box) {
      return;
    }
    const SVG_NS = "http://www.w3.org/2000/svg";
    // Target ON-SCREEN size converted to SVG units: the whole SVG is scaled
    // down to fit the viewport, so the badge is drawn 1/scale larger to still
    // measure ~17px on screen (clamped so it never becomes gigantic).
    const unit = 1 / Math.min(Math.max(svgScale || 1, 0.35), 1);
    const height = Math.round(17 * unit);
    const fontSize = Math.round(11.5 * unit);
    const width = Math.max(
      height,
      Math.round((9 + 7 * String(count).length) * unit),
    );
    const ringWidth = Math.max(1, 1.25 * unit);
    // The badge is styled ENTIRELY inline (style attribute), and every paint
    // property is set explicitly: mermaid compiles classDefs into
    // "#id .gitMajor>*{stroke:...!important}" rules that hit this group (a
    // direct child of the node), so without an explicit inline stroke:none
    // the numeral glyphs get outlined in the node border color and become
    // unreadable. Inline styles also make the badge immune to stale cached
    // stylesheets, and the explicit font stack avoids mermaid's default
    // trebuchet ms.
    // Look: white pill / navy numeral / blue hairline + soft shadow (light),
    // dark surface pill / bright hairline (dark) - separates cleanly from
    // both the node fill and the page background instead of competing with
    // the node blues.
    const isDark = this.colorTheme === "dark";
    const pillFill = isDark ? "#101720" : "#ffffff";
    const pillStroke = isDark ? "#57a3fd" : "#0176d3";
    const numColor = isDark ? "#eaf3ff" : "#032d60";
    const shadow = isDark
      ? `drop-shadow(0 ${1 * unit}px ${1.5 * unit}px rgba(0,0,0,0.5))`
      : `drop-shadow(0 ${1 * unit}px ${1.5 * unit}px rgba(3,45,96,0.35))`;
    const fontFamily =
      "-apple-system, BlinkMacSystemFont, 'Segoe UI', 'Helvetica Neue', Arial, sans-serif";
    // Bubble centered on the node's top-right corner (coordinates are local
    // to the node group, which mermaid translates to the node center).
    // Exact float geometry: the SVG is CSS-scaled anyway, so rounding to
    // integer SVG units cannot produce pixel alignment and only introduces
    // pill/numeral centering asymmetry.
    const cornerX = box.x + box.width;
    const cornerY = box.y;
    const bubble = document.createElementNS(SVG_NS, "g");
    bubble.setAttribute("class", "hardis-count-bubble");
    const pill = document.createElementNS(SVG_NS, "rect");
    pill.setAttribute("x", String(cornerX - width / 2));
    pill.setAttribute("y", String(cornerY - height / 2));
    pill.setAttribute("width", String(width));
    pill.setAttribute("height", String(height));
    pill.setAttribute("rx", String(height / 2));
    pill.setAttribute(
      "style",
      `fill:${pillFill};stroke:${pillStroke};stroke-width:${ringWidth}px;stroke-dasharray:none;filter:${shadow};`,
    );
    const text = document.createElementNS(SVG_NS, "text");
    text.setAttribute("x", String(cornerX));
    text.setAttribute("y", String(cornerY));
    text.setAttribute("text-anchor", "middle");
    text.setAttribute("dominant-baseline", "central");
    text.setAttribute(
      "style",
      `fill:${numColor};stroke:none;font-family:${fontFamily};font-size:${fontSize}px;font-weight:700;font-variant-numeric:tabular-nums;`,
    );
    text.textContent = count;
    bubble.appendChild(pill);
    bubble.appendChild(text);
    node.appendChild(bubble);
    // Optical centering: dominant-baseline centers the em box, not the digit
    // outlines. Measure the rendered glyphs and shift so the glyph bounding
    // box is exactly centered on the pill (both axes).
    try {
      const glyphBox = text.getBBox();
      if (glyphBox && glyphBox.height > 0) {
        const shiftY = cornerY - (glyphBox.y + glyphBox.height / 2);
        const shiftX = cornerX - (glyphBox.x + glyphBox.width / 2);
        text.setAttribute("y", String(cornerY + shiftY));
        text.setAttribute("x", String(cornerX + shiftX));
      }
    } catch (e) {
      // keep baseline-centered position
    }
  }

  // Draw the version chip of a versioned branch or of its org under the node. The chip travels
  // in the label inside a hidden ".hardis-node-version" marker (BranchStrategyMermaidBuilder):
  // the label clips what overflows it, so the chip is moved into a foreignObject of its own,
  // appended to the node group (a click on it still reaches the node, and the click handler
  // opens the Release version tab from its class). Drawn in SVG units, it scales with the labels.
  // Called again at each fit: the chip is measured again, it is only moved once.
  _drawNodeVersionChip(node) {
    let holder = node.querySelector(".hardis-node-version-box");
    const marker = node.querySelector(".hardis-node-version");
    if (!holder && !(marker && marker.firstElementChild)) {
      return;
    }
    const box = this._getNodeShapeBox(node);
    if (!box) {
      return;
    }
    if (!holder) {
      const SVG_NS = "http://www.w3.org/2000/svg";
      holder = document.createElementNS(SVG_NS, "foreignObject");
      holder.setAttribute("class", "hardis-node-version-box");
      holder.setAttribute("style", "overflow:visible;");
      const created = document.createElement("div");
      created.setAttribute(
        "style",
        "display:inline-flex;white-space:nowrap;line-height:normal;",
      );
      created.appendChild(marker.firstElementChild);
      holder.appendChild(created);
      node.appendChild(holder);
      marker.remove();
    }
    // Sized to the chip once it is laid out, centered under the shape
    holder.setAttribute("width", "400");
    holder.setAttribute("height", "40");
    const wrapper = holder.firstElementChild;
    const width = Math.ceil(wrapper.offsetWidth) + 2;
    const height = Math.ceil(wrapper.offsetHeight) + 2;
    const gap = 4;
    holder.setAttribute("width", String(width));
    holder.setAttribute("height", String(height));
    holder.setAttribute("x", String(box.x + box.width / 2 - width / 2));
    holder.setAttribute("y", String(box.y + box.height + gap));
  }

  // Box of the shape of a pipeline node in SVG units, null when it cannot be measured
  _getNodeShapeBox(node) {
    const shape = node.querySelector("rect, polygon, path");
    if (!shape || typeof shape.getBBox !== "function") {
      return null;
    }
    try {
      return shape.getBBox();
    } catch (e) {
      return null;
    }
  }

  // ---- Pull Request view: one entry point, a way back, the explorer ----

  // Toolbar button: the modal with a lookup on top, and nothing below until a Pull Request is picked
  handleOpenExplorer() {
    // A Pull Request still being read must not replace the explorer when its answer arrives
    this._prViewRequestId += 1;
    this._stackPushedForRequest = false;
    this._clearStackOnAnswer = false;
    this._resetPromotionModalState();
    applyModalState(this, null);
    this.modalMode = "singlePR";
    this.explorerMode = true;
    this.prViewLoading = false;
    this.prViewPending = false;
    this.showPRModal = true;
    // The lookup only exists once the modal is rendered
    // eslint-disable-next-line @lwc/lwc/no-async-operation
    setTimeout(() => {
      const lookup = this.template.querySelector("s-pull-request-lookup");
      if (lookup) {
        lookup.focusInput();
      }
    }, 0);
  }

  /**
   * Every way to open one Pull Request goes through here: the My Pull Request card, the Open Pull
   * Requests tab, a feature branch of the diagram, the explorer, and any reference to a Pull
   * Request inside a window.
   * - pr: the Pull Request when the panel already holds it, else prNumber and it is read first
   * - keepStack: opened from a window that must be there again on the way back
   */
  openPullRequestView({
    pr = null,
    prNumber = null,
    tab = null,
    keepStack = false,
  }) {
    const number = pr?.number ?? prNumber;
    if (!pr && !(number > 0)) {
      return;
    }
    const current = this.modalPullRequests[0];
    if (
      this.showPRModal &&
      this.modalMode === "singlePR" &&
      current &&
      current.number === number &&
      number > 0
    ) {
      // Already on screen: only the tab asked for changes, whether it came with this call or
      // was set aside by a deep link
      const wantedTab = tab || this._nextModalTab;
      this._nextModalTab = null;
      if (wantedTab && this.prViewPending) {
        // The window is there but the Pull Request is still being read: its tabs do not exist
        // yet, so the tab is kept for the answer
        this._nextModalTab = wantedTab;
        return;
      }
      if (wantedTab) {
        this._showModalTab(wantedTab);
      }
      return;
    }
    // A request still on its way is replaced: the window it had put aside is not put aside twice
    if (this._stackPushedForRequest) {
      this._modalStack = this._modalStack.slice(0, -1);
    }
    this._stackPushedForRequest = false;
    if (
      this.showPRModal &&
      keepStack &&
      !this.prViewPending &&
      this.modalPullRequests.length > 0
    ) {
      this._modalStack = [
        ...this._modalStack,
        { label: this.modalCrumbLabel, state: captureModalState(this) },
      ];
      this._stackPushedForRequest = true;
    }
    // The breadcrumb is only emptied once the Pull Request is there: a number that does not
    // exist leaves the window on screen with its way back
    this._clearStackOnAnswer = !keepStack;
    if (tab) {
      this._nextModalTab = tab;
    }
    // Nothing on screen yet: the window opens with the click, not with the answer, which can
    // take seconds when the git provider is slow
    if (!this.showPRModal || this.prViewPending) {
      this._openPendingPullRequestWindow(pr, number);
    }
    this.prViewLoading = true;
    this._prViewRequestId += 1;
    window.sendMessageToVSCode({
      type: "getPrInfoForModal",
      data: {
        requestId: this._prViewRequestId,
        ...(pr
          ? { pullRequest: JSON.parse(JSON.stringify(pr)) }
          : { prNumber: number }),
      },
    });
  }

  // The window of a Pull Request that is still being read: its title and its header come from
  // what the panel already holds, a spinner stands where the tabs will be
  _openPendingPullRequestWindow(pr, number) {
    applyModalState(this, null);
    this.modalMode = "singlePR";
    this.modalBranchName = pr?.sourceBranch || "";
    this.modalPullRequests = this._mapPrsWithIcons([
      pr || { number, title: "" },
    ]);
    this.pendingHasPullRequest = !!pr;
    this.prViewPending = true;
    this.showPRModal = true;
  }

  get showPendingPullRequestHeader() {
    return (
      this.prViewPending &&
      this.prViewLoading &&
      this.pendingHasPullRequest &&
      this.isSinglePRMode
    );
  }

  // Name of the window currently shown, as the breadcrumb will call it once it is left
  get modalCrumbLabel() {
    if (this.modalMode === "singlePR") {
      const pr = this.modalPullRequests[0];
      return pr && pr.number > 0 ? `#${pr.number}` : this.modalTitle;
    }
    return `${this.modalTitlePrefix} ${this.modalBranchName} (${this.modalPrCount})`;
  }

  get modalHasBack() {
    return this._modalStack.length > 0;
  }

  get modalBreadcrumb() {
    return this._modalStack.map((entry, index) => ({
      key: `crumb-${index}`,
      index,
      label: entry.label,
      title: this.t("prViewBackTo", { label: entry.label }),
    }));
  }

  // Back to a window of the breadcrumb, as it was left: nothing is read again
  handleModalBack(event) {
    this._goBackTo(parseInt(event.currentTarget.dataset.index, 10));
  }

  // Previous button: the window shown just before this one
  handleModalPrevious() {
    this._goBackTo(this._modalStack.length - 1);
  }

  get previousTitle() {
    const entry = this._modalStack[this._modalStack.length - 1];
    return entry ? this.t("prViewBackTo", { label: entry.label }) : "";
  }

  _goBackTo(index) {
    const entry = this._modalStack[index];
    if (!entry) {
      return;
    }
    this._modalStack = this._modalStack.slice(0, index);
    this._stackPushedForRequest = false;
    this._clearStackOnAnswer = false;
    // A Pull Request still being read must not replace the window the user came back to
    this._prViewRequestId += 1;
    this.prViewLoading = false;
    applyModalState(this, entry.state);
    // The release versions may have arrived or changed while this window was set aside
    if (this.modalReleaseVersion) {
      this.modalReleaseVersion = this._releaseVersionOfBranch(
        this.modalBranchName,
      );
    }
    // Answers on their way belong to the window that was just left: none is waited for, and
    // what the restored window still misses is asked again
    resetModalLoadingFlags(this);
    this.actionStatusRequestId += 1;
    // A Pull Request without any action still waits for the comments of its tabs: left before
    // they arrived, it would wait for an answer that was dropped
    const missesWorkflows =
      this.modalMode === "singlePR" &&
      this.modalWorkflows === null &&
      this.workflowPrNumbers.length > 0;
    if (
      missesWorkflows ||
      (this.modalActions.length > 0 &&
        (this.modalActionStatuses === null ||
          (this.promotionMode && !this.actionForecast)))
    ) {
      this._requestActionStatuses();
    }
    if (this.modalIsTopBranch && this.modalGoLives.length === 0) {
      this._loadGoLives(this.modalBranchName);
    }
    this._requestTicketDetails(this.modalPullRequests);
    this._requestRunningJobs();
    if (this.isSinglePRMode && this.externalTestGates === null) {
      this._requestExternalTestGates();
    } else if (this.showExternalTestsTab && this.externalTestCheck === null) {
      this._requestExternalTestCheck(false);
    }
    this._showModalTab(entry.state.modalActiveTabValue);
  }

  // The tab the user is on, recorded so a window comes back on it
  handleModalTabActive(event) {
    const value = event.target?.value;
    if (value) {
      this.modalActiveTabValue = value;
      this._followSearchToTab(value);
      if (value === "releaseVersion") {
        this._requestReleaseVersions();
      }
    }
  }

  // Search of a Pull Request: the description (General) and the comments of the Validation,
  // Code Quality and Deployment tabs. Its bar takes room: it stays closed until Ctrl+F or the
  // search button of the header opens it
  get canSearchModal() {
    return this.showPRModal && this.showModalTabs && this.isSinglePRMode;
  }

  get showModalSearch() {
    return this.canSearchModal && this.modalSearchOpen;
  }

  get modalSearchToggleTitle() {
    return this.modalSearchOpen
      ? this.i18n.prSearchClose
      : this.i18n.prSearchOpen;
  }

  get modalSearchTotal() {
    return this._modalSearchCounts().reduce((sum, tab) => sum + tab.count, 0);
  }

  get modalSearchPositionLabel() {
    if (!this.modalSearchQuery) {
      return "";
    }
    const total = this.modalSearchTotal;
    if (total === 0) {
      return this.i18n.prSearchNoMatch;
    }
    return this.t("prSearchPosition", {
      current: this._clampedSearchIndex() + 1,
      total,
    });
  }

  get modalSearchNavigationDisabled() {
    return this.modalSearchTotal === 0;
  }

  get generalTabLabel() {
    return this._searchTabLabel("general", this.i18n.prGeneralTab);
  }

  get validationTabLabel() {
    return this._searchTabLabel("validation", this.i18n.journeyValidation);
  }

  get megaLinterTabLabel() {
    return this._searchTabLabel("megalinter", this.i18n.prCodeQualityTab);
  }

  get deploymentTabLabel() {
    return this._searchTabLabel(
      "deployment",
      this.i18n.workflowDeploymentNoBranch,
    );
  }

  get generalActiveMatch() {
    return this._activeMatchOf("general");
  }

  get validationActiveMatch() {
    return this._activeMatchOf("validation");
  }

  get megaLinterActiveMatch() {
    return this._activeMatchOf("megalinter");
  }

  get deploymentActiveMatch() {
    return this._activeMatchOf("deployment");
  }

  // Searched once the typing pauses: a key typed does not search every comment again
  handleModalSearchChange(event) {
    this.modalSearchInput = String(event.detail?.value ?? "");
    clearTimeout(this._searchDebounce);
    this._searchDebounce = null;
    if (!normalizeSearchQuery(this.modalSearchInput)) {
      this._applyModalSearch();
      return;
    }
    // eslint-disable-next-line @lwc/lwc/no-async-operation
    this._searchDebounce = setTimeout(() => {
      this._searchDebounce = null;
      this._applyModalSearch();
    }, 200);
  }

  // Enter: next match, Shift+Enter: previous one, Escape: clears the search
  handleModalSearchKeydown(event) {
    if (event.key === "Enter") {
      event.preventDefault();
      // Typed and not searched yet: Enter shows the first match before moving on
      if (this._flushModalSearch()) {
        this._goToSearchMatch(this._clampedSearchIndex());
        return;
      }
      this._moveModalSearch(event.shiftKey ? -1 : 1);
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      this._closeModalSearch();
    }
  }

  // The search button of the header: opens the bar, or closes it with its search
  handleModalSearchToggle() {
    if (this.modalSearchOpen) {
      this._closeModalSearch();
      return;
    }
    this._openModalSearch();
  }

  handleModalSearchClose() {
    this._closeModalSearch();
  }

  handleModalSearchNext() {
    this._flushModalSearch();
    this._moveModalSearch(1);
  }

  handleModalSearchPrevious() {
    this._flushModalSearch();
    this._moveModalSearch(-1);
  }

  handleModalSearchFilterToggle() {
    this.modalSearchFilter = !this.modalSearchFilter;
  }

  // lightning-tabset only follows a change of its active tab once its tabs are rendered: the
  // value is cleared, then set again after the render
  _showModalTab(value) {
    this.modalActiveTabValue = "";
    // eslint-disable-next-line @lwc/lwc/no-async-operation
    setTimeout(() => {
      this.modalActiveTabValue = value || "";
    }, 0);
  }

  // A tab opened by hand shows its own first match, unless it already holds the current one
  _followSearchToTab(value) {
    if (!this.modalSearchQuery) {
      return;
    }
    const counts = this._modalSearchCounts();
    const current = locateMatch(this._clampedSearchIndex(), counts);
    if (current && current.key === value) {
      return;
    }
    const first = firstMatchOf(value, counts);
    if (first >= 0) {
      this.modalSearchIndex = first;
    }
  }

  // The matches of each tab, counted again only when the search or a text changes
  _modalSearchCounts() {
    const query = this.isSinglePRMode ? this.modalSearchQuery : "";
    const description = this.singlePullRequestDescription;
    const workflows = this.showWorkflowsTab ? this.modalWorkflows : null;
    const memo = this._searchCountsMemo;
    if (
      !memo.counts ||
      memo.query !== query ||
      memo.description !== description ||
      memo.workflows !== workflows
    ) {
      memo.query = query;
      memo.description = description;
      memo.workflows = workflows;
      memo.counts = query
        ? this._searchTabs().map((tab) => ({
            key: tab.key,
            count: tab.markdowns.reduce(
              (sum, markdown) => sum + countMarkdownMatches(markdown, query),
              0,
            ),
          }))
        : [];
    }
    return memo.counts;
  }

  // The tabs the search covers, in the order they are shown, with the markdown each one renders
  _searchTabs() {
    const tabs = [
      { key: "general", markdowns: [this.singlePullRequestDescription] },
    ];
    if (this.showWorkflowsTab) {
      const bodies = (runs) => runs.map((run) => run.body || "");
      tabs.push(
        { key: "validation", markdowns: bodies(this.modalValidationRuns) },
        { key: "megalinter", markdowns: bodies(this.modalMegaLinterRuns) },
        { key: "deployment", markdowns: bodies(this.modalDeploymentRuns) },
      );
    }
    return tabs;
  }

  // The current match, kept in range when the comments change under it
  _clampedSearchIndex() {
    const total = this.modalSearchTotal;
    if (total === 0) {
      return 0;
    }
    return Math.min(Math.max(this.modalSearchIndex, 0), total - 1);
  }

  _searchTabLabel(key, label) {
    const tab = this._modalSearchCounts().find((entry) => entry.key === key);
    if (!tab || tab.count === 0) {
      return label;
    }
    return this.t("prSearchTabCount", { label, count: tab.count });
  }

  _activeMatchOf(key) {
    if (!this.modalSearchQuery) {
      return -1;
    }
    const current = locateMatch(
      this._clampedSearchIndex(),
      this._modalSearchCounts(),
    );
    return current && current.key === key ? current.local : -1;
  }

  // Searches now what was typed, and puts the current match on the first one of the tab shown,
  // or on the first one at all: typing never switches tabs. True when the search changed.
  _applyModalSearch() {
    const query = normalizeSearchQuery(this.modalSearchInput);
    if (query === this.modalSearchQuery) {
      return false;
    }
    this.modalSearchQuery = query;
    const first = firstMatchOf(
      this.modalActiveTabValue,
      this._modalSearchCounts(),
    );
    this.modalSearchIndex = first >= 0 ? first : 0;
    return true;
  }

  // Applies a search still waiting for the typing to pause. True when the search changed.
  _flushModalSearch() {
    if (!this._searchDebounce) {
      return false;
    }
    clearTimeout(this._searchDebounce);
    this._searchDebounce = null;
    return this._applyModalSearch();
  }

  _moveModalSearch(delta) {
    const total = this.modalSearchTotal;
    if (total === 0) {
      return;
    }
    this._goToSearchMatch(stepMatch(this._clampedSearchIndex(), total, delta));
  }

  // Shows a match, switching to its tab: the tabs are rendered, so the tabset follows at once
  _goToSearchMatch(index) {
    this.modalSearchIndex = index;
    const target = locateMatch(index, this._modalSearchCounts());
    if (target && target.key !== this.modalActiveTabValue) {
      this.modalActiveTabValue = target.key;
    }
  }

  _clearModalSearch() {
    clearTimeout(this._searchDebounce);
    this._searchDebounce = null;
    this.modalSearchInput = "";
    this.modalSearchQuery = "";
    this.modalSearchIndex = 0;
  }

  // Opens the bar and puts the cursor in it, once it is rendered
  _openModalSearch() {
    this.modalSearchOpen = true;
    // eslint-disable-next-line @lwc/lwc/no-async-operation
    setTimeout(() => {
      const input = this.template.querySelector(".pr-search-input");
      if (input) {
        input.focus();
      }
    }, 0);
  }

  // Nothing searched, nothing highlighted, and the room of the bar given back
  _closeModalSearch() {
    this._clearModalSearch();
    this.modalSearchOpen = false;
  }

  // Ctrl+F (Cmd+F on macOS) while a Pull Request is shown: its search bar, not the find bar of
  // VS Code, which also searches the pipeline behind the window and only the tab shown
  _handleSearchShortcut(event) {
    if (
      !(event.ctrlKey || event.metaKey) ||
      event.altKey ||
      event.shiftKey ||
      String(event.key).toLowerCase() !== "f" ||
      !this.canSearchModal
    ) {
      return;
    }
    event.preventDefault();
    event.stopImmediatePropagation();
    this._openModalSearch();
  }

  get showExplorerLookup() {
    return this.explorerMode;
  }

  // Explorer just opened: no Pull Request picked yet
  get showExplorerEmpty() {
    return (
      this.explorerMode &&
      this.modalPullRequests.length === 0 &&
      !this.prViewLoading
    );
  }

  get showModalTabs() {
    return !this.showExplorerEmpty && !this.prViewLoading;
  }

  // Everything the panel already holds: the open Pull Requests and the windows of the branches
  get lookupLoadedPullRequests() {
    const all = [...(this.openPullRequests || [])];
    for (const prs of this.branchPullRequestsMap.values()) {
      all.push(...(prs || []));
    }
    return all;
  }

  handleLookupSearch(event) {
    window.sendMessageToVSCode({
      type: "searchPullRequests",
      data: {
        query: event.detail.query,
        requestId: event.detail.requestId,
      },
    });
  }

  handleReturnSearchPullRequests(data) {
    const lookup = this.template.querySelector("s-pull-request-lookup");
    if (lookup && data) {
      lookup.setRemoteResults(data.requestId, data);
    }
  }

  handleLookupSelect(event) {
    this.openPullRequestView({
      pr: event.detail.pullRequest,
      prNumber: event.detail.prNumber,
    });
  }

  // A reference to a Pull Request inside a window (ticket, workflow run, journey step)
  handleOpenPullRequestRef(event) {
    this.openPullRequestView({
      prNumber: event.detail.prNumber,
      keepStack: true,
    });
  }

  // Number or title of a row of the Pull Requests tab of a window
  handleModalPrRowAction(event) {
    const row = event.detail.row;
    if (event.detail.action?.name !== "view_pr" || !row) {
      return;
    }
    if (row.number > 0 && row.title !== undefined) {
      this.openPullRequestView({ pr: row, keepStack: true });
    } else if (row.prNumber > 0) {
      this.openPullRequestView({ prNumber: row.prNumber, keepStack: true });
    }
  }

  // Header of a group of the Deployment Actions tab
  handleActionGroupPrClick(event) {
    event.preventDefault();
    const prNumber = parseInt(event.currentTarget.dataset.prNumber, 10);
    if (prNumber > 0) {
      this.openPullRequestView({ prNumber, keepStack: true });
    }
  }

  // The Pull Request pills of the diagram open the Pull Request in the panel. Ctrl or Cmd click
  // keeps opening it on the git provider.
  _bindPullRequestPills(mermaidSvg) {
    const byUrl = new Map();
    for (const pr of this.lookupLoadedPullRequests) {
      if (pr && pr.webUrl && pr.number > 0) {
        byUrl.set(pr.webUrl, pr);
      }
    }
    for (const link of mermaidSvg.querySelectorAll("a[href]")) {
      const pr = byUrl.get(link.getAttribute("href"));
      if (!pr) {
        continue;
      }
      link.addEventListener("click", (event) => {
        if (event.ctrlKey || event.metaKey) {
          return;
        }
        event.preventDefault();
        event.stopPropagation();
        // The diagram was dragged by this pill: the click that ends the drag opens nothing
        if (this._suppressNextMermaidClick) {
          this._suppressNextMermaidClick = false;
          return;
        }
        this.openPullRequestView({ pr });
      });
    }
  }

  // The Pull Request of the checked out branch, or the draft of a branch without one: the only
  // ones whose actions file belongs to the branch it is written in
  get isOwnPullRequest() {
    const pr = this.modalPullRequests[0];
    if (!pr) {
      return false;
    }
    return (
      pr.number === -1 || pr.number === this.currentBranchPullRequest?.number
    );
  }

  get showNotOwnPrNote() {
    return (
      this.isSinglePRMode &&
      !this.modalIsMajorPr &&
      !this.isOwnPullRequest &&
      !this.modalActionsFromBranch
    );
  }

  // The actions file of the Pull Request is not in the checked out branch: its actions and test
  // classes were read from the branch that holds it, and can only be changed from there
  get modalActionsFromBranch() {
    const pr = this.modalPullRequests[0];
    return (
      this.modalMode === "singlePR" &&
      !this.modalIsMajorPr &&
      ["branch", "unreadable"].includes(pr?.deploymentActionsSource)
    );
  }

  get modalActionsReadOnly() {
    return this.modalActionsAggregated || this.modalActionsFromBranch;
  }

  get canEditApexTestsOfPr() {
    return !this.modalActionsFromBranch;
  }

  // Any window whose rows were read from another branch than the checked out one: those rows
  // lose Retry, Move and Mark as done in another org, so the tab says why
  get showActionsFromBranchNote() {
    return (
      this.modalActionsFromBranch ||
      (this.modalActions || []).some((row) => row.outOfCheckout)
    );
  }

  // The Deployment Actions tab names what checking out unlocks, since Retry is hidden until then
  get actionsFromBranchNote() {
    if (this.modalActionsFromBranch) {
      return this._fromBranchNote("prViewActionsFromBranchToRetry");
    }
    return this.t("prViewActionsFromBranchToRetry", {
      branch: this.modalBranchName,
    });
  }

  get apexTestsFromBranchNote() {
    return this._fromBranchNote("prViewActionsFromBranch");
  }

  // Shown while the test classes of such a Pull Request are being edited, never while reading
  get showNotOwnPrEditNote() {
    return this.showNotOwnPrNote && this.isApexTestsEditMode;
  }

  // Sent with a change of such a Pull Request, so the extension warns once it is written
  get notOwnPrWarning() {
    if (!this.showNotOwnPrNote) {
      return "";
    }
    return [this.notOwnPrNote, this.alreadyDoneNote].filter(Boolean).join(" ");
  }

  get notOwnPrNote() {
    const branch = this.modalCheckout?.branch || "";
    return branch
      ? this.t("prViewNotYourBranch", { prLabel: this.prLabel, branch })
      : this.t("prViewNotYourBranchNoName", { prLabel: this.prLabel });
  }

  // On a story already deployed, a changed action does not run again where it is done
  get alreadyDoneNote() {
    const pr = this.modalPullRequests[0];
    if (!this.showNotOwnPrNote || !pr || pr.state !== "merged") {
      return "";
    }
    const entries = this.modalActionStatuses?.[String(pr.number)] || [];
    const orgs = [
      ...new Set(
        entries
          .filter((entry) => entry.status === "success")
          .map((entry) => entry.orgBranch)
          .filter(
            (orgBranch) => orgBranch && orgBranch !== DEV_SANDBOXES_BRANCH,
          ),
      ),
    ];
    return orgs.length > 0
      ? this.t("prViewAlreadyDoneIn", { orgs: orgs.join(", ") })
      : "";
  }

  get showCheckoutBehindNote() {
    return this.isSinglePRMode && this.modalCheckout?.behindOrigin === true;
  }

  get checkoutBehindNote() {
    return this.t("prViewCheckoutBehind", {
      branch: this.modalCheckout?.branch || "",
    });
  }

  get singlePullRequest() {
    return this.isSinglePRMode ? this.modalPullRequests[0] : null;
  }

  get singlePullRequestNumber() {
    return this.singlePullRequest?.number;
  }

  // Where the Pull Request stands in the pipeline, from what the panel already knows
  get modalJourney() {
    const pr = this.singlePullRequest;
    if (!pr) {
      return [];
    }
    // The header and the getters of three tabs read it at every render: built once for the same
    // inputs, and never kept past the current turn, since some of them are changed in place
    const inputs = [
      pr,
      this.pipelineData,
      this.branchPullRequestsMap,
      this.openPullRequests,
      this.modalActionStatuses,
      this.modalWorkflows,
      this.modalRunningJobs,
    ];
    const memo = this._journeyMemo;
    if (
      memo?.inputs &&
      inputs.every((input, index) => input === memo.inputs[index])
    ) {
      return memo.journey;
    }
    const windows = {};
    for (const [branch, prs] of this.branchPullRequestsMap) {
      windows[branch] = (prs || [])
        .filter((item) => item.promotedAway !== true)
        .map((item) => item.number);
    }
    const journey = buildPullRequestJourney({
      pr,
      orgs: this.pipelineData?.orgs || [],
      windows,
      statuses: this.modalActionStatuses?.[String(pr.number)] || [],
      workflows: this.modalWorkflows || [],
      runningJobs: this.modalRunningJobs,
      vehicles: this._journeyVehicles(),
      arrivals: this._journeyArrivals(),
    });
    if (memo) {
      memo.inputs = inputs;
      memo.journey = journey;
      memo.rows = null;
      if (!memo.clearing) {
        memo.clearing = true;
        Promise.resolve().then(() => {
          memo.inputs = null;
          memo.clearing = false;
        });
      }
    }
    return journey;
  }

  // When something was merged into each major branch since its last promotion: a deployment
  // that runs after a later merge is not the one of the Pull Request shown
  _journeyArrivals() {
    const arrivals = {};
    for (const [branch, prs] of this.branchPullRequestsMap) {
      arrivals[branch] = (prs || [])
        .filter((item) => item?.targetBranch === branch && item.mergeDate)
        .map((item) => ({ number: item.number, date: item.mergeDate }));
    }
    return arrivals;
  }

  // The promotions and the merges between two major branches the panel holds, open or merged:
  // the journey names the one that carried the story to each branch, or that will
  _journeyVehicles() {
    const byNumber = new Map();
    const lists = [
      ...this.branchPullRequestsMap.values(),
      this.openPullRequests || [],
    ];
    for (const list of lists) {
      for (const item of list || []) {
        if (
          item?.number > 0 &&
          !byNumber.has(item.number) &&
          this._isPromotionOrMajorPr(item)
        ) {
          byNumber.set(item.number, item);
        }
      }
    }
    return [...byNumber.values()];
  }

  // The jobs still going on, by tab: shown above what the comments of the Pull Request report
  get modalRunningJobRows() {
    const journey = this.modalJourney;
    const memo = this._journeyMemo;
    if (memo?.journey !== journey) {
      return runningJobRows(journey);
    }
    if (!memo.rows) {
      memo.rows = runningJobRows(journey);
    }
    return memo.rows;
  }

  get modalValidationRunningJobs() {
    return this.modalRunningJobRows.validation;
  }

  get modalMegaLinterRunningJobs() {
    return this.modalRunningJobRows.megalinter;
  }

  get modalDeploymentRunningJobs() {
    return this.modalRunningJobRows.deployment;
  }

  // A tab holding a job that is going on says so next to its name, whichever tab is open
  _runningTabIcon(jobs) {
    return jobs.length > 0 ? "utility:spinner" : null;
  }

  get validationTabEndIcon() {
    return this._runningTabIcon(this.modalValidationRunningJobs);
  }

  get megaLinterTabEndIcon() {
    return this._runningTabIcon(this.modalMegaLinterRunningJobs);
  }

  get deploymentTabEndIcon() {
    return this._runningTabIcon(this.modalDeploymentRunningJobs);
  }

  // Asks the git provider which jobs are not over: the checks of an open Pull Request, the
  // deployments of the branches a merged one goes through. Asked again on a timer while the
  // window is open, so a job shows when it starts and leaves when it ends.
  _requestRunningJobs() {
    this._stopRunningJobsPoll();
    // Not asked of showPRModal: a Pull Request opened by a link is asked for before its window
    // is shown. A closed window has no Pull Request left.
    const pr = this.singlePullRequest;
    if (
      !pr ||
      !(pr.number > 0) ||
      !this.gitAuthenticated ||
      this.explorerMode
    ) {
      return;
    }
    const state = lookupState(pr);
    const vehicle = pr.isPromotion === true || pr.isMajorToMajor === true;
    const branches =
      state === "merged"
        ? journeyBranchPath(
            this.pipelineData?.orgs || [],
            pr.targetBranch,
          ).slice(0, vehicle ? 1 : undefined)
        : [];
    if (state !== "open" && branches.length === 0) {
      return;
    }
    this._runningJobsRequestId += 1;
    window.sendMessageToVSCode({
      type: "loadPullRequestRunningJobs",
      data: {
        prNumber: pr.number,
        open: state === "open",
        branches,
        requestId: this._runningJobsRequestId,
      },
    });
  }

  handleReturnPullRequestRunningJobs(data) {
    const pr = this.singlePullRequest;
    if (
      !data ||
      data.requestId !== this._runningJobsRequestId ||
      !pr ||
      pr.number !== data.prNumber
    ) {
      return;
    }
    // What the git provider could not answer (null) keeps what the window showed: an error is
    // not a job that ended. Not for ever: after a few answers in a row it is taken as empty.
    const previous = this.modalRunningJobs;
    const answered = data.branches || {};
    const unknown =
      data.pullRequest === null ||
      Object.values(answered).some((jobs) => jobs === null);
    this._runningJobsUnknownCount = unknown
      ? (this._runningJobsUnknownCount || 0) + 1
      : 0;
    const keep = this._runningJobsUnknownCount <= RUNNING_JOBS_MAX_UNKNOWN;
    const listOf = (jobs, kept) =>
      Array.isArray(jobs) ? jobs : keep && Array.isArray(kept) ? kept : [];
    const branches = {};
    for (const [branch, jobs] of Object.entries(answered)) {
      const list = listOf(jobs, previous?.branches?.[branch]);
      if (list.length > 0) {
        branches[branch] = list;
      }
    }
    const next = {
      pullRequest: listOf(data.pullRequest, previous?.pullRequest),
      branches,
    };
    const entriesOf = (jobs) =>
      jobs
        ? [
            ...(jobs.pullRequest || []).map((job) => ({ scope: "", job })),
            ...Object.entries(jobs.branches || {}).flatMap(([scope, list]) =>
              list.map((job) => ({ scope, job })),
            ),
          ]
        : [];
    const after = entriesOf(next);
    // A job is gone when its address is. Not when its pipeline was listed as a whole and now
    // gives its jobs: the address changed and nothing ended.
    const ended = entriesOf(previous).some(
      ({ scope, job }) =>
        !after.some(
          (other) =>
            other.scope === scope &&
            other.job.kind === job.kind &&
            ((other.job.webUrl || other.job.name) ===
              (job.webUrl || job.name) ||
              (!job.parentName && !!other.job.parentName)),
        ),
    );
    this.modalRunningJobs = next;
    // A job that was going on and no longer is has posted its comment: read the comments again,
    // keeping on screen what is already there
    if (ended) {
      // A job run again keeps its link on some providers: its duration is asked again
      this._jobDurationsStale = true;
      this._requestActionStatuses({ refresh: true });
    }
    this._runningJobsTimer = setTimeout(
      () => {
        this._runningJobsTimer = null;
        // Nothing is asked for a panel nobody looks at: the next look asks again
        if (document.hidden) {
          this._runningJobsPaused = true;
          return;
        }
        this._requestRunningJobs();
      },
      after.length > 0
        ? RUNNING_JOBS_POLL_ACTIVE_MS
        : RUNNING_JOBS_POLL_IDLE_MS,
    );
  }

  _stopRunningJobsPoll() {
    this._runningJobsPaused = false;
    if (this._runningJobsTimer) {
      clearTimeout(this._runningJobsTimer);
      this._runningJobsTimer = null;
    }
  }

  // The Validation, Deployment and MegaLinter tabs show the comments of the Pull Request itself,
  // never the ones of a Pull Request that carried it to another branch
  get workflowPrNumbers() {
    const pr = this.singlePullRequest;
    return pr && pr.number > 0 ? [pr.number] : [];
  }

  get showWorkflowsTab() {
    return (
      this.isSinglePRMode &&
      this.workflowPrNumbers.length > 0 &&
      !this.workflowsUnavailable
    );
  }

  get workflowsLoading() {
    return this.modalWorkflows === null;
  }

  _workflowRunsOfKind(kind) {
    return (this.modalWorkflows || []).filter((run) => run.kind === kind);
  }

  get modalValidationRuns() {
    return this._workflowRunsOfKind("validation");
  }

  get modalDeploymentRuns() {
    return this._workflowRunsOfKind("deployment");
  }

  get modalMegaLinterRuns() {
    return this._workflowRunsOfKind("megalinter");
  }

  get noValidationLabel() {
    return this.t("workflowNoValidation", { prLabel: this.prLabel });
  }

  get noDeploymentLabel() {
    return this.t("workflowNoDeployment", { prLabel: this.prLabel });
  }

  get noMegaLinterLabel() {
    return this.t("workflowNoMegaLinter", { prLabel: this.prLabel });
  }

  // General tab: the description of the Pull Request, as written on the git provider, without
  // the line sfdx-hardis adds to jump to its comments: the tabs of this window replace it
  get singlePullRequestDescription() {
    return String(this.singlePullRequest?.description || "")
      .replace(
        /<!-- sfdx-hardis nav-start -->[\s\S]*?<!-- sfdx-hardis nav-end -->/g,
        "",
      )
      .trim();
  }

  // The outcome of the validation and of the deployments is still being read
  get journeyLoading() {
    return (
      this.workflowPrNumbers.length > 0 &&
      !this.workflowsUnavailable &&
      this.modalWorkflows === null
    );
  }

  // Subject, status and assignee of the tickets are read when a window shows them, not with the
  // diagram: one call to the ticketing tool per ticket is too slow to wait for on every load
  _requestTicketDetails(pullRequests) {
    this._ticketSourcePrs = Array.isArray(pullRequests) ? pullRequests : [];
    const pending = new Map();
    for (const pr of this._ticketSourcePrs) {
      for (const ticket of pr.relatedTickets || []) {
        if (ticket?.id && ticket.detailsLoaded !== true && !ticket.subject) {
          pending.set(ticket.id, ticket);
        }
      }
    }
    // An answer on its way belongs to the window shown before
    this._ticketDetailsRequestId += 1;
    this._ticketRequestedIds = [...pending.keys()];
    if (!this.ticketAuthenticated || pending.size === 0) {
      this.ticketDetailsLoading = false;
      return;
    }
    this.ticketDetailsLoading = true;
    window.sendMessageToVSCode({
      type: "loadTicketDetails",
      data: {
        requestId: this._ticketDetailsRequestId,
        tickets: JSON.parse(JSON.stringify([...pending.values()])),
      },
    });
  }

  handleReturnTicketDetails(data) {
    if (!data || data.requestId !== this._ticketDetailsRequestId) {
      return;
    }
    this.ticketDetailsLoading = false;
    const detailsById = new Map(
      (data.tickets || []).map((ticket) => [ticket.id, ticket]),
    );
    const requested = new Set(this._ticketRequestedIds);
    // The same ticket object is listed by every window that names it: completed once, it is
    // complete everywhere, and it is not asked again in this session
    for (const pr of [
      ...this._ticketSourcePrs,
      ...this.lookupLoadedPullRequests,
    ]) {
      for (const ticket of pr.relatedTickets || []) {
        if (!ticket || !requested.has(ticket.id)) {
          continue;
        }
        const details = detailsById.get(ticket.id);
        // A ticket that came back without details is asked again next time
        if (details && details.subject) {
          Object.assign(ticket, details, { detailsLoaded: true });
        }
      }
    }
    this.modalTickets = this._aggregateTicketsFromPRs(this._ticketSourcePrs);
  }

  get noDescriptionLabel() {
    return this.t("prNoDescription", { prLabel: this.prLabel });
  }

  get showTicketPullRequests() {
    return this.modalMode !== "singlePR";
  }

  handleClosePRModal() {
    // Opened from another window (a list of Pull Requests, another Pull Request): closing it
    // brings that window back, as the Previous button does
    if (this._modalStack.length > 0) {
      this._goBackTo(this._modalStack.length - 1);
      return;
    }
    this.showPRModal = false;
    this._stopRunningJobsPoll();
    this._runningJobsRequestId += 1;
    this._resetPromotionModalState();
    // Every field of the modal goes back to its default: see MODAL_STATE_DEFAULTS
    applyModalState(this, null);
    resetModalLoadingFlags(this);
    this.explorerMode = false;
    this.prViewLoading = false;
    this.prViewPending = false;
    // A Pull Request still being read must not open the window again
    this._prViewRequestId += 1;
    this._clearStackOnAnswer = false;
    this._goLivesRequestId = null;
    this._goLivePrsRequestId = null;
  }

  handlePRRowAction(event) {
    const action = event.detail.action;
    const row = event.detail.row;

    if (action.name === "view_pr" && row) {
      // Find the full PR object
      const pr = this.openPullRequests.find((p) => p.id === row.id);
      if (pr) {
        this.openPullRequestView({ pr });
      }
    }
  }

  handleOpenCurrentPR() {
    if (this.currentBranchPullRequest) {
      // Open modal in singlePR mode with current branch PR
      this.showSinglePRModal(this.currentBranchPullRequest);
    }
  }

  handleOpenAutoFixPR() {
    if (!this.autoFixPullRequest?.webUrl) {
      return;
    }
    window.sendMessageToVSCode({
      type: "openExternal",
      data: { url: this.autoFixPullRequest.webUrl },
    });
  }

  showSinglePRModal(pr) {
    this.openPullRequestView({ pr });
  }

  handleReturnGetPrInfoForModal(pr) {
    // The answer to a request that was replaced, or whose window was closed or left
    if (pr?.requestId && pr.requestId !== this._prViewRequestId) {
      return;
    }
    // The extension answers { notFound } when it has no Pull Request to show
    if (pr?.notFound === true) {
      pr = null;
    }
    this.prViewLoading = false;
    const openedByClick = this.prViewPending;
    this.prViewPending = false;
    if (!pr) {
      // The backend request failed (no git provider / error): the modal will not
      // open, so drop the tab a deep link may have requested instead of letting
      // it leak into the next successful modal open.
      this._nextModalTab = null;
      // The window opened by the click has nothing to show
      if (openedByClick) {
        this.handleClosePRModal();
        return;
      }
      // The window that was left for this Pull Request is still the one on screen
      if (this._stackPushedForRequest) {
        this._modalStack = this._modalStack.slice(0, -1);
        this._stackPushedForRequest = false;
      }
      return;
    }
    this._stackPushedForRequest = false;
    if (this._clearStackOnAnswer) {
      this._modalStack = [];
      this._clearStackOnAnswer = false;
    }
    // Nothing of the window shown before (branch window, another Pull Request) must remain
    applyModalState(this, null);
    this.modalCheckout = pr.checkout || null;
    this.modalMode = "singlePR";
    this.modalBranchName = pr.sourceBranch || "";
    this.showJobStatusColumn = true;
    // Single PR details are enriched with tickets / deployment actions, so keep
    // those tabs visible.
    this.isFeaturePrModal = false;
    // A promotion Pull Request (promotion/ branch declaring the stories it carries) is
    // read-only like a Pull Request between two major branches
    this.modalIsPromotionPr = pr.isPromotion === true;
    this.modalPromotionUnresolved = Array.isArray(
      pr.unresolvedPromotionPullRequests,
    )
      ? pr.unresolvedPromotionPullRequests
      : [];
    this.modalIsMajorPr = pr.isMajorToMajor === true || this.modalIsPromotionPr;
    // Map through icons so the job status column (statusPill) is populated.
    this.modalPullRequests = this._mapPrsWithIcons([pr]);

    // Aggregate tickets from this single PR
    this.modalTickets = this._aggregateTicketsFromPRs([pr]);
    this._requestTicketDetails([pr]);

    // Deployment actions: the PR's own ones, or, for a Pull Request between
    // two major branches, the ones of the feature Pull Requests it carries
    this.modalActions = this.modalIsMajorPr
      ? this._aggregateActionsFromPRs(pr.aggregatedPullRequests || [])
      : this._aggregateActionsFromPRs([pr]);
    this._resetActionFilters();
    this._requestActionStatuses();
    this._requestRunningJobs();
    this.externalTestRunningIds = [];
    this._requestExternalTestGates();

    // Set Apex tests list for this single PR
    const apexTests =
      pr &&
      pr.deploymentApexTestClasses &&
      Array.isArray(pr.deploymentApexTestClasses)
        ? pr.deploymentApexTestClasses
        : [];
    this.deploymentApexTestClasses = this.normalizeApexTestClasses(apexTests);
    this._deploymentApexTestClassesOriginal = [
      ...this.deploymentApexTestClasses,
    ];
    this.apexTestsMode = "view";
    this.apexTestsByLineRows = [];

    // Open on the tab requested by a deep link, on the Pull Requests tab otherwise
    const wantedTab = this._nextModalTab || "general";
    this._nextModalTab = null;
    if (this.showPRModal) {
      // The window is already on screen, opened by the click with its first tab: the tabset
      // only follows once the tabs of the Pull Request are rendered
      this._showModalTab(wantedTab);
    } else {
      this.modalActiveTabValue = wantedTab;
    }

    this.showPRModal = true;
  }

  // Click on the label of an action: its details
  handleActionLabelClick(event) {
    this._onActionRowAction("view_action", event.currentTarget.dataset.rowId);
  }

  // Retry / Mark as done buttons shown on a failed action
  handleActionInlineButton(event) {
    this._onActionRowAction(
      event.currentTarget.dataset.actionName,
      event.currentTarget.dataset.rowId,
    );
  }

  // Menu at the end of an action row
  handleActionMenuSelect(event) {
    this._onActionRowAction(
      event.detail.value,
      event.currentTarget.dataset.rowId,
    );
  }

  _onActionRowAction(actionName, rowId) {
    const row = this.modalActions.find((a) => a.id === rowId);
    if (!actionName || !row) {
      return;
    }

    // Handle the view_action button click
    if (actionName === "view_action") {
      // Find the full action object
      const actionRow = this.modalActions.find((a) => a.id === row.id);
      if (!actionRow || !actionRow._fullAction) {
        return;
      }

      // Show deployment action modal inline
      this.currentDeploymentAction = actionRow._fullAction;
      this.isDeploymentActionEditMode = false;
      this.showDeploymentActionModal = true;
    }

    if (actionName === "delete_action") {
      this.handleDeleteDeploymentAction(row);
    }

    if (
      [
        "retry_action",
        "mark_action_done",
        "move_action_to_my_pr",
        "run_action_in_my_org",
        "run_action_in_other_org",
        "mark_action_done_other_org",
        "mark_action_done_forecast",
      ].includes(actionName)
    ) {
      this.handleRecoverDeploymentAction(actionName, row);
    }
  }

  // Retry, close by hand or move a failed action: sfdx-hardis does the work in
  // the command runner, then refreshes the pipeline (and so the statuses)
  handleRecoverDeploymentAction(actionName, row) {
    const fullAction = row?._fullAction;
    // The id goes into a shell command line: anything but plain characters is refused
    const safeId = String(fullAction?.id || "");
    if (!SAFE_ACTION_ID.test(safeId)) {
      return;
    }
    // One action of the Pull Request of this window, tried in the default org of
    // the user, which sfdx-hardis refuses to touch when it is a major org (--dev-org)
    // Any org authenticated on this computer, major or developer: sfdx-hardis
    // lists them (major orgs first) and records the outcome where it belongs
    if (actionName === "run_action_in_other_org") {
      const prArg = row.prNumber > 0 ? String(row.prNumber) : "draft";
      window.sendMessageToVSCode({
        type: "runCommand",
        data: {
          command: `sf hardis:project:action:run --pr ${prArg} --action-id "${safeId}" --select-org`,
        },
      });
      return;
    }
    if (actionName === "run_action_in_my_org") {
      const prArg = row.prNumber > 0 ? String(row.prNumber) : "draft";
      const runId = safeId;
      window.sendMessageToVSCode({
        type: "runCommand",
        data: {
          command: `sf hardis:project:action:run --pr ${prArg} --action-id "${runId}" --dev-org`,
        },
      });
      return;
    }
    const prNumber = parseInt(row?.prNumber, 10);
    const orgBranch = this.actionStatusOrgBranch;
    if (!prNumber || !SAFE_BRANCH_NAME.test(orgBranch || "")) {
      return;
    }
    const actionId = safeId;
    let command = "";
    if (actionName === "retry_action") {
      command = `sf hardis:project:action:run --pr ${prNumber} --action-id "${actionId}" --org-branch ${orgBranch}`;
    } else if (actionName === "mark_action_done") {
      this._markActionDone(row, orgBranch);
      return;
    } else if (actionName === "mark_action_done_forecast") {
      this._markActionDone(row, this.promotionTargetBranch);
      return;
    } else if (actionName === "mark_action_done_other_org") {
      // sfdx-hardis asks where: a major branch where it is not done yet, or a
      // developer org authenticated on this computer
      command = `sf hardis:project:action:set-status --pr ${prNumber} --action-id "${actionId}" --select-org`;
    } else if (actionName === "move_action_to_my_pr") {
      const myPrNumber = this.currentBranchPullRequest?.number;
      const target = myPrNumber === -1 ? "draft" : String(myPrNumber);
      command = `sf hardis:project:action:update --scope pr --pr-id ${prNumber} --when ${fullAction.when || "post-deploy"} --action-id "${actionId}" --move-to-pr ${target}`;
    }
    if (command) {
      window.sendMessageToVSCode({ type: "runCommand", data: { command } });
    }
  }

  // The runs of the Pull Request shown, in the order of workflowPrNumbers, each one naming the
  // Pull Request whose comment reported it
  _applyWorkflows(data) {
    if (this.workflowPrNumbers.length === 0) {
      return;
    }
    if (!data || !data.workflows) {
      // No git provider token, or a sfdx-hardis older than --with-workflows
      this.workflowsUnavailable = true;
      this.modalWorkflows = [];
      return;
    }
    const runs = [];
    for (const prNumber of this.workflowPrNumbers) {
      const prRuns = data.workflows[String(prNumber)];
      // No entry: the comments of the Pull Request could not be read (no token, provider
      // error). The tabs are hidden rather than saying nothing was posted
      if (!Array.isArray(prRuns)) {
        this.workflowsUnavailable = true;
        this.modalWorkflows = [];
        return;
      }
      for (const run of prRuns) {
        runs.push({ ...run, prNumber });
      }
    }
    this.workflowsUnavailable = false;
    // Absent with a sfdx-hardis older than the download of job artifacts: no Files button
    this.artifactsSupported = data.artifactsSupported === true;
    this.modalWorkflows = runs;
    this._requestJobDurations();
  }

  // A comment says when it was posted, not how long its job ran: the git provider is asked, by
  // job link, for the jobs whose duration is not known yet
  _requestJobDurations() {
    const refresh = this._jobDurationsStale === true;
    this._jobDurationsStale = false;
    const jobs = [];
    for (const run of this.modalWorkflows || []) {
      const url = safeWebUrl(run.jobUrl);
      const key = jobDurationKey(run.kind, url);
      if (
        url &&
        (refresh || !(key in this.jobDurations)) &&
        !jobs.some((job) => job.key === key)
      ) {
        jobs.push({ key, url, kind: run.kind });
      }
    }
    if (jobs.length === 0 || !this.gitAuthenticated) {
      return;
    }
    window.sendMessageToVSCode({
      type: "loadJobDurations",
      data: { jobs: jobs.slice(0, 30), refresh },
    });
  }

  handleReturnJobDurations(data) {
    if (data?.durations && Object.keys(data.durations).length > 0) {
      this.jobDurations = { ...this.jobDurations, ...data.durations };
    }
  }

  handleReturnDeploymentActionStatuses(data) {
    if (data?.requestId && data.requestId !== this.actionStatusRequestId) {
      return;
    }
    this.actionStatusesLoading = false;
    if (data && "forecast" in data) {
      this.actionForecast = data.forecast || null;
      this.actionForecastLoading = false;
    }
    // The actions marked as done are now in the statuses: their buttons stop spinning
    this.markingDoneKeys = this.markingDoneKeys.filter(
      (key) => !this.markDoneRefreshingKeys.includes(key),
    );
    this.markDoneRefreshingKeys = [];
    this._applyWorkflows(data);
    if (!data || !data.statuses) {
      this.modalActionStatuses = null;
      return;
    }
    this.modalActionStatuses = data.statuses;
  }

  // Outcome of a Mark as done run in the background
  handleDeploymentActionMarkDoneResult(data) {
    const key = data?.key;
    if (!key) {
      return;
    }
    if (data.ok && data.statuses && !this.isPromotionModeShown) {
      // The command answered with the statuses of the Pull Request after its write: shown as
      // they are, without asking for them again
      this.modalActionStatuses = {
        ...(this.modalActionStatuses || {}),
        ...data.statuses,
      };
      this.markingDoneKeys = this.markingDoneKeys.filter((k) => k !== key);
      return;
    }
    if (data.ok) {
      // Keep spinning until the new statuses show the action as done
      this.markDoneRefreshingKeys = [...this.markDoneRefreshingKeys, key];
      // In "Next promotion" mode, the forecast comes back in the same answer
      this._requestActionStatuses({ refresh: true });
    } else {
      this.markingDoneKeys = this.markingDoneKeys.filter((k) => k !== key);
    }
  }

  _markDoneKey(prNumber, actionId, orgBranch = this.actionStatusOrgBranch) {
    return `${prNumber}|${actionId}|${orgBranch}`;
  }

  // ---- "Next promotion" mode ----

  // The first merge target of the branch of the window: preprod for uat
  get promotionTargetBranch() {
    if (this.modalMode === "singlePR") {
      return "";
    }
    const org = (this.pipelineData?.orgs || []).find(
      (o) => o.name === this.modalBranchName,
    );
    if (Array.isArray(org?.mergeTargets)) {
      return org.mergeTargets[0] || "";
    }
    // Pipeline data computed before mergeTargets was sent: the merge links of
    // the diagram say the same
    const link = (this.pipelineData?.links || []).find(
      (l) => l.source === this.modalBranchName && l.type === "gitMerge",
    );
    return link?.target || "";
  }

  // Shown in a branch window that has a merge target, once the statuses are known
  // (no git provider: no comment to read, no forecast either)
  get showPromotionToggle() {
    return (
      this.modalActionsAggregated &&
      !!this.promotionTargetBranch &&
      !!this.modalActionStatuses
    );
  }

  get isPromotionModeShown() {
    return this.promotionMode && this.showPromotionToggle;
  }

  get promotionToggleCurrentLabel() {
    return this.t("forecastToggleCurrent", { branch: this.modalBranchName });
  }

  get promotionToggleNextLabel() {
    return this.t("forecastToggleNext", { branch: this.promotionTargetBranch });
  }

  get promotionToggleCurrentClass() {
    return this.promotionMode ? "da-seg-button" : "da-seg-button da-seg-on";
  }

  get promotionToggleNextClass() {
    return this.promotionMode ? "da-seg-button da-seg-on" : "da-seg-button";
  }

  get promotionModeOffPressed() {
    return String(!this.promotionMode);
  }

  get promotionModeOnPressed() {
    return String(this.promotionMode);
  }

  handlePromotionModeOff() {
    this.promotionMode = false;
  }

  handlePromotionModeOn() {
    this.promotionMode = true;
    if (!this.actionForecast && !this.actionForecastLoading) {
      this._requestActionStatuses({ refresh: true });
    }
  }

  // The open promotion Pull Request, with the job status of the panel's list of
  // open Pull Requests (the forecast only names it)
  get promotionPullRequest() {
    const pr = this.actionForecast?.promotionPullRequest;
    if (!pr) {
      return null;
    }
    const open = (this.openPullRequests || []).find(
      (o) => Number(o.number) === Number(pr.number),
    );
    return {
      ...pr,
      label: `#${pr.number} ${pr.title || ""}`.trim(),
      jobsLabel: open?.jobsStatusLabel || "",
      jobsPillClass:
        open?.statusPillClass || "hardis-pill hardis-status-unknown",
      jobsUrl: open?.jobsStatusUrl || pr.webUrl,
    };
  }

  get promotionNoPrLabel() {
    // Until the forecast is back, nobody knows whether a promotion is open
    if (this.actionForecastLoading) {
      return this.i18n.loadingLabel;
    }
    return this.t("forecastNoPromotionPr", {
      source: this.modalBranchName,
      target: this.promotionTargetBranch,
    });
  }

  // One pill per action: what the promotion will do with it in the target branch
  _actionForecastFields(row) {
    const target = this.promotionTargetBranch;
    const actionId = row._fullAction?.id;
    const menuItems = [
      {
        label: this.i18n.deploymentActionViewDetails,
        name: "view_action",
        iconName: "utility:preview",
      },
    ];
    const inlineButtons = [];
    const forecast = (
      this.actionForecast?.actions?.[String(row.prNumber)] || []
    ).find((a) => a.actionId === actionId);
    if (!forecast) {
      const loading = this.actionForecastLoading;
      return {
        statusCode: loading ? "loading" : "none",
        showStatus: true,
        statusLabel: loading
          ? this.i18n.loadingLabel
          : this.i18n.actionStatusNotRunYet,
        statusPillClass: loading
          ? "hardis-pill hardis-status-unknown da-pill-loading"
          : "hardis-pill hardis-status-unknown",
        statusDetail: "",
        inlineButtons,
        menuItems,
        expanded: false,
        statusDetailLines: [],
        statusToggleTitle: this.i18n.deploymentActionStatusToggle,
      };
    }
    const display = this._forecastDisplay(forecast, target);
    const markDone = {
      label: this.t("deploymentActionMarkDoneIn", { orgBranch: target }),
      name: "mark_action_done_forecast",
      iconName: "utility:check",
    };
    const busy = this.markingDoneKeys.includes(
      this._markDoneKey(row.prNumber, actionId, target),
    );
    if (row.outOfCheckout) {
      // Recording it ahead needs its definition, which the checked out branch does not hold
    } else if (forecast.forecast === "waiting" || busy) {
      inlineButtons.push({
        ...markDone,
        label: busy
          ? this.t("deploymentActionMarkingDoneIn", { orgBranch: target })
          : markDone.label,
        className: "slds-button slds-button_neutral da-button",
        busy,
      });
    } else if (
      ["runs-at-validation", "runs-at-deployment", "failed"].includes(
        forecast.forecast,
      ) &&
      // Runs at every deployment whatever its status: marking it done changes nothing
      forecast.reason !== "every-deployment"
    ) {
      menuItems.push(markDone);
    }
    if (row.prNumber > 0 && !row.outOfCheckout) {
      menuItems.push({
        label: this.i18n.deploymentActionMarkDoneOtherOrg,
        name: "mark_action_done_other_org",
        iconName: "utility:check",
      });
    }
    return {
      // An action run once with an identical one of another Pull Request is counted apart
      statusCode: forecast.identicalTo ? "identical" : forecast.forecast,
      showStatus: true,
      statusLabel: display.label,
      statusPillClass: "hardis-pill " + display.pillClass,
      statusDetail: this._forecastReason(forecast, target),
      inlineButtons,
      menuItems,
      ...this._statusExpansionFields(row),
    };
  }

  _forecastDisplay(forecast, target) {
    // The same job runs it once, with the identical action of another Pull Request
    if (forecast.identicalTo) {
      return {
        label: this.t(
          forecast.forecast === "runs-at-validation"
            ? "forecastRunsAtValidationWithIdentical"
            : "forecastRunsAtDeploymentWithIdentical",
          { pr: forecast.identicalTo.pr },
        ),
        pillClass: "hardis-status-info",
      };
    }
    switch (forecast.forecast) {
      case "waiting":
        return {
          label: this.i18n.forecastWaiting,
          pillClass: "hardis-status-pending",
        };
      case "after-merge":
        return {
          label: this.i18n.forecastAfterMerge,
          pillClass: "hardis-status-info",
        };
      case "done":
        return {
          label: this.t("forecastDone", { branch: target }),
          pillClass: "hardis-status-success",
        };
      case "runs-at-validation":
        return {
          label: this.i18n.forecastRunsAtValidation,
          pillClass: "hardis-status-info",
        };
      case "runs-at-deployment":
        return {
          label: this.i18n.forecastRunsAtDeployment,
          pillClass: "hardis-status-info",
        };
      case "failed":
        return {
          label: this.t("forecastFailed", { branch: target }),
          pillClass: "hardis-status-failed",
        };
      case "moved":
        return {
          label: this.t("forecastMoved", { pr: forecast.movedTo || "?" }),
          pillClass: "hardis-status-unknown",
        };
      case "not-in-promotion":
        return {
          label: this.i18n.forecastNotInPromotion,
          pillClass: "hardis-status-unknown",
        };
      default:
        return {
          label: this.t("forecastNotForBranch", { branch: target }),
          pillClass: "hardis-status-unknown",
        };
    }
  }

  // The line under the label saying why
  _forecastReason(forecast, target) {
    const date = (forecast.date || "").substring(0, 10);
    const promotionPr =
      this.actionForecast?.promotionPullRequest?.number || "?";
    switch (forecast.reason) {
      case "manual-before-merge":
        return this.t("forecastReasonBeforeMerge", { branch: target });
      case "manual-after-merge":
        return this.t("forecastReasonAfterMerge", { branch: target });
      case "done-in-branch":
        return forecast.note || date;
      case "every-deployment":
        return this.i18n.forecastReasonEveryDeployment;
      case "deploy-only":
        return this.i18n.forecastReasonDeployOnly;
      case "skipped-by-validation":
        return this.i18n.forecastReasonSkippedByValidation;
      case "validation-first":
        return this.i18n.forecastReasonValidationFirst;
      case "validation-only":
        return this.i18n.forecastReasonValidationOnly;
      case "branch-filter":
        return this.t("forecastReasonBranchFilter", { branch: target });
      case "failed-in-branch":
        return this.t("forecastReasonFailed", { date });
      case "stopped-in-branch":
        return this.i18n.forecastReasonStopped;
      case "not-carried":
        return this.t("forecastReasonNotCarried", { pr: promotionPr });
      case "identical-action":
        return this.t("forecastReasonIdenticalAction", {
          label: forecast.identicalTo?.actionLabel || "",
          pr: forecast.identicalTo?.pr || "?",
        });
      default:
        return "";
    }
  }

  // What needs a person first, then failures, then the rest
  _forecastGroupRank(rows) {
    if (rows.every((row) => row.statusCode === "not-in-promotion")) {
      return 3;
    }
    if (rows.some((row) => ["waiting", "failed"].includes(row.statusCode))) {
      return 0;
    }
    if (
      rows.some((row) =>
        [
          "runs-at-validation",
          "runs-at-deployment",
          "after-merge",
          "identical",
        ].includes(row.statusCode),
      )
    ) {
      return 1;
    }
    return 2;
  }

  // What the promotion does with the actions of a group, or of the whole window
  _forecastGroupSummary(rows) {
    if (!this.actionForecast) {
      return [];
    }
    if (rows.every((row) => row.statusCode === "not-in-promotion")) {
      return [
        {
          key: "not-in-promotion",
          label: this.i18n.forecastNotInPromotion,
          pillClass: "hardis-pill hardis-status-unknown",
        },
      ];
    }
    return this._summaryPills(rows, this._forecastCategories(), {
      branch: this.promotionTargetBranch,
    });
  }

  // The pills of the Next promotion mode, in the order they show: the headers
  // and the Total row count the same things
  _forecastCategories() {
    return [
      {
        key: "waiting",
        codes: ["waiting"],
        labelKey: "forecastSummaryToDo",
        pill: "hardis-status-pending",
      },
      {
        key: "failed",
        codes: ["failed"],
        labelKey: "forecastSummaryFailed",
        pill: "hardis-status-failed",
      },
      {
        key: "validation",
        codes: ["runs-at-validation"],
        labelKey: "forecastSummaryValidation",
        pill: "hardis-status-info",
      },
      {
        key: "deployment",
        codes: ["runs-at-deployment"],
        labelKey: "forecastSummaryDeployment",
        pill: "hardis-status-info",
      },
      {
        key: "identical",
        codes: ["identical"],
        labelKey: "forecastSummaryIdentical",
        pill: "hardis-status-info",
      },
      {
        key: "after-merge",
        codes: ["after-merge"],
        labelKey: "forecastSummaryAfterMerge",
        pill: "hardis-status-info",
      },
      {
        key: "done",
        codes: ["done"],
        labelKey: "forecastSummaryDone",
        pill: "hardis-status-success",
      },
      {
        key: "not-for-branch",
        codes: ["not-for-branch", "moved"],
        labelKey: "forecastSummaryNotForBranch",
        pill: "hardis-status-unknown",
      },
    ];
  }

  // Mark as done in one org branch, in the background: the button spins until
  // the statuses show it done
  _markActionDone(row, orgBranch) {
    const actionId = String(row?._fullAction?.id || "");
    const prNumber = parseInt(row?.prNumber, 10);
    if (
      !SAFE_ACTION_ID.test(actionId) ||
      !SAFE_BRANCH_NAME.test(orgBranch || "") ||
      !(prNumber > 0)
    ) {
      return;
    }
    const key = this._markDoneKey(prNumber, actionId, orgBranch);
    if (this.markingDoneKeys.includes(key)) {
      return;
    }
    this.markingDoneKeys = [...this.markingDoneKeys, key];
    window.sendMessageToVSCode({
      type: "markDeploymentActionDone",
      data: { prNumber, actionId, orgBranch, label: row.label, key },
    });
  }

  // Click on the status pill: show or hide the status of the action in every
  // org of the pipeline, and in the developer orgs (Backpromotes comment)
  handleActionStatusToggle(event) {
    const rowId = event.currentTarget.dataset.rowId;
    if (this.expandedActionRowIds.includes(rowId)) {
      this.expandedActionRowIds = this.expandedActionRowIds.filter(
        (id) => id !== rowId,
      );
      return;
    }
    this.expandedActionRowIds = [...this.expandedActionRowIds, rowId];
    const row = this.modalActions.find((a) => a.id === rowId);
    const prNumber = parseInt(row?.prNumber, 10);
    if (
      prNumber > 0 &&
      !this.actionBackpromotes[String(prNumber)] &&
      !this.actionBackpromotesLoading.includes(prNumber)
    ) {
      this.actionBackpromotesLoading = [
        ...this.actionBackpromotesLoading,
        prNumber,
      ];
      window.sendMessageToVSCode({
        type: "loadDeploymentActionBackpromotes",
        data: { prNumber },
      });
    }
  }

  handleReturnDeploymentActionBackpromotes(data) {
    const prNumber = parseInt(data?.prNumber, 10);
    this.actionBackpromotesLoading = this.actionBackpromotesLoading.filter(
      (n) => n !== prNumber,
    );
    this.actionBackpromotes = {
      ...this.actionBackpromotes,
      [String(prNumber)]: Array.isArray(data?.rows) ? data.rows : [],
    };
  }

  // Mark as done button of one major branch line of the expanded status
  handleActionDetailMarkDone(event) {
    const row = this.modalActions.find(
      (a) => a.id === event.currentTarget.dataset.rowId,
    );
    this._markActionDone(row, event.currentTarget.dataset.branch);
  }

  // The status of an action in every major branch, then in every developer org
  // a backpromote or a try ran it in
  _actionStatusDetailLines(row) {
    const actionId = row._fullAction?.id;
    const statusKey = row.prNumber === -1 ? "draft" : String(row.prNumber);
    const prEntries = this.modalActionStatuses?.[statusKey] || [];
    const lines = [];
    for (const branch of this.majorBranchNames) {
      const entry = prEntries.find(
        (e) => e.actionId === actionId && e.orgBranch === branch,
      );
      const status = entry ? entry.status : "none";
      const display = this._actionStatusDisplay(status, entry);
      const busy = this.markingDoneKeys.includes(
        this._markDoneKey(row.prNumber, actionId, branch),
      );
      lines.push({
        key: `branch-${branch}`,
        name: branch,
        statusLabel: display.label,
        pillClass: "hardis-pill " + display.pillClass,
        date: (entry?.date || "").substring(0, 10),
        jobUrl: entry?.jobUrl || "",
        jobLabel: entry?.jobId || "",
        note: entry?.note || "",
        canMarkDone: row.prNumber > 0 && !["success", "moved"].includes(status),
        markLabel: busy
          ? this.i18n.deploymentActionMarkingDone
          : this.i18n.deploymentActionMarkDone,
        busy,
      });
    }
    if (row.prNumber > 0) {
      const prKey = String(row.prNumber);
      if (this.actionBackpromotesLoading.includes(row.prNumber)) {
        lines.push({
          key: "sandboxes-loading",
          name: this.i18n.deploymentActionDevOrgs,
          statusLabel: this.i18n.loadingLabel,
          pillClass: "hardis-pill hardis-status-unknown da-pill-loading",
          isSandbox: true,
        });
      }
      for (const bp of (this.actionBackpromotes[prKey] || []).filter(
        (r) => r.actionId === actionId,
      )) {
        const status =
          bp.status === "pending"
            ? "manual"
            : bp.status === "failed"
              ? "failed"
              : "success";
        const display = this._actionStatusDisplay(status, null);
        lines.push({
          key: `sandbox-${bp.sandboxName}-${bp.orgId}`,
          // The label the org is shown by (its instance URL); rows written by an older CLI only have the key
          name: bp.orgLabel || bp.sandboxName,
          statusLabel: display.label,
          pillClass: "hardis-pill " + display.pillClass,
          date: (bp.date || "").substring(0, 10),
          note: bp.user
            ? this.t("deploymentActionDoneBy", { user: bp.user })
            : "",
          isSandbox: true,
        });
      }
    }
    return lines;
  }

  // The head of the actions: the Status / Next promotion switch, and the totals
  get showActionsHead() {
    return this.showPromotionToggle || this.modalActionTotals.length > 0;
  }

  // The statuses are being read for the first time: the switch and the totals are not there
  // yet, and a line says so where they will be
  get showActionsHeadLoading() {
    return (
      this.modalActions.length > 0 &&
      !this.modalActionStatuses &&
      this.actionStatusesLoading
    );
  }

  // The pills of every Pull Request of the window added up, in the mode shown,
  // each one a switch hiding or showing the actions it counts. The Status mode
  // also counts the actions no header pill counts (not run yet, skipped), so
  // that every action can be hidden. A Pull Request the open promotion leaves
  // out is not counted. Shown from two Pull Requests with pills: with a single
  // one, its header already says the same
  get modalActionTotals() {
    const categories = this._totalCategories();
    if (!categories) {
      return [];
    }
    const codes = new Set(categories.flatMap((category) => category.codes));
    const counted = this._actionGroups().filter((group) =>
      group.rows.some((row) => codes.has(row.statusCode)),
    );
    if (counted.length < 2) {
      return [];
    }
    const labelVars = this.isPromotionModeShown
      ? { branch: this.promotionTargetBranch }
      : {};
    const hidden = this._hiddenActionKeys;
    return this._summaryPills(
      counted.flatMap((group) => group.rows),
      categories,
      labelVars,
    ).map((pill) => {
      const off = hidden.includes(pill.key);
      return {
        ...pill,
        pillClass: off
          ? "hardis-pill hardis-status-unknown da-pill-off"
          : pill.pillClass,
        pressed: String(!off),
        toggleTitle: off
          ? this.i18n.clickToShowTheseActions
          : this.i18n.clickToHideTheseActions,
      };
    });
  }

  // Every action hidden by the Total pills: say so rather than show an empty tab
  get everyActionHidden() {
    return this.modalActions.length > 0 && this.modalActionGroups.length === 0;
  }

  // The groups the tab lists: every Pull Request, minus the actions the Total
  // pills hide, and minus a Pull Request whose actions are all hidden. The
  // headers and the numbers of the rows still count every action
  get modalActionGroups() {
    const groups = this._actionGroups();
    const hiddenCodes = this._hiddenActionCodes();
    if (hiddenCodes.size === 0) {
      return groups;
    }
    return groups
      .map((group) => ({
        ...group,
        rows: group.rows.filter((row) => !hiddenCodes.has(row.statusCode)),
      }))
      .filter((group) => group.rows.length > 0);
  }

  // Click on a Total pill: hide the actions it counts, or show them again
  handleActionTotalToggle(event) {
    const key = event.currentTarget.dataset.key;
    const categories = this._totalCategories() || [];
    if (!categories.some((category) => category.key === key)) {
      return;
    }
    const hidden = this._hiddenActionKeys;
    const next = hidden.includes(key)
      ? hidden.filter((hiddenKey) => hiddenKey !== key)
      : [...hidden, key];
    if (this.isPromotionModeShown) {
      this.hiddenActionForecastKeys = next;
    } else {
      this.hiddenActionStatusKeys = next;
    }
  }

  // The pills of the Total row in the mode shown: none until the statuses (or
  // the forecast) are known, nor in the window of a Pull Request of your own
  _totalCategories() {
    if (!this.modalActionsAggregated) {
      return null;
    }
    if (this.isPromotionModeShown) {
      return this.actionForecast ? this._forecastCategories() : null;
    }
    return this.modalActionStatuses ? this._statusCategories(true) : null;
  }

  get _hiddenActionKeys() {
    return this.isPromotionModeShown
      ? this.hiddenActionForecastKeys
      : this.hiddenActionStatusKeys;
  }

  // The statuses the Total pills hide, only while the Total row shows: a window
  // without it lists every action
  _hiddenActionCodes() {
    const hidden = this._hiddenActionKeys;
    if (hidden.length === 0 || this.modalActionTotals.length === 0) {
      return new Set();
    }
    return new Set(
      this._totalCategories()
        .filter((category) => hidden.includes(category.key))
        .flatMap((category) => category.codes),
    );
  }

  // The actions of the modal, one group per Pull Request. Groups with a problem
  // come first, then the ones waiting for someone, then the rest. Inside a group
  // the actions keep the order they run in: pre-deploy, then post-deploy, each
  // in the order of the Pull Request file. Every action, whatever the Total
  // pills hide: the headers and the totals count them all
  _actionGroups() {
    const byPr = new Map();
    for (const row of this.modalActions) {
      if (!byPr.has(row.prNumber)) {
        byPr.set(row.prNumber, []);
      }
      byPr.get(row.prNumber).push(row);
    }
    const whenRank = { "pre-deploy": 0, "post-deploy": 1 };
    const groups = [];
    for (const [prNumber, prRows] of byPr.entries()) {
      const sortedRows = [...prRows].sort(
        (a, b) =>
          (whenRank[a.whenCode] ?? 2) - (whenRank[b.whenCode] ?? 2) ||
          (a.orderIndex ?? 0) - (b.orderIndex ?? 0),
      );
      const rows = sortedRows.map((row, index) => ({
        ...row,
        order: index + 1,
        ...this._actionStatusFields(row, sortedRows),
      }));
      const first = rows[0];
      groups.push({
        key: `pr-${prNumber}`,
        prNumber,
        showHeader: this.modalActionsAggregated,
        prLabel: `#${prNumber} ${first.prTitle}`.trim(),
        prWebUrl: first.prWebUrl,
        authorLabel: first.authorLabel,
        authorInitials: first.authorInitials,
        authorAvatarClass: first.authorAvatarClass || "hardis-avatar",
        summary: this.isPromotionModeShown
          ? this._forecastGroupSummary(rows)
          : this._actionGroupSummary(rows),
        rank: this.isPromotionModeShown
          ? this._forecastGroupRank(rows)
          : this._actionGroupRank(rows),
        groupClass:
          this.isPromotionModeShown &&
          rows.every((row) => row.statusCode === "not-in-promotion")
            ? "da-group da-group-excluded"
            : "da-group",
        rows,
      });
    }
    return groups.sort((a, b) => a.rank - b.rank || b.prNumber - a.prNumber);
  }

  // 0: something failed or was stopped, 1: waiting for someone, 2: the rest.
  // A failure allowed by the action (warning) blocked nothing: like sfdx-hardis,
  // which keeps the Pull Request comment green for it, it does not count as one
  _actionGroupRank(rows) {
    if (rows.some((row) => ["failed", "not-run"].includes(row.statusCode))) {
      return 0;
    }
    if (rows.some((row) => row.statusCode === "manual")) {
      return 1;
    }
    return 2;
  }

  // "1 failed · 2 stopped": what a group, or the whole window, holds once the
  // statuses are known
  _actionGroupSummary(rows) {
    if (!this.modalActionStatuses) {
      return [];
    }
    return this._summaryPills(rows, this._statusCategories(false), {});
  }

  // The pills of the Status mode, in the order they show. The Total row also
  // counts the actions no header pill counts, so that every action can be hidden
  // from there: no status yet, or a pending one, both read "Not run yet"
  _statusCategories(total) {
    const categories = [
      {
        key: "failed",
        codes: ["failed"],
        labelKey: "actionSummaryFailed",
        pill: "hardis-status-failed",
      },
      {
        key: "failedAllowed",
        codes: ["warning"],
        labelKey: "actionSummaryFailedAllowed",
        pill: "hardis-status-unknown",
      },
      {
        key: "stopped",
        codes: ["not-run"],
        labelKey: "actionSummaryStopped",
        pill: "hardis-status-pending",
      },
      {
        key: "waiting",
        codes: ["manual"],
        labelKey: "actionSummaryWaiting",
        pill: "hardis-status-pending",
      },
      {
        key: "moved",
        codes: ["moved"],
        labelKey: "actionSummaryMoved",
        pill: "hardis-status-unknown",
      },
      {
        key: "done",
        codes: ["success"],
        labelKey: "actionSummaryDone",
        pill: "hardis-status-success",
      },
    ];
    if (total) {
      categories.push(
        {
          key: "notRunYet",
          codes: ["none", "pending"],
          labelKey: "actionSummaryNotRunYet",
          pill: "hardis-status-unknown",
        },
        {
          key: "skipped",
          codes: ["skipped"],
          labelKey: "actionSummarySkipped",
          pill: "hardis-status-unknown",
        },
      );
    }
    return categories;
  }

  // The org branch the status column describes: the major branch of the
  // branch window, the target branch of a Pull Request
  get actionStatusOrgBranch() {
    if (this.modalMode === "singlePR") {
      return (this.modalPullRequests[0] || {}).targetBranch || "";
    }
    return this.modalBranchName || "";
  }

  // refresh: keep the statuses on screen while new ones load (after Mark as
  // done), instead of the grey "Loading..." pills of a first load
  _requestActionStatuses({ refresh = false } = {}) {
    if (!refresh) {
      this.modalActionStatuses = null;
    }
    // A draft (no Pull Request yet, number -1) only has the results of the
    // actions tried in a developer org, kept in a local file
    const prNumbers = [
      ...new Set(
        this.modalActions
          .map((row) => parseInt(row.prNumber, 10))
          .map((prNumber) => (prNumber === -1 ? "draft" : prNumber))
          .filter((prNumber) => prNumber === "draft" || prNumber > 0),
      ),
    ];
    // One Pull Request: the same sfdx-hardis call also reads its validation and deployment runs
    const workflowPrNumbers = this.workflowPrNumbers;
    if (prNumbers.length === 0 && workflowPrNumbers.length === 0) {
      this.actionStatusesLoading = false;
      return;
    }
    this.actionStatusesLoading = !refresh;
    this.actionStatusRequestId += 1;
    // In "Next promotion" mode the same sfdx-hardis call also returns the forecast
    const withForecast = this.promotionMode && !!this.promotionTargetBranch;
    if (withForecast && !this.actionForecast) {
      this.actionForecastLoading = true;
    }
    window.sendMessageToVSCode({
      type: "loadDeploymentActionStatuses",
      data: {
        prNumbers,
        workflowPrNumbers,
        requestId: this.actionStatusRequestId,
        forecastBranch: withForecast ? this.promotionTargetBranch : "",
        fromBranch: withForecast ? this.modalBranchName : "",
      },
    });
  }

  // Status pill of an action in the org branch, and the row actions it allows
  _actionStatusFields(row, groupRows = []) {
    if (this.isPromotionModeShown) {
      return this._actionForecastFields(row);
    }
    const actionId = row._fullAction?.id;
    const statusKey = row.prNumber === -1 ? "draft" : String(row.prNumber);
    const prEntries = this.modalActionStatuses?.[statusKey] || [];
    const entry = prEntries.find(
      (e) =>
        e.actionId === actionId && e.orgBranch === this.actionStatusOrgBranch,
    );
    // In the window of one Pull Request, the result of the last try in the
    // developer org of the user, recorded by sfdx-hardis under one name shared
    // by every developer org
    const devBranch = this.modalActionsAggregated ? "" : DEV_SANDBOXES_BRANCH;
    const devEntry = devBranch
      ? prEntries.find(
          (e) => e.actionId === actionId && e.orgBranch === devBranch,
        )
      : null;
    const status = entry ? entry.status : "none";
    const display = this._actionStatusDisplay(status, entry);
    const menuItems = [
      {
        label: this.i18n.deploymentActionViewDetails,
        name: "view_action",
        iconName: "utility:preview",
      },
    ];
    const inlineButtons = [];
    // What sfdx-hardis can run outside a deployment: not a manual action, not a
    // change of the deployment package, not a validation-only action
    const runnable =
      !row.outOfCheckout &&
      row.typeCode !== "manual" &&
      row.typeCode !== "remove-packagexml-items" &&
      (row.typeCode === "run-batch" ||
        fullActionContext(row) !== "check-deployment-only");
    const recoverable = ["failed", "warning", "not-run"].includes(status);
    const retry = {
      label: this.i18n.deploymentActionRetry,
      name: "retry_action",
      iconName: "utility:refresh",
    };
    const markDone = {
      label: this.t("deploymentActionMarkDoneIn", {
        orgBranch: this.actionStatusOrgBranch,
      }),
      name: "mark_action_done",
      iconName: "utility:check",
    };
    if (recoverable) {
      // The failure itself gets visible buttons; the actions it stopped keep
      // them in the menu, since retrying the failure first usually runs them
      if (status === "not-run") {
        if (runnable) {
          menuItems.push(retry);
        }
        menuItems.push(markDone);
      } else {
        if (runnable) {
          inlineButtons.push({
            ...retry,
            className:
              "slds-button slds-button_neutral hardis-btn-tinted-blue da-button",
          });
        }
        inlineButtons.push({
          ...markDone,
          className: "slds-button slds-button_neutral da-button",
        });
      }
      // Moving needs a Pull Request of your own to move it to: said in the
      // menu rather than hidden, so nobody wonders where the option went
      const myPrNumber = this.currentBranchPullRequest?.number;
      if (myPrNumber !== row.prNumber && !row.outOfCheckout) {
        const hasMyPr = !!myPrNumber;
        menuItems.push({
          label: hasMyPr
            ? this.i18n.deploymentActionMoveToMyPr
            : this.i18n.deploymentActionMoveToMyPrNoPr,
          name: "move_action_to_my_pr",
          iconName: "utility:move",
          disabled: !hasMyPr,
        });
      }
    } else if (
      this.modalActionsAggregated &&
      runnable &&
      this.modalActionStatuses &&
      ["none", "skipped"].includes(status) &&
      row.prNumber > 0
    ) {
      // Never run in the org of the branch, or skipped there: run it now,
      // sfdx-hardis asks for a confirmation first
      menuItems.push({
        ...retry,
        label: this.t("deploymentActionRunInOrg", {
          orgBranch: this.actionStatusOrgBranch,
        }),
        iconName: "utility:play",
      });
    }
    // A manual action waiting in this org: Mark as done, as ticking its checkbox
    // in the Pull Request comment does, naming who did it
    if (status === "manual" && row.prNumber > 0) {
      inlineButtons.push({
        ...markDone,
        className: "slds-button slds-button_neutral da-button",
      });
    }
    // Done by hand in another org: a major branch before or after this one, or
    // a developer org. Not for actions read from another branch: sfdx-hardis
    // would not find them in the checked out one
    if (row.prNumber > 0 && !row.outOfCheckout) {
      menuItems.push({
        label: this.i18n.deploymentActionMarkDoneOtherOrg,
        name: "mark_action_done_other_org",
        iconName: "utility:check",
      });
    }
    // Any runnable action can be run in any authenticated org
    if (runnable && (row.prNumber > 0 || row.prNumber === -1)) {
      menuItems.push({
        label: this.i18n.deploymentActionRunInOtherOrg,
        name: "run_action_in_other_org",
        iconName: "utility:world",
      });
    }
    // Your own Pull Request: try the action in your org (again, after a failed
    // try), or delete it. No try for an action sfdx-hardis skips in a developer
    // org: a validation-only one, or a change of the deployment package
    const runsInDevOrg =
      row.typeCode !== "remove-packagexml-items" &&
      (row.typeCode === "run-batch" ||
        fullActionContext(row) !== "check-deployment-only");
    if (!this.modalActionsReadOnly) {
      if (runsInDevOrg && this.isOwnPullRequest) {
        const lastTryFailed = ["failed", "warning"].includes(devEntry?.status);
        inlineButtons.push({
          label: lastTryFailed
            ? this.i18n.deploymentActionRerunInMyOrg
            : this.i18n.deploymentActionRunInMyOrg,
          name: "run_action_in_my_org",
          className: "slds-button slds-button_neutral da-button",
        });
      }
      menuItems.push({
        label: this.i18n.deleteLabel,
        name: "delete_action",
        iconName: "utility:delete",
      });
    }
    // Mark as done running in the background: its button spins until the
    // statuses come back
    const busyKey = this._markDoneKey(row.prNumber, actionId);
    if (this.markingDoneKeys.includes(busyKey)) {
      const busyButton = {
        ...markDone,
        label: this.t("deploymentActionMarkingDoneIn", {
          orgBranch: this.actionStatusOrgBranch,
        }),
        className: "slds-button slds-button_neutral da-button",
        busy: true,
      };
      const index = inlineButtons.findIndex((b) => b.name === markDone.name);
      if (index >= 0) {
        inlineButtons[index] = busyButton;
      } else {
        inlineButtons.unshift(busyButton);
      }
    }
    const loading = !this.modalActionStatuses && this.actionStatusesLoading;
    return {
      statusCode: status,
      showStatus: !!this.modalActionStatuses || loading,
      statusLabel: loading ? this.i18n.loadingLabel : display.label,
      statusPillClass: loading
        ? "hardis-pill hardis-status-unknown da-pill-loading"
        : "hardis-pill " + display.pillClass,
      statusDetail: [
        this._actionStatusDetail(status, entry, groupRows),
        devEntry ? this._devOrgStatusDetail(devEntry) : "",
      ]
        .filter(Boolean)
        .join(" · "),
      inlineButtons,
      menuItems,
      ...this._statusExpansionFields(row),
    };
  }

  // Expansion of the status pill, shared by the status and the forecast of a row
  _statusExpansionFields(row) {
    const expanded = this.expandedActionRowIds.includes(row.id);
    return {
      expanded,
      statusDetailLines:
        expanded && this.modalActionStatuses
          ? this._actionStatusDetailLines(row)
          : [],
      statusToggleTitle: this.i18n.deploymentActionStatusToggle,
    };
  }

  // Summary pills of a group: one per category holding at least one row
  _summaryPills(rows, categories, labelVars) {
    return categories
      .map((category) => ({
        category,
        count: rows.filter((row) => category.codes.includes(row.statusCode))
          .length,
      }))
      .filter((item) => item.count > 0)
      .map((item) => ({
        key: item.category.key,
        label: this.t(item.category.labelKey, {
          ...labelVars,
          count: item.count,
        }),
        pillClass: "hardis-pill " + item.category.pill,
      }));
  }

  // "In your org: Done (2026-10-03)": the last try in the developer org
  _devOrgStatusDetail(devEntry) {
    const display = this._actionStatusDisplay(devEntry.status, devEntry);
    return this.t("actionStatusInMyOrg", {
      status: display.label,
      date: (devEntry.date || "").substring(0, 10),
    });
  }

  // One line under the label saying why the action is in this state, when the
  // state alone does not: which action stopped it, where it was moved, or the
  // note of a run made outside a deployment job
  _actionStatusDetail(status, entry, groupRows) {
    if (!entry) {
      return "";
    }
    if (status === "not-run" && entry.blockedBy) {
      const blocker = groupRows.findIndex(
        (other) => other._fullAction?.id === entry.blockedBy.actionId,
      );
      return blocker >= 0
        ? this.t("actionStoppedByOrder", { order: blocker + 1 })
        : this.t("actionStoppedByPr", { pr: entry.blockedBy.pr });
    }
    if (status === "moved") {
      return "";
    }
    return entry.note || "";
  }

  _actionStatusDisplay(status, entry) {
    switch (status) {
      case "success":
        return {
          label: this.i18n.actionStatusDone,
          pillClass: "hardis-status-success",
        };
      case "failed":
        return {
          label: this.i18n.actionStatusFailed,
          pillClass: "hardis-status-failed",
        };
      case "warning":
        return {
          label: this.i18n.actionStatusFailedAllowed,
          pillClass: "hardis-status-failed",
        };
      case "not-run":
        return {
          label: this.i18n.actionStatusNotRun,
          pillClass: "hardis-status-pending",
        };
      case "manual":
        return {
          label: this.i18n.actionStatusManual,
          pillClass: "hardis-status-pending",
        };
      case "moved":
        return {
          label: this.t("actionStatusMoved", { pr: entry?.movedTo || "?" }),
          pillClass: "hardis-status-unknown",
        };
      case "skipped":
        return {
          label: this.i18n.actionStatusSkipped,
          pillClass: "hardis-status-unknown",
        };
      default:
        return {
          label: this.i18n.actionStatusNotRunYet,
          pillClass: "hardis-status-unknown",
        };
    }
  }

  handleDeleteDeploymentAction(row) {
    const fullAction = row?._fullAction;
    const prNumber = fullAction?.pullRequest?.number ?? row?.prNumber;
    const commandId = fullAction?.id;
    const when = fullAction?.when ?? row?.whenCode;

    if (!prNumber || !commandId || !when) {
      console.error(
        "Cannot delete deployment action: missing prNumber, commandId, or when",
      );
      return;
    }

    this.modalActions = this.modalActions.filter((actionRow) => {
      return !(
        actionRow?._fullAction?.id === commandId &&
        actionRow?.prNumber === prNumber
      );
    });

    if (this.currentDeploymentAction?.id === commandId) {
      this.showDeploymentActionModal = false;
      this.currentDeploymentAction = null;
      this.isDeploymentActionEditMode = false;
    }

    window.sendMessageToVSCode({
      type: "deleteDeploymentAction",
      data: {
        prNumber,
        commandId,
        when,
        warning: this.notOwnPrWarning,
      },
    });
  }

  handleCloseDeploymentActionModal() {
    this.showDeploymentActionModal = false;
    this.currentDeploymentAction = null;
    this.isDeploymentActionEditMode = false;
  }

  handleEditDeploymentAction() {
    this.isDeploymentActionEditMode = true;
  }

  handleSaveDeploymentAction(event) {
    const { action, originalAction } = event.detail;
    // Get PR number from the action
    const prNumber = action.pullRequest?.number;
    if (!prNumber) {
      console.error("Cannot save deployment action: PR number not found");
      return;
    }

    const when = action.when;
    const whenLabel = this._getActionWhenLabel(when);
    const typeCode = action.type || "command";
    const typeLabel = this._getActionTypeLabel(typeCode);
    const typeIconName = this._getActionTypeIconName(typeCode);

    // Update the modalActions list immediately with the new values
    const actionIndex = this.modalActions.findIndex(
      (a) =>
        a._fullAction &&
        a._fullAction.id === action.id &&
        a.prNumber === prNumber,
    );

    if (actionIndex >= 0) {
      // Update existing action
      const updatedRow = {
        ...this.modalActions[actionIndex],
        label: action.label || this.i18n.unnamedAction,
        type: typeLabel,
        typeIconName: typeIconName,
        when: whenLabel,
        whenCode: when,
        typeCode: typeCode,
        ...this._actionDisplayFields(
          typeCode,
          when,
          this.modalActions[actionIndex].authorLabel,
        ),
        _fullAction: {
          ...action,
          pullRequest: {
            number: prNumber,
            title: action.pullRequest?.title,
            webUrl: action.pullRequest?.webUrl,
          },
        },
      };

      // Create new array with updated action
      const updatedActions = [
        ...this.modalActions.slice(0, actionIndex),
        updatedRow,
        ...this.modalActions.slice(actionIndex + 1),
      ];

      // Sort the actions (Pre-Deploy first, then Post-Deploy)
      this.modalActions = this._sortActions(updatedActions);
    } else {
      // Add new action to the list
      const newRow = {
        id: `${prNumber}-${action.type || "action"}-${this.modalActions.length}`,
        label: action.label || this.i18n.unnamedAction,
        type: typeLabel,
        typeIconName: typeIconName,
        when: whenLabel,
        whenCode: when,
        typeCode: typeCode,
        ...this._actionDisplayFields(
          typeCode,
          when,
          this._modalPrAuthorLabel(),
        ),
        prLabel: `#${prNumber} - ${action.pullRequest?.title || ""}`,
        prWebUrl: action.pullRequest?.webUrl || "",
        prNumber: prNumber,
        _fullAction: {
          ...action,
          pullRequest: {
            number: prNumber,
            title: action.pullRequest?.title,
            webUrl: action.pullRequest?.webUrl,
          },
        },
      };

      // Add to the list and sort
      const updatedActions = [...this.modalActions, newRow];
      this.modalActions = this._sortActions(updatedActions);
    }

    // Send message to extension to save
    window.sendMessageToVSCode({
      type: "saveDeploymentAction",
      data: {
        prNumber: prNumber,
        command: JSON.parse(JSON.stringify(action)),
        originalCommand: originalAction
          ? JSON.parse(JSON.stringify(originalAction))
          : null,
        warning: this.notOwnPrWarning,
      },
    });

    // Close modal
    this.showDeploymentActionModal = false;
    this.currentDeploymentAction = null;
    this.isDeploymentActionEditMode = false;
  }

  // Colored status pill + initials avatar of a ticket row
  _ticketDisplayFields(ticket) {
    const authorLabel = ticket.authorLabel || "";
    return {
      statusPillClass: getTicketStatusPillClass(ticket.statusLabel),
      authorInitials: getInitials(authorLabel),
      authorAvatarClass: authorLabel ? getAvatarClass(authorLabel) : "",
    };
  }

  // Colored type/when pills + initials avatar of the pull request author,
  // shared by the aggregated actions and the ones edited in the modal
  _actionDisplayFields(typeCode, whenCode, authorLabel) {
    const author = authorLabel || "";
    return {
      typePillClass: getActionTypePillClass(typeCode),
      whenPillClass: getActionWhenPillClass(whenCode),
      authorLabel: author,
      authorInitials: getInitials(author),
      authorAvatarClass: author ? getAvatarClass(author) : "",
    };
  }

  // Author of the pull request the modal is currently showing (single PR mode)
  _modalPrAuthorLabel() {
    return this.modalPullRequests.length === 1
      ? this.modalPullRequests[0].authorLabel || ""
      : "";
  }

  _aggregateTicketsFromPRs(prs) {
    if (!Array.isArray(prs)) {
      return [];
    }

    const ticketsMap = new Map();

    // Collect all tickets from all PRs, tracking ALL PRs each ticket belongs to
    for (const pr of prs) {
      if (pr.relatedTickets && Array.isArray(pr.relatedTickets)) {
        // A story cherry-picked by hand says so next to its reference in the Tickets tab too
        const cherryPick = this._cherryPickInfo(pr);
        // Where the ticket was found belongs to the pair: the tooltip of the Tickets tab lists it
        // for every Pull Request of the ticket
        const prEntry = (ticket) => ({
          number: pr.number,
          title: pr.title,
          webUrl: pr.webUrl,
          cherryPickLabel: cherryPick ? cherryPick.label : "",
          cherryPickTitle: cherryPick ? cherryPick.title : "",
          cherryPickPillClass: cherryPick ? cherryPick.pillClass : "",
          foundIn: ticket.foundIn || [],
        });
        for (const ticket of pr.relatedTickets) {
          if (ticket && ticket.id) {
            if (!ticketsMap.has(ticket.id)) {
              // First time seeing this ticket - create entry with first PR
              ticketsMap.set(ticket.id, {
                ticketId: ticket.id,
                subject: ticket.subject || "",
                status: ticket.status || "",
                statusLabel: ticket.statusLabel || "",
                author: ticket.author || "",
                authorLabel: ticket.authorLabel || "",
                url: ticket.url || "",
                ...this._ticketDisplayFields(ticket),
                prs: [prEntry(ticket)],
              });
            } else {
              // Ticket already exists - add this PR to the list
              const existingTicket = ticketsMap.get(ticket.id);
              existingTicket.prs.push(prEntry(ticket));
            }
          }
        }
      }
    }

    // Convert to array with one row per ticket (multiple PRs shown in same row)
    const ticketRows = [];
    for (const ticketData of ticketsMap.values()) {
      // Sort PRs by number for consistent display
      ticketData.prs.sort((a, b) => {
        const aNum = parseInt(a.number);
        const bNum = parseInt(b.number);
        if (!isNaN(aNum) && !isNaN(bNum)) {
          return aNum - bNum;
        }
        return String(a.number).localeCompare(String(b.number));
      });

      // Create multi-line PR label (one line per PR)
      const prLabels = ticketData.prs.map(
        (pr) => `#${pr.number || ""} - ${pr.title || ""}`,
      );
      const prLabel = prLabels.join("\n");

      // Use first PR's webUrl for the link (or could omit link if multiple)
      const prWebUrl = ticketData.prs[0]?.webUrl || "";

      ticketRows.push({
        id: ticketData.ticketId,
        subject: ticketData.subject,
        status: ticketData.status,
        statusLabel: ticketData.statusLabel,
        statusPillClass: ticketData.statusPillClass,
        author: ticketData.author,
        authorLabel: ticketData.authorLabel,
        authorInitials: ticketData.authorInitials,
        authorAvatarClass: ticketData.authorAvatarClass,
        url: ticketData.url,
        prLabel: prLabel,
        prWebUrl: prWebUrl,
        prs: ticketData.prs,
      });
    }

    // Sort by ticket ID
    ticketRows.sort((a, b) => {
      const aTicketNum = parseInt(a.id);
      const bTicketNum = parseInt(b.id);
      if (!isNaN(aTicketNum) && !isNaN(bTicketNum)) {
        return aTicketNum - bTicketNum;
      }
      return a.id.localeCompare(b.id);
    });

    return ticketRows;
  }

  get modalTitle() {
    if (this.modalMode === "singlePR" && this.modalPullRequests.length === 1) {
      const pr = this.modalPullRequests[0];
      if (pr.number === -1) {
        return pr.title || this.i18n.pullRequestLabel;
      }
      return `#${pr.number} - ${pr.title || this.i18n.pullRequestLabel}`;
    }
    if (this.explorerMode && this.modalPullRequests.length === 0) {
      return this.i18n.pullRequestsExplorer;
    }
    const prLabel =
      this.prButtonInfo?.pullRequestLabel || this.i18n.pullRequestLabel;
    const count = this.modalPullRequests.length;
    return this.t("prModalTitle", {
      prLabel,
      branch: this.modalBranchName,
      count,
    });
  }

  // Branch-mode modal header parts: "<PR label>s in" + branch chip + count
  // badge (the single string form stays available through modalTitle).
  get modalTitlePrefix() {
    const prLabel =
      this.prButtonInfo?.pullRequestLabel || this.i18n.pullRequestLabel;
    return this.t("prModalTitlePrefix", { prLabel });
  }

  get modalPrCount() {
    return this.modalPullRequests.length;
  }

  // Branch-mode modals use the chip + badge title layout; single-PR modals
  // whose PR is not yet created (number === -1) fall back to the plain title.
  get showBranchModalTitle() {
    return this.modalMode !== "singlePR";
  }

  get showPlainModalTitle() {
    return this.modalMode === "singlePR" && !this.isSinglePRMode;
  }

  // ---- Major branch deployment check, last tab of a major branch window ----

  get showModalMajorBranchCheck() {
    return (
      !!this.modalMajorBranchCheck &&
      this.modalMode !== "singlePR" &&
      !this.isFeaturePrModal
    );
  }

  // Spinner on the tab while the check runs, like the job tabs of a Pull Request
  get majorBranchCheckTabEndIcon() {
    return this.modalMajorBranchCheck?.status === "running"
      ? "utility:spinner"
      : null;
  }

  get modalMajorBranchCheckFound() {
    return this.modalMajorBranchCheck?.found === true;
  }

  get modalMajorBranchCheckPillClass() {
    return `hardis-pill hardis-status-${this.modalMajorBranchCheck?.status || "unknown"}`;
  }

  get modalMajorBranchCheckStatusLabel() {
    const labels = {
      success: this.i18n.majorBranchCheckStatusSuccess,
      failed: this.i18n.majorBranchCheckStatusFailed,
      running: this.i18n.majorBranchCheckStatusRunning,
      pending: this.i18n.majorBranchCheckStatusPending,
    };
    return (
      labels[this.modalMajorBranchCheck?.status] || this.i18n.jobStatusUnknown
    );
  }

  get modalMajorBranchCheckRanAt() {
    const check = this.modalMajorBranchCheck || {};
    const date = check.finishedAt || check.startedAt;
    return date
      ? this.t("majorBranchCheckRanAt", { date: this._formatCompactDate(date) })
      : "";
  }

  get modalMajorBranchCheckDuration() {
    return formatDuration(this.modalMajorBranchCheck?.durationSeconds);
  }

  get modalMajorBranchCheckStaleText() {
    const check = this.modalMajorBranchCheck || {};
    if (check.stale !== true) {
      return "";
    }
    if (check.staleReason === "deployedAfter") {
      return this.i18n.majorBranchCheckStaleDeployedAfter;
    }
    return this.t("majorBranchCheckStaleAge", {
      hours: this.pipelineData?.majorBranchDeploymentCheckValidityHours || 24,
    });
  }

  get modalMajorBranchCheckHasUrl() {
    return !!safeWebUrl(this.modalMajorBranchCheck?.webUrl);
  }

  handleOpenMajorBranchCheckJob() {
    const url = safeWebUrl(this.modalMajorBranchCheck?.webUrl);
    if (!url) {
      return;
    }
    window.sendMessageToVSCode({ type: "openExternal", data: { url } });
  }

  handleOpenMajorBranchCheckDoc() {
    window.sendMessageToVSCode({
      type: "openExternal",
      data: { url: MAJOR_BRANCH_CHECK_DOC_URL },
    });
  }

  get majorBranchCheckEnabled() {
    return this.pipelineData?.majorBranchDeploymentCheckEnabled === true;
  }

  // ---- Release versions (releaseVersioning): legend, Releases tab, Release version tab ----

  // A branch config declares the feature: the toggle and the tabs are there before any version
  get releaseVersioningDeclared() {
    return this.pipelineData?.releaseVersioningDeclared === true;
  }

  // The CLI listed the versions
  get releaseVersioningEnabled() {
    return this.pipelineData?.releaseVersioningEnabled === true;
  }

  get releaseVersionsFailed() {
    return this.releaseVersionsStatus === "failed";
  }

  get releaseVersionsPending() {
    return !this.releaseVersioningEnabled && !this.releaseVersionsFailed;
  }

  get showReleaseVersionsLegend() {
    return this.releaseVersioningEnabled && this.showReleaseVersions;
  }

  // The Versions toggle turns a spinner while the versions load
  get isLoadingReleaseVersions() {
    return (
      this.releaseVersioningDeclared &&
      this.showReleaseVersions &&
      this.releaseVersionsPending
    );
  }

  get showVersionsFailedLegend() {
    return (
      this.releaseVersioningDeclared &&
      this.showReleaseVersions &&
      this.releaseVersionsFailed
    );
  }

  get versionsToggleClass() {
    return this.showReleaseVersions ? "hardis-seg on" : "hardis-seg";
  }

  get versionsTogglePressed() {
    return String(this.showReleaseVersions);
  }

  get versionsToggleBusy() {
    return String(this.isLoadingReleaseVersions);
  }

  // The diagram without its version chips: the hidden chip of each versioned branch and org
  // (drawn under the node by _drawNodeVersionChip), and the next version under the Pull Request
  // chip of each promotion. The text of a chip holds no "<" (BranchStrategyMermaidBuilder
  // escapes it), so each one ends at its first closing tag.
  _withoutReleaseVersions(diagram) {
    return diagram
      .replace(
        /<span class='hardis-node-version' style='display:none;'>.*?<\/span><\/span>/g,
        "",
      )
      .replace(
        /<br\/><span class='hardis-pill hardis-chip hardis-version-chip hardis-version-next'.*?<\/span>/g,
        "",
      );
  }

  get releaseRows() {
    return this._releaseVersionRows(this.pipelineData?.releaseVersionHistory);
  }

  get hasReleaseRows() {
    return this.releaseRows.length > 0;
  }

  get showReleaseRows() {
    return this.releaseVersioningEnabled && this.hasReleaseRows;
  }

  get showNoReleaseRows() {
    return this.releaseVersioningEnabled && !this.hasReleaseRows;
  }

  get releasesTabLabel() {
    const count = (this.pipelineData?.releaseVersionHistory || []).length;
    return count > 0
      ? this.t("releasesTabLabelWithCount", { count })
      : this.i18n.releasesTabLabel;
  }

  get releaseColumns() {
    return this._releaseColumns(true);
  }

  get releaseHistoryColumns() {
    return this._releaseColumns(false);
  }

  get showModalReleaseVersion() {
    return (
      !!this.modalReleaseVersion &&
      this.modalMode !== "singlePR" &&
      !this.isFeaturePrModal
    );
  }

  get modalReleaseVersionCurrent() {
    return this.modalReleaseVersion?.current || null;
  }

  get modalReleaseVersionChipClass() {
    return this._releaseVersionChipClass(this.modalReleaseVersionCurrent);
  }

  get modalReleaseVersionKindLabel() {
    return this.modalReleaseVersionCurrent?.prerelease
      ? this.i18n.releaseVersionReleaseCandidate
      : this.i18n.releaseVersionReleased;
  }

  get modalReleaseVersionDeployedAt() {
    return this._formatCompactDate(this.modalReleaseVersionCurrent?.deployedAt);
  }

  get modalReleaseVersionOrg() {
    return this.modalReleaseVersionCurrent?.org || "";
  }

  get modalReleaseVersionCommit() {
    return (this.modalReleaseVersionCurrent?.commit || "").substring(0, 8);
  }

  get modalReleaseVersionHasReleaseUrl() {
    return !!safeWebUrl(this.modalReleaseVersionCurrent?.releaseUrl);
  }

  get modalReleaseVersionHasTagUrl() {
    return !!safeWebUrl(this.modalReleaseVersionCurrent?.tagUrl);
  }

  get modalReleaseVersionHasJobUrl() {
    return !!safeWebUrl(this.modalReleaseVersionCurrent?.jobUrl);
  }

  // Versions the promotions into this branch would create, one line per source branch
  get modalReleaseVersionNextRows() {
    return (this.modalReleaseVersion?.next || []).map((next) => ({
      key: `${next.sourceBranch}>${next.tag}`,
      tag: next.tag,
      text: this.t("releaseVersionNextFrom", {
        source: next.sourceBranch,
      }),
    }));
  }

  get modalReleaseVersionHasNext() {
    return this.modalReleaseVersionNextRows.length > 0;
  }

  get modalReleaseHistoryRows() {
    return this._releaseVersionRows(this.modalReleaseVersion?.history);
  }

  get modalReleaseHasHistory() {
    return this.modalReleaseHistoryRows.length > 0;
  }

  handleOpenReleaseVersionRelease() {
    this._openReleaseUrl(this.modalReleaseVersionCurrent?.releaseUrl);
  }

  handleOpenReleaseVersionTag() {
    this._openReleaseUrl(this.modalReleaseVersionCurrent?.tagUrl);
  }

  handleOpenReleaseVersionJob() {
    this._openReleaseUrl(this.modalReleaseVersionCurrent?.jobUrl);
  }

  handleGenerateReleaseVersionNotes() {
    this._runReleaseNotesForTag(this.modalReleaseVersionCurrent?.tag);
  }

  handleReleaseRowAction(event) {
    const action = event.detail?.action;
    const row = event.detail?.row;
    if (!action || !row) {
      return;
    }
    if (action.name === "view_pr" && row.prNumber > 0) {
      this.openPullRequestView({ prNumber: row.prNumber });
    } else if (action.name === "open_release") {
      this._openReleaseUrl(row.releaseUrl);
    } else if (action.name === "open_tag") {
      this._openReleaseUrl(row.tagUrl);
    } else if (action.name === "release_notes") {
      this._runReleaseNotesForTag(row.tag);
    }
  }

  // Columns of the Releases tab, and of the history of one branch (without the Branch column)
  _releaseColumns(withBranch) {
    const columns = [
      {
        key: "version",
        label: this.i18n.releaseVersionColumnVersion,
        fieldName: "tag",
        type: "typePill",
        initialWidth: 160,
        typeAttributes: {
          label: { fieldName: "tag" },
          pillClass: { fieldName: "versionPillClass" },
          url: { fieldName: "versionUrl" },
          tooltip: { fieldName: "versionTooltip" },
        },
      },
    ];
    if (withBranch) {
      columns.push({
        key: "branch",
        label: this.i18n.releaseVersionColumnBranch,
        fieldName: "branchName",
        type: "branchChip",
      });
    }
    columns.push(
      {
        key: "deployed",
        label: this.i18n.releaseVersionColumnDeployed,
        fieldName: "deployedLabel",
        type: "text",
        cellAttributes: { class: "hardis-date-cell" },
      },
      {
        key: "pullRequest",
        label: this.prLabel,
        fieldName: "prText",
        type: "button",
        typeAttributes: {
          label: { fieldName: "prText" },
          name: "view_pr",
          variant: "base",
          disabled: { fieldName: "prDisabled" },
        },
      },
      {
        key: "links",
        label: this.i18n.releaseVersionColumnLinks,
        type: "action",
        typeAttributes: {
          rowActions: (row, doneCallback) =>
            doneCallback(this._releaseRowActions(row)),
        },
      },
    );
    return columns;
  }

  _releaseRowActions(row) {
    const actions = [];
    if (row?.releaseUrl) {
      actions.push({
        label: this.i18n.releaseVersionOpenRelease,
        name: "open_release",
        iconName: "utility:new_window",
      });
    }
    if (row?.tagUrl) {
      actions.push({
        label: this.i18n.releaseVersionOpenTag,
        name: "open_tag",
        iconName: "utility:new_window",
      });
    }
    actions.push({
      label: this.i18n.releaseVersionGenerateNotes,
      name: "release_notes",
      iconName: "utility:document_preview",
    });
    return actions;
  }

  _releaseVersionRows(entries) {
    return (Array.isArray(entries) ? entries : [])
      .filter((entry) => entry && entry.tag)
      .map((entry, index) => {
        const releaseUrl = safeWebUrl(entry.releaseUrl);
        const tagUrl = safeWebUrl(entry.tagUrl);
        return {
          id: `${entry.tag}-${index}`,
          tag: entry.tag,
          versionPillClass: this._releaseVersionChipClass(entry),
          versionUrl: releaseUrl || tagUrl || null,
          versionTooltip: entry.prerelease
            ? this.i18n.releaseVersionReleaseCandidate
            : this.i18n.releaseVersionReleased,
          branchName: entry.branchName || "",
          deployedLabel: this._formatCompactDate(entry.deployedAt),
          prNumber: entry.pullRequest || 0,
          prText: entry.pullRequest ? `#${entry.pullRequest}` : "",
          prDisabled: !entry.pullRequest,
          releaseUrl,
          tagUrl,
        };
      });
  }

  // Filled for a released version, outlined for a release candidate (global-theme.css)
  _releaseVersionChipClass(entry) {
    return entry?.prerelease
      ? "hardis-pill hardis-version-chip hardis-version-rc"
      : "hardis-pill hardis-version-chip hardis-version-released";
  }

  _openReleaseUrl(value) {
    const url = safeWebUrl(value);
    if (!url) {
      return;
    }
    window.sendMessageToVSCode({ type: "openExternal", data: { url } });
  }

  // The release notes of one version, generated by sfdx-hardis
  _runReleaseNotesForTag(tag) {
    if (!tag || !SAFE_RELEASE_TAG.test(tag)) {
      return;
    }
    window.sendMessageToVSCode({
      type: "runCommand",
      data: {
        command: `sf hardis:doc:release-notes --mode post --release-tag ${tag}`,
      },
    });
  }

  get modalPrsTabLabel() {
    const prLabel =
      this.prButtonInfo?.pullRequestLabel || this.i18n.pullRequestLabel;
    const count = this.modalPullRequests.length;
    return this.t("prModalPrsTab", { prLabel, count });
  }

  get modalTicketsTabLabel() {
    const count = this.modalTickets.length;
    return this.t("ticketsTab", { count });
  }

  get modalActionsTabLabel() {
    const count = this.modalActions.length;
    return this.t("deploymentActionsTab", { count });
  }

  get showPRTab() {
    return this.modalMode !== "singlePR";
  }

  // A vehicle Pull Request (a promotion, or a merge between two major branches) lists the
  // Pull Requests it carries, each one opening in the panel like any row of a branch window
  get showCarriedPrTab() {
    return this.isSinglePRMode && this.modalIsMajorPr;
  }

  get modalCarriedPullRequests() {
    if (!this.showCarriedPrTab) {
      return [];
    }
    const carried = this.modalPullRequests[0].aggregatedPullRequests || [];
    // Mapped once per Pull Request shown: a new array at each render would redraw the table
    if (this._carriedPrsSource !== carried) {
      this._carriedPrsSource = carried;
      this._carriedPrsMapped = this._mapPrsWithIcons(carried);
    }
    return this._carriedPrsMapped;
  }

  get modalCarriedPrsTabLabel() {
    const prLabel =
      this.prButtonInfo?.pullRequestLabel || this.i18n.pullRequestLabel;
    return this.t("prModalPrsTab", {
      prLabel,
      count: this.modalCarriedPullRequests.length,
    });
  }

  get hasBranchPullRequests() {
    return this.modalPullRequests && this.modalPullRequests.length > 0;
  }

  // "Preview release notes" prepares notes for a not-yet-merged source branch,
  // which is meaningless for a top branch (e.g. main/prod), so hide it there.
  get showPreviewReleaseNotes() {
    return this.hasBranchPullRequests && !this.modalIsTopBranch;
  }

  // Selected go-live combobox option (top branches only), if any.
  get _selectedGoLiveOption() {
    if (!this.modalIsTopBranch || !this.selectedGoLiveId) {
      return null;
    }
    return (
      this.modalGoLives.find((g) => g.value === this.selectedGoLiveId) || null
    );
  }

  // The notes buttons state their exact scope. Merging into a top branch (no
  // merge target, e.g. main) is a release/go-live; merging between other major
  // branches (e.g. integ -> uat) is only a promotion, and sfdx-hardis titles
  // that document "Promotion Notes", so the wording matches:
  // - top branch + go-live selected: release notes of that go-live
  // - top branch fallback: release notes of the latest release in the branch
  // - other branches: promotion notes (latest promotion into the branch)
  get generateReleaseNotesLabel() {
    const goLiveOption = this._selectedGoLiveOption;
    if (goLiveOption) {
      let goLive = goLiveOption.label || "";
      if (goLive.length > 50) {
        goLive = goLive.slice(0, 47) + "…";
      }
      return this.t("generateReleaseNotesForGoLive", { goLive });
    }
    if (this.modalIsTopBranch) {
      return this.t("generateReleaseNotesForBranch", {
        branch: this.modalBranchName,
      });
    }
    return this.t("generatePromotionNotes", {
      branch: this.modalBranchName,
    });
  }

  get generateReleaseNotesTitle() {
    const goLiveOption = this._selectedGoLiveOption;
    if (goLiveOption) {
      return this.t("generateReleaseNotesForGoLiveHelp", {
        goLive: goLiveOption.label || "",
        branch: this.modalBranchName,
      });
    }
    if (this.modalIsTopBranch) {
      return this.t("generateReleaseNotesForBranchHelp", {
        branch: this.modalBranchName,
      });
    }
    return this.t("generatePromotionNotesHelp", {
      branch: this.modalBranchName,
    });
  }

  get previewReleaseNotesLabel() {
    return this.t("previewPromotionNotes", {
      branch: this.modalBranchName,
    });
  }

  get previewReleaseNotesTitle() {
    return this.t("previewPromotionNotesHelp", {
      branch: this.modalBranchName,
    });
  }

  // Show the go-lives selector only for top branches that have at least one
  // go-live to choose from.
  get showGoLivesSelector() {
    return this.modalIsTopBranch && this.modalGoLives.length > 0;
  }

  get isSinglePRMode() {
    if (this.modalMode !== "singlePR") {
      return false;
    }
    // Don't show PR-specific features if PR number is -1 (not yet created)
    if (this.modalPullRequests.length === 1) {
      const pr = this.modalPullRequests[0];
      return pr.number !== -1;
    }
    return false;
  }

  get showAddActionButton() {
    return (
      this.modalMode === "singlePR" &&
      !this.modalIsMajorPr &&
      !this.modalActionsFromBranch
    );
  }

  // Actions of several Pull Requests listed in one table (branch mode, or a
  // Pull Request between two major branches): read-only, with author and PR
  get modalActionsAggregated() {
    return this.modalMode !== "singlePR" || this.modalIsMajorPr;
  }

  get showMajorPrActionsHint() {
    return this.modalMode === "singlePR" && this.modalIsMajorPr;
  }

  get majorPrActionsHint() {
    if (this.modalIsPromotionPr) {
      const carried =
        (this.modalPullRequests[0] || {}).aggregatedPullRequests || [];
      let hint = this.t("deploymentActionsPromotionHint", {
        branch: this.modalBranchName,
        count: carried.length,
        prList: carried.map((pr) => `#${pr.number}`).join(", ") || "-",
      });
      if (this.modalPromotionUnresolved.length > 0) {
        hint +=
          " " +
          this.t("deploymentActionsPromotionUnresolved", {
            prList: this.modalPromotionUnresolved
              .map((number) => `#${number}`)
              .join(", "),
          });
      }
      return hint;
    }
    return this.t("deploymentActionsAggregatedHint", {
      branch: this.modalBranchName,
    });
  }

  // ---- External tests (sfdx-hardis) ----

  // The tab is there when at least one gate applies to the Pull Request
  get showExternalTestsTab() {
    return (
      this.isSinglePRMode &&
      (this.externalTestGates?.preDeploy?.length || 0) +
        (this.externalTestGates?.postDeploy?.length || 0) >
        0
    );
  }

  // The window of a major branch shows what its pill says: the results of its external tests
  get showBranchExternalTestsTab() {
    return (
      !this.isSinglePRMode &&
      !this.isFeaturePrModal &&
      this.branchExternalTestResults.length > 0
    );
  }

  get branchExternalTestResults() {
    const results =
      this.externalTestBranchChecks[this.modalBranchName]?.result?.results;
    return Array.isArray(results) ? results : [];
  }

  // The results of a branch carry their gate: the tab lists them as gates, with these results
  get branchExternalTestGates() {
    const results = this.branchExternalTestResults;
    return {
      preDeploy: results.filter((result) => result.when === "pre-deploy"),
      postDeploy: results.filter((result) => result.when === "post-deploy"),
    };
  }

  get branchExternalTestCheck() {
    return this.branchExternalTestGates;
  }

  get branchExternalTestCheckedAt() {
    return this.externalTestBranchChecks[this.modalBranchName]?.checkedAt || 0;
  }

  get branchExternalTestsTabLabel() {
    return `${this.i18n.externalTestsTab} (${this.branchExternalTestResults.length})`;
  }

  get branchExternalTestsNote() {
    return this.t("externalTestBranchNote", { branch: this.modalBranchName });
  }

  // Check button of the tab of a branch: the test tools are read again for it
  handleBranchExternalTestsCheck() {
    const branch = this.modalBranchName;
    if (!branch) {
      return;
    }
    this._externalTestBranchCheckRequestId += 1;
    this.externalTestBranchCheckLoading = true;
    window.sendMessageToVSCode({
      type: "checkExternalTests",
      data: {
        branch,
        requestId: this._externalTestBranchCheckRequestId,
        force: true,
      },
    });
  }

  // Run button of the tab of a branch: a pre-deployment gate whose tests run on its sources
  handleBranchExternalTestGateRun(event) {
    const gateId = String(event.detail?.id || "");
    const branch = this.modalBranchName;
    if (!branch || !gateId) {
      return;
    }
    window.sendMessageToVSCode({
      type: "runExternalTestGate",
      data: { branch, gateId },
    });
    if (!this.externalTestBranchRunningIds.includes(gateId)) {
      this.externalTestBranchRunningIds = [
        ...this.externalTestBranchRunningIds,
        gateId,
      ];
    }
  }

  _handleReturnBranchExternalTestCheck(data) {
    if (data.result) {
      this._setExternalTestBranchCheck(
        data.branch,
        data.result,
        data.checkedAt,
      );
      const mermaidSvg = this.template.querySelector(".mermaid svg");
      if (mermaidSvg) {
        this._drawNodeCountBubbles(mermaidSvg);
      }
    }
    if (data.requestId === this._externalTestBranchCheckRequestId) {
      this.externalTestBranchCheckLoading = false;
    }
  }

  get externalTestsTabLabel() {
    const count =
      (this.externalTestGates?.preDeploy?.length || 0) +
      (this.externalTestGates?.postDeploy?.length || 0);
    return `${this.i18n.externalTestsTab} (${count})`;
  }

  // The gates of the Pull Request live in its actions file: changed where its actions are
  get canEditExternalTestGates() {
    return this.showAddActionButton && this.isSinglePRMode;
  }

  get hasExternalTestProviderIcons() {
    return this.externalTestProviderIcons.length > 0;
  }

  // The ticketing icon keeps the space before the settings buttons, unless test tools follow it
  get ticketProviderButtonClass() {
    return this.hasExternalTestProviderIcons
      ? "slds-button provider-button"
      : "slds-button provider-button slds-m-right_medium";
  }

  // Test tools of the project and whether each one is connected: the logo of the tool, or a test
  // icon for a tool without one (a generic command), greyed when not connected (or not checked yet)
  handleReturnExternalTestProviders(data) {
    const rows = buildExternalTestProviderRows(
      Array.isArray(data?.declared) ? data.declared : [],
      Array.isArray(data?.statuses) ? data.statuses : null,
      (key, vars) => this.t(key, vars),
      { checking: data?.checking === true },
    );
    this.externalTestProviderIcons = rows.map((row) => {
      const stateClass = row.connected ? "provider-colored" : "provider-grey";
      return {
        ...row,
        // The logo of its kind: a generic command named aer has the test icon
        logoUrl: this.getImageUrl(row.providerType),
        logoClass: `provider-icon ${stateClass}`,
        iconClass: `hardis-tile tests provider-icon ${stateClass}`,
        // Whether it is connected is not known yet: a spinner turns over its icon until it is
        unknownYet: row.state === "checking" || row.state === "notChecked",
      };
    });
  }

  // A test tool of the header, or the link of the External tests tab: the Pipeline Settings open on
  // the External tests tab of the project, where the test tools are declared
  handleShowExternalTestProviders() {
    window.sendMessageToVSCode({
      type: "runVsCodeCommand",
      data: {
        command: "vscode-sfdx-hardis.showPipelineConfig",
        args: [null, this.i18n.externalTestsSection],
      },
    });
  }

  // Click on the logo of a test tool: VS Code asks for its secrets, or opens the settings of a tool
  // that has none
  handleExternalTestProviderClick(event) {
    window.sendMessageToVSCode({
      type: "connectExternalTestProvider",
      data: { provider: event.currentTarget?.dataset?.provider || "" },
    });
  }

  // The open Pull Requests, each one with its external test status once it is known
  get openPullRequestRows() {
    if (Object.keys(this.externalTestBadges).length === 0) {
      return this.openPullRequests;
    }
    return this.openPullRequests.map((pr) => {
      const badge = this.externalTestBadges[`pr:${pr.number}`];
      return badge
        ? {
            ...pr,
            externalTestLabel: badge.label,
            externalTestPillClass: badge.pillClass,
            externalTestUrl: badge.url,
          }
        : pr;
    });
  }

  // A Tests column, only when an open Pull Request has a status: a project without external test
  // gates keeps its table as it was
  get openPrColumns() {
    const hasBadge = this.openPullRequests.some(
      (pr) => !!this.externalTestBadges[`pr:${pr.number}`],
    );
    if (!hasBadge) {
      return this.prColumns;
    }
    const width = 140;
    const columns = this.prColumns.map((column) =>
      column.key === "title" && column.initialWidth > 200 + width
        ? { ...column, initialWidth: column.initialWidth - width }
        : column,
    );
    const statusIndex = columns.findIndex((column) => column.key === "status");
    columns.splice(statusIndex + 1, 0, {
      key: "externalTests",
      label: this.i18n.externalTestColumnTests,
      fieldName: "externalTestLabel",
      type: "statusPill",
      initialWidth: width,
      wrapText: false,
      typeAttributes: {
        label: { fieldName: "externalTestLabel" },
        pillClass: { fieldName: "externalTestPillClass" },
        url: { fieldName: "externalTestUrl" },
      },
    });
    return columns;
  }

  // The gates of the Pull Request shown: sfdx-hardis lists them (no test tool is called), then
  // their results are read when there is at least one
  _requestExternalTestGates(force = false) {
    const pr = this.singlePullRequest;
    if (!pr || !(pr.number > 0)) {
      return;
    }
    this._externalTestGatesRequestId += 1;
    this.externalTestGatesLoading = true;
    window.sendMessageToVSCode({
      type: "loadExternalTestGates",
      data: {
        prNumber: pr.number,
        requestId: this._externalTestGatesRequestId,
        mayDeclare: this._pullRequestMayDeclareExternalTestGates(pr),
        force,
      },
    });
  }

  handleReturnExternalTestGates(data) {
    if (
      data?.requestId !== this._externalTestGatesRequestId ||
      data?.prNumber !== this.singlePullRequest?.number
    ) {
      return;
    }
    this.externalTestGatesLoading = false;
    this.externalTestGates = data.gates || { preDeploy: [], postDeploy: [] };
    this.externalTestSchemas = data.schemas || null;
    this.externalTestDeclaredProviders = Array.isArray(data.providers)
      ? data.providers
      : null;
    if (this.showExternalTestsTab) {
      this._requestExternalTestCheck(false);
    }
  }

  // Latest results of the gates, read by sfdx-hardis from the test tools (seconds)
  _requestExternalTestCheck(force) {
    const pr = this.singlePullRequest;
    if (!pr || !(pr.number > 0)) {
      return;
    }
    this._externalTestCheckRequestId += 1;
    this.externalTestCheckLoading = true;
    window.sendMessageToVSCode({
      type: "checkExternalTests",
      data: {
        prNumber: pr.number,
        requestId: this._externalTestCheckRequestId,
        force: force === true,
      },
    });
  }

  handleReturnExternalTestCheck(data) {
    if (data?.branch) {
      this._handleReturnBranchExternalTestCheck(data);
      return;
    }
    if (data?.prNumber > 0 && data.result) {
      this._setExternalTestBadge(
        `pr:${data.prNumber}`,
        externalTestBadgeOfPullRequest(data.result, (key, vars) =>
          this.t(key, vars),
        ),
      );
    }
    if (
      data?.requestId !== this._externalTestCheckRequestId ||
      data?.prNumber !== this.singlePullRequest?.number
    ) {
      return;
    }
    this.externalTestCheckLoading = false;
    this.externalTestCheck = data.result || null;
    this.externalTestCheckedAt = data.result
      ? data.checkedAt || Date.now()
      : -1;
  }

  // Check button of the tab: the test tools are read again
  handleExternalTestsCheck() {
    this._requestExternalTestCheck(true);
  }

  // Run button of a gate: sfdx-hardis runs it in the command runner, the tab reads the results
  // again when it ends
  handleExternalTestGateRun(event) {
    const gateId = String(event.detail?.id || "");
    const pr = this.singlePullRequest;
    if (!pr || !(pr.number > 0) || !gateId) {
      return;
    }
    window.sendMessageToVSCode({
      type: "runExternalTestGate",
      data: { prNumber: pr.number, gateId },
    });
    if (!this.externalTestRunningIds.includes(gateId)) {
      this.externalTestRunningIds = [...this.externalTestRunningIds, gateId];
    }
  }

  handleExternalTestGateSave(event) {
    const pr = this.singlePullRequest;
    if (!pr || !(pr.number > 0)) {
      return;
    }
    window.sendMessageToVSCode({
      type: "saveExternalTestGate",
      data: {
        prNumber: pr.number,
        when: event.detail?.when,
        gate: JSON.parse(JSON.stringify(event.detail?.gate || {})),
        original: event.detail?.original ? { ...event.detail.original } : null,
        warning: this.notOwnPrWarning,
      },
    });
  }

  handleExternalTestGateDelete(event) {
    const pr = this.singlePullRequest;
    if (!pr || !(pr.number > 0)) {
      return;
    }
    window.sendMessageToVSCode({
      type: "deleteExternalTestGate",
      data: {
        prNumber: pr.number,
        when: event.detail?.when,
        gateId: event.detail?.id,
        warning: this.notOwnPrWarning,
      },
    });
  }

  // The file of the Pull Request was written: the gates are listed again
  handleExternalTestGateSaved(data) {
    this.externalTestSaveOutcome = { ...(data || {}), token: Date.now() };
    if (data?.ok && data.prNumber === this.singlePullRequest?.number) {
      this._requestExternalTestGates(true);
    }
  }

  // A run started from the tab ended in the command runner
  handleExternalTestCompleted() {
    this.externalTestRunningIds = [];
    this.externalTestBranchRunningIds = [];
    if (this.showPRModal && this.showExternalTestsTab) {
      this._requestExternalTestCheck(true);
    }
    if (this.showPRModal && this.showBranchExternalTestsTab) {
      this.handleBranchExternalTestsCheck();
    }
  }

  // The file of deployment actions of the Pull Request, or its description, names a gate list
  _pullRequestMayDeclareExternalTestGates(pr) {
    return (
      pr?.declaresExternalTestGates === true ||
      EXTERNAL_TEST_GATES_IN_TEXT.test(String(pr?.description || ""))
    );
  }

  // The statuses of the open Pull Requests and of the major branches. The extension answers from
  // what it read recently, never for a project that declares no gate, and a few at a time
  _requestExternalTestBadges() {
    const pullRequests = (this.openPullRequests || []).filter(
      (pr) => pr && pr.number > 0,
    );
    const declaredInPullRequests = {};
    for (const pr of pullRequests) {
      if (this._pullRequestMayDeclareExternalTestGates(pr)) {
        declaredInPullRequests[String(pr.number)] = true;
      }
    }
    window.sendMessageToVSCode({
      type: "loadExternalTestBadges",
      data: {
        prNumbers: pullRequests.map((pr) => pr.number),
        branches: this.majorBranchNames,
        declaredInPullRequests,
      },
    });
  }

  handleReturnExternalTestBadge(data) {
    if (!data?.key || !data.result) {
      return;
    }
    const translate = (key, vars) => this.t(key, vars);
    if (data.kind === "branch") {
      this._setExternalTestBranchCheck(data.key, data.result, data.checkedAt);
      const mermaidSvg = this.template.querySelector(".mermaid svg");
      if (mermaidSvg) {
        this._drawNodeCountBubbles(mermaidSvg);
      }
    } else if (data.kind === "pr") {
      this._setExternalTestBadge(
        `pr:${data.key}`,
        externalTestBadgeOfPullRequest(data.result, translate),
      );
    }
  }

  // The result of a branch: its pill on the diagram and the External tests tab of its window
  _setExternalTestBranchCheck(branch, result, checkedAt) {
    this.externalTestBranchChecks = {
      ...this.externalTestBranchChecks,
      [branch]: { result, checkedAt: checkedAt || Date.now() },
    };
    this._setExternalTestBadge(
      `branch:${branch}`,
      externalTestBadgeOfBranch(result, (key, vars) => this.t(key, vars)),
    );
  }

  _setExternalTestBadge(key, badge) {
    const badges = { ...this.externalTestBadges };
    if (badge) {
      badges[key] = badge;
    } else {
      delete badges[key];
    }
    this.externalTestBadges = badges;
  }

  // Major branch of each node of the diagram, for its external test status
  _externalTestBranchesByNode() {
    const branches = new Map();
    for (const org of this.pipelineData?.orgs || []) {
      if (org?.name && this.externalTestBadges[`branch:${org.name}`]) {
        branches.set(`${this._sanitizeBranchName(org.name)}Branch`, org.name);
      }
    }
    return branches;
  }

  // The external test status of a major branch, above its node. Built like the version chip: an HTML
  // pill in a foreignObject of its own, so the theme-aware pill classes color it. Drawn again at
  // each fit, and when a status arrives
  _drawNodeExternalTestChip(node, branchesByNode) {
    node
      .querySelectorAll(".hardis-node-testrun-box")
      .forEach((holder) => holder.remove());
    const branch = branchesByNode.get(this._extractNodeIdentifier(node.id));
    const badge = branch ? this.externalTestBadges[`branch:${branch}`] : null;
    const box = badge ? this._getNodeShapeBox(node) : null;
    if (!box) {
      return;
    }
    const SVG_NS = "http://www.w3.org/2000/svg";
    const holder = document.createElementNS(SVG_NS, "foreignObject");
    holder.setAttribute("class", "hardis-node-testrun-box");
    holder.setAttribute("data-branch", branch);
    holder.setAttribute("style", "overflow:visible;cursor:pointer;");
    const wrapper = document.createElement("div");
    wrapper.setAttribute(
      "style",
      "display:inline-flex;white-space:nowrap;line-height:normal;",
    );
    const pill = document.createElement("span");
    pill.className = badge.pillClass;
    pill.title = this.t("externalTestBranchPillTitle", { label: badge.label });
    const dot = document.createElement("span");
    dot.className = "hardis-pill-dot";
    pill.appendChild(dot);
    pill.appendChild(document.createTextNode(badge.label));
    wrapper.appendChild(pill);
    holder.appendChild(wrapper);
    node.appendChild(holder);
    holder.setAttribute("width", "400");
    holder.setAttribute("height", "40");
    const width = Math.ceil(wrapper.offsetWidth) + 2;
    const height = Math.ceil(wrapper.offsetHeight) + 2;
    const gap = 4;
    holder.setAttribute("width", String(width));
    holder.setAttribute("height", String(height));
    holder.setAttribute("x", String(box.x + box.width / 2 - width / 2));
    holder.setAttribute("y", String(box.y - height - gap));
  }

  handleAddNewAction() {
    // Create a new empty action with PR info
    if (this.modalPullRequests.length === 1) {
      const pr = this.modalPullRequests[0];
      this.currentDeploymentAction = {
        id: "",
        label: "",
        type: null,
        when: null,
        command: "",
        parameters: {},
        // Match the sfdx-hardis CLI default so the toggle shows what will
        // actually happen instead of appearing off by default
        runOnlyOnceByOrg: true,
        pullRequest: {
          number: pr.number,
          title: pr.title,
          webUrl: pr.webUrl,
        },
      };
      this.isDeploymentActionEditMode = true;
      this.showDeploymentActionModal = true;
    }
  }

  _sortActions(actionRows) {
    // Sort by when (Pre-Deploy first, then Post-Deploy), then by PR number
    return actionRows.sort((a, b) => {
      // First sort by when code
      const whenOrder = { "pre-deploy": 0, "post-deploy": 1, unknown: 2 };
      const whenA = whenOrder[a.whenCode ?? a.when] ?? 2;
      const whenB = whenOrder[b.whenCode ?? b.when] ?? 2;

      if (whenA !== whenB) {
        return whenA - whenB;
      }

      // Then sort by PR number
      const prNumA = parseInt(a.prNumber) || 0;
      const prNumB = parseInt(b.prNumber) || 0;
      return prNumA - prNumB;
    });
  }

  _aggregateActionsFromPRs(prs) {
    if (!Array.isArray(prs)) {
      return [];
    }

    const actionRows = [];

    for (const pr of prs) {
      if (pr.deploymentActions && Array.isArray(pr.deploymentActions)) {
        for (const [orderIndex, action] of pr.deploymentActions.entries()) {
          if (action) {
            const when = action.when;
            const whenLabel = this._getActionWhenLabel(when);
            const typeCode = action.type || "command";
            const typeLabel = this._getActionTypeLabel(typeCode);
            const typeIconName = this._getActionTypeIconName(typeCode);

            // Store full action object for modal
            const fullAction = {
              ...action,
              pullRequest: {
                number: pr.number,
                title: pr.title,
                webUrl: pr.webUrl,
              },
            };

            actionRows.push({
              id: `${pr.number}-${action.type || "action"}-${actionRows.length}`,
              label: action.label || this.i18n.unnamedAction,
              type: typeLabel,
              typeIconName: typeIconName,
              typeCode: typeCode,
              when: whenLabel,
              whenCode: when,
              ...this._actionDisplayFields(typeCode, when, pr.authorLabel),
              prLabel: `#${pr.number} - ${pr.title || ""}`,
              prWebUrl: pr.webUrl || "",
              prNumber: pr.number || 0,
              prTitle: pr.title || "",
              orderIndex,
              // Read from another branch than the checked out one: sfdx-hardis, which reads
              // the file of the checkout, can neither run it, move it nor record it ahead
              outOfCheckout: ["branch", "unreadable"].includes(
                pr.deploymentActionsSource,
              ),
              _fullAction: fullAction,
            });
          }
        }
      }
    }

    // Use the shared sorting method
    return this._sortActions(actionRows);
  }

  _fromBranchNote(fromBranchKey) {
    const pr = this.modalPullRequests[0];
    return pr?.deploymentActionsSource === "unreadable"
      ? this.t("prViewActionsUnreadable", { prLabel: this.prLabel })
      : this.t(fromBranchKey, {
          branch: pr?.deploymentActionsBranch || "",
        });
  }

  _getActionWhenLabel(whenCode) {
    if (whenCode === "pre-deploy") {
      return this.i18n.preDeploy;
    }
    if (whenCode === "post-deploy") {
      return this.i18n.postDeploy;
    }
    return this.i18n.unknownLabel;
  }

  _getActionTypeLabel(typeCode) {
    return getActionTypeLabel(
      typeCode,
      (labelKey) => this.t(labelKey),
      this.customFunctions,
    );
  }

  _getActionTypeIconName(typeCode) {
    return getActionTypeIconName(typeCode);
  }

  // The same diagram, drawn again with or without its version chips. The toggle re-renders the
  // template (its class changes), and renderedCallback draws the diagram again since lastDiagram
  // no longer matches: a second render here would draw it twice
  _setShowReleaseVersions(value) {
    if (value === this.showReleaseVersions) {
      return;
    }
    this.showReleaseVersions = value;
    this.lastDiagram = "";
    if (value) {
      this._requestReleaseVersions();
    }
  }

  // Asks the extension for the versions, once: every caller is a place that shows them
  _requestReleaseVersions() {
    if (
      !this.releaseVersioningDeclared ||
      this.releaseVersionsStatus !== "notLoaded"
    ) {
      return;
    }
    this.releaseVersionsStatus = "loading";
    window.sendMessageToVSCode({ type: "loadReleaseVersions" });
  }

  // The toggle is on, or the Releases tab or the Release version tab of a branch is open
  get _releaseVersionsWanted() {
    return (
      this.showReleaseVersions ||
      this.template.querySelector(".pipeline-tabs")?.activeTabValue ===
        "releases" ||
      (this.showPRModal && this.modalActiveTabValue === "releaseVersion")
    );
  }
}

// Context a deployment action runs in: the one of its file, "all" when not set, and "all" for a
// manual step to do before the deployment, as the CLI decides
function fullActionContext(row) {
  return getEffectiveActionContext(row?._fullAction);
}
