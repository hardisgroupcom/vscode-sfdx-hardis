// The module 'vscode' contains the VS Code extensibility API
// Import the module and reference it with the alias vscode in your code below
import * as vscode from "vscode";
import type { TelemetryReporter } from "@vscode/extension-telemetry";
import { Commands } from "./commands";
//import *  from './commands/vscode-sfdx-hardis.execute-command';
import { HardisCommandsProvider } from "./hardis-commands-provider";
import { HardisDebugger } from "./hardis-debugger";
import { HardisPluginsProvider } from "./hardis-plugins-provider";
import { HardisStatusProvider } from "./hardis-status-provider";
import { LocalWebSocketServer } from "./hardis-websocket-server";
import { LwcPanelManager } from "./lwc-panel-manager";
import { Logger } from "./logger";
import {
  getWorkspaceRoot,
  preLoadCache,
  setExtensionProductionMode,
} from "./utils";
import { HardisColors } from "./hardis-colors";
import { CacheManager } from "./utils/cache-manager";
import { initUserPictures } from "./utils/userPictures";
import { runSalesforceCliMcpServer } from "./utils/mcpUtils";
import { SecretsManager } from "./utils/secretsManager";
import { watchEnvFile } from "./utils/envFileCredentials";
import { getExtensionConfigSections } from "./utils/extensionConfigUtils";
import { startEventLoopMonitor } from "./utils/eventLoopMonitor";
import {
  openWelcomeAtStartup,
  refreshWelcomeStatusBarItem,
} from "./commands/showWelcome";
import {
  setLinkedPluginPreloadScript,
  setNodeCompileCacheDir,
} from "./utils/sfPerformanceUtils";
import {
  cancelLinkedManifestRefresh,
  initLinkedManifest,
  scheduleLinkedManifestRefresh,
} from "./utils/linkedManifest";
import * as path from "path";
import * as fs from "fs";
import {
  getAllTranslations,
  getCurrentLocale,
  initI18n,
  reinitI18n,
  t,
} from "./i18n/i18n";

let refreshInterval: any = null;
let reporter: TelemetryReporter | null = null;
let welcomeShownThisSession = false; // Flag to track if welcome was shown this session

// this method is called when your extension is activated
// your extension is activated the very first time the command is executed
export function activate(context: vscode.ExtensionContext) {
  // An extension started from sources (F5) or by the tests runs the version of
  // the local package.json: its "is the extension up to date" checks are off
  setExtensionProductionMode(
    context.extensionMode === vscode.ExtensionMode.Production,
  );
  // Large cached values are offloaded to files under globalStorage: globalState
  // itself is serialized synchronously on every update, so it must stay small
  CacheManager.init(context.globalState, context.globalStorageUri.fsPath);
  initUserPictures(context.globalStorageUri.fsPath);
  // Org groups of the Orgs Manager follow the user across machines through
  // Settings Sync (auth stays machine-local: a synced assignment can name an
  // org absent here, which the group state tolerates by design)
  context.globalState.setKeysForSync(["pref:orgGroups"]);
  CacheManager.clearExpired();
  SecretsManager.init(context);
  // Provider credentials of the workspace .env file: read again when it changes
  watchEnvFile(context);
  // Node compile cache shared by every sf command started by the extension
  try {
    const compileCacheDir = path.join(
      context.globalStorageUri.fsPath,
      "node-compile-cache",
    );
    fs.mkdirSync(compileCacheDir, { recursive: true });
    setNodeCompileCacheDir(compileCacheDir);
  } catch (e: any) {
    Logger.log(`Could not prepare the node compile cache: ${e?.message}`);
  }
  // Preload that lets a linked sfdx-hardis (contributor setup) run from its
  // compiled lib folder instead of being re-transpiled at every command
  try {
    const preloadScript = context.asAbsolutePath(
      path.join("resources", "disable-auto-transpile.mjs"),
    );
    if (fs.existsSync(preloadScript)) {
      setLinkedPluginPreloadScript(
        preloadScript,
        path.join(context.globalStorageUri.fsPath, "linked-manifest"),
      );
      initLinkedManifest(context.extensionPath);
    }
  } catch (e: any) {
    Logger.log(`Could not prepare the linked plugin preload: ${e?.message}`);
  }

  // Initialize i18n system early
  initI18n();

  new Logger(vscode.window);
  // Diagnostic: watch for extension-host event-loop stalls during the async
  // startup work (CLI spawn storm, etc.). Silent unless the
  // `vsCodeSfdxHardis.debugVsCodeSfdxHardis` setting is enabled.
  startEventLoopMonitor(context);
  console.time("Hardis_Activate");
  const timeInit = Date.now();
  // Use the console to output diagnostic information (console.log) and errors (console.error)
  // This line of code will only be executed once when your extension is activated
  Logger.log("VsCode SFDX Hardis activation is starting...");

  // Get current workspace
  const currentWorkspaceFolderUri = getWorkspaceRoot();

  // Call cli commands before their result is used, to improve startup performances
  preLoadCache();

  // Register Commands tree view (createTreeView registers the data provider,
  // a separate registerTreeDataProvider call for the same view id is redundant)
  const hardisCommandsProvider = new HardisCommandsProvider(
    currentWorkspaceFolderUri,
  );
  const treeView = vscode.window.createTreeView("sfdx-hardis-commands", {
    treeDataProvider: hardisCommandsProvider,
    showCollapseAll: false,
  });

  treeView.onDidChangeVisibility((e) => {
    if (e.visible && !welcomeShownThisSession) {
      // Check if the setting is enabled
      const config = vscode.workspace.getConfiguration("vsCodeSfdxHardis");
      const showWelcomeAtStartup = config.get("showWelcomeAtStartup", true);

      if (showWelcomeAtStartup) {
        welcomeShownThisSession = true;
        openWelcomeAtStartup().catch((e) =>
          Logger.log("Error while opening the Welcome page: " + e?.message),
        );
      }
    }
  });

  context.subscriptions.push(treeView);

  // Register Status TreeView
  const hardisStatusProvider = new HardisStatusProvider(
    currentWorkspaceFolderUri,
  );
  const disposableTreeInfo = vscode.window.registerTreeDataProvider(
    "sfdx-hardis-status",
    hardisStatusProvider,
  );
  context.subscriptions.push(disposableTreeInfo);

  // Register Status TreeView
  const hardisPluginsProvider = new HardisPluginsProvider(
    currentWorkspaceFolderUri,
  );
  const disposableTreePlugins = vscode.window.registerTreeDataProvider(
    "sfdx-hardis-plugins",
    hardisPluginsProvider,
  );
  context.subscriptions.push(disposableTreePlugins);

  // Register common commands (telemetry reporter is attached later, see below)
  const commands = new Commands(
    context.extensionUri,
    hardisCommandsProvider,
    hardisStatusProvider,
    hardisPluginsProvider,
    null,
  );
  context.subscriptions.push(...commands.disposables);

  // Initialize LWC Panel Manager
  LwcPanelManager.getInstance(context);

  // Initialize colors
  const hardisColors = new HardisColors(context);
  context.subscriptions.push(hardisColors);
  hardisColors.init();

  // Initialize Hardis Debugger commands
  const hardisDebugger = new HardisDebugger();
  context.subscriptions.push(...hardisDebugger.disposables);

  // Manage WebSocket server to communicate with sfdx-hardis cli plugin.
  // Started immediately: commands run right after activation used to be
  // rejected ("not initialized yet") during a previous arbitrary 5s delay.
  async function startWebSocketServer() {
    // Kill previously launched server if existing
    if (commands.disposableWebSocketServer) {
      commands.disposableWebSocketServer.dispose();
    }
    try {
      commands.disposableWebSocketServer = new LocalWebSocketServer(context);
      context.subscriptions.push(commands.disposableWebSocketServer);
      await commands.disposableWebSocketServer.start();
      return commands.disposableWebSocketServer;
    } catch (e: any) {
      Logger.log("Error while launching WebSocket Server: " + e.message);
      vscode.window.showWarningMessage(
        "Local WebSocket Server was unable to start.\nUser prompts will be in the terminal.",
      );
      return null;
    }
  }

  // Only the LWC User Interface is built for the newer panels (DevOps Pipeline, Backpromote,
  // Setup...): on the other two they silently fall back to a QuickPick or to the terminal. Warn
  // once per workspace rather than leaving people on a mode nothing new is tested against.
  async function warnIfUserInputIsDeprecated(userInput: unknown) {
    if (userInput === "ui-lwc") {
      return;
    }
    const stateKey = `userInputDeprecationWarned.${getWorkspaceRoot() || "global"}`;
    if (context.globalState.get(stateKey) === true) {
      return;
    }
    await context.globalState.update(stateKey, true);
    const switchAction = t("userInputSwitchToLwcUi");
    const answer = await vscode.window.showWarningMessage(
      t("userInputDeprecatedWarning"),
      switchAction,
    );
    if (answer === switchAction) {
      await vscode.workspace
        .getConfiguration("vsCodeSfdxHardis")
        .update("userInput", "ui-lwc", vscode.ConfigurationTarget.Global);
    }
  }

  async function manageWebSocketServer() {
    const config = vscode.workspace.getConfiguration("vsCodeSfdxHardis");
    const userInput = config.get("userInput");
    warnIfUserInputIsDeprecated(userInput);
    if (userInput === "ui-lwc" || userInput === "ui") {
      if (
        commands.disposableWebSocketServer === null ||
        commands.disposableWebSocketServer === undefined
      ) {
        startWebSocketServer()
          .then(() => Logger.log("sfdx-hardis Websocket OK"))
          .catch((e) => Logger.log("sfdx-hardis Websocket KO: " + e.message));
      } else if (commands.disposableWebSocketServer) {
        // WebSocket server is already running, do nothing
        await commands.disposableWebSocketServer.refreshConfig();
        Logger.log("Reinitialized WebSocketServer config");
      }
    } else {
      if (
        commands.disposableWebSocketServer !== null &&
        commands.disposableWebSocketServer !== undefined
      ) {
        commands.disposableWebSocketServer.dispose();
      }
    }
  }

  manageWebSocketServer();

  async function startMcpServerIfConfigured() {
    // Auto-start Salesforce CLI MCP server
    const config = vscode.workspace.getConfiguration("vsCodeSfdxHardis");
    const autoStartMcp = config.get("mcp.autoStartSalesforceCliMcp");
    if (autoStartMcp) {
      runSalesforceCliMcpServer()
        .then(() =>
          Logger.log("Salesforce CLI MCP server start attempted on activation"),
        )
        .catch((e) =>
          Logger.log(
            "Error starting Salesforce CLI MCP server on activation: " +
              e.message,
          ),
        );
    }
  }

  startMcpServerIfConfigured();

  // Catch event configuration changes
  vscode.workspace.onDidChangeConfiguration((event) => {
    if (event.affectsConfiguration("vsCodeSfdxHardis")) {
      // Change user input
      if (event.affectsConfiguration("vsCodeSfdxHardis.userInput")) {
        manageWebSocketServer();
      }
      // Enable / Disable org colors
      if (
        event.affectsConfiguration("vsCodeSfdxHardis.disableVsCodeColors") ||
        event.affectsConfiguration("vsCodeSfdxHardis.orgColorMode") ||
        event.affectsConfiguration("vsCodeSfdxHardis.showOrgStatusBarItem") ||
        event.affectsConfiguration("vsCodeSfdxHardis.colorUpdateLocation")
      ) {
        hardisColors.init();
      }
      // Show / Hide the Cloudity status bar icon
      if (
        event.affectsConfiguration("vsCodeSfdxHardis.showWelcomeStatusBarItem")
      ) {
        refreshWelcomeStatusBarItem();
      }
      // Enable / Disable start MCP Server at startup
      if (
        event.affectsConfiguration(
          "vsCodeSfdxHardis.mcp.autoStartSalesforceCliMcp",
        )
      ) {
        startMcpServerIfConfigured();
      }
      // Re-initialize i18n when language setting changes
      if (event.affectsConfiguration("vsCodeSfdxHardis.lang")) {
        reinitI18n();
        refreshWelcomeStatusBarItem();
        // Refresh tree views to show translated labels
        vscode.commands.executeCommand(
          "vscode-sfdx-hardis.refreshCommandsView",
          true,
        );
        vscode.commands.executeCommand(
          "vscode-sfdx-hardis.refreshStatusView",
          true,
        );
        vscode.commands.executeCommand(
          "vscode-sfdx-hardis.refreshPluginsView",
          true,
        );
      }
      // Send message to opened LWC panels to update their configuration
      const vsCodeSfdxHardisConfiguration =
        vscode.workspace.getConfiguration("vsCodeSfdxHardis");
      LwcPanelManager.getInstance(context).sendMessageToAllPanels({
        type: "vsCodeSfdxHardisConfigurationChanged",
        data: { vsCodeSfdxHardisConfiguration, event },
      });
    }

    // Change theme
    if (
      event.affectsConfiguration("vsCodeSfdxHardis.theme.menuIconType") ||
      event.affectsConfiguration("vsCodeSfdxHardis.theme.emojisInSections")
    ) {
      vscode.commands.executeCommand(
        "vscode-sfdx-hardis.refreshCommandsView",
        true,
      );
      vscode.commands.executeCommand(
        "vscode-sfdx-hardis.refreshStatusView",
        true,
      );
      vscode.commands.executeCommand(
        "vscode-sfdx-hardis.refreshPluginsView",
        true,
      );
    }

    // Change UI theme: refresh all opened panels
    if (
      event.affectsConfiguration("vsCodeSfdxHardis.theme.colorTheme") ||
      event.affectsConfiguration("vsCodeSfdxHardis.lang")
    ) {
      // Reload fresh configuration data for extension config panel

      const config = vscode.workspace.getConfiguration(
        "vsCodeSfdxHardis.theme",
      );
      const colorThemeConfig = config.get("colorTheme", "auto");
      const { colorTheme, colorContrast } =
        LwcPanelManager.resolveTheme(colorThemeConfig);
      const refreshParams: any = { colorTheme, colorContrast };
      if (event.affectsConfiguration("vsCodeSfdxHardis.lang")) {
        reinitI18n();
        refreshParams.translations = getAllTranslations();
        refreshParams.locale = getCurrentLocale();
      }
      getExtensionConfigSections(context.extensionUri)
        .then((_) => {
          LwcPanelManager.getInstance(context).refreshAllPanels(refreshParams);
        })
        .catch((err) => {
          Logger.log("Error refreshing panels with new theme: " + err.message);
        });
    }
  });

  // Listen for VS Code theme changes (when user switches between light/dark/high-contrast)
  vscode.window.onDidChangeActiveColorTheme(() => {
    const config = vscode.workspace.getConfiguration("vsCodeSfdxHardis.theme");
    const colorThemeConfig = config.get("colorTheme", "auto");

    if (!colorThemeConfig || colorThemeConfig === "auto") {
      const lwcManager = LwcPanelManager.getInstance(context);
      const { colorTheme, colorContrast } =
        LwcPanelManager.resolveTheme(colorThemeConfig);

      // Send theme update to all active panels
      lwcManager.sendMessageToAllPanels({
        type: "updateTheme",
        data: { colorTheme, colorContrast },
      });
    }
  });

  // Refresh commands if a sfdx-project.json has been added.
  // (must use .some(): the previous .filter() call was always truthy, so ANY
  // created/renamed file wiped the CLI cache and re-triggered the whole
  // startup CLI storm - the main cause of recurring cold starts)
  vscode.workspace.onDidCreateFiles((event) => {
    if (event.files.some((uri) => uri.fsPath.endsWith("sfdx-project.json"))) {
      vscode.commands.executeCommand(
        "vscode-sfdx-hardis.refreshCommandsView",
        true,
      );
    }
  });

  // Refresh commands if a sfdx-project.json has been added
  vscode.workspace.onDidRenameFiles((event) => {
    if (
      event.files.some((rename) =>
        rename.newUri.fsPath.endsWith("sfdx-project.json"),
      )
    ) {
      vscode.commands.executeCommand(
        "vscode-sfdx-hardis.refreshCommandsView",
        true,
      );
      vscode.commands.executeCommand(
        "vscode-sfdx-hardis.refreshStatusView",
        true,
      );
      vscode.commands.executeCommand(
        "vscode-sfdx-hardis.refreshPluginsView",
        true,
      );
    }
  });

  // Refresh Plugins and Status every 4h
  refreshInterval = setInterval(() => {
    vscode.commands.executeCommand("vscode-sfdx-hardis.refreshStatusView");
    vscode.commands.executeCommand("vscode-sfdx-hardis.refreshPluginsView");
  }, 14400000);

  console.timeEnd("Hardis_Activate");
  const activationTimeSeconds = (Date.now() - timeInit) / 1000;

  // Warm up what the first command click would otherwise wait for: the
  // git/ticketing credentials passed to sf hardis commands, the direct launch
  // path of the installed CLI, and @salesforce/core for the in-process
  // commands. Deferred and lazily imported so activation itself stays fast.
  setTimeout(() => {
    import("./utils/providerCredentials")
      .then((mod) => mod.refreshProviderCredentialEnvCache())
      .catch((e: any) =>
        Logger.log("Could not warm up provider credentials: " + e?.message),
      );
    import("./utils/sfLauncher")
      .then((mod) => mod.prewarmSfDirectLaunch())
      .catch((e: any) =>
        Logger.log("Could not resolve the sf direct launch: " + e?.message),
      );
    import("./utils/sfCoreInProcess")
      .then((mod) => mod.prewarmSfCoreWorker())
      .catch((e: any) =>
        Logger.log("Could not preload @salesforce/core: " + e?.message),
      );
  }, 3000);
  // Once the panels opened at startup have read their data
  scheduleLinkedManifestRefresh(30000);

  // Check for Salesforce Extensions settings killing the performances.
  // Deferred and lazily imported: it must never delay the activation, and runs
  // after the startup notifications so it does not compete with them.
  setTimeout(() => {
    import("./utils/salesforceSettingsCheck")
      .then((mod) => mod.checkSalesforceConflictDetectionSetting(context))
      .catch((e: any) =>
        Logger.log(
          "Could not check Salesforce Extensions settings: " + e?.message,
        ),
      );
  }, 8000);

  // Anonymous telemetry respecting VsCode Guidelines -> https://code.visualstudio.com/api/extension-guides/telemetry
  // Deferred: nothing needs telemetry during the first seconds.
  setTimeout(async () => {
    try {
      // eslint-disable-next-line @typescript-eslint/naming-convention
      const { TelemetryReporter: TelemetryReporterClass } =
        await import("@vscode/extension-telemetry");
      reporter = new TelemetryReporterClass(
        "cf83e6dc-2621-4cb6-b92b-30905d1c8476", // gitleaks:allow - public Application Insights telemetry key, intentionally embedded
      );
      context.subscriptions.push(reporter);
      commands.reporter = reporter;
      reporter.sendTelemetryEvent(
        "startup",
        {},
        { startupTimeSeconds: activationTimeSeconds },
      );
    } catch (e: any) {
      Logger.log("Could not initialize telemetry reporter: " + e?.message);
    }
  }, 10000);

  // Extension exports, used by UI integration tests to observe internal state
  // (see src/test/ui). NOT a public API: shape may change at any time.
  return {
    commands,
    hardisCommandsProvider,
    // The documentation screenshots expand a section of this tree before
    // capturing it. Expanding by element rather than by pixel keeps working when
    // a project declares its own menus and pushes every row down.
    hardisCommandsTreeView: treeView,
    hardisStatusProvider,
    hardisPluginsProvider,
    getLwcPanelManager: () => LwcPanelManager.getInstance(),
    activationTimeSeconds,
  };
}

// this method is called when your extension is deactivated
export function deactivate() {
  // Clear refresh interval
  if (refreshInterval) {
    clearInterval(refreshInterval);
  }
  cancelLinkedManifestRefresh();
}
