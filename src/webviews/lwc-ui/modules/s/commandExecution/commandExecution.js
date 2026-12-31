/* eslint-disable */
// LWC: ignore parsing errors for import/export, handled by LWC compiler
// @ts-nocheck
// eslint-env es6
import { LightningElement, track, api } from "lwc";
import { SharedMixin } from "s/sharedMixin";
import PromptInput from "s/promptInput";

// Header identity tile: hue + icon by command family (2nd command part,
// e.g. "hardis:org:..." -> "org"). Hue names are the .hardis-tile aliases.
const TILE_HUE_BY_FAMILY = {
  org: "cyan",
  auth: "teal",
  doc: "violet",
  project: "green",
  source: "green",
  deploy: "green",
  work: "indigo",
  data: "teal",
  files: "teal",
  package: "violet",
  packagexml: "violet",
  scratch: "cyan",
  pool: "cyan",
  monitor: "amber",
  diagnose: "amber",
  lint: "amber",
  git: "indigo",
  config: "slate",
};
const TILE_ICON_BY_FAMILY = {
  org: "utility:salesforce1",
  auth: "utility:lock",
  doc: "utility:knowledge_base",
  project: "utility:open_folder",
  source: "utility:open_folder",
  deploy: "utility:upload",
  work: "utility:task",
  data: "utility:database",
  files: "utility:file",
  package: "utility:package",
  packagexml: "utility:package",
  scratch: "utility:refresh",
  pool: "utility:refresh",
  monitor: "utility:metrics",
  diagnose: "utility:metrics",
  git: "utility:merge",
  config: "utility:settings",
};

// A log line embedding a JSON payload longer than this is displayed as a preview,
// with the complete content available in a modal
const BIG_JSON_MIN_LENGTH = 600;
const BIG_JSON_PREVIEW_LENGTH = 400;
// Same for a plain text log line: above this size it would eat most of the panel
const BIG_TEXT_MIN_LENGTH = 1000;
const BIG_TEXT_MIN_LINES = 12;
const BIG_TEXT_PREVIEW_LENGTH = 500;
const BIG_TEXT_PREVIEW_LINES = 6;
// A progress reporting exactly 100 steps is a percentage, not a step counter:
// it is displayed as "42% complete" instead of "42 of 100 steps"
const PERCENT_TOTAL_STEPS = 100;
// Run again stays disabled this long when the extension does not start the new
// run in this panel (refused as a duplicate, authorization cancelled, terminal mode)
const RUN_AGAIN_RELEASE_MS = 5000;

export default class CommandExecution extends SharedMixin(LightningElement) {
  // Track user-toggled expanded state for sections in simple mode
  userSectionExpandState = {}; // { [sectionId]: boolean }
  // Table logs storage (sectionId -> table data)
  tableLogs = {};
  // For embedded prompt
  @track showEmbeddedPrompt = false;
  @track embeddedPromptData = null;
  // Message of a render error raised by a child component. When a question was being asked, the
  // prompt subtree is unmounted by LWC and nothing replaces it: the panel looked empty while the
  // CLI kept waiting for an answer that could no longer be given.
  @track promptRenderError = null;
  embeddedPromptListener = null;
  @track commandContext = null;
  @track commandDocUrl = null;
  @track commandLogFile = null;
  @track targetOrgUsername = null;
  @track reportFiles = []; // Track report files
  @track logLines = [];
  @track logSections = [];
  @track currentSection = null;
  @track isCompleted = false;
  // How the run ended, shown by the card under the timeline: { kind: "success" | "failed" |
  // "aborted", detail: first line of the error, confetti }. Null while it runs.
  @track completion = null;
  successConfettiEnabled = true;
  @track isStarting = false; // Panel opened but the CLI has not connected yet
  @track hasError = false;
  @track startTime = null;
  @track endTime = null;
  // Repaints the header duration every second while the command runs, even
  // when no log line arrives
  durationTimer = null;
  @track currentSubCommands = [];
  @track isWaitingForAnswer = false;
  @track latestQuestionId = null;
  @track lastQueryLogId = null;
  // sfdx-hardis query id -> id of the log line showing that query (structured query events)
  queryLogIds = {};
  // Set by the commandLabel WebSocket event, when a command names itself
  @track commandLabel = null;
  @track detailsMode = "simple"; // 'advanced' or 'simple'
  @track currentProgressSection = null; // Track current progress section
  readyMessageSent = false;
  @track isInAutocloseList = false;
  @track modalContent = null; // Complete content (JSON or text) displayed in the modal
  @track modalLanguage = "plaintext";
  @track autocloseCommands = [];
  // Set by a click on Run again, until the extension restarts this panel
  @track runAgainRequested = false;
  runAgainReleaseTimer = null;

  // Detect a content too big to be displayed inline, and keep only its beginning in the log line
  applyBigContentDetection(logLine) {
    // Action logs become section titles, which have no room for a preview block
    if (
      !logLine ||
      logLine.isQuestion ||
      logLine.isAnswer ||
      logLine.isTable ||
      logLine.logType === "action"
    ) {
      return;
    }
    const bigJson = this.extractBigJson(logLine.message);
    if (bigJson) {
      logLine.hasBigContent = true;
      logLine.bigContentFull = bigJson.json;
      logLine.bigContentLanguage = "json";
      logLine.bigContentPreview = bigJson.preview;
      logLine.bigContentClass = "hardis-content-preview";
      logLine.bigContentLabel = this.t("viewFullJson", {
        size: this.formatByteSize(bigJson.json.length),
      });
      logLine.message = bigJson.prefix;
      return;
    }
    // Copy markup must not be cut in the middle: such lines are left untouched
    if (this.containsCopyMarkup(logLine.message)) {
      return;
    }
    const bigText = this.extractBigText(logLine.message);
    if (!bigText) {
      return;
    }
    logLine.hasBigContent = true;
    logLine.bigContentFull = bigText.full;
    logLine.bigContentLanguage = "plaintext";
    // The beginning of the text stays in the log line itself, with its usual styling
    logLine.bigContentPreview = null;
    logLine.bigContentClass = "hardis-content-preview link-only";
    logLine.bigContentLabel = this.t("viewFullText", {
      size: this.formatByteSize(bigText.full.length),
    });
    logLine.message = bigText.truncated;
  }

  // Return the pretty-printed JSON found in a message, or null when there is no big JSON in it
  extractBigJson(message) {
    if (typeof message !== "string" || message.length < BIG_JSON_MIN_LENGTH) {
      return null;
    }
    const startIndex = message.search(/[[{]/);
    const endIndex = Math.max(
      message.lastIndexOf("}"),
      message.lastIndexOf("]"),
    );
    if (startIndex === -1 || endIndex <= startIndex) {
      return null;
    }
    const jsonPart = message.substring(startIndex, endIndex + 1);
    if (jsonPart.length < BIG_JSON_MIN_LENGTH) {
      return null;
    }
    let parsed = null;
    try {
      parsed = JSON.parse(jsonPart);
    } catch (e) {
      return null;
    }
    if (!parsed || typeof parsed !== "object") {
      return null;
    }
    const pretty = JSON.stringify(parsed, null, 2);
    const preview =
      pretty.length > BIG_JSON_PREVIEW_LENGTH
        ? pretty.substring(0, BIG_JSON_PREVIEW_LENGTH) + "\n..."
        : pretty;
    return {
      prefix: message.substring(0, startIndex).trim(),
      json: pretty,
      preview,
    };
  }

  // Return the beginning of a text too long or too tall for a single log line, or null
  extractBigText(message) {
    if (typeof message !== "string") {
      return null;
    }
    const lines = message.split("\n");
    if (
      message.length < BIG_TEXT_MIN_LENGTH &&
      lines.length < BIG_TEXT_MIN_LINES
    ) {
      return null;
    }
    let truncated = lines.slice(0, BIG_TEXT_PREVIEW_LINES).join("\n");
    if (truncated.length > BIG_TEXT_PREVIEW_LENGTH) {
      truncated = truncated.substring(0, BIG_TEXT_PREVIEW_LENGTH);
    }
    return { truncated: truncated.trimEnd() + " ...", full: message };
  }

  formatByteSize(length) {
    if (length >= 1024 * 1024) {
      return `${(length / (1024 * 1024)).toFixed(1)} MB`;
    }
    if (length >= 1024) {
      return `${Math.round(length / 1024)} KB`;
    }
    return `${length} B`;
  }

  get isContentModalOpen() {
    return !!this.modalContent;
  }

  get contentModalTitle() {
    return this.modalLanguage === "json"
      ? this.i18n.jsonContentTitle
      : this.i18n.logContentTitle;
  }

  handleShowFullContent(event) {
    event.stopPropagation();
    const logId = event.currentTarget.dataset.logId;
    const logLine = this.logLines.find((line) => line.id === logId);
    if (logLine && logLine.bigContentFull) {
      this.modalContent = logLine.bigContentFull;
      this.modalLanguage = logLine.bigContentLanguage || "plaintext";
    }
  }

  handleContentPreviewKeydown(event) {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      this.handleShowFullContent(event);
    }
  }

  handleCloseContentModal() {
    this.modalContent = null;
  }

  handleCopyModalContent() {
    // allowLarge: this content is copied on purpose, it must not be clipped
    this.copyToClipboard(this.modalContent, true);
  }

  // Open the complete content in a new VS Code tab, where it can be searched and folded
  handleOpenModalContentInVsCode() {
    if (typeof window !== "undefined" && window.sendMessageToVSCode) {
      window.sendMessageToVSCode({
        type: "openTextDocument",
        data: { content: this.modalContent, language: this.modalLanguage },
      });
    }
  }

  // Run the same command again, with the same parameters
  get canRunAgain() {
    return !!(this.isCompleted && this.runAgainCommand);
  }

  /**
   * Command line to replay. The extension sends the full command line it
   * started (commandLine), while the CLI only reports its oclif command id
   * ("hardis:org:refresh:after-refresh") when the command was launched outside
   * of the extension: prefix it with "sf " so it is a runnable command.
   */
  get runAgainCommand() {
    const context = this.commandContext;
    if (!context) {
      return "";
    }
    const commandLine = (context.commandLine || "").trim();
    if (commandLine) {
      return commandLine;
    }
    const commandId = (context.command || "").trim();
    if (!commandId) {
      return "";
    }
    return commandId.startsWith("sf ") ? commandId : `sf ${commandId}`;
  }

  handleRunAgain() {
    const command = this.runAgainCommand;
    if (!this.isCompleted || !command || this.runAgainRequested) {
      return;
    }
    // The extension replays the command in this panel, and initializes it
    // again for the new run: until then a second click must not send it twice
    this.runAgainRequested = true;
    clearTimeout(this.runAgainReleaseTimer);
    this.runAgainReleaseTimer = setTimeout(() => {
      this.runAgainRequested = false;
    }, RUN_AGAIN_RELEASE_MS);
    window.sendMessageToVSCode({
      type: "runCommand",
      data: { command, reusePanel: true },
    });
  }

  containsCopyMarkup(message) {
    return (
      typeof message === "string" && /<copy>[\s\S]*?<\/copy>/i.test(message)
    );
  }

  connectedCallback() {
    super.connectedCallback();
    // Make component available globally for VS Code message handling
    if (typeof window !== "undefined") {
      window.commandExecutionComponent = this;
    }
    // Handle scrolling state (only .log-container scrolls: header and the
    // reports dock stay pinned)
    this.userScrolledUp = false;
    setTimeout(() => {
      const scrollContainer = this.template.querySelector(".log-container");
      if (scrollContainer) {
        scrollContainer.addEventListener("scroll", () => {
          const threshold = 500; // px, require user to scroll way up
          const distanceFromBottom =
            scrollContainer.scrollHeight -
            (scrollContainer.scrollTop + scrollContainer.clientHeight);
          // Only set userScrolledUp to true if user is more than threshold away from bottom
          this.userScrolledUp = distanceFromBottom > threshold;
        });
      }
      this.scrollToBottom();
    }, 100);
  }

  renderedCallback() {
    this.paintDuration();
    if (
      !this.readyMessageSent &&
      window &&
      window.sendMessageToVSCode &&
      this.logSections.length > 0
    ) {
      // Notify VS Code that the LWC panel is ready to receive messages
      window.sendMessageToVSCode({
        type: "commandLWCReady",
        data: {},
      });
      this.readyMessageSent = true;
    }
  }

  disconnectedCallback() {
    // Clean up global reference
    if (
      typeof window !== "undefined" &&
      window.commandExecutionComponent === this
    ) {
      window.commandExecutionComponent = null;
    }
    this.stopDurationTimer();
    // Remove embedded prompt listeners if any
    if (this.embeddedPromptListener) {
      this.removeEventListener("promptsubmit", this.embeddedPromptListener);
      this.removeEventListener("promptexit", this.embeddedPromptListener);
    }
    clearTimeout(this.runAgainReleaseTimer);
  }

  @api
  initialize(initData) {
    this.initializeCommand(initData);
  }

  @api
  handleMessage(messageType, data) {
    switch (messageType) {
      case "initializeCommand":
        this.initializeCommand(data);
        break;
      case "commandCliConnected":
        this.handleCliConnected();
        break;
      case "addLogLine":
        // Support for logType 'table'
        if (data && data.logType === "table" && data.message) {
          let tableData;
          try {
            tableData = JSON.parse(data.message);
          } catch (e) {
            // fallback: show as plain log
            this.addLogLine({
              logType: "error",
              message: "Could not parse table data: " + e.message,
              timestamp: data.timestamp,
            });
            break;
          }
          if (Array.isArray(tableData) && tableData.length > 0) {
            // Derive columns from keys of first row
            const columns = Object.keys(tableData[0]).map((key) => ({
              label: this.humanizeKey(key),
              fieldName: key,
              type: typeof tableData[0][key] === "number" ? "number" : "text",
              sortable: true,
            }));
            // Add a log line as a placeholder for the table
            const logLine = {
              id: this.generateId(),
              logType: "table",
              message: "[Table]",
              timestamp: data.timestamp ? new Date(data.timestamp) : new Date(),
            };
            // Add to current section
            if (!this.currentSection) {
              this.startNewSection({
                logType: "action",
                message: "Table Output",
                timestamp: logLine.timestamp,
              });
            }
            this.addLogToCurrentSection(logLine);
            // Store table data keyed by the table log line id (not the section id), so
            // several tables in the same section don't overwrite each other (e.g. a
            // success table followed by a failure table).
            this.tableLogs[logLine.id] = {
              columns,
              rows: tableData,
              showAll: false,
            };
            // Update logSections to trigger reactivity
            this.logSections = [...this.logSections];
            break;
          } else {
            // fallback: show as plain log
            this.addLogLine({
              logType: "log",
              message: "[Empty Table]",
              timestamp: data.timestamp,
            });
            break;
          }
        } else {
          this.addLogLine(data);
        }
        break;
      case "setCommandLabel":
        // The command named itself: what it says replaces the command line in
        // the header, and the command line becomes the tooltip
        if (data && typeof data.label === "string" && data.label.trim()) {
          this.commandLabel = data.label.trim();
        }
        break;
      case "addSubCommandStart":
        this.addSubCommandStart(data);
        break;
      case "addSubCommandEnd":
        this.addSubCommandEnd(data);
        break;
      case "completeCommand":
        this.completeCommand(data);
        break;
      case "reportFile":
        this.addReportFile(data);
        break;
      case "vscodeDiffFiles":
        this.handleVscodeDiffFiles(data);
        break;
      case "showPrompt":
        this.showPromptInPanel(data);
        break;
      case "hidePrompt":
        this.hidePromptInPanel();
        break;
      case "vsCodeSfdxHardisConfigurationChanged":
        this.handleVsCodeSfdxHardisConfigurationChanged(data);
        break;
      case "downloadFileFromPanel":
        this.handleDownloadFileFromPanel(data);
        break;
      case "backgroundCommandEnded":
        this.handleBackgroundCommandEnded(data);
        break;
      case "progressStart":
        this.handleProgressStart(data);
        break;
      case "progressStep":
        this.handleProgressStep(data);
        break;
      case "progressEnd":
        this.handleProgressEnd(data);
        break;
      default:
        console.log("Unknown message type:", messageType, data);
    }
  }

  // Computed property for lightning-input toggle
  get isAdvancedMode() {
    return this.detailsMode === "advanced";
  }

  handleVsCodeSfdxHardisConfigurationChanged(data) {
    const vsCodeSfdxHardisConfiguration = data.vsCodeSfdxHardisConfiguration;
    const newDetailsMode = vsCodeSfdxHardisConfiguration?.[
      "showCommandsDetails"
    ]
      ? "advanced"
      : "simple";
    if (newDetailsMode !== this.detailsMode) {
      this.detailsMode = newDetailsMode;
    }
    this.applyConfettiSetting(vsCodeSfdxHardisConfiguration);
  }

  applyConfettiSetting(vsCodeSfdxHardisConfiguration) {
    this.successConfettiEnabled =
      vsCodeSfdxHardisConfiguration?.["showCommandSuccessConfetti"] !== false;
  }

  // Handler for lightning-input toggle
  handleToggleDetailsMode(event) {
    // lightning-input toggle passes event.detail.checked
    this.detailsMode =
      event.detail && event.detail.checked ? "advanced" : "simple";
    // Optionally persist to VS Code config if needed
    window.sendMessageToVSCode({
      type: "updateVsCodeSfdxHardisConfiguration",
      data: {
        configKey: "showCommandsDetails",
        value: this.detailsMode === "advanced" ? true : false,
      },
    });
  }

  showPromptInPanel(data) {
    this.embeddedPromptData = { prompts: [data.prompt] };
    this.showEmbeddedPrompt = true;
    // A failure on an earlier question must not hide the next one
    this.promptRenderError = null;
    // Remove any previous listener
    if (this.embeddedPromptListener) {
      this.removeEventListener("promptsubmit", this.embeddedPromptListener);
      this.removeEventListener("promptexit", this.embeddedPromptListener);
    }
    // Listen for submit/exit from embedded prompt
    this.embeddedPromptListener = (event) => {
      if (event.type === "promptsubmit") {
        this.showEmbeddedPrompt = false;
        this.embeddedPromptData = null;
        // Relay to VS Code
        window.sendMessageToVSCode({
          type: "promptSubmit",
          data: event.detail,
        });
      } else if (event.type === "promptexit") {
        this.showEmbeddedPrompt = false;
        this.embeddedPromptData = null;
        window.sendMessageToVSCode({
          type: "promptExit",
          data: event.detail,
        });
      }
    };
    this.addEventListener("promptsubmit", this.embeddedPromptListener);
    this.addEventListener("promptexit", this.embeddedPromptListener);

    // Ensure the embedded promptInput is initialized after rendering
    setTimeout(() => {
      const promptInput = this.template.querySelector("s-prompt-input");
      if (promptInput && typeof promptInput.initialize === "function") {
        promptInput.initialize(this.embeddedPromptData);
      }
      // // Scroll the promptInput into view for better UX
      // if (promptInput && typeof promptInput.scrollIntoView === "function") {
      //   promptInput.scrollIntoView({ behavior: "smooth", block: "center" });
      // } else if (promptInput && promptInput instanceof HTMLElement) {
      //   promptInput.scrollIntoView({ behavior: "smooth", block: "center" });
      // }
    }, 0);
  }

  hidePromptInPanel() {
    this.showEmbeddedPrompt = false;
    this.embeddedPromptData = null;
    // Remove any previous listener
    if (this.embeddedPromptListener) {
      this.removeEventListener("promptsubmit", this.embeddedPromptListener);
      this.removeEventListener("promptexit", this.embeddedPromptListener);
      this.embeddedPromptListener = null;
    }
  }

  // Handler for embedded prompt events (for template wiring)
  handleEmbeddedPromptSubmit(event) {
    // Dispatch as DOM event for showPromptInPanel to catch
    this.dispatchEvent(
      new CustomEvent("promptsubmit", {
        detail: event.detail,
        bubbles: true,
        composed: true,
      }),
    );
  }

  handleEmbeddedPromptExit(event) {
    this.dispatchEvent(
      new CustomEvent("promptexit", {
        detail: event.detail,
        bubbles: true,
        composed: true,
      }),
    );
  }

  // A render error in a child component aborts its rendering and leaves nothing on screen.
  // SharedMixin writes it to fields this panel does not track, so it is caught here instead and
  // shown in place of the question that could not be displayed.
  errorCallback(error, stack) {
    console.error("LWC component error:", error, stack);
    this.promptRenderError = (error && error.message) || String(error);
  }

  // Answers the pending question the way Cancel does, so a command is never left waiting on a
  // question the panel could not display
  handlePromptRenderErrorCancel() {
    const prompt =
      (this.embeddedPromptData &&
        this.embeddedPromptData.prompts &&
        this.embeddedPromptData.prompts[0]) ||
      null;
    const response = {};
    response[(prompt && prompt.name) || "value"] =
      prompt && prompt.type === "multiselect" ? [] : "exitNow";
    window.sendMessageToVSCode({
      type: "submit",
      data: response,
    });
    this.promptRenderError = null;
    this.hidePromptInPanel();
  }

  handleLogContainerClick(event) {
    // Handles clicks inside lightning-formatted-rich-text content
    try {
      const target = event && event.target;

      // In shadow DOM (lightning-formatted-rich-text), event.target is often retargeted.
      // Use composedPath() to find the actual anchor element.
      const path =
        event && typeof event.composedPath === "function"
          ? event.composedPath()
          : [];
      let copyLink = null;

      for (const node of path) {
        if (!node || !node.getAttribute || !node.tagName) {
          continue;
        }
        if (String(node.tagName).toUpperCase() !== "A") {
          continue;
        }
        const href = node.getAttribute("href") || "";
        const hasData = !!node.getAttribute("data-copy");
        const isCopyHref =
          href.startsWith("#copy=") || href.startsWith("#copy:");
        const hasCopyClass =
          node.classList && node.classList.contains("copy-token__icon");
        if (hasData || isCopyHref || hasCopyClass) {
          copyLink = node;
          break;
        }
      }

      // Fallback for cases where composedPath isn't available
      if (!copyLink && target && target.closest) {
        copyLink = target.closest("a.copy-token__icon");
      }
      if (!copyLink) {
        return;
      }

      event.preventDefault();
      event.stopPropagation();

      // Prefer data attribute if it survives sanitization, otherwise parse from href hash
      const encodedFromData = copyLink.getAttribute("data-copy") || "";
      let value = "";
      if (encodedFromData) {
        value = decodeURIComponent(encodedFromData);
      } else {
        const href = copyLink.getAttribute("href") || "";
        const match = href.match(/^#copy[=:](.*)$/);
        if (match && match[1]) {
          value = decodeURIComponent(match[1]);
        }
      }
      if (!value) {
        return;
      }

      this.copyToClipboard(value);

      // Lightweight UI feedback
      const previousTitle = copyLink.getAttribute("title") || "";
      copyLink.setAttribute("title", this.i18n.copiedLabel);
      setTimeout(() => {
        try {
          copyLink.setAttribute("title", previousTitle);
        } catch (e) {
          // ignore
        }
      }, 1000);
    } catch (e) {
      // ignore
    }
  }

  async copyToClipboard(text, allowLarge = false) {
    if (!text) {
      return;
    }

    // Prefer VS Code backend clipboard for reliability in webviews
    try {
      if (typeof window !== "undefined" && window.sendMessageToVSCode) {
        window.sendMessageToVSCode({
          type: "copyToClipboard",
          data: { text, allowLarge },
        });
        return;
      }
    } catch (e) {
      // fallback below
    }

    try {
      if (navigator && navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
        return;
      }
    } catch (e) {
      // fallback below
    }

    // Fallback for environments where Clipboard API is unavailable
    try {
      const textarea = document.createElement("textarea");
      textarea.value = text;
      textarea.setAttribute("readonly", "");
      textarea.style.position = "fixed";
      textarea.style.opacity = "0";
      textarea.style.left = "-9999px";
      textarea.style.top = "0";
      document.body.appendChild(textarea);
      textarea.select();
      textarea.setSelectionRange(0, textarea.value.length);
      document.execCommand("copy");
      document.body.removeChild(textarea);
    } catch (e) {
      // ignore
    }
  }

  // The CLI process behind this pending panel has opened its WebSocket
  // connection: the command is running, even though the initClient message
  // (which carries the full context and re-initializes the panel) may only
  // arrive seconds later on sfdx-hardis versions that import the command
  // class first. Flip the "Starting" badge to "Running" right away.
  @api
  handleCliConnected() {
    if (this.isStarting) {
      this.isStarting = false;
      // The pill now says Running: upgrade the initial "Starting the
      // command" timeline entry to its "Started" wording too
      const section = this.currentSection;
      if (section && section.actionLog) {
        const startedMessage = this.t("commandStarted", {
          command:
            (this.commandContext && this.commandContext.command) ||
            this.i18n.sfdxHardisCommand,
        });
        section.actionLog = {
          ...section.actionLog,
          message: startedMessage,
          formattedMessage: this.formatMultiLineMessage(startedMessage),
        };
        this.logSections = [...this.logSections];
      }
    }
  }

  @api
  initializeCommand(data) {
    this.readyMessageSent = false;
    let context = data.context ? data.context : data;
    // Run again replays a command in this same panel: a context with another
    // id is another run, and nothing of the previous run may leak into it
    const newRun = this.isNewRun(context);
    // A CLI that ignores SFDX_HARDIS_COMMAND_CONTEXT_ID adopts the click-time
    // panel under its own id: same run, even though the id changed
    const adoptsPendingRun = this.commandContext?.pending === true;
    if (newRun) {
      this.resetRunState();
    }
    this.commandContext = context;

    // Pending panels open before the CLI has connected: show a "Starting"
    // status until the websocket initializeCommand message re-initializes
    this.isStarting = context.pending === true;
    // A panel is re-initialized several times for the same run (click-time
    // pending init, then the "initialize" and "initializeCommand" messages
    // sent when the CLI connects): keep counting from the click, and only
    // restart the duration at 0s for another run, or once the previous run
    // has completed
    const keepStartTime =
      this.startTime && !this.isCompleted && (!newRun || adoptsPendingRun);

    // Handle details mode initialization
    if (data.vsCodeSfdxHardisConfiguration) {
      const vscodeConfig = data.vsCodeSfdxHardisConfiguration;
      this.detailsMode = vscodeConfig?.["showCommandsDetails"]
        ? "advanced"
        : "simple";
      this.applyConfettiSetting(vscodeConfig);
      // Load autoclose configuration
      this.autocloseCommands = vscodeConfig?.["autocloseCommands"] || [];
      this.updateAutocloseStatus();
    }

    // Only set commandDocUrl if it's provided, preserve existing value otherwise
    if (context.commandDocUrl) {
      this.commandDocUrl = context.commandDocUrl;
    } else if (!this.commandDocUrl) {
      // Only set to null if we don't already have a URL
      this.commandDocUrl = null;
    }

    // If initialization data contains commandLogFile, set it
    if (context.commandLogFile) {
      this.commandLogFile = context.commandLogFile;
    } else if (!this.commandLogFile) {
      // Reset commandLogFile if not provided
      this.commandLogFile = null;
    }

    // Target org username (enriched by the extension: explicit --target-org
    // from the command line, or the project default org)
    if (context.targetOrgUsername) {
      this.targetOrgUsername = context.targetOrgUsername;
    }

    this.reportFiles = []; // Reset report files for new command
    this.logLines = [];
    this.logSections = [];
    this.currentSection = null;
    this.currentProgressSection = null; // Reset progress section
    this.isCompleted = false;
    this.completion = null;
    this.hasError = false;
    this.isWaitingForAnswer = false;
    this.startTime = keepStartTime ? this.startTime : new Date();
    this.endTime = null;
    this.startDurationTimer();
    this.currentSubCommands = [];

    // Add initial "Started" action log ("Starting" while the CLI boots)
    this.addLogLine({
      logType: "action",
      message: this.t(this.isStarting ? "commandStarting" : "commandStarted", {
        command: context.command || this.i18n.sfdxHardisCommand,
      }),
      timestamp: this.startTime,
    });
  }

  // A context carries the id of its run. The two initializations sent when the
  // CLI connects carry the same id, so a label or a log file received between
  // them is kept.
  isNewRun(context) {
    if (!context || context.id === undefined || context.id === null) {
      return false;
    }
    return (
      !this.commandContext ||
      String(context.id) !== String(this.commandContext.id)
    );
  }

  // Clears what initializeCommand keeps between two initializations of the
  // same run, when the panel starts another run
  resetRunState() {
    this.commandLabel = null;
    this.commandLogFile = null;
    this.targetOrgUsername = null;
    this.promptRenderError = null;
    this.showEmbeddedPrompt = false;
    this.embeddedPromptData = null;
    this.latestQuestionId = null;
    this.lastQueryLogId = null;
    this.queryLogIds = {};
    this.tableLogs = {};
    this.userSectionExpandState = {};
    this.modalContent = null;
    this.runAgainRequested = false;
    clearTimeout(this.runAgainReleaseTimer);
  }

  @api
  addReportFile(data) {
    if (data && data.file && data.title) {
      // Only accept the four allowed types
      const allowedTypes = ["actionCommand", "actionUrl", "report", "docUrl"];
      const type = allowedTypes.includes(data.type) ? data.type : "report";
      const reportFile = {
        id: this.generateId(),
        file: data.file,
        title: data.title,
        timestamp: new Date(),
        type: type,
        url: type === "actionUrl" ? data.file : null,
        vscodeCommand: type === "actionCommand" ? data.file : null,
        // Arguments forwarded to the VS Code command (deep-link into a panel section)
        commandArgs:
          type === "actionCommand" && Array.isArray(data.commandArgs)
            ? data.commandArgs
            : null,
        isPackageXml: data.isPackageXml === true,
        // Main report of the command (sfdx-hardis 8.25.0+): shown first
        isMain: data.main === true,
      };
      this.reportFiles = [...this.reportFiles, reportFile];
      this.scrollToBottom();
    }
  }

  @api
  handleVscodeDiffFiles(data) {
    const incoming = (data?.diffs || []).map((d) => ({
      id: this.generateId(),
      leftPath: d.leftPath,
      rightPath: d.rightPath,
      title: d.title,
      metadataType: d.metadataType || this.i18n.diffFilesUnknownType,
      metadataName: d.metadataName || d.title,
      status: d.status,
    }));
    if (incoming.length === 0) {
      return;
    }

    // Find an existing diff section (so multiple events merge into one).
    const existingDiffSection = this.logSections.find((s) => s.type === "diff");
    if (existingDiffSection) {
      const seen = new Set(
        existingDiffSection.diffFiles.map(
          (f) => `${f.leftPath}|${f.rightPath}`,
        ),
      );
      const additions = incoming.filter(
        (f) => !seen.has(`${f.leftPath}|${f.rightPath}`),
      );
      if (additions.length === 0) {
        return;
      }
      existingDiffSection.diffFiles = [
        ...existingDiffSection.diffFiles,
        ...additions,
      ];
      // Force expansion when new diffs arrive
      existingDiffSection.isExpanded = true;
      this.userSectionExpandState = {
        ...this.userSectionExpandState,
        [existingDiffSection.id]: true,
      };
      this.logSections = [...this.logSections];
      this.scrollToBottom();
      return;
    }

    // Create a new diff section and insert it just before the currently-active section.
    const diffSection = {
      id: this.generateId(),
      type: "diff",
      diffFiles: incoming,
      actionLog: {
        id: this.generateId(),
        logType: "action",
        message: this.i18n.diffFilesSectionTitle,
        timestamp: new Date(),
      },
      logs: [],
      startTime: new Date(),
      endTime: null,
      isActive: false,
      isExpanded: true,
      hasError: false,
      isQuestion: false,
      hasCopyTokens: false,
    };

    // Insert just below the section that is active at the moment the event arrives.
    // currentSection is always the last entry in logSections, so we append.
    this.logSections = [...this.logSections, diffSection];
    this.userSectionExpandState = {
      ...this.userSectionExpandState,
      [diffSection.id]: true,
    };
    this.scrollToBottom();
  }

  handleOpenDiffFile(event) {
    const id = event.currentTarget.dataset.diffId;
    for (const section of this.logSections) {
      if (section.type !== "diff") {
        continue;
      }
      const file = section.diffFiles.find((f) => f.id === id);
      if (file) {
        window.sendMessageToVSCode({
          type: "openVscodeDiff",
          data: {
            leftPath: file.leftPath,
            rightPath: file.rightPath,
            title: file.title,
          },
        });
        return;
      }
    }
  }

  decorateDiffFiles(diffFiles) {
    if (!diffFiles || diffFiles.length === 0) {
      return [];
    }
    const groups = new Map();
    for (const f of diffFiles) {
      if (!groups.has(f.metadataType)) {
        groups.set(f.metadataType, []);
      }
      let statusVariant = "warning";
      let statusIcon = "utility:edit";
      let statusLabel = this.i18n.diffStatusModified;
      if (f.status === "added") {
        statusVariant = "success";
        statusIcon = "utility:add";
        statusLabel = this.i18n.diffStatusAdded;
      } else if (f.status === "deleted") {
        statusVariant = "error";
        statusIcon = "utility:delete";
        statusLabel = this.i18n.diffStatusDeleted;
      }
      groups.get(f.metadataType).push({
        ...f,
        statusVariant,
        statusIcon,
        statusLabel,
      });
    }
    return [...groups.entries()]
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([type, files]) => ({
        type,
        files: files.sort((a, b) =>
          a.metadataName.localeCompare(b.metadataName),
        ),
        count: files.length,
      }));
  }

  @api
  addLogLine(logData) {
    // Skip logs that contain "Please see detailed .* log in" pattern
    if (
      logData.message &&
      /Please see detailed .* log in/i.test(logData.message)
    ) {
      return;
    }

    const logLine = {
      id: this.generateId(),
      logType: logData.logType || "log",
      message: this.cleanMessage(logData.message || ""),
      timestamp: logData.timestamp
        ? logData.timestamp instanceof Date
          ? logData.timestamp
          : new Date(logData.timestamp)
        : new Date(),
      isSubCommand: logData.isSubCommand || false,
      subCommandId: logData.subCommandId || null,
      isQuestion: logData.isQuestion || false,
      isAnswer: this.isWaitingForAnswer,
      isQuery: logData.isQuery || false,
      alwaysVisible: logData.alwaysVisible || false,
    };

    // Detect if this is a sub-command and determine its running state
    if (
      logLine.isSubCommand ||
      (logLine.message && logLine.message.includes("Running:"))
    ) {
      logLine.isSubCommand = true;
      // Strip "Running:" prefix so it is never displayed
      if (logLine.message && logLine.message.startsWith("Running:")) {
        logLine.message = logLine.message.replace(/^Running:\s*/i, "").trim();
      }
      // Use explicit isRunning flag if provided, otherwise fall back to logData message check
      logLine.isRunning =
        logData.isRunning !== undefined
          ? logData.isRunning
          : !!(logData.message && logData.message.startsWith("Running:"));

      // If this is a completion message, mark as not running and complete other instances
      if (
        logLine.message &&
        (logLine.message.includes("completed") ||
          logLine.message.includes("finished") ||
          logLine.message.includes("done"))
      ) {
        logLine.isRunning = false;

        // Extract command name from completion message and complete other running instances
        this.completeOtherRunningInstances(logLine);
      }
    } else {
      logLine.isRunning = false;
    }

    const queryInfo = this.extractQueryInfo(logData);
    if (queryInfo) {
      // Structured query events sent by sfdx-hardis: the start line becomes the query line,
      // the completion (or failure) line only updates its chip (number of records, failed)
      logLine.message = this.stripQueryPrefixes(logLine.message);
      if (this.applyQueryEvent(logLine, queryInfo)) {
        return;
      }
    } else {
      // Legacy text protocol (sfdx-hardis without query events): the next line carrying
      // a query prefix is the result of the last query, merged below the query text
      const isQueryOrResult =
        logLine.message.includes("[SOQL Query]") ||
        logLine.message.includes("[BulkApiV2]") ||
        logLine.message.includes("[SOQL Query Tooling]") ||
        logLine.message.includes("[DataCloudSqlQuery]");
      if (isQueryOrResult) {
        logLine.message = this.stripQueryPrefixes(logLine.message);
        if (this.lastQueryLogId) {
          this.mergeQueryResult(this.lastQueryLogId, logLine.message);
          this.lastQueryLogId = null; // Reset after merging
          return; // Skip adding the result as a separate line
        }
        // New query
        logLine.isQuery = true;
        logLine.logType = "query";
        this.lastQueryLogId = logLine.id;
      }
    }

    // Handle question/answer logic
    if (logLine.isQuestion) {
      this.isWaitingForAnswer = true;
      // Track the latest question ID
      this.latestQuestionId = logLine.id;
    } else if (this.isWaitingForAnswer && !logLine.isQuestion) {
      // This is an answer
      logLine.isAnswer = true;
      this.isWaitingForAnswer = false;
      this.latestQuestionId = null;

      // Try to parse and prettify JSON answers
      logLine.formattedMessage = this.formatAnswerMessage(logLine.message);
    }

    // Big payloads (deployment results, API responses, long texts) are collapsed to a preview
    this.applyBigContentDetection(logLine);

    // If this is an action log and there's no active progress section, close current section and start a new one
    // Otherwise, treat action logs as regular log lines when progress is active
    if (
      logLine.logType === "action" &&
      !(this.currentProgressSection && this.currentProgressSection.isActive)
    ) {
      this.closeCurrentSection();
      this.startNewSection(logLine);
    } else {
      // Add log to current section or progress section
      if (this.currentProgressSection && this.currentProgressSection.isActive) {
        this.addLogToProgressSection(logLine);
      } else {
        this.addLogToCurrentSection(logLine);
      }
    }

    this.logLines = [...this.logLines, logLine];

    // Update error state if this is an error log
    if (logLine.logType === "error") {
      this.hasError = true;
    }

    // Auto-scroll to bottom after adding new log
    this.scrollToBottom();
  }

  closeCurrentSection() {
    if (this.currentSection) {
      this.currentSection.endTime = new Date();
      this.currentSection.isActive = false;

      // Remove empty sections only if they are the very first "Started" action section
      // (i.e., the initial section created during initializeCommand)
      if (
        this.currentSection.logs.length === 0 &&
        this.currentSection.actionLog &&
        this.currentSection.actionLog.message &&
        this.currentSection.actionLog.message.startsWith("Started ") &&
        this.logSections.length === 1
      ) {
        // Only if it's the first and only section
        // Remove the empty initial "Started" section from logSections
        this.logSections = this.logSections.filter(
          (section) => section.id !== this.currentSection.id,
        );
      }
    }

    // Also close any active progress section when starting a new action section
    if (this.currentProgressSection && this.currentProgressSection.isActive) {
      this._endCurrentProgressSection();
      this.currentProgressSection = null;
    }
  }

  startNewSection(actionLog) {
    // Format message for multi-line and bullets
    const formattedMessage = this.formatMultiLineMessage(actionLog.message);

    const newSection = {
      id: this.generateId(),
      actionLog: {
        ...actionLog,
        formattedMessage: formattedMessage,
        formattedTimestamp: this.formatTimestamp(actionLog.timestamp),
      },
      logs: [],
      startTime: actionLog.timestamp,
      endTime: null,
      isActive: true,
      isExpanded: true,
      hasError: false,
      isQuestion: actionLog.isQuestion || false,
      hasCopyTokens: this.containsCopyMarkup(actionLog.message),
      // An action flagged alwaysVisible keeps its own section expanded even when new sections open
      alwaysVisible: actionLog.alwaysVisible === true,
    };

    // Collapse the previous section if it's not a question
    if (this.logSections.length > 0) {
      const previousSection = this.logSections[this.logSections.length - 1];
      if (
        previousSection &&
        !previousSection.isQuestion &&
        !previousSection.hasCopyTokens &&
        !previousSection.alwaysVisible &&
        previousSection.type !== "diff"
      ) {
        previousSection.isExpanded = false;
      }
    }

    this.currentSection = newSection;
    this.logSections = [...this.logSections, newSection];

    // Auto-scroll to bottom after adding new section
    this.scrollToBottom();
  }

  addLogToCurrentSection(logLine) {
    if (!this.currentSection) {
      // If no current section, create a default one
      this.startNewSection({
        id: this.generateId(),
        logType: "action",
        message: this.i18n.logsSection,
        timestamp: new Date(),
      });
    }

    const formattedLog = {
      ...this._buildFormattedLog(logLine),
      isTable: logLine.logType === "table",
    };

    // If this section contains copy values, keep it expanded by default
    if (this.containsCopyMarkup(formattedLog.message)) {
      this.currentSection.hasCopyTokens = true;
    }

    // A non-action log flagged alwaysVisible keeps its enclosing section expanded by default
    if (logLine.alwaysVisible === true) {
      this.currentSection.alwaysVisible = true;
    }

    this.currentSection.logs = [...this.currentSection.logs, formattedLog];

    // Update section error state
    if (logLine.logType === "error") {
      this.currentSection.hasError = true;
    }

    // Update the sections array to trigger reactivity
    this.logSections = [...this.logSections];

    // Auto-scroll to bottom after adding new log to section
    this.scrollToBottom();
  }

  // Build a formatted log entry from a raw log line: resolve its timestamp,
  // css class and formatted (multi-line) message.
  _buildFormattedLog(logLine) {
    const formattedLog = {
      ...logLine,
      formattedTimestamp: this.formatTimestamp(logLine.timestamp),
      cssClass: this.getLogLineClass(logLine),
      isSubCommand: logLine.isSubCommand || false,
      isRunning: logLine.isRunning || false,
      isQuery: logLine.isQuery || false,
    };

    // Format multi-line messages and bullets
    if (!formattedLog.formattedMessage) {
      formattedLog.formattedMessage = this.formatMultiLineMessage(
        formattedLog.message,
      );
    }
    return formattedLog;
  }

  addLogToProgressSection(logLine) {
    if (!this.currentProgressSection) return;

    const formattedLog = this._buildFormattedLog(logLine);

    // Add to progress logs and keep only the latest 5
    this.currentProgressSection.progressLogs = [
      ...this.currentProgressSection.progressLogs,
      formattedLog,
    ].slice(-5); // Keep only last 5 logs
    if (logLine.logType === "error") {
      this.currentProgressSection.hasErrorLine = true;
    }

    // Update the sections array to trigger reactivity
    this.logSections = [...this.logSections];

    // Auto-scroll to bottom after adding new log to progress section
    this.scrollToBottom();
  }

  // Handler for "See more" button in table logs
  handleSeeMoreTable(event) {
    const tableId = event.target.dataset.tableId;
    if (tableId && this.tableLogs[tableId]) {
      this.tableLogs[tableId].showAll = true;
      // Force reactivity
      this.tableLogs = { ...this.tableLogs };
    }
  }
  // Helper to get table log data for a given table log line id
  getTableLog(tableLogId) {
    return this.tableLogs[tableLogId] || null;
  }

  // Legacy text protocol: append the result text below the query text
  mergeQueryResult(queryLogId, resultMessage) {
    const queryLog = this.logLines.find((log) => log.id === queryLogId);
    if (!queryLog) {
      return; // Query log not found, nothing to do
    }
    this.updateLogLine(queryLogId, {
      message: `${queryLog.message}\n${resultMessage}`,
    });
  }

  // Structured query description attached to a log line by sfdx-hardis
  // ({ id, type, status: running|completed|error, recordCount, batchCount }), or null
  extractQueryInfo(logData) {
    const query = logData && logData.query;
    if (
      query &&
      typeof query === "object" &&
      typeof query.id === "string" &&
      typeof query.status === "string"
    ) {
      return query;
    }
    return null;
  }

  // Remove the technical query prefixes from a message before displaying it
  stripQueryPrefixes(message) {
    return (message || "")
      .replace(/\[SOQL Query\]/g, "")
      .replace(/\[BulkApiV2\]/g, "")
      .replace(/\[SOQL Query Tooling\]/g, "")
      .replace(/\[DataCloudSqlQuery\]/g, "")
      .trim();
  }

  // Apply a query event to the log line being added.
  // Returns true when the event only updated the existing query line (nothing to add).
  applyQueryEvent(logLine, query) {
    const existingLogId = this.queryLogIds[query.id];
    if (query.status !== "running" && existingLogId) {
      this.updateLogLine(existingLogId, this.buildQueryChip(query));
      delete this.queryLogIds[query.id];
      return true;
    }
    // New query (or a completion whose start was not seen): show it as a query line
    logLine.isQuery = true;
    logLine.logType = "query";
    logLine.queryId = query.id;
    Object.assign(logLine, this.buildQueryChip(query));
    if (query.status === "running") {
      this.queryLogIds[query.id] = logLine.id;
    }
    return false;
  }

  // Chip displayed next to a query line: running indicator, number of records, or failure
  buildQueryChip(query) {
    if (query.status === "completed") {
      const count = Number(query.recordCount) || 0;
      return {
        queryStatus: "completed",
        queryChipClass: "hardis-count-chip hardis-query-chip",
        queryChipDotClass: "",
        queryChipLabel:
          count === 1
            ? this.i18n.queryRecordsCountOne
            : this.t("queryRecordsCount", { count: count.toLocaleString() }),
      };
    }
    if (query.status === "error") {
      return {
        queryStatus: "error",
        queryChipClass: "hardis-chip hardis-query-chip",
        queryChipDotClass: "hardis-pill-dot hardis-status-failed",
        queryChipLabel: this.i18n.queryStatusFailed,
      };
    }
    return {
      queryStatus: "running",
      queryChipClass: "hardis-chip hardis-query-chip",
      queryChipDotClass: "hardis-pill-dot hardis-status-running",
      queryChipLabel: this.i18n.queryStatusRunning,
    };
  }

  // Patch a log line everywhere it is displayed (flat list, section logs, progress logs)
  // and refresh its rendered fields so the change shows up immediately
  updateLogLine(logId, patch) {
    const applyPatch = (log) => {
      const updated = { ...log, ...patch };
      if (patch.message !== undefined && log.formattedMessage !== undefined) {
        updated.formattedMessage = this.formatMultiLineMessage(updated.message);
      }
      if (log.cssClass !== undefined) {
        updated.cssClass = this.getLogLineClass(updated);
      }
      return updated;
    };
    const patchList = (list) => {
      if (!Array.isArray(list)) {
        return null;
      }
      const index = list.findIndex((log) => log.id === logId);
      if (index === -1) {
        return null;
      }
      return [
        ...list.slice(0, index),
        applyPatch(list[index]),
        ...list.slice(index + 1),
      ];
    };

    const updatedLogLines = patchList(this.logLines);
    if (updatedLogLines) {
      this.logLines = updatedLogLines;
    }

    let sectionsChanged = false;
    for (const section of this.logSections) {
      const updatedLogs = patchList(section.logs);
      if (updatedLogs) {
        section.logs = updatedLogs;
        sectionsChanged = true;
      }
      const updatedProgressLogs = patchList(section.progressLogs);
      if (updatedProgressLogs) {
        section.progressLogs = updatedProgressLogs;
        sectionsChanged = true;
      }
    }
    if (sectionsChanged) {
      this.logSections = [...this.logSections];
    }
  }

  @api
  addSubCommandStart(subCommandData) {
    const subCommand = {
      id: this.generateId(),
      command: subCommandData.command,
      cwd: subCommandData.cwd,
      startTime: new Date(),
      endTime: null,
      success: null,
      isExpanded: false,
    };

    this.currentSubCommands = [...this.currentSubCommands, subCommand];

    // Add log line for sub-command start (this will be replaced when sub-command ends)
    this.addLogLine({
      logType: "log",
      message: subCommand.command,
      timestamp: subCommand.startTime,
      isSubCommand: true,
      isRunning: true,
      subCommandId: subCommand.id,
    });
  }

  @api
  addSubCommandEnd(subCommandData) {
    // Find all running instances of this command
    const runningCommands = this.currentSubCommands.filter(
      (subCmd) => subCmd.command === subCommandData.command && !subCmd.endTime,
    );

    if (runningCommands.length === 0) return;

    // Update all instances of this command to completed
    const updatedSubCommands = this.currentSubCommands.map((subCmd) => {
      if (subCmd.command === subCommandData.command && !subCmd.endTime) {
        return {
          ...subCmd,
          endTime: new Date(),
          success: subCommandData.success,
          result: subCommandData.result,
        };
      }
      return subCmd;
    });

    this.currentSubCommands = updatedSubCommands;

    // Complete all running instances of this command
    runningCommands.forEach((subCommand) => {
      const duration = this.calculateDuration(
        subCommand.startTime,
        subCommand.endTime || new Date(),
      );
      // Remove 'Running: ' prefix only if present
      let cleanCommand = subCommandData.command;
      if (cleanCommand.startsWith("Running: ")) {
        cleanCommand = cleanCommand.slice("Running: ".length);
      }
      this.replaceSubCommandLog(subCommand.id, {
        logType: subCommandData.success ? "success" : "error",
        message: `${subCommandData.command.replace("Running: ", "")} (${duration})`,
        timestamp: subCommand.endTime || new Date(),
        isSubCommand: true,
        subCommandId: subCommand.id,
      });
    });
    // A failed sub-command is shown red on its own row and decides nothing about
    // the run: sfdx-hardis runs plenty of commands it expects to fail and goes on
    // (a git cherry-pick that conflicts and is committed on purpose by
    // hardis:project:promotion:create, an org lookup that answers "not found").
    // The status pill follows the command's own completion status, which is
    // what the CLI reports when it exits.
  }

  replaceSubCommandLog(subCommandId, newLogData) {
    // Find and replace the sub-command log in the current section
    if (this.currentSection && this.currentSection.logs) {
      const logIndex = this.currentSection.logs.findIndex(
        (log) => log.isSubCommand && log.subCommandId === subCommandId,
      );

      if (logIndex !== -1) {
        const baseLog = {
          ...this.currentSection.logs[logIndex],
          ...newLogData,
        };

        // Detect running state for updated sub-command
        const isRunning = newLogData.isRunning === true;

        const updatedLog = {
          ...baseLog,
          logType: newLogData.logType,
          message: newLogData.message,
          formattedMessage: this.formatMultiLineMessage(newLogData.message),
          timestamp: newLogData.timestamp,
          formattedTimestamp: this.formatTimestamp(newLogData.timestamp),
          cssClass: this.getLogLineClass({
            ...baseLog,
            logType: newLogData.logType,
            isSubCommand: true,
            isRunning: isRunning,
          }),
          isSubCommand: true,
          isRunning: isRunning,
        };

        this.currentSection.logs[logIndex] = updatedLog;

        // Update section error state if needed
        if (newLogData.logType === "error") {
          this.currentSection.hasError = true;
        }

        // Update the sections array to trigger reactivity
        this.logSections = [...this.logSections];

        // Auto-scroll to bottom after updating sub-command log
        this.scrollToBottom();
      }
    }

    // Also update the main logLines array
    const mainLogIndex = this.logLines.findIndex(
      (log) => log.isSubCommand && log.subCommandId === subCommandId,
    );

    if (mainLogIndex !== -1) {
      this.logLines[mainLogIndex] = {
        ...this.logLines[mainLogIndex],
        ...newLogData,
      };
      this.logLines = [...this.logLines];
    }
  }

  completeOtherRunningInstances(completedLogLine) {
    // Extract command name from completion message
    const message = (completedLogLine && completedLogLine.message) || "";
    let commandName = "";
    if (message.includes("Completed: ")) {
      commandName = message.replace("Completed: ", "").split(" ")[0];
    }
    if (!commandName) {
      return;
    }
    this.currentSubCommands = this.currentSubCommands.map((subCmd) => {
      if (
        subCmd.command &&
        subCmd.command.startsWith(commandName) &&
        !subCmd.endTime
      ) {
        return { ...subCmd, endTime: new Date(), success: true };
      }
      return subCmd;
    });
  }

  @api
  completeCommand(data) {
    // Handle new format - object with success and status
    const success = data.success !== undefined ? data.success : true;
    const aborted = !success && data.status === "aborted";

    this.isCompleted = true;
    this.endTime = new Date();
    this.stopDurationTimer();

    if (this.currentSection) {
      this.currentSection.endTime = this.endTime;
      this.currentSection.isActive = false;
      if (!success && !aborted) {
        this.currentSection.hasError = true;
      }
    }

    if (this.currentSubCommands.length > 0) {
      // Mark all sub-commands as completed
      this.currentSubCommands.forEach((subCommand) => {
        subCommand.endTime = this.endTime;
        subCommand.success = success;
      });
    }

    if (this.isWaitingForAnswer) {
      // If we were waiting for an answer, mark it as completed
      this.isWaitingForAnswer = false;
      this.latestQuestionId = null;
      this.showEmbeddedPrompt = false;
      this.embeddedPromptData = null;
    }

    // A command can log errors, go on and succeed: its card says so, and there is no party
    const loggedErrors = success && this.hasError;
    const errorText = this.completionErrorText(data.error);
    if (errorText) {
      this.addLogLine({
        logType: "error",
        message: errorText,
        timestamp: this.endTime,
      });
    }
    this.completion = {
      kind: success ? "success" : aborted ? "aborted" : "failed",
      detail: errorText.split("\n")[0],
      confetti: success && !loggedErrors && this.successConfettiEnabled,
      loggedErrors,
    };
    this.scrollToBottom();

    if (!success) {
      this.hasError = true;
    }
  }

  completionErrorText(error) {
    if (!error) {
      return "";
    }
    return this.cleanMessage(
      typeof error === "string"
        ? error
        : error.message || JSON.stringify(error, null, 2),
    );
  }

  // ---- Finish card, at the end of the timeline ----

  get isCompletionSuccess() {
    return this.completion?.kind === "success";
  }

  get isCompletionFailed() {
    return this.completion?.kind === "failed";
  }

  get isCompletionAborted() {
    return this.completion?.kind === "aborted";
  }

  get showConfetti() {
    return this.completion?.confetti === true;
  }

  get finishCardClass() {
    return `hardis-finish-card ${this.completion?.kind || ""}`;
  }

  get finishTitle() {
    const duration = this.calculateDuration(this.startTime, this.endTime);
    if (this.isCompletionSuccess) {
      return this.t("commandFinishedSuccess", { duration });
    }
    return this.isCompletionAborted
      ? this.t("commandFinishedAborted", { duration })
      : this.t("commandFinishedFailed", { duration });
  }

  get finishDetail() {
    if (this.completion?.loggedErrors) {
      return this.i18n.commandFinishedLoggedErrorsDetail;
    }
    if (this.isCompletionSuccess) {
      return this.hasReportFiles
        ? this.i18n.commandFinishedFilesDetail
        : this.t("commandFinishedSuccessDetail", { command: this.commandName });
    }
    if (this.isCompletionAborted) {
      return this.i18n.commandFinishedAbortedDetail;
    }
    return this.completion?.detail || this.i18n.commandFinishedFailedDetail;
  }

  get showGoToError() {
    return (
      (this.isCompletionFailed || !!this.completion?.loggedErrors) &&
      !!this.lastErrorSection
    );
  }

  // The section of the last error: the one a red line is in, else the one that was running. A
  // progress section only keeps its last lines, so it remembers that it had a red one.
  get lastErrorSection() {
    const sections = [...this.logSections].reverse();
    return (
      sections.find(
        (section) =>
          section.hasErrorLine ||
          (section.logs || []).some((logLine) => logLine.logType === "error"),
      ) ||
      sections.find((section) => section.hasError) ||
      null
    );
  }

  handleGoToError() {
    const section = this.lastErrorSection;
    if (!section) {
      return;
    }
    this.userSectionExpandState = {
      ...this.userSectionExpandState,
      [section.id]: true,
    };
    this.logSections = [...this.logSections];
    // Once the section is open: its last red line, else its title
    requestAnimationFrame(() => {
      const item = this.template.querySelector(
        `.hardis-tl-item[data-timeline-id="${section.id}"]`,
      );
      if (!item) {
        return;
      }
      const lines = item.querySelectorAll('[data-log-type="error"]');
      const target = lines.length > 0 ? lines[lines.length - 1] : item;
      target.scrollIntoView({ block: "center" });
    });
  }

  // Header title: the command line, unless the command named itself through the
  // commandLabel event. Status lives in the pill, not here.
  get commandName() {
    if (this.commandLabel) {
      return this.commandLabel;
    }
    if (!this.commandContext || !this.commandContext.command) {
      return this.i18n.commandExecution;
    }
    return this.commandContext.command;
  }

  // Tooltip of the header title. When a label took the title's place, this is
  // where what actually runs stays readable; otherwise it repeats the title,
  // as it always did.
  get commandNameTooltip() {
    if (!this.commandLabel || !this.commandContext) {
      return this.commandName;
    }
    return (
      this.commandContext.commandLine ||
      this.commandContext.command ||
      this.commandName
    );
  }

  // Status pill (hardis-pill kit): orange starting, blue running, green
  // completed, red failed, grey stopped
  get statusPillClass() {
    if (!this.isCompleted) {
      return this.isStarting
        ? "hardis-pill hardis-status-pending"
        : "hardis-pill hardis-status-running";
    }
    if (this.isCompletionAborted) {
      return "hardis-pill hardis-status-unknown";
    }
    return this.isCompletionFailed
      ? "hardis-pill hardis-status-failed"
      : "hardis-pill hardis-status-success";
  }

  get statusPillLabel() {
    if (!this.isCompleted) {
      return this.isStarting
        ? this.i18n.statusStartingLabel
        : this.i18n.statusRunningLabel;
    }
    if (this.isCompletionAborted) {
      return this.i18n.statusAbortedLabel;
    }
    return this.isCompletionFailed
      ? this.i18n.statusFailedLabel
      : this.i18n.statusCompletedLabel;
  }

  // Identity tile: hue + icon derived from the command family
  get commandFamily() {
    const cmd = (this.commandContext && this.commandContext.command) || "";
    const parts = cmd.replace(/^sf\s+/, "").split(":");
    if (parts.length > 1) {
      return parts[1];
    }
    return parts[0] || "";
  }

  get commandTileClass() {
    const hue = TILE_HUE_BY_FAMILY[this.commandFamily] || "slate";
    return "hardis-tile small " + hue;
  }

  get commandTileIcon() {
    return TILE_ICON_BY_FAMILY[this.commandFamily] || "utility:prompt";
  }

  // Only the duration text is repainted: changing a tracked field every
  // second would re-render the whole template, every log line included
  startDurationTimer() {
    this.stopDurationTimer();
    this.durationTimer = setInterval(() => {
      this.paintDuration();
    }, 1000);
  }

  stopDurationTimer() {
    if (this.durationTimer) {
      clearInterval(this.durationTimer);
      this.durationTimer = null;
    }
  }

  get commandDuration() {
    if (!this.startTime) {
      return "";
    }
    const endTime = this.endTime || new Date();
    return this.calculateDuration(this.startTime, endTime);
  }

  // The duration value is a lwc:dom="manual" node, written only here
  paintDuration() {
    const durationNode = this.template.querySelector(".hardis-duration-value");
    if (durationNode) {
      durationNode.textContent = this.commandDuration;
    }
  }

  get commandDurationLabel() {
    const duration = this.commandDuration;
    if (!duration) {
      return "";
    }
    return this.t("durationLabel", { duration });
  }

  get latestQuestionSectionId() {
    // Find the section whose actionLog.id matches latestQuestionId and is a question
    if (!this.latestQuestionId) return null;
    const section = this.logSections.find(
      (s) =>
        s.isQuestion && s.actionLog && s.actionLog.id === this.latestQuestionId,
    );
    return section ? section.id : null;
  }

  get logSectionsForDisplay() {
    const latestQuestionSectionId = this.latestQuestionSectionId;
    const shouldHideLatest = this.showEmbeddedPrompt;
    const isSimple = this.detailsMode === "simple";
    const isCompletedOrAborted = this.isCompleted || this.hasError;
    const lastSectionIdx = this.logSections.length - 1;
    return this.logSections.map((section, idx) => {
      const isLatest = section.id === latestQuestionSectionId;
      const isProgress = section.type === "progress";
      const isDiff = section.type === "diff";
      const isRegular = !isProgress && !isDiff;

      // Table log support: tables are keyed by their own log line id, so a section can
      // hold several tables (e.g. a success table and a failure table) without one
      // overwriting the other. Attach the render data to each table log line.
      const logs = (section.logs || []).map((logLine) => {
        if (!logLine.isTable) {
          return logLine;
        }
        const tableLog = this.tableLogs[logLine.id] || null;
        if (!tableLog) {
          return logLine;
        }
        const tableShowAll = !!tableLog.showAll;
        const rowsLimited = tableLog.rows ? tableLog.rows.slice(0, 10) : [];
        const tableShowMoreButton =
          !tableShowAll && tableLog.rows && tableLog.rows.length > 10;
        let rawRows = tableShowAll ? tableLog.rows : rowsLimited;
        let tableTruncatedMessage = null;
        // Detect truncation message row
        if (
          rawRows.length > 0 &&
          rawRows[rawRows.length - 1].sfdxHardisTruncatedMessage
        ) {
          tableTruncatedMessage =
            rawRows[rawRows.length - 1].sfdxHardisTruncatedMessage;
          rawRows = rawRows.slice(0, rawRows.length - 1);
        }
        return {
          ...logLine,
          tableLog: { ...tableLog, rowsLimited },
          tableShowAll,
          tableShowMoreButton,
          tableRows: rawRows,
          tableTruncatedMessage,
        };
      });

      // Question waiting state drives node, expansion and the answer chip
      const waitingOnThisQuestion =
        section.isQuestion &&
        this.isWaitingForAnswer &&
        this.isLatestQuestionSection(section);

      // --- SIMPLE/ADVANCED LOGIC ---
      let isExpanded = section.isExpanded;
      // By default, question sections and progress sections are expanded, but user can collapse them
      if (this.userSectionExpandState.hasOwnProperty(section.id)) {
        isExpanded = this.userSectionExpandState[section.id];
      } else if (section.alwaysVisible) {
        // Sections explicitly flagged alwaysVisible stay open in both simple and advanced modes
        isExpanded = true;
      } else if (section.hasError) {
        // Sections containing an error stay open so the failure is visible
        isExpanded = true;
      } else if (section.isQuestion) {
        // Answered questions collapse to one row with a green answer chip;
        // the question being asked stays expanded, and the last section
        // reopens on completion so the final status line is visible
        isExpanded =
          waitingOnThisQuestion ||
          (idx === lastSectionIdx && isCompletedOrAborted);
      } else if (isProgress) {
        // Progress sections are expanded when active, collapsed when ended (unless user manually toggled)
        isExpanded = section.isActive === true;
      } else if (isDiff) {
        // Diff sections are expanded by default; respect user toggle if set
        isExpanded = section.isExpanded === true;
      } else if (isSimple) {
        // In simple mode, keep sections containing copyable values open
        if (section.hasCopyTokens) {
          isExpanded = true;
        } else if (this.showEmbeddedPrompt) {
          isExpanded = isLatest;
        } else if (idx === lastSectionIdx && isCompletedOrAborted) {
          isExpanded = true;
        } else {
          isExpanded = false;
        }
      }

      // Progress-specific properties
      let progressPercentage = 0;
      let isIndeterminate = false;
      let progressStepText = "";
      let progressTimeEstimation = "";

      if (isProgress && section.totalSteps > 0) {
        progressPercentage = Math.round(
          (section.currentStep / section.totalSteps) * 100,
        );
        progressStepText =
          section.totalSteps === PERCENT_TOTAL_STEPS
            ? this.t("progressPercentComplete", {
                percent: progressPercentage,
              })
            : this.t("progressStepsOf", {
                current: section.currentStep,
                total: section.totalSteps,
              });
        if (section.isActive) {
          progressTimeEstimation = section.estimatedRemainingTime || "";
        } else {
          const elapsed = this.calculateSectionDuration(section);
          progressTimeEstimation = elapsed
            ? this.t("progressElapsed", { elapsed })
            : "";
        }
      } else if (isProgress && section.totalSteps === 0 && !section.isActive) {
        // Ended with no known total (often nothing to process): show it as done
        progressPercentage = 100;
        progressStepText =
          section.currentStep > 0
            ? this.t("progressStepsCompleted", { current: section.currentStep })
            : this.i18n.statusCompletedLabel;
        const elapsed = this.calculateSectionDuration(section);
        progressTimeEstimation = elapsed
          ? this.t("progressElapsed", { elapsed })
          : "";
      } else if (isProgress && section.totalSteps === 0) {
        // If no total steps defined, show indeterminate progress
        // Show increasing progress based on steps taken, but cap at 90% for indeterminate feel
        progressPercentage =
          section.currentStep > 0
            ? Math.min(90, 20 + section.currentStep * 5)
            : 15; // Show some initial progress
        progressStepText =
          section.currentStep > 0
            ? this.t("progressStepsCompleted", { current: section.currentStep })
            : this.i18n.progressStarting;
        isIndeterminate = true;
      }

      const diffFilesByType = isDiff
        ? this.decorateDiffFiles(section.diffFiles)
        : [];
      const diffFilesCount = isDiff ? (section.diffFiles || []).length : 0;

      const hasLogs =
        (section.logs && section.logs.length > 0) ||
        (isProgress &&
          section.progressLogs &&
          section.progressLogs.length > 0) ||
        (isDiff && diffFilesCount > 0);

      // Timeline status node: state class + icon (running state draws a
      // pure-CSS spinner arc instead of an icon)
      let nodeState = "done";
      let nodeIconName = "utility:check";
      if (waitingOnThisQuestion) {
        nodeState = "ask";
        nodeIconName = "utility:questions_and_answers";
      } else if (section.isQuestion) {
        nodeState = "q";
        nodeIconName = "utility:questions_and_answers";
      } else if (section.hasError) {
        nodeState = "fail";
        nodeIconName = "utility:close";
      } else if (section.isActive) {
        nodeState = "running";
        nodeIconName = null;
      } else if (isDiff) {
        nodeState = "info";
        nodeIconName = "utility:changes";
      }

      // Short answer chip on answered question rows (full answer stays in
      // the expandable children)
      let answerChipText = null;
      let answerChipTitle = null;
      if (section.isQuestion && !waitingOnThisQuestion) {
        const answerLog = (section.logs || []).find((log) => log.isAnswer);
        if (answerLog && answerLog.message) {
          const raw = String(answerLog.message).replace(/\s+/g, " ").trim();
          // Strip decorations the CLI bakes into answers (✅, ❌, bullets...)
          const cleaned = raw.replace(/^[^\p{L}\p{N}]+/u, "").trim() || raw;
          answerChipTitle = cleaned;
          answerChipText =
            "✓ " + (cleaned.length > 48 ? cleaned.slice(0, 47) + "…" : cleaned);
        }
      }

      // Right-aligned duration (regular ended steps only: progress shows its
      // own elapsed time, questions show the answer chip instead)
      let timeLabel = "";
      if (isRegular && !section.isQuestion && section.endTime) {
        timeLabel = this.calculateSectionDuration(section);
      }

      return {
        ...section,
        logs,
        isExpanded,
        isProgress,
        isDiff,
        isRegular,
        diffFilesByType,
        diffFilesCount,
        progressPercentage,
        progressStepText,
        progressTimeEstimation,
        progressFillClass:
          "hardis-progress-fill" + (section.isActive ? " active" : ""),
        progressFillStyle:
          "width: " + Math.max(0, Math.min(100, progressPercentage)) + "%",
        isIndeterminate,
        duration: this.calculateSectionDuration(section),
        itemClass: "hardis-tl-item" + (isExpanded && hasLogs ? " open" : ""),
        nodeClass: "hardis-tl-node " + nodeState,
        nodeIconName,
        rowClass: "hardis-tl-row" + (hasLogs ? " expandable" : ""),
        rowTabIndex: hasLogs ? "0" : "-1",
        titleClass: "hardis-tl-title",
        answerChipText,
        answerChipTitle,
        timeLabel,
        showTime: !!timeLabel && timeLabel !== "0s",
        hasLogs,
        isLatestQuestionSectionToHide: shouldHideLatest && isLatest,
      };
    });
  }

  // --- Report Files Section Helpers ---
  get reportFileTypesPresent() {
    // Returns an object: { hasActionCommands, hasActionUrls, hasReports, hasDocUrls }
    let hasActionCommands = false,
      hasActionUrls = false,
      hasReports = false,
      hasDocUrls = false;
    for (const f of this.reportFiles) {
      if (f.type === "actionCommand") hasActionCommands = true;
      else if (f.type === "actionUrl") hasActionUrls = true;
      else if (f.type === "report") hasReports = true;
      else if (f.type === "docUrl") hasDocUrls = true;
    }
    return { hasActionCommands, hasActionUrls, hasReports, hasDocUrls };
  }

  get reportFilesSectionTitle() {
    const { hasActionCommands, hasActionUrls, hasReports, hasDocUrls } =
      this.reportFileTypesPresent;
    const parts = [];
    if (hasActionCommands || hasActionUrls)
      parts.push(this.i18n.reportFilesActions);
    if (hasReports) parts.push(this.i18n.reportFilesReports);
    if (hasDocUrls) parts.push(this.i18n.reportFilesDocs);
    return parts.length > 0 ? parts.join(", ") : this.i18n.reportFilesTitle;
  }

  get sortedReportFiles() {
    // Sort: actions, report, docUrl.
    // actionCommand and actionUrl share the same group so that actions keep the
    // order the command sent them in: a command knows which of its actions is the
    // main one, and that one must stay the first button (ex: "Create Pull Request"
    // before the secondary actions of hardis:work:save).
    const actions = [];
    const reports = [];
    const docUrls = [];
    for (const f of this.reportFiles) {
      switch (f.type) {
        case "actionCommand":
        case "actionUrl":
          actions.push(f);
          break;
        case "report":
          reports.push(f);
          break;
        case "docUrl":
          docUrls.push(f);
          break;
        default:
          reports.push(f);
      }
    }

    // Helper function to group files with similar labels
    const groupSimilarFiles = (files) => {
      const grouped = {};
      const standalone = [];

      for (const file of files) {
        // Check if the title ends with (CSV) or (XLSX)
        const csvMatch = file.title.match(/^(.+?)\s*\(CSV\)$/);
        const xlsxMatch = file.title.match(/^(.+?)\s*\(XLSX\)$/);

        if (csvMatch) {
          const baseTitle = csvMatch[1].trim();
          if (!grouped[baseTitle]) {
            grouped[baseTitle] = { base: baseTitle, files: [] };
          }
          grouped[baseTitle].files.push({ ...file, format: "CSV" });
        } else if (xlsxMatch) {
          const baseTitle = xlsxMatch[1].trim();
          if (!grouped[baseTitle]) {
            grouped[baseTitle] = { base: baseTitle, files: [] };
          }
          grouped[baseTitle].files.push({ ...file, format: "XLSX" });
        } else {
          standalone.push(file);
        }
      }

      // Convert grouped files to dropdown format or standalone if only one format
      const result = [];

      for (const [baseTitle, group] of Object.entries(grouped)) {
        if (group.files.length === 1) {
          // Only one format, keep as standalone
          result.push(group.files[0]);
        } else {
          // Multiple formats, create dropdown
          // Use a stable ID based on the title to prevent issues on re-render
          const stableId = `dropdown_${baseTitle.replace(/[^a-zA-Z0-9]/g, "")}`;
          // Prefer the Excel file for the "open folder" option so its folder is
          // revealed (and the Excel file selected); fall back to the first file.
          const folderRefFile =
            group.files.find((f) => f.format === "XLSX") || group.files[0];
          result.push({
            id: stableId,
            title: baseTitle,
            type: group.files[0].type, // Use the type from the first file
            isMain: group.files.some((f) => f.isMain),
            isDropdown: true,
            dropdownOptions: [
              ...group.files.map((f) => ({
                label:
                  f.format === "CSV"
                    ? "CSV"
                    : f.format === "XLSX"
                      ? "Excel"
                      : f.format,
                value: f.file, // Keep value for compatibility if needed elsewhere
                type: f.type,
                file: f.file,
                format: f.format,
                iconName:
                  f.format === "CSV"
                    ? "doctype:csv"
                    : f.format === "XLSX"
                      ? "doctype:excel"
                      : "utility:file",
              })),
              {
                label: this.i18n.openFolderInExplorer,
                type: folderRefFile.type,
                file: folderRefFile.file,
                format: "openFolder",
                iconName: "utility:open_folder",
              },
            ],
          });
        }
      }

      // The main report of the command comes first, whatever the order it was sent in
      const ordered = [...result, ...standalone];
      return [
        ...ordered.filter((f) => f.isMain),
        ...ordered.filter((f) => !f.isMain),
      ];
    };

    // Group similar files for each category
    const groupedActions = groupSimilarFiles(actions);
    const groupedReports = groupSimilarFiles(reports);
    const groupedDocUrls = groupSimilarFiles(docUrls);

    // Shared "open containing folder in the OS explorer" dropdown option
    const openFolderOption = (f) => ({
      label: this.i18n.openFolderInExplorer,
      type: f.type,
      file: f.file,
      format: "openFolder",
      iconName: "utility:open_folder",
    });

    // The buttons at the bottom of a command result are color-coded to the three
    // categories named in the section title ("Actions, Reports, Docs"). Every button
    // uses the neutral SLDS base (already theme-aware) and is given a soft, tinted
    // look by category via a CSS class in global-theme.css, so contrast stays correct
    // in both VS Code dark and light modes (no hardcoded colors here):
    //  - action (run a command / open a URL) -> blue
    //  - report (generated file)             -> green
    //  - doc (documentation link)            -> recessive grey
    const iconForType = (type) => {
      switch (type) {
        case "actionCommand":
          return "utility:play";
        case "actionUrl":
          return "utility:new_window";
        case "docUrl":
          return "utility:info";
        default:
          return "utility:page"; // report and anything else
      }
    };
    // The main report of the command (sent with main: true) gets a stronger tint than its detail reports
    const wrapperClassForType = (type, isMain) => {
      const category =
        type === "docUrl"
          ? "rf-type-doc"
          : type === "report"
            ? "rf-type-report"
            : "rf-type-action"; // actionCommand, actionUrl
      return `report-file-btn-wrapper ${category}${isMain ? " rf-main" : ""}`;
    };

    // Shared builder for the split-button shape (stable id + a menu that pairs with
    // the main button in a button-group). Both parts use the neutral base and get
    // their category tint from the wrapper class.
    const buildDropdownResult = (f, idPrefix, dropdownOptions) => ({
      ...f,
      id: `${idPrefix}_${(f.id || f.file || "").replace(/[^a-zA-Z0-9]/g, "")}`,
      buttonVariant: "neutral",
      menuVariant: "border-filled",
      iconName: iconForType(f.type),
      wrapperClass: wrapperClassForType(f.type, f.isMain),
      isDropdown: true,
      dropdownOptions,
    });

    // Map to add button/icon props as before
    const decorate = (f) => {
      // Handle package.xml files with a dedicated two-option dropdown
      if (f.isPackageXml) {
        return buildDropdownResult(f, "packagexml", [
          {
            label: this.i18n.openWithPackageXmlViewer,
            type: f.type,
            file: f.file,
            format: "packagexmlViewer",
            iconName: "doctype:xml",
          },
          {
            label: this.i18n.openWithVsCode,
            type: f.type,
            file: f.file,
            format: "packagexmlVsCode",
            iconName: "utility:open",
          },
          openFolderOption(f),
        ]);
      }

      // Handle standalone local report files with a dedicated two-option dropdown
      // (open file / open containing folder)
      if (
        f.type === "report" &&
        f.file &&
        !f.file.startsWith("http") &&
        !f.isDropdown
      ) {
        return buildDropdownResult(f, "report", [
          {
            label: this.i18n.openFile,
            type: f.type,
            file: f.file,
            format: "openFileLocal",
            iconName: "utility:open",
          },
          openFolderOption(f),
        ]);
      }

      const baseProps = {
        ...f,
        buttonVariant: "neutral",
        iconName: iconForType(f.type),
        wrapperClass: wrapperClassForType(f.type, f.isMain),
      };

      // Menu button that pairs with the main button in the split button-group.
      if (f.isDropdown) {
        baseProps.menuVariant = "border-filled";
      }

      return baseProps;
    };

    return [
      ...groupedActions.map(decorate),
      ...groupedReports.map(decorate),
      ...groupedDocUrls.map(decorate),
    ];
  }

  calculateDuration(startTime, endTime) {
    if (!startTime || !endTime) return "";

    // Ensure we have Date objects
    const start = startTime instanceof Date ? startTime : new Date(startTime);
    const end = endTime instanceof Date ? endTime : new Date(endTime);

    // Check if dates are valid
    if (isNaN(start.getTime()) || isNaN(end.getTime())) return "";

    const diff = end.getTime() - start.getTime();
    const seconds = Math.floor(diff / 1000);
    const minutes = Math.floor(seconds / 60);
    const hours = Math.floor(minutes / 60);

    if (hours > 0) {
      return `${hours}h ${minutes % 60}m ${seconds % 60}s`;
    } else if (minutes > 0) {
      return `${minutes}m ${seconds % 60}s`;
    } else {
      return `${seconds}s`;
    }
  }

  calculateSectionDuration(section) {
    if (!section.startTime) return "";

    const startTime =
      section.startTime instanceof Date
        ? section.startTime
        : new Date(section.startTime);
    const endTime = section.endTime
      ? section.endTime instanceof Date
        ? section.endTime
        : new Date(section.endTime)
      : new Date();

    return this.calculateDuration(startTime, endTime);
  }

  cleanMessage(message) {
    if (!message || typeof message !== "string") return "";
    // Remove leading 🦙 from questions
    message = message.replace(/^🦙\s*/, "");
    // Remove ANSI escape codes
    /* jscpd:ignore-start */
    return message
      .replace(/\x1b\[[0-9;]*m/g, "") // Standard ANSI codes
      .replace(/\[9[0-7]m/g, "") // Color codes
      .replace(/\[3[0-9]m/g, "") // Color codes
      .replace(/\[1m/g, "") // Bold
      .replace(/\[0m/g, "") // Reset
      .replace(/\[22m/g, "") // Normal intensity
      .replace(/\[2[0-9]m/g, "") // Various codes
      .replace(/\[4[0-9]m/g, "") // Background colors
      .replace(/\[[0-9]+m/g, "") // Any remaining numeric codes
      .replace(/\[[0-9;]+m/g, "") // Multiple codes
      .trim();
    /* jscpd:ignore-end */
  }

  formatAnswerMessage(message) {
    // Try to parse as JSON and make it human-readable
    try {
      const parsed = JSON.parse(message);
      return this.makeJsonHumanReadable(parsed);
    } catch (e) {
      // Not valid JSON, return original message
      return this.linkifyUrls(message);
    }
  }

  linkifyUrls(message) {
    if (!message || typeof message !== "string") {
      return message;
    }
    const urlRegex = /(https?:\/\/[^\s"'`<>]+)/g;
    return message.replace(
      urlRegex,
      (url) =>
        `<a href="${url}" target="_blank" rel="noopener noreferrer">${url}</a>`,
    );
  }

  makeJsonHumanReadable(obj) {
    if (obj === null) return this.i18n.noValue;
    if (obj === undefined) return this.i18n.notDefined;
    if (typeof obj === "boolean")
      return obj ? this.i18n.yesLabel : this.i18n.noLabel;
    if (typeof obj === "string") return this.linkifyUrls(obj);
    if (typeof obj === "number") return obj.toString();

    if (Array.isArray(obj)) {
      if (obj.length === 0) return this.i18n.noItems;
      if (obj.length === 1) return this.makeJsonHumanReadable(obj[0]);

      // For arrays, create a readable list with HTML line breaks
      const items = obj
        .map((item, index) => {
          const readable = this.makeJsonHumanReadable(item);
          return `${index + 1}. ${readable}`;
        })
        .join("<br/>");

      return `${obj.length} items:<br/>${items}`;
    }

    if (typeof obj === "object") {
      const entries = Object.entries(obj);
      if (entries.length === 0) return "No properties";

      // If single property and value is a string, return just the string value
      if (entries.length === 1 && typeof entries[0][1] === "string") {
        return this.linkifyUrls(entries[0][1]);
      }

      // Convert object properties to human-readable format with HTML
      const readable = entries
        .map(([key, value]) => {
          const humanKey = this.humanizeKey(key);
          const humanValue = this.makeJsonHumanReadable(value);

          // Handle different value types with appropriate HTML formatting
          if (
            typeof value === "object" &&
            value !== null &&
            !Array.isArray(value)
          ) {
            const indentedValue = humanValue
              .split("<br/>")
              .join("<br/>&nbsp;&nbsp;");
            return `${humanKey}:<br/>&nbsp;&nbsp;${indentedValue}`;
          } else {
            return `${humanKey}: ${humanValue}`;
          }
        })
        .join("<br/>");

      return readable;
    }

    return obj.toString();
  }

  humanizeKey(key) {
    // Convert camelCase, snake_case, or kebab-case to human-readable format
    return key
      .replace(/([a-z])([A-Z])/g, "$1 $2") // camelCase
      .replace(/[_-]/g, " ") // snake_case and kebab-case
      .toLowerCase()
      .replace(/^\w/, (c) => c.toUpperCase()) // Capitalize first letter
      .replace(/\bid\b/gi, "ID") // Special case for ID
      .replace(/\burl\b/gi, "URL") // Special case for URL
      .replace(/\bapi\b/gi, "API") // Special case for API
      .replace(/\bsfdx\b/gi, "SFDX") // Special case for SFDX
      .replace(/\bsf\b/gi, "SF"); // Special case for SF
  }

  generateId() {
    return "log_" + Math.random().toString(36).substr(2, 9) + "_" + Date.now();
  }

  // Compose the timeline log line class: base + semantic type accent, with
  // monospace for technical lines (raw output, queries, sub-commands).
  // All classes come from the Command Runner kit in global-theme.css.
  getLogLineClass(logLine) {
    const logType = logLine.logType || "log";
    let cssClass = "hardis-logline";
    if (logLine.isSubCommand) {
      cssClass += logLine.isRunning ? " mono subcmd-running" : " mono subcmd";
      return cssClass;
    }
    if (logType === "log" || logType === "other" || logType === "query") {
      cssClass += " mono";
    }
    switch (logType) {
      case "error":
        return cssClass + " type-error";
      case "warning":
        return cssClass + " type-warning";
      case "success":
        return cssClass + " type-success";
      case "action":
        return cssClass + " type-action";
      case "query":
        return cssClass + " type-query";
      default:
        return cssClass;
    }
  }

  isLatestQuestionSection(section) {
    // Check if this section contains the latest question
    if (!this.latestQuestionId || !section.isQuestion) {
      return false;
    }

    // Check if the section's action log is the latest question
    if (section.actionLog && section.actionLog.id === this.latestQuestionId) {
      return true;
    }

    // Check if any log in the section is the latest question
    return (
      section.logs &&
      section.logs.some((log) => log.id === this.latestQuestionId)
    );
  }

  formatMultiLineMessage(message) {
    if (!message || typeof message !== "string") return "";

    // 1) Extract <copy>...</copy> tokens first (message can contain multiple)
    const copyTokens = [];
    const tokenizedMessage = message.replace(
      /<copy>([\s\S]*?)<\/copy>/gi,
      (match, value) => {
        const token = `__COPY_TOKEN_${copyTokens.length}__`;
        copyTokens.push(value);
        return token;
      },
    );

    const escapeHtml = (str) => {
      if (str === null || str === undefined) {
        return "";
      }
      return String(str)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;")
        .replace(/`/g, "&#96;");
    };

    // Linkify on already-escaped HTML text (so we never insert raw user HTML)
    const linkifyEscapedText = (escapedText) => {
      if (!escapedText || typeof escapedText !== "string") {
        return escapedText;
      }
      const urlRegex = /(https?:\/\/[^\s"'`<>]+)/g;
      return escapedText.replace(urlRegex, (url) => {
        // url is already escaped for display, but href must be a real URL
        const href = url.replace(/&amp;/g, "&");
        const safeHref = href.replace(/"/g, "%22");
        return `<a href="${safeHref}" target="_blank" rel="noopener noreferrer">${url}</a>`;
      });
    };

    const renderCopyToken = (value) => {
      const displayed = escapeHtml(value);
      const encoded = encodeURIComponent(value);

      // Use a hash URL so it never opens an external browser even if interception fails.
      // We intercept clicks in handleLogContainerClick and prevent default.
      const href = `#copy=${encoded}`;
      return `<span class="copy-token"><span class="copy-token__value">${displayed}</span><a href="${href}" data-copy="${encoded}" class="copy-token__icon" title="Copy to clipboard" aria-label="Copy to clipboard">&#128203;</a></span>`;
    };

    const replaceCopyTokens = (html) => {
      let output = html;
      for (let i = 0; i < copyTokens.length; i++) {
        const token = `__COPY_TOKEN_${i}__`;
        output = output.split(token).join(renderCopyToken(copyTokens[i]));
      }
      return output;
    };

    const hasMultilineOrList =
      tokenizedMessage.includes("\n") ||
      tokenizedMessage.trim().startsWith("- ");

    // 2) Single-line: escape -> linkify -> replace copy tokens
    if (!hasMultilineOrList) {
      const escaped = escapeHtml(tokenizedMessage);
      const withLinks = linkifyEscapedText(escaped);
      return replaceCopyTokens(withLinks);
    }

    // 3) Multi-line: escape first (keeps token markers intact), then build list/html
    const safeMessage = escapeHtml(tokenizedMessage);

    const lines = safeMessage.split("\n");
    let html = "";
    let inList = false;

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const trimmedLine = line.trim();

      if (trimmedLine.startsWith("- ")) {
        if (!inList) {
          html += "<ul>";
          inList = true;
        }
        const item = line.substring(line.indexOf("- ") + 2);
        html += `<li>${replaceCopyTokens(linkifyEscapedText(item))}</li>`;
      } else {
        if (inList) {
          html += "</ul>";
          inList = false;
        }
        html += replaceCopyTokens(linkifyEscapedText(line));
        if (i < lines.length - 1) {
          html += "<br/>";
        }
      }
    }

    if (inList) {
      html += "</ul>";
    }
    return html;
  }

  formatTimestamp(timestamp) {
    if (!timestamp) return "";

    try {
      const date = timestamp instanceof Date ? timestamp : new Date(timestamp);
      if (isNaN(date.getTime())) return "";
      return date.toLocaleTimeString();
    } catch (error) {
      console.error("Error formatting timestamp:", error, timestamp);
      return "";
    }
  }

  // Keyboard toggle for expandable timeline rows (Enter/Space)
  handleSectionKeydown(event) {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      this.handleToggleSection(event);
    }
  }

  handleToggleSection(event) {
    const sectionId = event.currentTarget.dataset.sectionId;
    const section = this.logSections.find((s) => s.id === sectionId);
    if (!section) {
      return;
    }
    // Rows without children are not expandable
    const hasLogs =
      (section.logs && section.logs.length > 0) ||
      (section.type === "progress" &&
        section.progressLogs &&
        section.progressLogs.length > 0) ||
      (section.type === "diff" && (section.diffFiles || []).length > 0);
    if (!hasLogs) {
      return;
    }
    // The displayed expansion state is recomputed by logSectionsForDisplay
    // (answered questions and ended progress collapse regardless of
    // section.isExpanded), so toggle from what the user currently sees and
    // record it in userSectionExpandState, which always wins over the rules
    const displayedSection = this.logSectionsForDisplay.find(
      (s) => s.id === sectionId,
    );
    const currentlyExpanded = displayedSection
      ? displayedSection.isExpanded === true
      : section.isExpanded === true;
    this.userSectionExpandState = {
      ...this.userSectionExpandState,
      [sectionId]: !currentlyExpanded,
    };
    section.isExpanded = !currentlyExpanded;
    this.logSections = [...this.logSections];
  }

  scrollToBottom() {
    // Only scroll if user has not scrolled up
    if (this.userScrolledUp) return;
    requestAnimationFrame(() => {
      const scrollContainer = this.template.querySelector(".log-container");
      if (scrollContainer) {
        scrollContainer.scrollTop = scrollContainer.scrollHeight;
      }
    });
  }

  get hasDocumentation() {
    return this.commandDocUrl && this.commandDocUrl.trim() !== "";
  }

  handleOpenDocumentation() {
    if (this.commandDocUrl) {
      // Use the VS Code webview API to send message
      window.sendMessageToVSCode({
        type: "openExternal",
        data: { url: this.commandDocUrl },
      });
    }
  }

  get hasReportFiles() {
    return this.reportFiles && this.reportFiles.length > 0;
  }

  get reportFilesCount() {
    // Count the rendered buttons: a CSV/XLSX pair grouped into one split
    // button counts as one file, not two
    return this.sortedReportFiles.length;
  }

  // Handler for the log file icon button
  handleOpenCommandLogFile() {
    if (
      this.commandLogFile &&
      typeof window !== "undefined" &&
      window.sendMessageToVSCode
    ) {
      window.sendMessageToVSCode({
        type: "openFile",
        data: { filePath: this.commandLogFile },
      });
    }
  }

  handleOpenReportFile(event) {
    // Find the reportFile object by id or file path
    const filePath = event.target.dataset.filePath;
    const reportFile = this.reportFiles.find((f) => f.file === filePath);
    if (!reportFile) {
      console.error("Report file not found for:", filePath);
      return;
    }

    switch (reportFile.type) {
      case "actionCommand":
        // Run a VS Code command
        window.sendMessageToVSCode({
          type: "runVsCodeCommand",
          data: {
            command: reportFile.file,
            args: reportFile.commandArgs || undefined,
          },
        });
        break;
      case "actionUrl":
        // A link to a Pull Request of this repository opens its view in the DevOps Pipeline,
        // any other address opens in the browser
        window.sendMessageToVSCode({
          type: "openPullRequest",
          data: { url: reportFile.file },
        });
        break;
      case "docUrl":
        // Open external URL
        window.sendMessageToVSCode({
          type: "openExternal",
          data: { url: reportFile.file },
        });
        break;
      case "report":
      default:
        // Open file in VS Code
        window.sendMessageToVSCode({
          type: "openFile",
          data: { filePath: reportFile.file },
        });
        break;
    }
  }

  // Click on the primary (left) part of the split button: run the default option
  // (Excel if present, otherwise the first option).
  handleDropdownMainButtonClick(event) {
    const reportId = event.currentTarget.dataset.reportId;
    if (!reportId) {
      return;
    }

    const reportFile = this.sortedReportFiles.find((f) => f.id === reportId);
    if (!reportFile || !reportFile.isDropdown) {
      return;
    }

    // Look for Excel/XLSX option first, fallback to first option
    const targetOption =
      reportFile.dropdownOptions.find((opt) => opt.format === "XLSX") ||
      reportFile.dropdownOptions[0];
    this._dispatchReportOption(targetOption);
  }

  // Selection from the native SLDS button-menu (chevron part of the split button).
  handleReportMenuSelect(event) {
    const reportId = event.currentTarget.dataset.reportId;
    const selectedFormat = event.detail.value;

    const reportFile = this.sortedReportFiles.find((f) => f.id === reportId);
    if (!reportFile || !reportFile.dropdownOptions) {
      return;
    }

    const selectedOption = reportFile.dropdownOptions.find(
      (option) => option.format === selectedFormat,
    );
    this._dispatchReportOption(selectedOption);
  }

  // Route a chosen report option to the right VS Code action based on its format.
  _dispatchReportOption(option) {
    if (!option) {
      return;
    }
    const { format, file } = option;

    if (format === "packagexmlViewer") {
      window.sendMessageToVSCode({
        type: "openPackageXmlViewer",
        data: { filePath: file },
      });
      return;
    }
    if (format === "packagexmlVsCode") {
      window.sendMessageToVSCode({
        type: "openFile",
        data: { filePath: file },
      });
      return;
    }
    if (format === "openFolder") {
      // Reveal the file in the OS file manager; VS Code opens its parent folder
      // and pre-selects the file.
      window.sendMessageToVSCode({
        type: "openFolderInFileManager",
        data: { filePath: file },
      });
      return;
    }

    // Default: open (or download) the report file itself
    this.handleReportFileAction(file, option.label);
  }

  handleReportFileAction(filePath, label) {
    // Common method to handle report file actions (download/open)
    if (!filePath) {
      return;
    }

    if (filePath.startsWith("http")) {
      // External URL - download or open external
      window.sendMessageToVSCode({
        type: "downloadFile",
        data: filePath,
      });
    } else {
      // Local file - open in VS Code
      window.sendMessageToVSCode({
        type: "openFile",
        data: { filePath: filePath },
      });
    }
  }

  handleDownloadFileFromPanel(data) {
    // const filePath = data.filePath;
    const fileName = data.fileName;
    const base64 = data.base64;
    if (!fileName || !base64) {
      console.error("Invalid data for file download:", data);
      return;
    }
    const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
    const blob = new Blob([bytes]);
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = fileName;
    a.click();
    URL.revokeObjectURL(url);
  }

  handleBackgroundCommandEnded(data) {
    // A run started by the extension names its context id, which is the one to
    // match: Run again replays the same command in the same panel, and the end
    // of the previous run must not fail the new one
    const isThisRun = data?.contextId
      ? String(data.contextId) === String(this.commandContext?.id)
      : data?.commandShort === this.commandContext?.command;
    if (data?.exitCode > 0 && !this.isCompleted && isThisRun) {
      // If the background command ended with an error, and this command is still running, mark it as failed
      const stderrLinesStr = data?.stderrLines
        ? data.stderrLines.join("\n")
        : "";
      this.addLogLine({
        logType: "error",
        message: `Background command "${data.command}" failed with exit code ${data.exitCode}.\n${stderrLinesStr}`,
        timestamp: new Date(),
      });
      this.completeCommand({
        success: false,
        status: `Aborted (background command failed)`,
      });
    }
  }

  // Mark the current progress section as ended and auto-collapse it unless the
  // user manually toggled its expand state.
  _endCurrentProgressSection() {
    this.currentProgressSection.isActive = false;
    this.currentProgressSection.endTime = new Date();

    // Auto-collapse the progress section when it ends, unless user has manually toggled it
    if (
      !this.userSectionExpandState.hasOwnProperty(
        this.currentProgressSection.id,
      )
    ) {
      this.userSectionExpandState[this.currentProgressSection.id] = false;
    }
  }

  handleProgressStart(data) {
    // Close any existing progress section
    if (this.currentProgressSection) {
      this._endCurrentProgressSection();
    }

    // Deactivate all previous sections (stop their spinners)
    this.logSections.forEach((section) => {
      if (section.isActive && section.type !== "progress") {
        section.isActive = false;
        section.endTime = new Date();
      }
    });

    // Also deactivate the current section if it exists
    if (this.currentSection && this.currentSection.isActive) {
      this.currentSection.isActive = false;
      this.currentSection.endTime = new Date();
    }

    // Create new progress section
    const progressSection = {
      id: this.generateId(),
      type: "progress",
      title: data.title || "Progress",
      totalSteps: data.totalSteps || data.steps || 0,
      currentStep: 0,
      progressLogs: [], // Store the latest 5 log lines
      startTime: new Date(),
      endTime: null,
      isActive: true,
      isExpanded: true,
      // Time estimation properties
      stepTimes: [], // Track time taken for each step
      estimatedRemainingTime: null,
      averageStepTime: 0,
    };

    this.currentProgressSection = progressSection;
    this.logSections = [...this.logSections, progressSection];
    this.scrollToBottom();
  }

  handleProgressStep(data) {
    if (!this.currentProgressSection) return;

    const now = new Date();
    const previousStep = this.currentProgressSection.currentStep;

    // Update step count and total if provided
    if (data.step !== undefined) {
      this.currentProgressSection.currentStep = data.step;
    } else {
      this.currentProgressSection.currentStep++;
    }

    if (data.totalSteps !== undefined || data.steps !== undefined) {
      this.currentProgressSection.totalSteps = data.totalSteps || data.steps;
    }

    // Calculate time estimation based on step progress
    this.updateTimeEstimation(previousStep, now);

    // Update the sections array to trigger reactivity
    this.logSections = [...this.logSections];
    this.scrollToBottom();
  }

  handleProgressEnd(data) {
    if (!this.currentProgressSection) return;

    // Update final step count and total if provided
    if (data.totalSteps !== undefined || data.steps !== undefined) {
      this.currentProgressSection.totalSteps = data.totalSteps || data.steps;
    }

    // Ensure current step matches total steps
    if (this.currentProgressSection.totalSteps > 0) {
      this.currentProgressSection.currentStep =
        this.currentProgressSection.totalSteps;
    }

    this.currentProgressSection.isActive = false;
    this.currentProgressSection.endTime = new Date();
    this.currentProgressSection.estimatedRemainingTime = null; // Clear estimation

    // Auto-collapse the progress section when it ends, unless user has manually toggled it
    if (
      !this.userSectionExpandState.hasOwnProperty(
        this.currentProgressSection.id,
      )
    ) {
      this.userSectionExpandState[this.currentProgressSection.id] = false;
    }

    this.currentProgressSection = null;

    // Update the sections array to trigger reactivity
    this.logSections = [...this.logSections];
    this.scrollToBottom();
  }

  updateTimeEstimation(previousStep, currentTime) {
    if (!this.currentProgressSection) return;

    const progress = this.currentProgressSection;

    // Record step completion time if this is a new step
    if (progress.currentStep > previousStep) {
      const stepTime = currentTime.getTime() - progress.startTime.getTime();
      if (progress.stepTimes.length > 0) {
        // Calculate time since last step
        const lastStepTime = progress.stepTimes[progress.stepTimes.length - 1];
        const timeSinceLastStep = currentTime.getTime() - lastStepTime;
        progress.stepTimes.push(currentTime.getTime());

        // Calculate average step duration (excluding first step which includes setup time)
        if (progress.stepTimes.length > 2) {
          const stepDurations = [];
          for (let i = 1; i < progress.stepTimes.length; i++) {
            stepDurations.push(
              progress.stepTimes[i] - progress.stepTimes[i - 1],
            );
          }
          progress.averageStepTime =
            stepDurations.reduce((a, b) => a + b, 0) / stepDurations.length;
        }
      } else {
        // First step completed
        progress.stepTimes.push(
          progress.startTime.getTime(),
          currentTime.getTime(),
        );
        progress.averageStepTime = stepTime;
      }
    }

    // Calculate estimated remaining time if we have enough data
    if (
      progress.totalSteps > 0 &&
      progress.currentStep > 0 &&
      progress.averageStepTime > 0
    ) {
      const stepsRemaining = progress.totalSteps - progress.currentStep;
      if (stepsRemaining > 0) {
        const remainingTimeMs = stepsRemaining * progress.averageStepTime;
        progress.estimatedRemainingTime =
          this.formatRemainingTime(remainingTimeMs);
      } else {
        progress.estimatedRemainingTime = "Almost done";
      }
    }
  }

  formatRemainingTime(milliseconds) {
    const totalSeconds = Math.ceil(milliseconds / 1000);

    if (totalSeconds < 60) {
      return `~${totalSeconds}s remaining`;
    } else if (totalSeconds < 3600) {
      const minutes = Math.floor(totalSeconds / 60);
      const seconds = totalSeconds % 60;
      if (seconds === 0) {
        return `~${minutes}m remaining`;
      }
      return `~${minutes}m ${seconds}s remaining`;
    } else {
      const hours = Math.floor(totalSeconds / 3600);
      const minutes = Math.floor((totalSeconds % 3600) / 60);
      if (minutes === 0) {
        return `~${hours}h remaining`;
      }
      return `~${hours}h ${minutes}m remaining`;
    }
  }

  updateAutocloseStatus() {
    const coreCommand = this.getCoreCommand();
    if (!coreCommand) {
      this.isInAutocloseList = false;
      return;
    }
    this.isInAutocloseList = this.autocloseCommands.includes(coreCommand);
  }

  getCoreCommand() {
    if (!this.commandContext || !this.commandContext.command) {
      return null;
    }
    const fullCommand = this.commandContext.command;
    // Extract core command without arguments
    // Split by space and take only the parts that form the command (sf hardis:category:action)
    const parts = fullCommand.split(/\s+/);
    // Find the command parts (sf hardis:... format)
    let commandParts = [];
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      // Stop when we hit an argument (starts with -)
      if (part.startsWith("-")) {
        break;
      }
      commandParts.push(part);
      // If we have 'sf hardis:...' pattern, that's our command
      if (part.includes("hardis:") && commandParts.length >= 2) {
        break;
      }
    }
    return commandParts.join(" ");
  }

  handleToggleAutoclose(event) {
    const coreCommand = this.getCoreCommand();
    if (!coreCommand) {
      return;
    }

    // Get the new checked state from the toggle event
    const isChecked = event.detail.checked;

    // Update local state
    this.isInAutocloseList = isChecked;

    // Send update to VS Code using addElements/removeElements to support multiple panels
    if (isChecked) {
      // Add command to autoclose list
      window.sendMessageToVSCode({
        type: "updateVsCodeSfdxHardisConfiguration",
        data: {
          configKey: "autocloseCommands",
          addElements: [coreCommand],
        },
      });
      // Update local cache
      if (!this.autocloseCommands.includes(coreCommand)) {
        this.autocloseCommands = [...this.autocloseCommands, coreCommand];
      }
    } else {
      // Remove command from autoclose list
      window.sendMessageToVSCode({
        type: "updateVsCodeSfdxHardisConfiguration",
        data: {
          configKey: "autocloseCommands",
          removeElements: [coreCommand],
        },
      });
      // Update local cache
      this.autocloseCommands = this.autocloseCommands.filter(
        (cmd) => cmd !== coreCommand,
      );
    }
  }
}

// End of file
