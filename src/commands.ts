import * as vscode from "vscode";
import * as path from "path";
import { HardisCommandsProvider } from "./hardis-commands-provider";
import { HardisStatusProvider } from "./hardis-status-provider";
import { HardisPluginsProvider } from "./hardis-plugins-provider";
import { LocalWebSocketServer } from "./hardis-websocket-server";
import { execCommand, openFolderInExplorer, resetCache } from "./utils";
import type { TelemetryReporter } from "@vscode/extension-telemetry";
import { CommandRunner, ExecuteCommandOptions } from "./command-runner";
import { runSalesforceCliMcpServer } from "./utils/mcpUtils";
import { SetupHelper } from "./utils/setupUtils";
import {
  registerShowWelcome,
  registerWelcomeStatusBarItem,
} from "./commands/showWelcome";
import { registerShowOrgsManager } from "./commands/showOrgsManager";
import { registerShowPipeline } from "./commands/showPipeline";
import { registerShowSetup } from "./commands/showSetup";
import { registerShowPipelineConfig } from "./commands/showPipelineConfig";
import { registerShowInstalledPackages } from "./commands/showInstalledPackages";
import { registerShowOrgInit } from "./commands/showOrgInit";
import { registerShowOrgMonitoring } from "./commands/showOrgMonitoring";
import { registerShowMonitoringConfig } from "./commands/showMonitoringConfig";
import { registerShowFilesWorkbench } from "./commands/showFilesWorkbench";
import { registerShowDataWorkbench } from "./commands/showDataWorkbench";
import { registerOpenKeyFile } from "./commands/openKeyFile";
import { registerRunLocalHtmlDocPages } from "./commands/runLocalHtmlDoc";
import { registerShowExtensionConfig } from "./commands/showExtensionConfig";
import { LwcPanelManager } from "./lwc-panel-manager";
import {
  registerRunAnonymousApex,
  registerDisplayLogDebugOnly,
} from "./commands/runAnonymousApex";
import { registerShowMetadataRetriever } from "./commands/showMetadataRetriever";
import { registerShowMetadataDependencies } from "./commands/showMetadataDependencies";
import { registerFindSoqlFieldDependencies } from "./commands/findSoqlFieldDependencies";
import { registerShowPackageXml } from "./commands/packageXml";
import { registerGitMergeDriverToggle } from "./commands/gitMergeDriver";
import { registerShowDocumentationWorkbench } from "./commands/showDocumentationWorkbench";
import { registerShowBackpromote } from "./commands/showBackpromote";
import { registerShowDoraMetrics } from "./commands/showDoraMetrics";
import { registerShowScratchOrgPool } from "./commands/showScratchOrgPool";
import { registerShowReplacementRules } from "./commands/showReplacementRules";
import { registerOpenGuineaRun } from "./commands/openGuineaRun";
import { t } from "./i18n/i18n";
import { ExtraCommands } from "./utils/extraCommands";
import { refreshAllRefreshableUis } from "./utils/uiUtils";
import { ThemeUtils } from "./utils/themeUtils";
import { refreshDependenciesStatus } from "./utils/dependenciesStatus";

export class Commands {
  public readonly extensionUri: vscode.Uri;
  hardisCommandsProvider: HardisCommandsProvider | null = null;
  hardisStatusProvider: HardisStatusProvider | null = null;
  hardisPluginsProvider: HardisPluginsProvider | null = null;
  reporter: TelemetryReporter | null = null;
  disposables: vscode.Disposable[] = [];
  disposableWebSocketServer: LocalWebSocketServer | null = null;
  commandRunner: CommandRunner;

  constructor(
    extensionUri: vscode.Uri,
    hardisCommandsProvider: HardisCommandsProvider,
    hardisStatusProvider: HardisStatusProvider,
    hardisPluginsProvider: HardisPluginsProvider,
    reporter: TelemetryReporter | null,
  ) {
    this.extensionUri = extensionUri;
    this.hardisCommandsProvider = hardisCommandsProvider;
    this.hardisStatusProvider = hardisStatusProvider;
    this.hardisPluginsProvider = hardisPluginsProvider;
    this.reporter = reporter;
    this.commandRunner = new CommandRunner(this);
    this.registerCommands();
  }

  registerCommands() {
    this.registerExecuteCommand();
    this.registerOpenValidationLink();
    this.registerOpenReportsFolder();
    this.registerNewTerminalCommand();
    this.registerResetCache();
    this.registerRefreshCommandsView();
    this.registerRefreshStatusView();
    this.registerRefreshPluginsView();
    this.registerOpenExternal();
    this.registerUpdateExtension();
    this.registerShowCommandDetail();
    this.registerOpenCommandHelp();
    this.registerOpenPluginHelp();
    this.registerShowMessage();
    this.registerSelectExtensionTheme();
    this.registerPostIssueOnGithub();
    this.registerSimulateDeployment();
    this.registerGeneratePackageXmlDoc();
    this.registerGenerateFlowDocumentation();
    this.registerGenerateFlowVisualGitDiff();
    this.registerFindMetadataDependencies();
    this.registerRunSalesforceCliMcpServer();
    registerGitMergeDriverToggle(this);
    registerShowExtensionConfig(this);
    registerOpenKeyFile(this);
    registerShowPipeline(this);
    registerShowWelcome(this);
    registerWelcomeStatusBarItem(this);
    registerShowSetup(this);
    registerShowPipelineConfig(this);
    registerShowInstalledPackages(this);
    registerShowOrgInit(this);
    registerShowOrgsManager(this);
    registerShowOrgMonitoring(this);
    registerShowMonitoringConfig(this);
    registerShowFilesWorkbench(this);
    registerShowDataWorkbench(this);
    registerRunLocalHtmlDocPages(this);
    registerRunAnonymousApex(this);
    registerDisplayLogDebugOnly(this);
    registerShowMetadataRetriever(this);
    registerShowMetadataDependencies(this);
    registerFindSoqlFieldDependencies(this);
    registerShowPackageXml(this);
    registerShowDocumentationWorkbench(this);
    registerShowBackpromote(this);
    registerShowDoraMetrics(this);
    registerShowScratchOrgPool(this);
    registerShowReplacementRules(this);
    registerOpenGuineaRun(this);
    this.registerSearchCommands();
  }

  registerSearchCommands() {
    const disposable = vscode.commands.registerCommand(
      "vscode-sfdx-hardis.searchCommands",
      async () => {
        if (!this.hardisCommandsProvider) {
          return;
        }
        const topics = await this.hardisCommandsProvider.getChildren(undefined);
        const items: (vscode.QuickPickItem & { _cmd: vscode.Command })[] = [];
        const menuCommandLines: string[] = [];
        const topicLabels: Record<string, string> = {};
        for (const topic of topics) {
          if (topic.collapsibleState === vscode.TreeItemCollapsibleState.None) {
            continue;
          }
          topicLabels[topic.id] = topic.label as string;
          const children = await this.hardisCommandsProvider.getChildren(topic);
          for (const child of children) {
            if (!child.command) {
              continue;
            }
            if (child.hardisCommand) {
              menuCommandLines.push(child.hardisCommand);
            }
            items.push({
              label: child.label as string,
              description: topic.label as string,
              detail: (child.tooltip as string) || undefined,
              _cmd: child.command,
            });
          }
        }
        // Add the sfdx-hardis commands that are not displayed in the menu,
        // except the ones that have been added to the menu in the meantime
        for (const extraCommand of ExtraCommands.getCommandsNotAlreadyListed(
          menuCommandLines,
        )) {
          items.push({
            label: extraCommand.label,
            description:
              topicLabels[extraCommand.suggestedTopic] || t("otherSection"),
            detail: `${extraCommand.tooltip}\nCommand: ${extraCommand.command}`,
            _cmd: {
              title: extraCommand.label,
              command: "vscode-sfdx-hardis.execute-command",
              arguments: [extraCommand.command],
            },
          });
        }
        const selected = await vscode.window.showQuickPick(items, {
          placeHolder: "Search SFDX-HARDIS commands…",
          matchOnDescription: true,
          matchOnDetail: true,
        });
        if (selected) {
          await vscode.commands.executeCommand(
            selected._cmd.command,
            ...(selected._cmd.arguments || []),
          );
        }
      },
    );
    this.disposables.push(disposable);
  }

  registerExecuteCommand() {
    // Execute SFDX Hardis command
    const disposable = vscode.commands.registerCommand(
      "vscode-sfdx-hardis.execute-command",
      (
        sfdxHardisCommand: string,
        envVars?: Record<string, string>,
        options?: ExecuteCommandOptions,
      ) => {
        // Use CommandRunner for all terminal and LWC panel logic
        this.commandRunner.executeCommand(sfdxHardisCommand, envVars, options);
      },
    );
    this.disposables.push(disposable);
  }

  registerRefreshCommandsView() {
    // Refresh commands tree
    const disposable = vscode.commands.registerCommand(
      "vscode-sfdx-hardis.refreshCommandsView",
      async (keepCache: boolean = false) => {
        await this.hardisCommandsProvider?.refresh(keepCache);
        // Reload window if Salesforce Extensions are not active
        const toReload = vscode.extensions.all.filter(
          (extension) =>
            extension.id === "salesforce.salesforcedx-vscode-core" &&
            extension.isActive === false,
        );
        if (toReload.length > 0 && keepCache === false) {
          vscode.commands.executeCommand("workbench.action.reloadWindow");
        }
      },
    );
    this.disposables.push(disposable);
  }

  registerRefreshStatusView() {
    const disposable = vscode.commands.registerCommand(
      "vscode-sfdx-hardis.refreshStatusView",
      async (keepCache: boolean = false) =>
        await this.hardisStatusProvider?.refresh(keepCache),
    );
    this.disposables.push(disposable);
  }

  registerRefreshPluginsView() {
    const disposable = vscode.commands.registerCommand(
      "vscode-sfdx-hardis.refreshPluginsView",
      async (keepCache: boolean = false) => {
        await this.hardisPluginsProvider?.refresh(keepCache);
        // Reopen setup only if it is already open
        const panelManager = LwcPanelManager.getInstance();
        // Pipeline config
        const setupPanel = panelManager.getPanel("s-setup");
        if (setupPanel) {
          setupPanel.sendMessage({
            type: "refresh",
          });
        }
        // Recompute the Welcome page dependencies aggregate (button + missing
        // prerequisites modal) and push it if the panel is open
        await refreshDependenciesStatus();
      },
    );
    this.disposables.push(disposable);
  }

  registerResetCache() {
    const disposable = vscode.commands.registerCommand(
      "vscode-sfdx-hardis.resetCache",
      async () => {
        await vscode.window.withProgress(
          {
            location: vscode.ProgressLocation.Notification,
            title: t("resettingCacheAndRefreshingUIs"),
            cancellable: false,
          },
          async () => {
            await resetCache();
            await refreshAllRefreshableUis(true);
          },
        );
      },
    );
    this.disposables.push(disposable);
  }

  registerNewTerminalCommand() {
    // New terminal command
    const disposable = vscode.commands.registerCommand(
      "vscode-sfdx-hardis.newTerminal",
      () => {
        this.commandRunner.createNewTerminal();
      },
    );
    this.disposables.push(disposable);
  }

  registerOpenExternal() {
    // Open external command
    const disposable = vscode.commands.registerCommand(
      "vscode-sfdx-hardis.openExternal",
      (url) => vscode.env.openExternal(url),
    );
    this.disposables.push(disposable);
  }

  registerUpdateExtension() {
    // Install the latest published version of the extension itself
    const disposable = vscode.commands.registerCommand(
      "vscode-sfdx-hardis.updateExtension",
      async () => {
        await SetupHelper.getInstance().updateVsCodeExtension();
      },
    );
    this.disposables.push(disposable);
  }

  registerShowCommandDetail() {
    // Popup info about a command
    const disposable = vscode.commands.registerCommand(
      "vscode-sfdx-hardis.showCommandDetail",
      (item) => {
        const commandDetail =
          item.tooltip + "\n\nCommand: " + item.hardisCommand;
        const messageButtons = ["Run command"];
        if (item.options.helpUrl) {
          messageButtons.push("Open Online Help");
        }
        // messageButtons.push("Close"); // a cancel button is already automatically added by VsCode
        vscode.window
          .showInformationMessage(
            `🦙 ${commandDetail}`,
            { modal: true },
            ...messageButtons,
          )
          .then((selection) => {
            if (selection === "Run command") {
              vscode.commands.executeCommand(
                "vscode-sfdx-hardis.execute-command",
                item.hardisCommand,
              );
            } else if (selection === "Open Online Help") {
              vscode.commands.executeCommand(
                "vscode-sfdx-hardis.openCommandHelp",
                item,
              );
            }
          });
      },
    );
    this.disposables.push(disposable);
  }

  registerOpenCommandHelp() {
    // Open external command
    const disposable = vscode.commands.registerCommand(
      "vscode-sfdx-hardis.openCommandHelp",
      (item) => {
        if (item.options.helpUrl) {
          vscode.env.openExternal(item.options.helpUrl);
        } else {
          vscode.window.showInformationMessage(
            "🦙 No help url has been defined for this command",
          );
        }
      },
    );
    this.disposables.push(disposable);
  }

  registerOpenPluginHelp() {
    // Open external command
    const disposable = vscode.commands.registerCommand(
      "vscode-sfdx-hardis.openPluginHelp",
      (item) => vscode.env.openExternal(item.options.helpUrl),
    );
    this.disposables.push(disposable);
  }

  registerShowMessage() {
    // Open external command
    const disposable = vscode.commands.registerCommand(
      "vscode-sfdx-hardis.showMessage",
      (msg: string, level = "info") => {
        if (level === "error") {
          vscode.window.showErrorMessage(msg);
        } else {
          vscode.window.showInformationMessage(msg);
        }
      },
    );
    this.disposables.push(disposable);
  }

  registerOpenValidationLink() {
    // Open external command
    const disposable = vscode.commands.registerCommand(
      "vscode-sfdx-hardis.openValidationLink",
      async () => {
        const inputBoxOptions: vscode.InputBoxOptions = {
          prompt: t("pasteSalesforceValidationLink"),
          placeHolder: t("enterOutlookEncodedLink"),
          ignoreFocusOut: true,
        };
        const encodedUrl = await vscode.window.showInputBox(inputBoxOptions);
        const afterUrl = encodedUrl?.split("url=")[1];
        const beforeAndAmp = afterUrl?.split("&amp")[0];
        const decodedUrl = decodeURIComponent(beforeAndAmp || "");
        if (decodedUrl !== "") {
          vscode.commands.executeCommand(
            "vscode-sfdx-hardis.openExternal",
            decodedUrl,
          );
        } else {
          vscode.window.showErrorMessage(
            t("invalidOutlookValidationLink"),
            t("close"),
          );
        }
      },
    );
    this.disposables.push(disposable);
  }

  registerSelectExtensionTheme() {
    // Open external command
    const disposable = vscode.commands.registerCommand(
      "vscode-sfdx-hardis.selectExtensionTheme",
      async () => {
        await ThemeUtils.promptUpdateConfiguration();
      },
    );
    this.disposables.push(disposable);
  }

  registerPostIssueOnGithub() {
    // "Post an issue on GitHub" menu entry.
    // Prefer running "sf hardis:doctor", which collects diagnostics and guides
    // the user to open a well-formed GitHub issue. When the sfdx-hardis plugin
    // is not installed (so the command cannot run), fall back to opening the
    // GitHub issues page directly in the browser.
    const disposable = vscode.commands.registerCommand(
      "vscode-sfdx-hardis.postIssueOnGithub",
      async () => {
        const issuesUrl =
          "https://github.com/hardisgroupcom/sfdx-hardis/issues";
        let isSfdxHardisInstalled: boolean;
        try {
          const sfPluginsResult = await execCommand("sf plugins", {
            output: true,
            fail: false,
            cacheSection: "app",
            cacheExpiration: 1000 * 60 * 60 * 24, // 1 day
          });
          isSfdxHardisInstalled = (sfPluginsResult?.stdout || "").includes(
            "sfdx-hardis",
          );
        } catch {
          isSfdxHardisInstalled = false;
        }
        if (isSfdxHardisInstalled) {
          vscode.commands.executeCommand(
            "vscode-sfdx-hardis.execute-command",
            "sf hardis:doctor",
          );
        } else {
          vscode.commands.executeCommand(
            "vscode-sfdx-hardis.openExternal",
            vscode.Uri.parse(issuesUrl),
          );
        }
      },
    );
    this.disposables.push(disposable);
  }

  registerOpenReportsFolder() {
    const disposable = vscode.commands.registerCommand(
      "vscode-sfdx-hardis.openReportsFolder",
      async () => {
        const reportFolderPath = path.join(
          vscode.workspace?.workspaceFolders?.at(0)?.uri.fsPath ||
            process.cwd(),
          "hardis-report",
        );
        openFolderInExplorer(reportFolderPath);
      },
    );
    this.disposables.push(disposable);
  }

  registerSimulateDeployment() {
    // Open external command
    const disposable = vscode.commands.registerCommand(
      "vscode-sfdx-hardis.simulateMetadataDeployment",
      async (uri: vscode.Uri) => {
        const relativePath = vscode.workspace.asRelativePath(uri);
        const command = `sf hardis:project:deploy:simulate --source-dir "${relativePath}"`;
        vscode.commands.executeCommand(
          "vscode-sfdx-hardis.execute-command",
          command,
        );
      },
    );
    this.disposables.push(disposable);
  }

  registerGeneratePackageXmlDoc() {
    // Open external command
    const disposable = vscode.commands.registerCommand(
      "vscode-sfdx-hardis.generatePackageXmlDoc",
      async (uri: vscode.Uri) => {
        const relativePath = vscode.workspace.asRelativePath(uri);
        const command = `sf hardis:doc:packagexml2markdown --inputfile "${relativePath}"`;
        vscode.commands.executeCommand(
          "vscode-sfdx-hardis.execute-command",
          command,
        );
      },
    );
    this.disposables.push(disposable);
  }

  registerGenerateFlowDocumentation() {
    // Open external command
    const disposable = vscode.commands.registerCommand(
      "vscode-sfdx-hardis.generateFlowDocumentation",
      async (uri: vscode.Uri) => {
        const relativePath = vscode.workspace.asRelativePath(uri);
        if (!relativePath.endsWith(".flow-meta.xml")) {
          vscode.window.showWarningMessage(
            "This command only works with Flow files 😅",
          );
          return;
        }
        const command = `sf hardis:doc:flow2markdown --inputfile "${relativePath}"`;
        vscode.commands.executeCommand(
          "vscode-sfdx-hardis.execute-command",
          command,
        );
      },
    );
    this.disposables.push(disposable);
  }

  registerFindMetadataDependencies() {
    // Open the Metadata Dependencies panel on the file: the CLI resolves it to its metadata component.
    // "Find where it is used" reads the used-by direction, "See what it uses" the uses direction.
    const commands: Array<[string, "used-by" | "uses"]> = [
      ["vscode-sfdx-hardis.findMetadataDependencies", "used-by"],
      ["vscode-sfdx-hardis.findMetadataUses", "uses"],
    ];
    for (const [commandId, direction] of commands) {
      const disposable = vscode.commands.registerCommand(
        commandId,
        async (uri?: vscode.Uri) => {
          // No uri when called from the command palette: use the active editor
          const target = uri ?? vscode.window.activeTextEditor?.document.uri;
          if (!target) {
            return;
          }
          // Absolute path: a path relative to one folder of a multi-root workspace would not resolve
          vscode.commands.executeCommand(
            "vscode-sfdx-hardis.showMetadataDependencies",
            { sourceFile: target.fsPath, direction },
          );
        },
      );
      this.disposables.push(disposable);
    }
  }

  /* jscpd:ignore-start */
  registerGenerateFlowVisualGitDiff() {
    // Open external command
    const disposable = vscode.commands.registerCommand(
      "vscode-sfdx-hardis.flowVisualGitDiff",
      async (uri: vscode.Uri) => {
        const relativePath = vscode.workspace.asRelativePath(uri);
        if (!relativePath.endsWith(".flow-meta.xml")) {
          vscode.window.showWarningMessage(
            "This command only works with Flow files 😅",
          );
          return;
        }
        const command = `sf hardis:project:generate:flow-git-diff --flow "${relativePath}"`;
        vscode.commands.executeCommand(
          "vscode-sfdx-hardis.execute-command",
          command,
        );
      },
    );
    this.disposables.push(disposable);
  }
  /* jscpd:ignore-end */

  registerRunSalesforceCliMcpServer() {
    // Register command to start/stop MCP server
    const disposable = vscode.commands.registerCommand(
      "vscode-sfdx-hardis.runSalesforceCliMcpServer",
      async () => {
        await runSalesforceCliMcpServer();
      },
    );
    this.disposables.push(disposable);
  }
}
