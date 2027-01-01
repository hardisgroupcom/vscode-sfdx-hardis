import { killProcessTree } from "./utils/processUtils";
import {
  autorunEntryFor,
  isAutorunAuthorized,
  isTrainingPanelCommand,
  trainingCommandLabel,
  trainingWorkspaceRoot,
} from "./utils/trainingPanelCommands";
import * as vscode from "vscode";
import { LwcPanelManager } from "./lwc-panel-manager";
import type { LwcUiPanel } from "./webviews/lwc-ui-panel";
import { t } from "./i18n/i18n";
import {
  isAllCustomCommandsLoaded,
  isCommandAllowedByCustomOrPluginRegistry,
  loadAllCustomCommandGroups,
} from "./utils/sfdx-hardis-config-utils";
import { spawn } from "child_process";
import {
  applySfPerformanceEnv,
  detachFromDebugger,
  getSfPerformanceTerminalEnv,
} from "./utils/sfPerformanceUtils";
import {
  buildSfDirectSpawn,
  getResolvedSfDirectLaunch,
} from "./utils/sfLauncher";
import {
  containsCertificateIssue,
  getGitBashPath,
  promptToDisableTlsIfNeeded,
  stripAnsi,
} from "./utils";
import { Logger } from "./logger";
import {
  isOrgOpenCommand,
  openOrgFromCommand,
  showOrgOpenFailure,
} from "./utils/orgUtils";
import {
  collectProviderCredentialEnvVarsWithStatus,
  warnIfSessionTokenExpiresSoon,
  SECRET_ENV_KEYS,
} from "./utils/providerCredentials";
import { disableProviderCliAuth } from "./utils/providerCliAuthEnv";
import {
  scheduleLinkedManifestRefresh,
  setLinkedManifestBusyCheck,
} from "./utils/linkedManifest";
import { rememberSfCliUpgrade } from "./utils/sfCliInstallUtils";
import {
  extractCommandId,
  extractTargetOrgUsername,
  generateProvisionalContextId,
  registerPendingCommandPanel,
  removePendingCommandPanel,
} from "./utils/pendingCommandPanels";

const SF_STANDARD_COMMANDS = [
  "sf agent",
  "sf alias",
  "sf apex",
  "sf api",
  "sf cmdt",
  "sf code-analyzer",
  "sf community",
  "sf config",
  "sf data",
  "sf dev",
  "sf doctor",
  "sf flow",
  "sf force",
  "sf info",
  "sf lightning",
  "sf logic",
  "sf org",
  "sf package1",
  "sf package",
  "sf plugins",
  "sf project",
  "sf schema",
  "sf sobject",
  "sf template",
  "sf ui-bundle",
  "sf update",
];

// Dependency-maintenance commands issued by the extension itself (Dependencies
// panel: CLI upgrade, plugin install / upgrade / uninstall, merge-driver toggle).
// They are NOT typed by the user nor sent by a remote LWC / WebSocket message,
// and they frequently chain steps with && (e.g. install a plugin then refresh
// the plugins view) which background mode forbids. They are matched here so they
// can always be run in the visible integrated terminal, bypassing the
// background-mode "registered commands only" gate. Patterns are anchored at the
// start of the (trimmed) command to keep the trust surface tight.
export const INTERNAL_MAINTENANCE_COMMAND_PATTERNS: RegExp[] = [
  /^echo\s+y\s*\|\s*sf\s+plugins[ :]install\b/,
  /^sf\s+plugins[ :](install|uninstall)\b/,
  /^npm\s+uninstall\s+sfdx-cli\b/,
  /^npm\s+install\s+@salesforce\/cli\b/,
  /^sf\s+update\b/,
  /^sf\s+git\s+merge\s+driver\s+(enable|disable)\b/,
  // Local documentation preview (Run Local HTML Doc Pages): installs Zensical
  // with pip, then serves the site. Chained with && and not an sf command, so
  // it needs the same terminal path as the other extension-issued commands.
  /^(python3?|py3?)\s+-m\s+pip\s+install\s+zensical\b/,
];

/** Options of the vscode-sfdx-hardis.execute-command VS Code command */
export interface ExecuteCommandOptions {
  /**
   * Run again: id of the command-execution panel to replay the command in.
   * Background mode only. The request is dropped when no panel has this id
   * anymore: the panel was closed, or a first click already gave it to a
   * new run.
   */
  reusePanelLwcId?: string;
}

/**
 * CommandRunner handles all logic related to terminal management and command execution.
 * It is designed to be used by the Commands class.
 */
export class CommandRunner {
  private commandsInstance: any;
  private terminalStack: vscode.Terminal[] = [];
  private terminalIsRunning = false;
  private outputChannel?: vscode.OutputChannel;
  private allowNextDuplicateCommand = false;
  private debugNodeJs = false;
  private customCommandsLoadingPromise?: Thenable<void>;
  /**
   * Map of active commands: key is command string, value is { type: 'background'|'terminal', process?: ChildProcess, sentToTerminal?: boolean, runId?: string }
   * runId is the provisional context id of a background run displayed in a
   * command-execution panel (see LwcUiPanel.commandRunId).
   */
  private activeCommands: Map<
    string,
    {
      type: "background" | "terminal";
      process?: any;
      sentToTerminal?: boolean;
      runId?: string;
    }
  > = new Map();

  constructor(commandsInstance: any) {
    this.commandsInstance = commandsInstance;
    // Optionally, sync terminalStack with commandsInstance if needed
    if (Array.isArray(commandsInstance.terminalStack)) {
      this.terminalStack = commandsInstance.terminalStack;
    }
    setLinkedManifestBusyCheck(() => this.activeCommands.size > 0);
  }

  /**
   * Returns the latest terminal in the stack.
   */
  getLatestTerminal(): vscode.Terminal | undefined {
    return this.terminalStack[this.terminalStack.length - 1];
  }

  private isCommandAllowedInBackground(command: string): boolean {
    const trimmedCommand = command.trimStart();
    if (
      trimmedCommand.startsWith("sf hardis") ||
      trimmedCommand.startsWith("npm install @salesforce/")
    ) {
      return true;
    }
    if (trimmedCommand.startsWith("sf ")) {
      return (
        this.isSfStandardCommand(trimmedCommand) ||
        isCommandAllowedByCustomOrPluginRegistry(trimmedCommand)
      );
    }
    // The training course runs its lessons through `node scripts/training.mjs`,
    // and teaches a learner who is never sent to a terminal. Only that command
    // shape, only in a clone of the course, only when the menu entry it comes
    // from is a registered one, and only when the panel it would talk to is
    // actually listening: with no WebSocket server the lesson would run with
    // its output going nowhere the learner can see, and a terminal is better
    // than that.
    if (
      isTrainingPanelCommand(trimmedCommand) &&
      isCommandAllowedByCustomOrPluginRegistry(trimmedCommand) &&
      this.commandsInstance?.disposableWebSocketServer?.websocketHostPort
    ) {
      return true;
    }
    return false;
  }

  private isSfStandardCommand(command: string): boolean {
    const trimmedCommand = command.trimStart();
    return SF_STANDARD_COMMANDS.some((prefix) =>
      trimmedCommand.startsWith(prefix),
    );
  }

  /**
   * Whether the command is an extension-issued dependency-maintenance command
   * (CLI upgrade, plugin install/upgrade/uninstall, merge-driver toggle) coming
   * from the Dependencies panel. These are always run in the visible terminal so
   * they are never blocked by the background-mode "registered commands only"
   * gate (they often chain steps with && which background mode forbids).
   */
  private isInternalMaintenanceCommand(command: string): boolean {
    const trimmedCommand = command.trimStart();
    return INTERNAL_MAINTENANCE_COMMAND_PATTERNS.some((pattern) =>
      pattern.test(trimmedCommand),
    );
  }

  private async ensureCustomCommandsLoadedWithMessage(): Promise<void> {
    if (isAllCustomCommandsLoaded()) {
      return;
    }

    if (!this.customCommandsLoadingPromise) {
      this.customCommandsLoadingPromise = vscode.window
        .withProgress(
          {
            location: vscode.ProgressLocation.Notification,
            title: `${t("loadingLabel")} ${t("customMenusSection")}`,
            cancellable: false,
          },
          async () => {
            await loadAllCustomCommandGroups();
          },
        )
        .then(
          () => {
            this.customCommandsLoadingPromise = undefined;
          },
          (error) => {
            this.customCommandsLoadingPromise = undefined;
            throw error;
          },
        );
    }

    await this.customCommandsLoadingPromise;
  }

  async executeCommand(
    sfdxHardisCommand: string,
    extraEnv?: Record<string, string>,
    options?: ExecuteCommandOptions,
  ) {
    const config = vscode.workspace.getConfiguration("vsCodeSfdxHardis");
    this.debugNodeJs = config.get("debugSfdxHardisCommands") ?? false;
    const trimmedCommand = sfdxHardisCommand.trimStart();
    const isBackgroundMode =
      config.get("userInputCommandLineIfLWC") === "background";
    const isHardisCommand = trimmedCommand.startsWith("sf hardis");
    const isSfStandard = this.isSfStandardCommand(trimmedCommand);
    const isNpmInstallSf = trimmedCommand.startsWith(
      "npm install @salesforce/",
    );

    // ── Open an org ──────────────────────────────────────────────────────────
    // The Status tree and the menus open an org with `sf org open`. VS Code opens
    // the link itself, in background and terminal mode alike: in a browser-hosted
    // VS Code (Agentforce Vibes) the CLI runs in container mode and opens nothing,
    // it only prints the link. A command chained with a shell operator, or asking
    // for a given browser, is not intercepted: it follows the regular path below.
    if (isOrgOpenCommand(trimmedCommand)) {
      this.sendCommandTelemetry(trimmedCommand);
      const opened = await openOrgFromCommand(trimmedCommand, t("openingOrg"), {
        env: extraEnv,
      });
      if (!opened.ok) {
        showOrgOpenFailure(opened);
      }
      return;
    }

    // Auto-inject provider credentials for sf hardis commands so the CLI
    // can authenticate with the same git/ticketing providers as the extension.
    // Only in background mode: terminal mode strips all secret env vars anyway
    // (see runCommandInTerminal), so collecting them would be pure latency.
    if (isHardisCommand && isBackgroundMode) {
      try {
        const credentials = await collectProviderCredentialEnvVarsWithStatus();
        const credentialEnv = credentials.env;
        warnIfSessionTokenExpiresSoon(credentials.sessionTokenExpiresAt);
        if (Object.keys(credentialEnv).length > 0) {
          // Caller-supplied values take precedence over auto-collected ones
          extraEnv = { ...credentialEnv, ...extraEnv };
        }
      } catch {
        // Silently continue without credentials
      }
    }

    // ── Internal maintenance path ─────────────────────────────────────────────
    // Dependency-maintenance commands issued by the extension itself (Dependencies
    // panel: CLI upgrade, plugin install/upgrade/uninstall, merge-driver toggle)
    // are run unconditionally in the visible integrated terminal. They are not
    // user-typed nor sent by a remote LWC/WebSocket message, and they frequently
    // chain steps with && which background mode forbids. Running them in the
    // terminal bypasses the background-mode "registered commands only" gate and
    // lets the user watch install progress.
    if (this.isInternalMaintenanceCommand(trimmedCommand)) {
      // The next read of `sf --version` tells the user when a Salesforce CLI
      // upgrade changed nothing (no-op when the command upgrades no CLI)
      rememberSfCliUpgrade(trimmedCommand);
      this.executeCommandTerminal(sfdxHardisCommand, extraEnv);
      return;
    }

    // ── Fast path ────────────────────────────────────────────────────────────
    // sf hardis:*, SF-standard commands (sf org, sf apex, …) and
    // npm install @salesforce/* are unconditionally trusted and never need the
    // custom/plugin registry.  Skip the potentially-expensive registry load
    // (plugin probes + progress notification) for these everyday commands.
    if (isHardisCommand || isSfStandard || isNpmInstallSf) {
      if (isBackgroundMode) {
        await this.waitForWebSocketServerReady();
        this.executeCommandBackground(sfdxHardisCommand, extraEnv, options);
      } else {
        this.executeCommandTerminal(sfdxHardisCommand, extraEnv);
      }
      return;
    }

    // ── Registry path ────────────────────────────────────────────────────────
    // Everything else (custom/plugin commands, internal extension commands like
    // plugin installs, mkdocs, VS Code extension installs, …) may need a
    // registry lookup.  Load it lazily only when we actually reach this branch.
    if (!isAllCustomCommandsLoaded()) {
      void this.ensureCustomCommandsLoadedWithMessage()
        .then(() => {
          this.executeCommand(sfdxHardisCommand, extraEnv, options);
        })
        .catch((error) => {
          const errorMessage =
            error instanceof Error ? error.message : String(error);

          Logger.log(
            `Error loading custom command groups before command execution: ${errorMessage}`,
          );

          if (isBackgroundMode) {
            // In background mode we cannot safely proceed without knowing
            // whether the command is a registered custom/plugin command.
            void vscode.window.showErrorMessage(
              t("errorMessage", { message: errorMessage }),
            );
          } else {
            // In terminal mode we can fall back gracefully: run the command
            // in the visible integrated terminal so the user is not blocked.
            void vscode.window.showWarningMessage(
              t("errorMessage", { message: errorMessage }),
            );
            this.executeCommandTerminal(sfdxHardisCommand, extraEnv);
          }
        });
      return;
    }

    const isCustomOrPluginCommand =
      isCommandAllowedByCustomOrPluginRegistry(trimmedCommand);

    // In background mode only registered custom/plugin commands may run silently.
    // (WebSocket commands are already filtered to sf hardis:* by the WebSocket
    //  server's own guard - they never reach this branch.)
    if (isBackgroundMode && !isCustomOrPluginCommand) {
      vscode.window.showErrorMessage(t("commandNotAllowedOnlyRegistered"));
      return;
    }

    // For custom/plugin commands: check autorunCommands and offer "Always authorize" option
    if (isCustomOrPluginCommand) {
      // A learner meets a dozen Training menu entries across the three levels,
      // and each is its own command line. Answering the same question a dozen
      // times teaches nothing, so one answer covers the menu: the stored entry
      // is the script rather than the line, and isTrainingPanelCommand() is
      // asked again below every time it is used.
      const isTrainingCommand = isTrainingPanelCommand(trimmedCommand);
      const autorunCommands = config.get<string[]>("autorunCommands", []);
      const isAutorun = isAutorunAuthorized(
        trimmedCommand,
        autorunCommands,
        trainingWorkspaceRoot(),
      );

      if (isAutorun) {
        // Skip prompt and run according to active mode
        this.executeCommandUsingCurrentMode(
          isBackgroundMode,
          sfdxHardisCommand,
          extraEnv,
          options,
        );
        return;
      }

      // Not in autorun list - ask for confirmation with "Always authorize" option
      vscode.window
        .showWarningMessage(
          isTrainingCommand
            ? t("trainingCommandAuthorizationPrompt", {
                command: trimmedCommand,
              })
            : t("customOrPluginCommandAuthorizationPrompt", {
                command: trimmedCommand,
              }),
          t("allowOnce"),
          t("alwaysAllow"),
          t("cancel"),
        )
        .then(async (selection) => {
          if (selection === t("allowOnce")) {
            this.executeCommandUsingCurrentMode(
              isBackgroundMode,
              sfdxHardisCommand,
              extraEnv,
              options,
            );
          } else if (selection === t("alwaysAllow")) {
            // One entry for the whole Training menu, the exact line for anything
            // else: a project's other custom commands are still approved one by one
            const entry = autorunEntryFor(
              trimmedCommand,
              trainingWorkspaceRoot(),
            );
            // The Training answer is kept on the workspace, not globally: it
            // stands for "the Training menu of this project", which is what the
            // question promised, and a folder that merely carries the same file
            // names and a remote ending in the same words gets nothing from it.
            // Every other custom command keeps the scope it has always had.
            const target = isTrainingCommand
              ? vscode.ConfigurationTarget.Workspace
              : vscode.ConfigurationTarget.Global;
            const scoped = config.inspect<string[]>("autorunCommands");
            const existing =
              (target === vscode.ConfigurationTarget.Workspace
                ? scoped?.workspaceValue
                : scoped?.globalValue) || [];
            const updated = existing.some((cmd) => cmd.trim() === entry)
              ? existing
              : [...existing, entry];
            await config.update("autorunCommands", updated, target);
            this.executeCommandUsingCurrentMode(
              isBackgroundMode,
              sfdxHardisCommand,
              extraEnv,
              options,
            );
          }
        });
      return;
    }

    // Non-registered commands in terminal mode (e.g. internal extension commands
    // like plugin installs, python/mkdocs, VS Code extension installs) run
    // directly in the visible integrated terminal - the user can see and cancel.
    // (Background mode + not registered was already blocked above.)
    this.executeCommandTerminal(sfdxHardisCommand, extraEnv);
  }

  private async executeCommandUsingCurrentMode(
    isBackgroundMode: boolean,
    command: string,
    extraEnv?: Record<string, string>,
    options?: ExecuteCommandOptions,
  ) {
    if (isBackgroundMode) {
      // Before the decision, not after: a training command is allowed in the
      // panel only while the WebSocket server is listening, and right after
      // activation it is still binding its port.
      await this.waitForWebSocketServerReady();
      if (this.isCommandAllowedInBackground(command)) {
        this.executeCommandBackground(command, extraEnv, options);
        return;
      }
    }
    this.executeCommandTerminal(command, extraEnv);
  }

  /**
   * Switches "Advanced details" on the first time somebody runs a training
   * command, and never again.
   *
   * A learner watching their first command run should see what it is doing;
   * the folded summary is for people who already know. After this the setting
   * is theirs: it has a value, so this does nothing on every later run and the
   * panel simply reads the configuration, including when they switch it off.
   *
   * "Never chosen" is read from the setting itself rather than from a flag of
   * our own: `inspect` tells us whether a value was ever written, at any scope.
   * There is nothing to keep in sync and nothing to reset.
   */
  private async turnOnCommandDetailsForFirstTraining(): Promise<void> {
    try {
      const config = vscode.workspace.getConfiguration("vsCodeSfdxHardis");
      const current = config.inspect<boolean>("showCommandsDetails");
      const chosenAlready =
        current?.globalValue !== undefined ||
        current?.workspaceValue !== undefined ||
        current?.workspaceFolderValue !== undefined;
      if (chosenAlready) {
        return;
      }
      await config.update(
        "showCommandsDetails",
        true,
        vscode.ConfigurationTarget.Global,
      );
      Logger.log(
        "First training command: switched Advanced details on, so the steps are visible. The setting is now the user's.",
      );
    } catch (error) {
      // A preference that could not be written is not a reason to not run the
      // command the person asked for
      Logger.log(
        "Could not switch Advanced details on for the first training command: " +
          String(error),
      );
    }
  }

  /**
   * Waits until the local WebSocket server is listening (bounded by a timeout)
   * so that commands clicked right after activation are not rejected with
   * "not initialized yet" while the server binds its port.
   */
  private async waitForWebSocketServerReady(): Promise<void> {
    const server = this.commandsInstance?.disposableWebSocketServer;
    if (
      server &&
      server.websocketHostPort === null &&
      typeof server.whenReady === "function"
    ) {
      try {
        await Promise.race([
          server.whenReady(),
          new Promise<void>((resolve) => setTimeout(resolve, 10000)),
        ]);
      } catch {
        // Server failed to start: preprocessAndValidateCommand will surface it
      }
    }
  }

  /**
   * Preprocess, validate, and send telemetry for a command. Returns the processed command or null if invalid.
   * finishedRunId is the run id of the panel Run again replays the command in:
   * that run already ended, and its process, which may still be exiting, is
   * not a duplicate.
   */
  preprocessAndValidateCommand(
    command: string,
    type: "background" | "terminal" = "background",
    process?: any,
    finishedRunId?: string,
  ): string | null {
    // Block dangerous or invalid commands. A training lesson is the one command
    // shape that is not an sf command and may still run here: it carries no
    // shell operator by construction (see isTrainingPanelCommand).
    if (
      !(
        command.trimStart().startsWith("sf ") ||
        command.trimStart().startsWith("npm install @salesforce/") ||
        isTrainingPanelCommand(command)
      ) ||
      command.includes("&&") ||
      command.includes("||")
    ) {
      if (type === "background") {
        if (this.commandsInstance?.logger) {
          this.commandsInstance.logger.log("Invalid command blocked");
        }
        vscode.window.showErrorMessage(
          t("blockedOnlySfCommandsNoLogicalOperators", { command }),
        );
        return null;
      }
    }

    if (type === "background" && !this.isCommandAllowedInBackground(command)) {
      vscode.window.showErrorMessage(
        t("blockedBackgroundModeOnlyHardisOrRegisteredCustom"),
      );
      return null;
    }
    let cmd = command;
    // Add --skipauth argument when necessary
    const config = vscode.workspace.getConfiguration("vsCodeSfdxHardis");
    if (
      config.get("disableDefaultOrgAuthenticationCheck") === true &&
      cmd.startsWith("sf hardis") &&
      !cmd.includes("hardis:org:configure:monitoring") &&
      !cmd.includes("--skipauth") &&
      !cmd.includes("&&")
    ) {
      cmd += ` --skipauth`;
    }
    // Add --websocket argument when necessary
    if (
      (cmd.startsWith("sf hardis") ||
        cmd.includes("sf hardis:work:ws --event")) &&
      !cmd.includes("--websocket") &&
      (!cmd.includes("&&") ||
        cmd.endsWith("sf hardis:work:ws --event refreshPlugins"))
    ) {
      let webSocketAlive = false;
      if (
        this.commandsInstance.disposableWebSocketServer &&
        this.commandsInstance.disposableWebSocketServer.websocketHostPort !==
          null
      ) {
        cmd += ` --websocket ${this.commandsInstance.disposableWebSocketServer.websocketHostPort}`;
        webSocketAlive = true;
      }
      if (type === "background" && !webSocketAlive) {
        vscode.window.showErrorMessage(t("vscodeSfdxHardisNotInitializedYet"));
        return null;
      }
    }

    // Check for duplicate running command
    /* jscpd:ignore-start */
    const existing = this.activeCommands.get(cmd);
    if (
      existing &&
      !(finishedRunId && existing.runId === finishedRunId) &&
      !cmd.includes("hardis:project:configure:auth") &&
      this.allowNextDuplicateCommand === false
    ) {
      // For background: process is not killed and not closed/errored
      if (
        existing.type === "background" &&
        existing.process &&
        !existing.process.killed &&
        !existing.process._closed
      ) {
        this.showDuplicateCommandWarning();
        return null;
      }
      // For terminal: command was sent to terminal less than 3 seconds ago (heuristic to avoid false positives)
      if (existing.type === "terminal") {
        this.showDuplicateCommandWarning();
        return null;
      }
    }
    this.allowNextDuplicateCommand = false;
    /* jscpd:ignore-end */
    this.sendCommandTelemetry(cmd);
    // Register as active
    if (type === "background" && process) {
      this.activeCommands.set(cmd, { type, process });
    } else if (type === "terminal") {
      this.activeCommands.set(cmd, { type, sentToTerminal: true });
    }
    return cmd;
  }

  // Telemetry: send only the 2 first portions of the command
  sendCommandTelemetry(command: string) {
    if (this.commandsInstance?.reporter) {
      const truncatedCommand = command.split(" ").slice(0, 2).join(" ");
      this.commandsInstance.reporter.sendTelemetryEvent("command", {
        command: truncatedCommand,
      });
    }
  }

  showDuplicateCommandWarning() {
    const buttonMsg = t("runDuplicateCommandAnyway");
    vscode.window
      .showErrorMessage(t("duplicateCommandWarning"), buttonMsg)
      .then((selection) => {
        if (selection === buttonMsg) {
          this.allowNextDuplicateCommand = true;
        }
      });
  }

  executeCommandBackground(
    sfdxHardisCommand: string,
    extraEnv?: Record<string, string>,
    options?: ExecuteCommandOptions,
  ) {
    // Run again replays the command in the panel it was clicked in
    let panelToReuse: LwcUiPanel | null = null;
    if (options?.reusePanelLwcId) {
      panelToReuse = this.findPanelToReuse(options.reusePanelLwcId);
      if (!panelToReuse || this.isRunInProgress(panelToReuse)) {
        Logger.log(
          `Run again of ${extractCommandId(sfdxHardisCommand) || "a command"} dropped: its panel was closed, or already runs it again`,
        );
        return;
      }
    }
    // Preprocess, validate, and send telemetry, and register as active
    let preprocessedCommand: string | null = null;
    preprocessedCommand = this.preprocessAndValidateCommand(
      sfdxHardisCommand,
      "background",
      undefined,
      panelToReuse?.commandRunId || undefined,
    );
    if (!preprocessedCommand) {
      return;
    }
    // Use spawn to run the command in the background
    const commandParts = preprocessedCommand.split(" ");
    const command = commandParts[0];
    let childProcess: any;
    const spawnOptions: any = {
      shell: true,
      cwd: vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || process.cwd(),
      env: disableProviderCliAuth(
        applySfPerformanceEnv(
          detachFromDebugger({ ...process.env }),
          preprocessedCommand,
        ),
      ),
    };
    const config = vscode.workspace.getConfiguration("vsCodeSfdxHardis");
    const langSetting = config.get<string>("lang", "auto");
    if (langSetting && langSetting !== "auto" && !extraEnv?.SFDX_HARDIS_LANG) {
      spawnOptions.env.SFDX_HARDIS_LANG = langSetting;
    }
    // Expert mode: sfdx-hardis commands skip their confirmation questions
    if (
      config.get("userModeExpert") === true &&
      !extraEnv?.SFDX_HARDIS_EXPERT_MODE &&
      preprocessedCommand.trimStart().startsWith("sf hardis")
    ) {
      spawnOptions.env.SFDX_HARDIS_EXPERT_MODE = "true";
    }
    if (config.get("disableTlsRejectUnauthorized") === true) {
      spawnOptions.env = {
        ...spawnOptions.env,
        NODE_TLS_REJECT_UNAUTHORIZED: "0",
      };
    }
    if (this.debugNodeJs && !extraEnv?.NODE_OPTIONS) {
      spawnOptions.env = {
        ...spawnOptions.env,
        NODE_OPTIONS: "--inspect-brk",
      };
    }
    // Merge any caller-supplied extra env vars (e.g. PROMPTS_LANGUAGE from doc workbench)
    if (extraEnv && typeof extraEnv === "object") {
      spawnOptions.env = { ...spawnOptions.env, ...extraEnv };
    }
    // A training command is not an sf command, so it gets the WebSocket address
    // through the environment rather than through a --websocket flag. With it,
    // its script talks to the panel the way the CLI does; without it, it still
    // runs and only prints.
    const isTrainingCommand = isTrainingPanelCommand(preprocessedCommand);
    if (isTrainingCommand) {
      void this.turnOnCommandDetailsForFirstTraining();
    }
    const trainingWebSocketHostPort = isTrainingCommand
      ? this.commandsInstance?.disposableWebSocketServer?.websocketHostPort
      : null;
    if (trainingWebSocketHostPort) {
      spawnOptions.env.SFDX_HARDIS_WEBSOCKET = String(
        trainingWebSocketHostPort,
      );
    }
    const gitBashPath = getGitBashPath();
    if (process.platform === "win32" && gitBashPath) {
      spawnOptions.shell = gitBashPath;
    }
    // Open the command execution panel right away (LWC UI mode, sf hardis
    // commands only): the user gets instant feedback instead of a blank wait
    // during the whole Salesforce CLI boot. The provisional context id is
    // passed to the CLI (SFDX_HARDIS_COMMAND_CONTEXT_ID) so the panel is
    // adopted when the CLI connects to the WebSocket server.
    // Run again replays any command in the panel it was clicked in.
    let pendingPanelLwcId: string | null = null;
    let pendingContextId: string | null = null;
    let pendingPanelAdopted = false;
    let pendingCommandName: string | null = null;
    if (
      config.get("userInput") === "ui-lwc" &&
      (panelToReuse ||
        preprocessedCommand.trimStart().startsWith("sf hardis") ||
        trainingWebSocketHostPort)
    ) {
      try {
        const provisionalContextId = generateProvisionalContextId();
        const commandId = extractCommandId(preprocessedCommand);
        pendingCommandName = isTrainingCommand
          ? trainingCommandLabel(preprocessedCommand)
          : commandId || preprocessedCommand;
        pendingPanelLwcId = `s-command-execution-${provisionalContextId}`;
        pendingContextId = provisionalContextId;
        spawnOptions.env.SFDX_HARDIS_COMMAND_CONTEXT_ID = provisionalContextId;
        const panelInitData = {
          id: provisionalContextId,
          command: pendingCommandName,
          commandLine: sfdxHardisCommand.trim(),
          // Org forced on the command line: displayed right away, without
          // waiting for the CLI. When there is none, the WebSocket server
          // completes the context with the project default org.
          targetOrgUsername:
            extractTargetOrgUsername(preprocessedCommand) || undefined,
          // The CLI has not connected yet: the panel renders a "Starting"
          // status until the websocket initializeCommand message arrives
          pending: true,
        };
        const panel = panelToReuse
          ? this.reuseCommandPanel(
              panelToReuse,
              pendingPanelLwcId,
              panelInitData,
            )
          : LwcPanelManager.getInstance().getOrCreatePanel(
              pendingPanelLwcId,
              panelInitData,
            );
        panel.commandStatus = "pending";
        panel.commandRunId = provisionalContextId;
        panel.updateTitle(
          t("commandTitleStarting", { commandName: pendingCommandName }),
        );
        registerPendingCommandPanel({
          lwcId: pendingPanelLwcId,
          contextId: provisionalContextId,
          commandId,
          // Command as requested by the user (before --skipauth/--websocket are
          // appended): the panel replays exactly this on "Run again"
          commandLine: sfdxHardisCommand.trim(),
          createdAt: Date.now(),
          onAdopted: () => {
            pendingPanelAdopted = true;
          },
        });
        // Closing the panel cancels the command: before the CLI has connected
        // the process is killed here; once adopted, the WebSocket server sends
        // a cancelCommand event and the CLI exits by itself. In both cases the
        // command is unregistered immediately, so re-running it right away is
        // not blocked by the duplicate-command detection while the cancelled
        // process is still shutting down.
        // Persistent listener: the WebSocket server wipes the regular
        // listeners of this panel (clearExistingOnMessageListeners) when the
        // CLI connects and adopts it - the cancel wiring must survive that
        const unsubscribePanelDisposed = panel.onMessage(
          (messageType: string) => {
            // Run again started another run in this panel: this wiring is
            // over. It must neither cancel the new run, nor kill a process id
            // the system may have given to another program since.
            if (panel.commandRunId !== provisionalContextId) {
              unsubscribePanelDisposed();
              return;
            }
            if (messageType !== "panelDisposed") {
              return;
            }
            unsubscribePanelDisposed();
            const active = this.activeCommands.get(preprocessedCommand!);
            if (active?.process === childProcess) {
              this.activeCommands.delete(preprocessedCommand!);
            }
            if (!pendingPanelAdopted) {
              removePendingCommandPanel(pendingPanelLwcId!);
              if (childProcess?.pid) {
                try {
                  killProcessTree(childProcess.pid, "SIGTERM", (err) => {
                    if (err) {
                      Logger.log(
                        `Error killing cancelled command process: ${err.message}`,
                      );
                    }
                  });
                } catch {
                  // Process may already be gone
                }
              }
            }
          },
          true,
        );
      } catch (e: any) {
        Logger.log(
          `Could not open command execution panel at click time: ${e?.message || e}`,
        );
        pendingPanelLwcId = null;
      }
    }
    try {
      // Shell-less launch of the installed CLI (node run.js ...) when it was
      // resolved at activation: no Git Bash, no npm shim between the click and
      // the CLI. Otherwise the historical shell spawn.
      const spawnViaShell = () =>
        spawn(command!, commandParts.slice(1), spawnOptions);
      const directSpawn = buildSfDirectSpawn(
        preprocessedCommand,
        getResolvedSfDirectLaunch(),
      );
      if (directSpawn) {
        try {
          childProcess = spawn(directSpawn.file, directSpawn.args, {
            ...spawnOptions,
            shell: false,
          });
        } catch (directError: any) {
          // A node binary that can not be spawned without a shell must never
          // break the command: use the historical shell launch instead
          Logger.log(
            `[sfdx-hardis][launcher] direct launch failed (${directError?.message}), using the shell`,
          );
          childProcess = spawnViaShell();
        }
      } else {
        childProcess = spawnViaShell();
      }
    } catch (e) {
      const msg =
        e && typeof e === "object" && "message" in e
          ? (e as any).message
          : String(e);
      if (pendingPanelLwcId) {
        removePendingCommandPanel(pendingPanelLwcId);
        try {
          LwcPanelManager.getInstance().disposePanel(pendingPanelLwcId);
        } catch {
          // Panel manager not initialized
        }
      }
      vscode.window.showErrorMessage(t("failedToStartCommand", { msg }));
      return;
    }
    // Register as active now that process exists
    this.activeCommands.set(preprocessedCommand, {
      type: "background",
      process: childProcess,
      runId: pendingContextId || undefined,
    });
    // Create or show a VS Code output channel for background command output
    if (!this.outputChannel) {
      this.outputChannel = vscode.window.createOutputChannel(
        "SFDX Hardis Commands",
      );
    }
    const output = this.outputChannel;

    output.appendLine(`[Started] ${preprocessedCommand}`);

    // Show a blue progress notification at the bottom right, with cancel
    // support. Skipped when a command execution panel was opened at click
    // time: the panel already gives instant feedback and closing it cancels
    // the command, so the notification would be redundant.
    let progressResolve: (() => void) | undefined;
    let progressClosed = false;
    let killed = false;
    if (!pendingPanelLwcId) {
      let displayCommandForPopup = preprocessedCommand;
      const wsIndex = displayCommandForPopup.indexOf("--websocket");
      if (wsIndex !== -1) {
        displayCommandForPopup = displayCommandForPopup
          .substring(0, wsIndex)
          .trim();
      }
      const skipAuthIndex = displayCommandForPopup.indexOf("--skipauth");
      if (skipAuthIndex !== -1) {
        displayCommandForPopup = displayCommandForPopup
          .substring(0, skipAuthIndex)
          .trim();
      }
      let displayPopupMessage = t("initializingCommand", {
        command: displayCommandForPopup,
      });
      if (this.debugNodeJs) {
        displayPopupMessage += " " + t("debugMode");
      }
      vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: displayPopupMessage,
          cancellable: true,
        },
        (progress, token) =>
          new Promise<void>((resolve) => {
            progressResolve = () => {
              if (!progressClosed) {
                progressClosed = true;
                resolve();
              }
            };
            token.onCancellationRequested(() => {
              if (!killed) {
                killed = true;
                if (childProcess && childProcess.pid) {
                  try {
                    killProcessTree(childProcess.pid, "SIGTERM", (err) => {
                      if (err) {
                        output.appendLine(
                          `[Cancelled by user] Error killing child process: ${err.message}`,
                        );
                      } else {
                        output.appendLine(
                          `[Cancelled by user] Successfully killed ${preprocessedCommand}`,
                        );
                      }
                      progressResolve && progressResolve();
                    });
                  } catch (error: any) {
                    output.appendLine(
                      "[Cancelled by user] Error killing child process:" +
                        error.message,
                    );
                    progressResolve && progressResolve();
                  }
                } else {
                  progressResolve && progressResolve();
                }
              }
            });
          }),
      );
    }
    function closeProgress() {
      if (progressResolve) {
        progressResolve();
      }
    }
    function handleLogLine(cleanLine: string) {
      // The marker can arrive coalesced with other stdout in one data chunk,
      // so match anywhere in the chunk instead of only at its start
      if (cleanLine?.includes("WS Client started")) {
        closeProgress();
      }
    }
    const stderrLines: string[] = [];
    let certificatePromptTriggered = false;
    const tryNotifyCertificateIssue = (message?: string) => {
      if (certificatePromptTriggered) {
        return;
      }
      if (!containsCertificateIssue(message)) {
        return;
      }
      certificatePromptTriggered = true;
      void promptToDisableTlsIfNeeded(message);
    };

    // Handle output and errors
    childProcess.stdout?.on("data", (data: any) => {
      let clean = stripAnsi(data.toString());
      output.append(clean);
      handleLogLine(clean);
    });
    childProcess.stderr?.on("data", (data: any) => {
      let clean = stripAnsi(data.toString());
      output.append(`[stderr] ${clean}`);
      handleLogLine(clean);
      stderrLines.push(clean);
      tryNotifyCertificateIssue(clean);
    });
    const finalizePendingPanel = (exitCode: number | null) => {
      // When the CLI never connected to the WebSocket server (crash during
      // boot, disableWebsocket command, ...), close the loop on the panel
      // opened at click time so it does not stay in "Starting" state forever.
      if (!pendingPanelLwcId || pendingPanelAdopted) {
        return;
      }
      removePendingCommandPanel(pendingPanelLwcId);
      try {
        const panel = LwcPanelManager.getInstance().getPanel(pendingPanelLwcId);
        if (panel) {
          const success = exitCode === 0;
          panel.commandStatus = success ? "completed" : "error";
          panel.sendMessage({
            type: "completeCommand",
            data: {
              success,
              status: success ? "success" : "error",
              error: success ? undefined : stderrLines.join("\n"),
            },
          });
          panel.updateTitle(
            success
              ? t("commandTitleCompleted", {
                  commandName: pendingCommandName,
                })
              : t("commandTitleError", { commandName: pendingCommandName }),
          );
        }
      } catch {
        // Panel manager not initialized
      }
    };
    // Only unregister if this process is still the registered one: after a
    // cancel (tab closed) the same command may already be running again
    const unregisterActiveCommand = () => {
      const active = this.activeCommands.get(preprocessedCommand!);
      if (active?.process === childProcess) {
        this.activeCommands.delete(preprocessedCommand!);
      }
    };
    childProcess.on("close", (code: any) => {
      output.appendLine(`[Ended] ${preprocessedCommand} (exit code: ${code})`);
      unregisterActiveCommand();
      closeProgress();
      finalizePendingPanel(typeof code === "number" ? code : null);
      // A linked sfdx-hardis may have been compiled again since the last build
      scheduleLinkedManifestRefresh(5000);
      if (code && code !== 0) {
        tryNotifyCertificateIssue(stderrLines.join("\n"));
      }
      // Send message to panel if still marked as active and running
      setTimeout(() => {
        const panelManager = LwcPanelManager.getInstance();
        if (!panelManager) {
          return;
        }
        panelManager.sendMessageToAllPanels({
          type: "backgroundCommandEnded",
          data: {
            command: preprocessedCommand,
            commandShort: preprocessedCommand
              .replace("sf ", "")
              .split("--")[0]
              .trim(),
            exitCode: code,
            stderrLines: stderrLines,
            // A panel matches its own run with it, so the end of a previous
            // run never fails the run Run again started in the same panel
            contextId: pendingContextId || undefined,
          },
        });
      }, 3000);
    });
    childProcess.on("error", (err: any) => {
      output.appendLine(`[Error] ${err.message}`);
      unregisterActiveCommand();
      closeProgress();
      finalizePendingPanel(1);
      tryNotifyCertificateIssue(err?.message || "");
    });
  }

  /**
   * Main entry point for executing a command in a terminal, handling terminal stack and LWC panel logic.
   */
  executeCommandTerminal(
    sfdxHardisCommand: string,
    extraEnv?: Record<string, string>,
  ) {
    // Filter killed terminals (compare Terminal instances: processId is a
    // Thenable, comparing those was unreliable)
    this.terminalStack = this.terminalStack.filter(
      (terminal: vscode.Terminal) =>
        vscode.window.terminals.includes(terminal) &&
        terminal.exitStatus === undefined,
    );
    // Sync with parent
    this.commandsInstance.terminalStack = this.terminalStack;

    // Check if any LWC panel is running a command (structured status flag:
    // the previous title-based check only worked with the English locale)
    let panelIsBusy = false;
    try {
      const panelManager = LwcPanelManager.getInstance();
      const activeIds = panelManager.getActivePanelIds();
      for (const id of activeIds) {
        if (id.startsWith("s-command-execution-")) {
          const panel = panelManager.getPanel(id);
          if (
            panel &&
            (panel.commandStatus === "running" ||
              panel.commandStatus === "pending")
          ) {
            panelIsBusy = true;
            break;
          }
        }
      }
    } catch {
      Logger.log(
        "Error checking LWC panel status, assuming no panels are busy.",
      );
    }

    if (
      panelIsBusy ||
      this.terminalStack.length === 0 ||
      vscode.window.terminals.length === 0
    ) {
      const newTerminal = this.createHardisTerminal();
      if (!newTerminal) {
        return;
      }
      this.terminalStack.push(newTerminal);
      this.commandsInstance.terminalStack = this.terminalStack;
      this.runCommandInTerminal(sfdxHardisCommand, extraEnv);
    } else {
      this.runCommandInTerminal(sfdxHardisCommand, extraEnv);
    }
  }

  /**
   * Creates the SFDX Hardis terminal instantly with vscode.window.createTerminal
   * (text sent with sendText is queued by VS Code until the shell is ready, so
   * no arbitrary wait is needed - previously a fixed 4s delay).
   * On Windows, Git Bash is used directly as the terminal shell when installed,
   * so users no longer have to change their default terminal profile.
   * Returns null when no suitable shell is available (warning shown).
   */
  private createHardisTerminal(): vscode.Terminal | null {
    // The terminal env is fixed at creation: the setting is read again for each
    // new terminal (a change applies once the current terminal is closed)
    const terminalOptions: vscode.TerminalOptions = {
      name: "SFDX Hardis",
      env: getSfPerformanceTerminalEnv(),
    };
    if (process.platform === "win32") {
      const gitBashPath = getGitBashPath();
      if (gitBashPath) {
        terminalOptions.shellPath = gitBashPath;
      } else {
        // Git Bash not found at its standard locations: fall back to the
        // default terminal profile, but require it to be bash-compatible
        // (sf hardis commands use POSIX syntax like VAR=value prefixes)
        const terminalConfig = vscode.workspace.getConfiguration("terminal");
        const selectedTerminal: string =
          terminalConfig.integrated?.shell?.windows ||
          terminalConfig.integrated?.defaultProfile?.windows ||
          "";
        if (!selectedTerminal.toLowerCase().includes("bash")) {
          const config = vscode.workspace.getConfiguration("vsCodeSfdxHardis");
          if (config.get("disableGitBashCheck") !== true) {
            vscode.commands.executeCommand(
              "workbench.action.terminal.selectDefaultShell",
            );
            vscode.window
              .showWarningMessage(
                t("gitBashRecommendedAsDefaultTerminal"),
                t("downloadGitBash"),
                t("ignore"),
                t("dontAskAgain"),
              )
              .then(async (selection) => {
                if (selection === t("downloadGitBash")) {
                  vscode.env.openExternal(
                    vscode.Uri.parse("https://git-scm.com/downloads"),
                  );
                } else if (selection === t("dontAskAgain")) {
                  await config.update("disableGitBashCheck", true);
                } else {
                  vscode.window.showInformationMessage(
                    t("disableGitBashCheckHint"),
                  );
                }
              });
            return null;
          }
        }
      }
    }
    return vscode.window.createTerminal(terminalOptions);
  }

  /**
   * Runs a command in the latest terminal, handling all SFDX/Hardis specifics.
   */
  runCommandInTerminal(command: string, extraEnv?: Record<string, string>) {
    const terminal = this.getLatestTerminal();
    if (!terminal) {
      vscode.window.showErrorMessage(t("noTerminalAvailableToRunCommand"));
      return;
    }
    terminal.show(false);

    if (this.terminalIsRunning) {
      vscode.window.showErrorMessage(t("waitForCurrentCommand"), t("close"));
      return;
    }
    // terminalIsRunning = true; //Comment until we find a way to detect that a command is running or not
    let cmd = this.preprocessAndValidateCommand(command, "terminal");
    if (!cmd) {
      return;
    }
    // preprocessAndValidateCommand registered this exact command string for
    // duplicate detection; keep it so the cleanup below removes the right key
    // even after env-prefix / shell adaptations mutate `cmd`.
    const registeredCmd = cmd;
    if (this.debugNodeJs && !extraEnv?.NODE_OPTIONS) {
      cmd = `NODE_OPTIONS=--inspect-brk ${cmd}`;
    }
    const config = vscode.workspace.getConfiguration("vsCodeSfdxHardis");
    if (config.get("disableTlsRejectUnauthorized") === true) {
      cmd = `NODE_TLS_REJECT_UNAUTHORIZED=0 ${cmd}`;
    }
    const langSetting = config.get<string>("lang", "auto");
    if (
      langSetting &&
      langSetting !== "auto" &&
      !extraEnv?.SFDX_HARDIS_LANG &&
      cmd.trimStart().startsWith("sf hardis")
    ) {
      cmd = `SFDX_HARDIS_LANG=${langSetting} ${cmd}`;
    }
    // Expert mode: sfdx-hardis commands skip their confirmation questions
    if (
      config.get("userModeExpert") === true &&
      !extraEnv?.SFDX_HARDIS_EXPERT_MODE &&
      registeredCmd.trimStart().startsWith("sf hardis")
    ) {
      cmd = `SFDX_HARDIS_EXPERT_MODE=true ${cmd}`;
    }
    if (extraEnv && typeof extraEnv === "object") {
      // Filter out secret env vars — they must never appear in the terminal
      const secretKeys = Object.keys(extraEnv).filter((k) =>
        SECRET_ENV_KEYS.has(k),
      );
      if (secretKeys.length > 0) {
        Logger.log(
          `Terminal mode: stripped secret env vars from command: ${secretKeys.join(", ")}`,
        );
      }
      const envPrefix = Object.entries(extraEnv)
        .filter(([k]) => !SECRET_ENV_KEYS.has(k))
        .map(([k, v]) => `${k}=${v}`)
        .join(" ");
      if (envPrefix) {
        cmd = `${envPrefix} ${cmd}`;
      }
    }
    const terminalShellPath = String(
      (terminal.creationOptions as vscode.TerminalOptions)?.shellPath || "",
    ).toLowerCase();
    if (
      terminal?.name?.toLowerCase().includes("powershell") ||
      terminalShellPath.includes("powershell") ||
      terminalShellPath.includes("pwsh")
    ) {
      cmd = cmd.replace(/ && /g, " ; ").replace(/echo y/g, "Write-Output 'y'");
    }
    // Send command to terminal
    terminal.sendText(cmd);
    // Mark as sent to terminal (for duplicate prevention)
    this.activeCommands.set(cmd, { type: "terminal", sentToTerminal: true });
    vscode.commands.executeCommand("workbench.action.terminal.scrollToBottom");
    // Remove from activeCommands after a delay (both the key registered by
    // preprocessAndValidateCommand and the possibly-mutated final command:
    // previously only the mutated key was deleted, so any env-prefixed command
    // stayed "active" forever and every re-run raised the duplicate warning)
    setTimeout(() => {
      this.activeCommands.delete(cmd);
      this.activeCommands.delete(registeredCmd);
    }, 3000);
  }

  /**
   * Creates a new terminal and adds it to the stack.
   */
  createNewTerminal() {
    const newTerminal = this.createHardisTerminal();
    if (!newTerminal) {
      return;
    }
    newTerminal.show(false);
    this.terminalStack.push(newTerminal);
    this.commandsInstance.terminalStack = this.terminalStack;
  }

  /**
   * The command-execution panel a Run again click asked to reuse, or null when
   * no panel has this id anymore (closed, or already given to a new run).
   */
  private findPanelToReuse(lwcId: string): LwcUiPanel | null {
    if (!lwcId.startsWith("s-command-execution-")) {
      return null;
    }
    try {
      return LwcPanelManager.getInstance().getPanel(lwcId);
    } catch {
      // Panel manager not initialized
      return null;
    }
  }

  /**
   * Whether a command-execution panel still hosts a run in progress: started
   * or running, with the process of that run still alive. A run with a final
   * status is over even while its process exits, and a run whose process is
   * gone is over even when its CLI crashed without reporting its end. When the
   * panel does not know the process of its run (panel opened by the CLI
   * itself), the status decides.
   */
  private isRunInProgress(panel: LwcUiPanel): boolean {
    if (
      panel.commandStatus !== "pending" &&
      panel.commandStatus !== "running"
    ) {
      return false;
    }
    if (!panel.commandRunId) {
      return true;
    }
    return [...this.activeCommands.values()].some(
      (active) => active.runId === panel.commandRunId,
    );
  }

  /**
   * Hands a finished command-execution panel over to the run Run again starts
   * in it. Re-keyed to the new provisional id, the panel is adopted by the
   * WebSocket server like a panel opened at click time. It drops the listeners
   * registered for the previous run and goes back to its "Starting" state. It
   * keeps its place and the focus: it is not revealed.
   */
  private reuseCommandPanel(
    panel: LwcUiPanel,
    lwcId: string,
    initData: any,
  ): LwcUiPanel {
    LwcPanelManager.getInstance().rekeyPanel(panel.getLwcId(), lwcId);
    panel.clearExistingOnMessageListeners();
    // The new CLI has not connected yet: its "Running" flip must happen again
    panel.cliConnected = false;
    panel.sendInitializationData(initData);
    return panel;
  }
}
