import * as vscode from "vscode";
import * as path from "path";
import {
  execCommandWithProgress,
  execSfdxJsonWithProgress,
  isWebVsCode,
} from "../utils";
import { Logger } from "../logger";
import { getAllTranslations, getCurrentLocale, t } from "../i18n/i18n";
import { DOCSITE_URL, PANEL_DOC_URLS } from "../constants";
import type { ExecuteCommandOptions } from "../command-runner";
import { getInternalCommandFailureReason } from "../utils/internalCommandUtils";
import { isOrgOpenCommand, openOrgFromCommand } from "../utils/orgUtils";

type MessageListener = (messageType: string, data: any) => void;
type ImagePathMap = Record<string, string[]>;

export class LwcUiPanel {
  private readonly panel: vscode.WebviewPanel;
  private readonly extensionUri: vscode.Uri;
  private lwcId: string;
  private disposables: vscode.Disposable[] = [];
  private messageListeners: MessageListener[] = [];
  // Listeners that survive clearExistingOnMessageListeners (panel reuse):
  // e.g. the command-runner cancel wiring of command-execution panels
  private persistentMessageListeners: MessageListener[] = [];
  private initializationData: any = null;
  private _isDisposed: boolean = false;
  /**
   * Lifecycle status of the command displayed by a command-execution panel.
   * Kept as structured state so callers never have to parse the (localized)
   * panel title to know whether a command is still running.
   */
  public commandStatus:
    "pending" | "running" | "completed" | "error" | "aborted" | null = null;

  /**
   * Provisional context id of the background run a command-execution panel
   * displays (passed to the CLI as SFDX_HARDIS_COMMAND_CONTEXT_ID). Run again
   * replays a command in the same panel: the wiring of a previous run checks
   * this id and leaves the panel alone once another run owns it.
   */
  public commandRunId: string | null = null;

  /**
   * True once the CLI process behind a pending command-execution panel has
   * opened its WebSocket connection, before the initClient message arrives.
   * Visual-only: the panel is still "pending" for adoption/cancel purposes.
   */
  public cliConnected: boolean = false;

  /**
   * True once the command-execution LWC has posted commandLWCReady: the
   * component is mounted and can receive messages. The LWC sends it exactly
   * once, usually while the CLI is still booting — before the WebSocket
   * server subscribes to panel messages on initClient — so the flag is
   * recorded here to let late subscribers know readiness already happened
   * (a missed signal used to cost the CLI its full 10s init timeout).
   */
  public lwcReady: boolean = false;

  /**
   * True once the page has posted webviewReady: its scripts loaded and its LWC
   * component is mounted. A page whose webview failed to load (VS Code could not
   * register its service worker) never sends it.
   */
  public pageReady: boolean = false;
  private pageReadyWaiters: Array<(ready: boolean) => void> = [];

  private constructor(
    panel: vscode.WebviewPanel,
    extensionUri: vscode.Uri,
    lwcId: string,
    initData?: any,
  ) {
    this.panel = panel;
    this.extensionUri = extensionUri;
    this.lwcId = lwcId;
    this.initializationData = initData || null;

    // Set the webview's initial html content
    this.update();

    // Listen for when the panel is disposed
    // This happens when the user closes the panel or when the panel is closed programmatically
    this.panel.onDidDispose(() => this.dispose(), null, this.disposables);

    // Handle messages from the webview
    this.panel.webview.onDidReceiveMessage(
      (message) => {
        // Handle built-in file operations first
        this.handleBuiltInMessages(message);

        // Then notify external listeners
        this.notifyMessageListeners(message);
      },
      null,
      this.disposables,
    );

    // Initialization data is NOT pushed on a timer here: a postMessage sent
    // before the webview page finished loading is dropped by VS Code (panels
    // then hung on their loading spinner forever on slow machines). The page
    // announces itself with a "webviewReady" message once its LWC component
    // is mounted (see handleBuiltInMessages), and the data is sent exactly
    // once in response — the script URI is cache-busted, so the booting
    // bundle always speaks this contract.
  }

  public static display(
    extensionUri: vscode.Uri,
    lwcId: string,
    initData?: any,
  ): LwcUiPanel {
    // Embed translations early so they are available in the initial HTML (data-init-data)
    // and the LWC bootstrapper never sees raw key names on first render.
    const data = initData || {};
    data.translations = getAllTranslations();
    data.locale = getCurrentLocale();

    const column = vscode.window.activeTextEditor
      ? vscode.window.activeTextEditor.viewColumn
      : undefined;

    // Create a new panel
    const panel = vscode.window.createWebviewPanel(
      "lwcUi",
      "SFDX Hardis",
      column || vscode.ViewColumn.One,
      {
        // Enable javascript in the webview
        enableScripts: true,

        // Retain context when hidden to preserve component state when switching tabs
        retainContextWhenHidden: true,

        // Ctrl+F opens the find bar of VS Code (the Pull Request window keeps it for its own
        // search bar)
        enableFindWidget: true,

        // Restrict the webview to only loading content from our extension's `media` directory.
        localResourceRoots: [
          vscode.Uri.joinPath(extensionUri, "out", "webviews"),
          vscode.Uri.joinPath(extensionUri, "out", "assets"), // Add assets directory
          vscode.Uri.joinPath(
            extensionUri,
            "node_modules",
            "@salesforce-ux",
            "design-system",
          ),
          vscode.Uri.joinPath(extensionUri, "out", "resources"),
        ],
      },
    );

    // Set custom icon for the panel tab
    panel.iconPath = vscode.Uri.joinPath(
      extensionUri,
      "resources",
      "cloudity-logo.svg",
    );

    const resolvedData = LwcUiPanel.resolveImagePathsInData(
      panel.webview,
      extensionUri,
      data,
    );

    const lwcUiPanel = new LwcUiPanel(panel, extensionUri, lwcId, resolvedData);
    lwcUiPanel.setPanelTitleFromLwcId();
    return lwcUiPanel;
  }

  /**
   * Update the panel title
   * @param title New title for the panel
   */
  public updateTitle(title: string): void {
    if (this._isDisposed) {
      return;
    }
    this.panel.title = title;
  }

  public asWebviewUri(path: string[]): string {
    const pathFull = ["out", "resources", "webviews", ...path];
    const resourceUri = vscode.Uri.joinPath(this.extensionUri, ...pathFull);
    return this.panel.webview.asWebviewUri(resourceUri).toString();
  }

  /**
   * Get the current panel title
   */
  public getTitle(): string {
    return this.panel.title;
  }

  /**
   * Current LWC id of this panel (can change when a pending command-execution
   * panel is adopted by the CLI once it connects, see LwcPanelManager.rekeyPanel)
   */
  public getLwcId(): string {
    return this.lwcId;
  }

  public setLwcId(lwcId: string): void {
    this.lwcId = lwcId;
  }

  public setPanelTitleFromLwcId() {
    const lwcDefinitions: {
      [key: string]: string;
    } = {
      "s-apex-tests-select": t("apexTests"),
      "s-backpromote": t("backpromote"),
      "s-dora-metrics": t("doraMetrics"),
      "s-command-execution": t("commandExecution"),
      "s-data-workbench": t("dataImportExportWorkbench"),
      "s-deployment-action": t("deploymentActionDetails"),
      "s-documentation-config": t("documentationConfig"),
      "s-documentation-workbench": t("documentationWorkbench"),
      "s-extension-config": t("extensionConfig"),
      "s-files-workbench": t("filesImportExportWorkbench"),
      "s-installed-packages": t("installedPackagesManager"),
      "s-metadata-dependencies": t("metadataDependencies"),
      "s-metadata-retriever": t("metadataRetriever"),
      "s-org-manager": t("orgsManager"),
      "s-org-monitoring": t("orgMonitoringWorkbench"),
      "s-scratch-org-pool": t("scratchOrgPoolTitle"),
      "s-replacement-rules": t("replacementRulesTitle"),
      "s-package-xml": t("packageXml"),
      "s-pipeline": t("devOpsPipeline"),
      "s-pipeline-config": t("pipelineConfig"),
      "s-prompt-input": t("promptInput"),
      "s-setup": t("installDependencies"),
      "s-welcome": t("welcomeTitle"),
    };
    const panelTitle = lwcDefinitions[this.lwcId] || t("panelTitleDefault");
    this.panel.title = panelTitle;
  }

  public dispose() {
    if (this._isDisposed) {
      return;
    }

    this._isDisposed = true;
    this.notifyMessageListeners({
      type: "panelDisposed",
      data: {
        lwcId: this.lwcId,
      },
    });

    // Clean up our resources
    this.panel.dispose();

    while (this.disposables.length) {
      const x = this.disposables.pop();
      if (x) {
        x.dispose();
      }
    }

    // Clear message listeners
    this.messageListeners = [];
    this.persistentMessageListeners = [];
    this.resolvePageReadyWaiters(false);
  }

  /**
   * Ties a resource to the life of this panel: it is disposed with it.
   */
  public addDisposable(disposable: vscode.Disposable): void {
    if (this._isDisposed) {
      disposable.dispose();
      return;
    }
    this.disposables.push(disposable);
  }

  public isDisposed(): boolean {
    return this._isDisposed;
  }

  public isVisible(): boolean {
    return !this._isDisposed && this.panel.visible;
  }

  /**
   * Resolves true once the page has sent webviewReady, false when the panel is
   * disposed or the time is up first.
   */
  public waitForPageReady(timeoutMs: number): Promise<boolean> {
    if (this.pageReady || this._isDisposed) {
      return Promise.resolve(this.pageReady);
    }
    return new Promise((resolve) => {
      const waiter = (ready: boolean) => {
        clearTimeout(timer);
        resolve(ready);
      };
      const timer = setTimeout(() => {
        this.pageReadyWaiters = this.pageReadyWaiters.filter(
          (w) => w !== waiter,
        );
        resolve(false);
      }, timeoutMs);
      this.pageReadyWaiters.push(waiter);
    });
  }

  /**
   * Reveal the panel (bring it to focus)
   * @param column Optional column to reveal the panel in
   */
  public reveal(column?: vscode.ViewColumn): void {
    this.panel.reveal(column);
  }

  /**
   * Send initialization data to the webview
   * @param data The data to send to the webview for initialization
   */
  public sendInitializationData(data: any): void {
    // The panel can be closed by the user before the delayed initialization
    // fires: accessing the webview of a disposed panel throws
    if (this._isDisposed) {
      return;
    }
    const resolvedData = LwcUiPanel.resolveImagePathsInData(
      this.panel.webview,
      this.extensionUri,
      data,
    );
    this.initializationData = resolvedData;
    const vsCodeSfdxHardisConfiguration =
      vscode.workspace.getConfiguration("vsCodeSfdxHardis");
    if (vsCodeSfdxHardisConfiguration) {
      resolvedData.vsCodeSfdxHardisConfiguration =
        vsCodeSfdxHardisConfiguration;
    }

    // Include translations for LWC components (only if not already set by display())
    if (!resolvedData.translations) {
      resolvedData.translations = getAllTranslations();
      resolvedData.locale = getCurrentLocale();
    }

    // Always add colorTheme to initialization data for consistent theme support
    const config = vscode.workspace.getConfiguration("vsCodeSfdxHardis.theme");
    const colorThemeConfig = config.get("colorTheme", "auto");
    const { colorTheme, colorContrast } =
      LwcUiPanel.resolveTheme(colorThemeConfig);
    resolvedData.colorTheme = colorTheme;
    resolvedData.colorContrast = colorContrast;

    this.panel.webview.postMessage({
      type: "initialize",
      data: resolvedData,
    });
  }

  /**
   * Pushes a new state of the panel, once it is initialized: the data becomes the
   * initialization data (a webview that boots later gets it with the translations and
   * the theme, and UI tests read it), and travels as a `state` message that the LWC
   * merges like an initialization, without the translations bundle.
   * @param data The whole state of the panel, or the part that changed
   */
  public sendStateUpdate(data: any): void {
    if (this._isDisposed) {
      return;
    }
    this.initializationData = LwcUiPanel.resolveImagePathsInData(
      this.panel.webview,
      this.extensionUri,
      data,
    );
    this.panel.webview.postMessage({
      type: "state",
      data: this.initializationData,
    });
  }

  /**
   * Merges fields into the initialization data without posting anything. A webview that has
   * not booted yet drops the messages posted to it: data that arrives meanwhile must also be
   * part of what it receives once it is ready.
   * @param patch The fields to change
   */
  public mergeInitializationData(patch: any): void {
    if (this._isDisposed || !this.initializationData) {
      return;
    }
    this.initializationData = { ...this.initializationData, ...patch };
  }

  /**
   * Send a message to the webview
   * @param message The message to send
   */
  public sendMessage(message: any): void {
    if (this._isDisposed) {
      return;
    }
    this.panel.webview.postMessage(message);
  }

  /**
   * Register a message listener for this panel
   * @param listener Function that will be called when a message is received
   * @returns Function to unregister the listener
   */
  public onMessage(
    listener: MessageListener,
    persistent: boolean = false,
  ): () => void {
    const targetList = persistent
      ? this.persistentMessageListeners
      : this.messageListeners;
    targetList.push(listener);

    // Return unsubscribe function
    return () => {
      const index = targetList.indexOf(listener);
      if (index > -1) {
        targetList.splice(index, 1);
      }
    };
  }

  /**
   * Current initialization data of the panel (as sent to the LWC).
   * Used by UI integration tests to assert on the data driving the webview.
   */
  public getInitializationData(): any {
    return this.initializationData;
  }

  /**
   * Inject a message as if it had been posted by the webview (LWC side).
   * Used by UI integration tests to exercise the extension-side message
   * handlers without a real user click inside the webview DOM.
   */
  public simulateWebviewMessage(message: any): void {
    this.handleBuiltInMessages(message);
    this.notifyMessageListeners(message);
  }

  public clearExistingOnMessageListeners(): void {
    // Clear listeners previously added with onMessage method.
    // Persistent listeners are kept: they belong to the panel lifecycle
    // (e.g. cancel-on-close of command-execution panels), not to the LWC
    // initialization that getOrCreatePanel is about to redo.
    this.messageListeners = [];
  }

  private resolvePageReadyWaiters(ready: boolean): void {
    const waiters = this.pageReadyWaiters;
    this.pageReadyWaiters = [];
    waiters.forEach((waiter) => waiter(ready));
  }

  /**
   * Handle built-in file operation messages from the webview
   * @param message The message received from the webview
   */
  private async handleBuiltInMessages(message: any): Promise<void> {
    const messageType = message.type;
    const data = message.data || message;

    try {
      switch (messageType) {
        case "webviewReady":
          this.pageReady = true;
          this.resolvePageReadyWaiters(true);
          // The webview page finished booting and mounted its LWC component:
          // deliver the initialization data (posting it earlier would be
          // dropped by VS Code, which previously left panels on their
          // loading spinner forever on slow machines).
          // Command-execution panels are excluded once their command has
          // advanced past "pending": the CLI may already have streamed
          // initializeCommand/addLogLine while the page was booting, and
          // commandExecution.initialize() would wipe that live state with
          // the stale click-time snapshot.
          if (
            this.initializationData &&
            (this.commandStatus === null || this.commandStatus === "pending")
          ) {
            this.sendInitializationData(this.initializationData);
            // A CLI that connects before the webview finishes booting loses
            // its commandCliConnected message (postMessage has no queue), and
            // the initialization data re-sent above still says pending: true.
            // Replay the flip so the badge shows Running (messages are
            // delivered in order, so it lands after the initialization).
            if (this.commandStatus === "pending" && this.cliConnected) {
              this.sendMessage({ type: "commandCliConnected", data: {} });
            }
          }
          break;
        case "commandLWCReady":
          // Recorded so the WebSocket server can answer a CLI whose
          // initClient arrives after the LWC was already mounted (the
          // message itself is also forwarded to regular listeners).
          this.lwcReady = true;
          break;
        case "checkFileExists":
          await this.handleFileExistsCheck(data.filePath, data.fileType);
          break;
        case "openFile":
          await this.handleFileOpen(data.filePath);
          break;
        case "openVscodeDiff":
          await this.handleOpenVscodeDiff(data);
          break;
        case "openPackageXmlViewer":
          await this.handleOpenPackageXmlViewer(data);
          break;
        case "openFolder":
          await this.handleFolderOpen(data.folderPath);
          break;
        case "openFolderInFileManager":
          await this.handleOpenFolderInFileManager(data.filePath);
          break;
        case "openExternal":
          await this.handleOpenExternal(data.url || data);
          break;
        case "requestUserPictures":
          await this.handleRequestUserPictures(data);
          break;
        case "openPullRequest":
          await this.handleOpenPullRequest(data?.url);
          break;
        case "openPanelDoc":
          // The user guide of this panel, or the extension overview for a
          // panel that has none yet
          await this.handleOpenExternal(
            PANEL_DOC_URLS[this.lwcId] || DOCSITE_URL + "/vscode-extension/",
          );
          break;
        case "runVsCodeCommand":
          await this.handleRunVsCodeCommand(data);
          break;
        case "runCommand":
          await this.handleRunCommand(data);
          break;
        case "runInternalCommand":
          await this.handleRunInternalCommand(data);
          break;
        case "updateVsCodeSfdxHardisConfiguration":
          this.handleUpdateVsCodeSfdxHardisConfiguration(data);
          break;
        case "copyToClipboard":
          await this.handleCopyToClipboard(data);
          break;
        case "openTextDocument":
          await this.handleOpenTextDocument(data);
          break;
      }
    } catch (error) {
      Logger.log(
        `Error handling built-in message ${messageType}:\n` +
          JSON.stringify(error),
      );
    }
  }

  private async handleCopyToClipboard(data: any): Promise<void> {
    const text: string =
      (data && typeof data.text === "string" ? data.text : null) ||
      (typeof data === "string" ? data : "");

    if (!text) {
      return;
    }

    // Avoid accidental massive clipboard payloads, unless the caller copies a large content on purpose
    const clipped =
      data?.allowLarge !== true && text.length > 10000
        ? text.slice(0, 10000)
        : text;
    await vscode.env.clipboard.writeText(clipped);
    vscode.window.showInformationMessage(t("copiedToClipboard"));

    // Optional ack (allows webview toast in the future)
    this.sendMessage({
      type: "copiedToClipboard",
      data: { length: clipped.length },
    });
  }

  /**
   * Open a text content sent by the webview in a new untitled editor tab
   * (used to display a complete JSON payload that is too big for the panel)
   * @param data Object with 'content' and optional 'language' properties
   */
  private async handleOpenTextDocument(data: any): Promise<void> {
    const content = typeof data?.content === "string" ? data.content : "";
    if (content === "") {
      return;
    }
    // Only editor languages this extension displays, to keep the webview -> extension contract narrow
    const allowedLanguages = ["json", "plaintext", "xml", "apex", "log"];
    const language = allowedLanguages.includes(data?.language)
      ? data.language
      : "plaintext";
    const document = await vscode.workspace.openTextDocument({
      content: content,
      language: language,
    });
    await vscode.window.showTextDocument(document, { preview: false });
  }

  /**
   * Handle VS Code command execution request from webview
   * @param data Object with a 'command' property (string)
   */
  private async handleRunVsCodeCommand(data: {
    command: string;
    args?: any[];
  }): Promise<void> {
    if (!data || !data.command || typeof data.command !== "string") {
      vscode.window.showErrorMessage(t("noVsCodeCommandSpecified"));
      return;
    }
    // Security: messages can come from the CLI through the WebSocket server, so only
    // allow this extension's own commands, plus the VS Code built-in views that the
    // CLI and the Welcome page legitimately open (ex: workbench.view.scm).
    const isOwnCommand = data.command.startsWith("vscode-sfdx-hardis.");
    if (!isOwnCommand && !data.command.startsWith("workbench.")) {
      Logger.log(`Refused to run VS Code command: ${data.command}`);
      vscode.window.showErrorMessage(
        t("vsCodeCommandNotAllowed", { command: data.command }),
      );
      return;
    }
    // Arguments are only forwarded to this extension's own commands, and to the
    // settings editor as the query that filters it (a string)
    const args = Array.isArray(data.args)
      ? isOwnCommand
        ? data.args
        : data.command === "workbench.action.openSettings" &&
            typeof data.args[0] === "string"
          ? [data.args[0]]
          : []
      : [];
    try {
      await vscode.commands.executeCommand(data.command, ...args);
    } catch (error) {
      Logger.log("Error running VS Code command:\n" + JSON.stringify(error));
      vscode.window.showErrorMessage(
        t("failedToRunVsCodeCommand", { command: data.command }),
      );
    }
  }

  /**
   * Handle command execution request from webview
   * @param data Object with a 'command' property (string)
   */
  private async handleRunCommand(data: {
    command: string;
    envVars?: Record<string, string>;
    reusePanel?: boolean;
  }): Promise<void> {
    // Run again replays the command in this panel. The id is read here, never
    // from the message, so a webview can only ask to reuse its own panel.
    const options: ExecuteCommandOptions | undefined =
      data.reusePanel === true ? { reusePanelLwcId: this.lwcId } : undefined;
    vscode.commands.executeCommand(
      "vscode-sfdx-hardis.execute-command",
      data.command,
      data.envVars,
      options,
    );
  }

  private async handleRunInternalCommand(data: {
    command: string;
    commandId: number;
    progressMessage: string;
  }): Promise<void> {
    if (!data || !data.command || typeof data.command !== "string") {
      vscode.window.showErrorMessage(t("noInternalCommandSpecified"));
      return;
    }
    const command = data.command;
    if (
      !command.startsWith("sf ") ||
      command.includes("&&") ||
      command.includes("||")
    ) {
      vscode.window.showErrorMessage(t("onlySfCommandsAllowed"));
      return;
    }
    let result: any = null;
    const progressMessage = data.progressMessage || "Running command...";
    // An internal command is an action somebody just clicked (open an org, set the default
    // org, refresh a list): it must run again at every click, so the result execCommand keeps
    // for 20 seconds is never reused here. A second click on Open used to do nothing.
    const execOptions = { reuseRecentResult: false };
    try {
      if (isOrgOpenCommand(command)) {
        // VS Code opens the link itself: `sf org open` opens nothing in a browser-hosted VS Code
        result = (await openOrgFromCommand(command, progressMessage)).result;
      } else if (data.command.includes("--json")) {
        result = await execSfdxJsonWithProgress(
          command,
          execOptions,
          progressMessage,
        );
      } else {
        result = await execCommandWithProgress(
          command,
          execOptions,
          progressMessage,
        );
      }
    } catch (error) {
      Logger.log("Error running internal command:\n" + JSON.stringify(error));
    }
    // A failure is not thrown, it is a result with a status: say so, or the click looks ignored
    const failureReason = getInternalCommandFailureReason(result);
    if (failureReason !== null) {
      Logger.log(
        `Internal command failed: ${command}\n${failureReason || JSON.stringify(result)}`,
      );
      vscode.window.showErrorMessage(
        t("internalCommandFailed", { command, message: failureReason }),
      );
    }
    this.sendMessage({
      type: "commandResult",
      data: {
        command: command,
        commandId: data.commandId,
        result: result,
      },
    });
  }

  /**
   * Handle file existence check request from webview
   * @param filePath Path to the file to check
   * @param fileType Type of the file (csv or excel)
   */
  private resolveWorkspacePath(filePath: string): string {
    if (path.isAbsolute(filePath)) {
      return filePath;
    }
    const workspaceFolders = vscode.workspace.workspaceFolders;
    if (workspaceFolders && workspaceFolders.length > 0) {
      const resolved = path.join(workspaceFolders[0].uri.fsPath, filePath);
      console.log(`Resolved relative path: ${filePath} -> ${resolved}`);
      return resolved;
    }
    return filePath;
  }

  private async handleFileExistsCheck(
    filePath: string,
    fileType: string,
  ): Promise<void> {
    try {
      const resolvedPath = this.resolveWorkspacePath(filePath);
      // Check if file exists
      const fileUri = vscode.Uri.file(resolvedPath);
      await vscode.workspace.fs.stat(fileUri);
      // File exists, send positive response with resolved path
      this.sendMessage({
        type: "fileExistsResponse",
        data: {
          filePath: resolvedPath, // Send back the resolved path
          fileType: fileType,
          exists: true,
        },
      });
    } catch {
      // File doesn't exist or other error, send negative response
      console.log(`File does not exist: ${filePath}`);
      this.sendMessage({
        type: "fileExistsResponse",
        data: {
          filePath: filePath,
          fileType: fileType,
          exists: false,
        },
      });
    }
  }

  /**
   * Handle file open request from webview
   * @param filePath Path to the file to open
   */
  /**
   * Handle PackageXML viewer open request from webview
   * @param data Object with a 'filePath' property
   */
  private async handleOpenPackageXmlViewer(data: {
    filePath: string;
  }): Promise<void> {
    if (!data || !data.filePath) {
      return;
    }
    const resolvedPath = this.resolveWorkspacePath(data.filePath);
    const fileUri = vscode.Uri.file(resolvedPath);
    await vscode.commands.executeCommand(
      "vscode-sfdx-hardis.showPackageXml",
      fileUri,
    );
  }

  private async handleOpenVscodeDiff(data: {
    leftPath: string;
    rightPath: string;
    title: string;
  }): Promise<void> {
    if (!data || !data.leftPath || !data.rightPath) {
      return;
    }
    try {
      const leftResolved = this.resolveWorkspacePath(data.leftPath);
      const rightResolved = this.resolveWorkspacePath(data.rightPath);
      const leftUri = vscode.Uri.file(leftResolved);
      const rightUri = vscode.Uri.file(rightResolved);
      await vscode.workspace.fs.stat(leftUri);
      await vscode.workspace.fs.stat(rightUri);
      const title = data.title || path.basename(rightResolved);
      await vscode.commands.executeCommand(
        "vscode.diff",
        leftUri,
        rightUri,
        title,
      );
      Logger.log(`Opened vscode.diff: ${leftResolved} <-> ${rightResolved}`);
    } catch (error) {
      Logger.log("Error opening vscode.diff:\n" + JSON.stringify(error));
      vscode.window.showWarningMessage(
        t("vscodeDiffOpenFailed", { title: data.title || "" }),
      );
    }
  }

  private async handleFileOpen(filePathInit: string): Promise<void> {
    try {
      let filePath = filePathInit;
      let anchor = "";
      if (filePathInit.includes("#")) {
        const parts = filePathInit.split("#");
        filePath = parts[0];
        anchor = parts[1];
      }
      const resolvedPath = this.resolveWorkspacePath(filePath);
      // Check if file exists
      const fileUri = vscode.Uri.file(resolvedPath);
      await vscode.workspace.fs.stat(fileUri);
      // Check if it's an Excel file (or other binary file) that should be opened externally
      const fileExtension = path.extname(resolvedPath).toLowerCase();
      const binaryExtensions = [
        ".xlsx",
        ".xls",
        ".xlsm",
        ".xlsb",
        ".pdf",
        ".doc",
        ".docx",
        ".ppt",
        ".pptx",
      ];
      if (binaryExtensions.includes(fileExtension)) {
        if (isWebVsCode()) {
          const content = await vscode.workspace.fs.readFile(fileUri);
          const base64 = Buffer.from(content).toString("base64");
          this.sendMessage({
            type: "downloadFileFromPanel",
            data: {
              filePath: resolvedPath,
              fileName: path.basename(resolvedPath),
              base64: base64,
            },
          });
          Logger.log(`Sent download message for file: ${resolvedPath}`);
        } else {
          await vscode.env.openExternal(fileUri);
          Logger.log(`Opened file with default application: ${resolvedPath}`);
        }
      } else {
        // Open the file in VS Code for text files
        let document: vscode.TextDocument;
        try {
          document = await vscode.workspace.openTextDocument(fileUri);
        } catch (openError) {
          // Some sfdx-hardis log files contain NUL characters (raw output of
          // git commands run with --null), which makes VS Code refuse to open
          // them ("File seems to be binary and cannot be opened as text").
          // Fall back to an in-memory copy with the NUL characters stripped.
          Logger.log(
            `Direct open failed (${(openError as Error)?.message}), opening a sanitized copy of ${resolvedPath}`,
          );
          const rawContent = await vscode.workspace.fs.readFile(fileUri);
          const sanitized = Buffer.from(rawContent)
            .toString("utf8")
            .split(String.fromCharCode(0))
            .join("");
          document = await vscode.workspace.openTextDocument({
            content: sanitized,
            language: "log",
          });
        }
        await vscode.window.showTextDocument(document);
        if (anchor) {
          // Find anchor text in document and scroll to it
          const editor = vscode.window.activeTextEditor;
          if (editor) {
            let position = new vscode.Position(0, 0); // Default position
            const text = document.getText();
            const lines = text.split("\n");
            for (let i = 0; i < lines.length; i++) {
              if (lines[i].includes(anchor)) {
                position = new vscode.Position(i, lines[i].indexOf(anchor));
                editor.revealRange(
                  new vscode.Range(position, position),
                  vscode.TextEditorRevealType.InCenter,
                );
                break;
              }
            }
          }
        }
        Logger.log(`Opened file in VS Code: ${resolvedPath}`);
      }
    } catch (error) {
      Logger.log("Error opening file:\n" + JSON.stringify(error));
      vscode.window.showErrorMessage(t("failedToOpenFile", { error }));
    }
  }

  /**
   * Handle folder reveal request from webview
   * @param folderPathInit Path to the folder to reveal in the explorer
   */
  private async handleFolderOpen(folderPathInit: string): Promise<void> {
    try {
      const resolvedPath = this.resolveWorkspacePath(folderPathInit);
      const folderUri = vscode.Uri.file(resolvedPath);
      const stat = await vscode.workspace.fs.stat(folderUri);
      if (!(stat.type & vscode.FileType.Directory)) {
        vscode.window.showErrorMessage(
          t("pathIsNotAFolder", { path: resolvedPath }),
        );
        return;
      }
      await vscode.commands.executeCommand("revealInExplorer", folderUri);
      Logger.log(`Revealed folder in explorer: ${resolvedPath}`);
    } catch (error) {
      Logger.log("Error revealing folder:\n" + JSON.stringify(error));
      vscode.window.showErrorMessage(t("failedToOpenFolder", { error }));
    }
  }

  /**
   * Handle request to reveal a file in the OS file manager (Explorer/Finder).
   * Opens the file's parent folder and pre-selects the file, cross-platform.
   * @param filePathInit Path to the file to reveal
   */
  private async handleOpenFolderInFileManager(
    filePathInit: string,
  ): Promise<void> {
    try {
      const resolvedPath = this.resolveWorkspacePath(filePathInit);
      const fileUri = vscode.Uri.file(resolvedPath);
      // Ensure the target exists before asking the OS to reveal it
      await vscode.workspace.fs.stat(fileUri);
      // revealFileInOS opens the OS file manager and selects the file
      await vscode.commands.executeCommand("revealFileInOS", fileUri);
      Logger.log(`Revealed file in OS file manager: ${resolvedPath}`);
    } catch (error) {
      Logger.log(
        "Error revealing file in file manager:\n" + JSON.stringify(error),
      );
      vscode.window.showErrorMessage(t("failedToOpenFolder", { error }));
    }
  }

  /**
   * Pictures of the users the page draws with their initials (s/avatarUtils): each one is sent as
   * soon as it is there, and never when it can not be read.
   */
  private async handleRequestUserPictures(data: any): Promise<void> {
    // Heavy modules: loaded on demand, not with every panel
    const [{ resolveUserPictures }, gitModule, ticketModule] =
      await Promise.all([
        import("../utils/userPictures"),
        import("../utils/gitProviders/gitProvider"),
        import("../utils/ticketProviders/ticketProvider"),
      ]);
    const gitProvider = await gitModule.GitProvider.getInstance().catch(
      () => null,
    );
    await resolveUserPictures(
      data?.people,
      {
        host: gitProvider?.repoInfo?.host || "",
        providers: {
          git: gitProvider,
          // Already connected when the page shows tickets: never connected for a picture
          ticket: ticketModule.TicketProvider.instance,
        },
      },
      (pictures) => {
        if (!this._isDisposed) {
          this.sendMessage({ type: "userPictures", data: { pictures } });
        }
      },
    );
  }

  /**
   * A link to a Pull Request shown in a panel: opened in the Pull Request view of the DevOps
   * Pipeline when it is a Pull Request of this repository and the git provider is connected,
   * in the browser otherwise.
   */
  private async handleOpenPullRequest(url: string): Promise<void> {
    if (typeof url !== "string" || url === "") {
      return;
    }
    try {
      const { looksLikePullRequestUrl, parsePullRequestNumberFromUrl } =
        await import("../utils/pullRequestUrlUtils");
      // Most links of a command result are not a Pull Request: they open at once, without
      // waiting for the git provider
      if (!looksLikePullRequestUrl(url)) {
        await this.handleOpenExternal(url);
        return;
      }
      // Heavy module: loaded on demand, not with every panel
      const gitProviderModule =
        await import("../utils/gitProviders/gitProvider");
      const gitProvider = await gitProviderModule.GitProvider.getInstance();
      const prNumber = gitProvider?.isActive
        ? parsePullRequestNumberFromUrl(url, gitProvider.repoInfo?.webUrl)
        : null;
      if (prNumber) {
        // A DevOps Pipeline panel already open only has to show the Pull Request: running its
        // command again would reload the whole pipeline first
        const panelManagerModule = await import("../lwc-panel-manager");
        const pipelinePanel =
          panelManagerModule.LwcPanelManager.getInstance().getPanel(
            "s-pipeline",
          );
        if (pipelinePanel && !pipelinePanel.isDisposed()) {
          pipelinePanel.reveal();
          pipelinePanel.sendMessage({
            type: "openPullRequestView",
            data: { prNumber },
          });
          return;
        }
        await vscode.commands.executeCommand(
          "vscode-sfdx-hardis.showPipeline",
          { focus: "pullRequest", prNumber },
        );
        return;
      }
    } catch (error: any) {
      Logger.log(
        `[vscode-sfdx-hardis] Pull Request not opened in the panel: ${error?.message || error}`,
      );
    }
    await this.handleOpenExternal(url);
  }

  /**
   * Handle external URL open request from webview
   * @param url URL to open in external browser
   */
  private async handleOpenExternal(url: string): Promise<void> {
    try {
      // Given a Uri, VS Code opens encodeURI(uri.toString(true)), which turns every %23 of the
      // query into %2523: a Pull Request description sent in the link then shows "%23" where it
      // had "#". Given the string, it opens the address exactly as written
      // (https://github.com/microsoft/vscode/issues/85930)
      vscode.Uri.parse(url, true);
      await vscode.env.openExternal(url as unknown as vscode.Uri);
    } catch (error) {
      Logger.log("Error opening external URL:\n" + JSON.stringify(error));
      vscode.window.showErrorMessage(t("failedToOpenUrl", { url }));
    }
  }

  /**
   * Handle update of VS Code configuration from the webview
   * @param data Object with 'section' (string) and 'value' (any)
   */
  private async handleUpdateVsCodeSfdxHardisConfiguration(data: {
    configKey: string;
    value: any;
    addElements?: string[];
    removeElements?: string[];
  }): Promise<void> {
    try {
      const config = vscode.workspace.getConfiguration("vsCodeSfdxHardis");
      if (data.configKey.startsWith("vsCodeSfdxHardis.")) {
        data.configKey = data.configKey.replace("vsCodeSfdxHardis.", "");
      }
      // If addElements or removeElements are specified, treat the config value as an array
      if (data.addElements || data.removeElements) {
        let currentValue = config.get<any[]>(data.configKey);
        if (!Array.isArray(currentValue)) {
          currentValue = [];
        }
        if (data.addElements) {
          data.addElements.forEach((el) => {
            if (!currentValue!.includes(el)) {
              currentValue!.push(el);
            }
          });
        }
        if (data.removeElements) {
          currentValue = currentValue.filter(
            (el) => !data.removeElements!.includes(el),
          );
        }
        data.value = currentValue;
      }
      // Update the configuration value
      await config.update(
        data.configKey,
        data.value,
        vscode.ConfigurationTarget.Global,
      );

      // Show appropriate success message
      if (data.addElements || data.removeElements) {
        let message = t("configKeyUpdated", { configKey: data.configKey });
        if (data.addElements && data.addElements.length > 0) {
          message += t("configKeyUpdatedAdded", {
            elements: data.addElements.join(", "),
          });
        }
        if (data.removeElements && data.removeElements.length > 0) {
          message += t("configKeyUpdatedRemoved", {
            elements: data.removeElements.join(", "),
          });
        }
        vscode.window.withProgress(
          {
            location: vscode.ProgressLocation.Notification,
            title: message,
            cancellable: false,
          },
          () => new Promise<void>((resolve) => setTimeout(resolve, 3000)),
        );
      } else {
        vscode.window.withProgress(
          {
            location: vscode.ProgressLocation.Notification,
            title: t("configKeyUpdatedWithValue", {
              configKey: data.configKey,
              value: data.value,
            }),
            cancellable: false,
          },
          () => new Promise<void>((resolve) => setTimeout(resolve, 3000)),
        );
      }
    } catch (error) {
      Logger.log(
        "Error updating VS Code configuration:\n" + JSON.stringify(error),
      );
      vscode.window.showErrorMessage(
        t("failedToUpdateConfigKey", { configKey: data.configKey }),
      );
    }
  }

  /**
   * Notify all registered message listeners
   * @param message The message received from the webview
   */
  private notifyMessageListeners(message: any): void {
    const messageType = message.type || "unknown";
    const data = message.data || message;

    // Iterate over a copy: a listener that unsubscribes itself while being
    // notified must not make the next listener be skipped
    [...this.messageListeners, ...this.persistentMessageListeners].forEach(
      (listener) => {
        try {
          listener(messageType, data);
        } catch (error) {
          Logger.log(
            "Error in LWC UI message listener:\n" + JSON.stringify(error),
          );
        }
      },
    );
  }

  private update() {
    const webview = this.panel.webview;

    this.panel.title = "SFDX Hardis LWC UI";
    this.panel.webview.html = this.getHtmlForWebview(webview);
  }

  /**
   * Refresh the webview HTML (useful when configuration changes, like theme)
   */
  public refresh(data: any): void {
    let shouldUpdate = true;
    if (data?.translations) {
      this.sendMessage({
        type: "updateTranslations",
        data,
      });
      shouldUpdate = false;
    }
    if (data?.colorTheme) {
      this.sendMessage({
        type: "updateTheme",
        data,
      });
      shouldUpdate = false;
    }
    if (shouldUpdate) {
      this.update();
    }
  }

  /**
   * Resolve the theme to use based on the input and VS Code's active theme
   * @param theme The input theme, can be "auto", "dark", "light", "vscode"
   * @returns An object with colorTheme and colorContrast properties
   */
  public static resolveTheme(theme: string): any {
    const resultTheme = {
      colorTheme: "light",
      colorContrast: "",
    };
    if (!theme || theme === "auto") {
      const vsCodeTheme = vscode.window.activeColorTheme.kind;
      switch (vsCodeTheme) {
        case vscode.ColorThemeKind.HighContrast:
          resultTheme.colorTheme = "dark";
          resultTheme.colorContrast = "high";
          break;
        case vscode.ColorThemeKind.Dark:
          resultTheme.colorTheme = "dark";
          break;
        case vscode.ColorThemeKind.HighContrastLight:
          resultTheme.colorTheme = "light";
          resultTheme.colorContrast = "high";
          break;
        case vscode.ColorThemeKind.Light:
        default:
          resultTheme.colorTheme = "light";
          break;
      }
    } else {
      const themeParts = theme.split("-", 2);
      resultTheme.colorTheme = themeParts[0];
      resultTheme.colorContrast = themeParts.length > 1 ? themeParts[1] : "";
    }

    return resultTheme;
  }

  private getHtmlForWebview(webview: vscode.Webview) {
    // Get the local path to main script run in the webview, then convert it to a uri we can use in the webview.
    // Cache-busted like the stylesheets below: the webview service worker can
    // serve a stale bundle across extension updates, and the initialization
    // contract (the page sends "webviewReady", the panel answers with the
    // init data) requires the current bundle to be the one that boots.
    const scriptUri = webview
      .asWebviewUri(
        vscode.Uri.joinPath(this.extensionUri, "out", "webviews", "lwc-ui.js"),
      )
      .with({ query: `v=${Date.now()}` });

    // Get path to SLDS CSS (copied by webpack)
    const sldsStylesUri = webview.asWebviewUri(
      vscode.Uri.joinPath(
        this.extensionUri,
        "out",
        "assets",
        "styles",
        "salesforce-lightning-design-system.min.css",
      ),
    );

    // Get path to SLDS icons directory (copied by webpack)
    const sldsIconsUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this.extensionUri, "out", "assets", "icons"),
    );

    // Global theme stylesheet (built/copied to out/assets/styles/global-theme.css by the build)
    // Cache-busting query: the webview service worker can keep serving a stale
    // copy of these stylesheets across extension updates (and across rebuilds
    // in the Extension Development Host), leaving panels styled with outdated
    // rules. A per-panel-creation version forces a fresh fetch.
    const stylesVersion = Date.now();
    const globalThemeVarsCssUri = webview
      .asWebviewUri(
        vscode.Uri.joinPath(
          this.extensionUri,
          "out",
          "assets",
          "styles",
          "global-theme-variables.css",
        ),
      )
      .with({ query: `v=${stylesVersion}` });
    const globalThemeCssUri = webview
      .asWebviewUri(
        vscode.Uri.joinPath(
          this.extensionUri,
          "out",
          "assets",
          "styles",
          "global-theme.css",
        ),
      )
      .with({ query: `v=${stylesVersion}` });

    // Determine theme based on configuration
    const config = vscode.workspace.getConfiguration("vsCodeSfdxHardis.theme");
    const colorThemeConfig = config.get("colorTheme", "auto");
    const { colorTheme, colorContrast } =
      LwcUiPanel.resolveTheme(colorThemeConfig);
    const initData = this.initializationData || {};
    initData.colorTheme = colorTheme;
    initData.colorContrast = colorContrast;

    // Safely serialize initialization data
    const initDataJson = JSON.stringify(initData)
      .replace(/'/g, "&#39;")
      .replace(/"/g, "&quot;");

    const mermaidTheme = {
      clusterBkg: "#f8fbfd",
      clusterBorder: "#dce5ee",
      edgeLabelBackground: "rgba(243, 248, 252, 0.85)",
      lineColor: "#aebfce",
    };
    if (colorTheme === "dark") {
      mermaidTheme.clusterBkg = "#161d25";
      mermaidTheme.clusterBorder = "#2b3642";
      mermaidTheme.edgeLabelBackground = "rgba(28, 36, 46, 0.85)";
      mermaidTheme.lineColor = "#4a5a6b";
    }

    // mermaid.min.js weighs several MB: only the pipeline panel renders
    // mermaid diagrams, so other panels (including the auto-opened Welcome
    // page) skip loading and initializing it entirely.
    // fontFamily matches the SLDS stack used by the rest of the panel so the
    // diagram doesn't fall back to mermaid's default trebuchet ms.
    const needsMermaid = this.lwcId === "s-pipeline";
    const mermaidScripts = needsMermaid
      ? `<script src="${webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, "out", "webviews", "mermaid.min.js"))}"></script>
        <script src="${webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, "out", "webviews", "marked.umd.js"))}"></script>
        <script src="${webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, "out", "webviews", "purify.min.js"))}"></script>
        <script>
            mermaid.initialize({
              startOnLoad: false,
              securityLevel: 'loose',
              // Mermaid 12 lays flowcharts out with ELK and draws them with the "neo" look by default.
              // With those defaults the DevOps Pipeline renders an empty diagram, and the node,
              // cluster and edge styles of the panel are written for dagre and the classic look.
              layout: 'dagre',
              look: 'classic',
              theme: 'default',
              themeVariables: {
                fontFamily: "'Salesforce Sans', -apple-system, BlinkMacSystemFont, 'Segoe UI', 'Helvetica Neue', Arial, sans-serif",
                fontSize: "13px",
                clusterBkg: "${mermaidTheme.clusterBkg}",
                clusterBorder: "${mermaidTheme.clusterBorder}",
                edgeLabelBackground: "${mermaidTheme.edgeLabelBackground}",
                lineColor: "${mermaidTheme.lineColor}"
              },
              flowchart: {
                nodeSpacing: 55,
                rankSpacing: 65,
                // Mermaid 12 widens every node to a 120px label area and wraps labels at 120px:
                // keep each node as wide as its label and wrap at 200px, as before
                minNodeWidth: 0,
                wrappingWidth: 200
              }
            });
        </script>`
      : "";

    return `<!DOCTYPE html>
      <html lang="en">
      <head>
        <meta charset="UTF-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
        
        <link href="${sldsStylesUri}" rel="stylesheet" type="text/css">
        <link rel="icons" href=${sldsIconsUri} />
        
        <title>SFDX Hardis LWC UI</title>
        <style>
          body { margin: 0; padding: 0; }
          #app { width: 100%; min-height: 100vh; height: auto; }
        </style>

        <!-- Global theme stylesheet: always included, handles both light and dark themes. -->
        <link rel="stylesheet" href="${globalThemeVarsCssUri}">
        <link rel="stylesheet" href="${globalThemeCssUri}">
      </head>
      <body class="slds-scope blue-back" data-theme="${colorTheme}" data-contrast="${colorContrast}">
        <div id="app" data-lwc-id="${this.lwcId}" data-init-data="${initDataJson}"></div>
        
        <script>
          // Set SLDS icons path for LWC components
          window.SLDS_ICONS_PATH = "${sldsIconsUri}";
        </script>
        ${mermaidScripts}
        <script src="${scriptUri}"></script>
      </body>
      </html>`;
  }

  private static resolveImagePathsInData(
    webview: vscode.Webview,
    extensionUri: vscode.Uri,
    data: any,
  ): any {
    if (!data) {
      return data;
    }

    const imagePaths = data.imagePaths as ImagePathMap | undefined;
    if (!imagePaths || typeof imagePaths !== "object") {
      return data;
    }

    const resolvedImages: Record<string, string> = {};
    for (const [key, pathParts] of Object.entries(imagePaths)) {
      if (!Array.isArray(pathParts) || pathParts.length === 0) {
        continue;
      }
      const resourceUri = vscode.Uri.joinPath(
        extensionUri,
        "out",
        "resources",
        "webviews",
        ...pathParts,
      );
      resolvedImages[key] = webview.asWebviewUri(resourceUri).toString();
    }

    data.images = {
      ...(data.images || {}),
      ...resolvedImages,
    };

    delete data.imagePaths;
    return data;
  }
}
