import * as fs from "fs";
import * as vscode from "vscode";
import { t } from "../../../i18n/i18n";
import { Logger } from "../../../logger";
import { isPipelineConfigured } from "../../pipeline/sfdxHardisConfig";
import {
  ProviderCli,
  providerCliInstallAndLoginCommand,
  providerCliLoginCommand,
  ProviderCliTarget,
  ProviderCliTerminalCommand,
} from "./providerCliCommands";
import {
  findProviderCli,
  getCachedProviderCliToken,
  getProviderCliToken,
} from "./providerCliToken";

// How often the extension looks whether the login typed in the terminal is done
const LOGIN_POLL_INTERVAL_MS = 3000;
const LOGIN_TIMEOUT_MS = 10 * 60 * 1000;
const INSTALL_AND_LOGIN_TIMEOUT_MS = 20 * 60 * 1000;

/** The choice of a sign-in dialog that uses the login of a tool, or installs it when missing */
export async function providerCliChoiceLabel(
  cli: ProviderCli,
): Promise<string> {
  return (await findProviderCli(cli))
    ? t("gitAuthCli", labelVariables(cli))
    : t("gitAuthCliInstall", labelVariables(cli));
}

/**
 * Makes sure a tool has a login for a target, telling that it is being checked: uses the one it
 * has, else guides the user to log in, and to install the tool first when it is missing. A tool
 * that gave no usable answer (too old, no network) is told first: a login may not fix it. False
 * when the user gave up.
 */
export async function ensureProviderCliLogin(
  cli: ProviderCli,
  target: ProviderCliTarget,
): Promise<boolean> {
  const current = await vscode.window.withProgress(
    {
      location: vscode.ProgressLocation.Notification,
      title: t("providerCliCheckingLogin", labelVariables(cli)),
    },
    () => getProviderCliToken(cli, target, { refresh: true }),
  );
  if (current.token) {
    return true;
  }
  if (current.reason === "failed") {
    const loginLabel = t("providerCliLogInAgain");
    const action = await vscode.window.showWarningMessage(
      t("providerCliNoUsableAnswer", labelVariables(cli)),
      loginLabel,
    );
    if (action !== loginLabel) {
      return false;
    }
  }
  return await loginWithProviderCli(cli, target);
}

/**
 * Logs a tool in from a terminal (the user confirms in the browser it opens), after having
 * installed it when it is missing. True as soon as the login is there.
 * @param refusedToken the token the provider just refused, which is not a new login
 */
export async function loginWithProviderCli(
  cli: ProviderCli,
  target: ProviderCliTarget,
  refusedToken: string | null = null,
): Promise<boolean> {
  const found = await findProviderCli(cli);
  if (!found) {
    return await installProviderCliAndLogin(cli, target);
  }
  const command = providerCliLoginCommand(cli, target, found.name);
  if (!command) {
    return false;
  }
  openTerminal(cli, command);
  return await waitForLogin(cli, target, LOGIN_TIMEOUT_MS, refusedToken);
}

/**
 * The token of the tool the provider is connected with, for its initialization. When there is no
 * login any more, offers to log in again, and connects afterwards.
 */
export async function getProviderCliTokenOrWarn(
  cli: ProviderCli,
  target: ProviderCliTarget,
  connect: () => Promise<boolean>,
): Promise<string | null> {
  const result = await getProviderCliToken(cli, target);
  if (!result.token) {
    Logger.log(`No ${cli.name} token for ${target.host}: ${result.reason}`);
    // "failed" (timed out, or answered something else) does not mean the login is gone
    if (result.reason !== "failed") {
      void warnNoValidProviderCliLogin(cli, target, connect);
    }
  }
  return result.token;
}

/** The login of a tool is gone or refused: offers to log in again right from the warning */
export async function warnNoValidProviderCliLogin(
  cli: ProviderCli,
  target: ProviderCliTarget,
  connect: () => Promise<boolean>,
): Promise<void> {
  const refusedToken = getCachedProviderCliToken(cli, target);
  // The choice of the tool is remembered for the whole host: like the other sign-in prompts, say
  // nothing in a project that defines no sfdx-hardis pipeline
  if (!(await isPipelineConfigured())) {
    Logger.log(
      `No valid ${cli.name} login for ${target.host}, but this project does not define an sfdx-hardis pipeline: not prompting to log in again`,
    );
    return;
  }
  const loginLabel = t("providerCliLogInAgain");
  const action = await vscode.window.showWarningMessage(
    t("providerCliNoValidLogin", {
      ...labelVariables(cli),
      host: target.host,
    }),
    loginLabel,
  );
  if (
    action === loginLabel &&
    (await loginWithProviderCli(cli, target, refusedToken)) &&
    (await connect())
  ) {
    await vscode.commands.executeCommand("vscode-sfdx-hardis.showPipeline");
  }
}

/**
 * The tool is not installed: says what it is for and how to get it, then installs it and logs it
 * in from a terminal when the extension can (winget, Homebrew), or opens its download page.
 */
async function installProviderCliAndLogin(
  cli: ProviderCli,
  target: ProviderCliTarget,
): Promise<boolean> {
  const command = providerCliInstallAndLoginCommand(
    cli,
    target,
    process.platform,
    process.platform === "darwin" && hasHomebrew(),
  );
  const variables = { ...labelVariables(cli), host: target.host };
  const installLabel = t("providerCliInstallInTerminal");
  const downloadLabel = t("providerCliOpenDownloadPage");
  const installDetail = cli.asksOneTimeCode
    ? `${t("providerCliInstallDetail", variables)} ${t("providerCliInstallCodeSteps")}`
    : t("providerCliInstallDetail", variables);
  const choice = await vscode.window.showInformationMessage(
    t("providerCliInstallTitle", variables),
    {
      modal: true,
      detail: command
        ? installDetail
        : t("providerCliInstallDetailDownload", variables),
    },
    ...(command ? [installLabel] : []),
    downloadLabel,
  );
  if (choice === installLabel && command) {
    openTerminal(cli, command);
    return await waitForLogin(cli, target, INSTALL_AND_LOGIN_TIMEOUT_MS);
  }
  if (choice === downloadLabel) {
    await vscode.env.openExternal(vscode.Uri.parse(cli.downloadUrl));
    vscode.window.showInformationMessage(
      t("providerCliDownloadThenConnect", variables),
    );
  }
  return false;
}

// Opens a VS Code terminal and types a command in it, for the user to follow
function openTerminal(
  cli: ProviderCli,
  command: ProviderCliTerminalCommand,
): void {
  const terminal = vscode.window.createTerminal({
    name: t("providerCliTerminalName", labelVariables(cli)),
    shellPath: command.shell === "powershell" ? "powershell.exe" : undefined,
  });
  terminal.show();
  terminal.sendText(command.command, true);
}

// Waits for the login while the user follows the terminal (and the browser the tool opens), with
// a notification that can be cancelled
async function waitForLogin(
  cli: ProviderCli,
  target: ProviderCliTarget,
  timeoutMs: number,
  refusedToken: string | null = null,
): Promise<boolean> {
  const loggedIn = await vscode.window.withProgress(
    {
      location: vscode.ProgressLocation.Notification,
      title: t(
        cli.asksOneTimeCode
          ? "providerCliWaitingForLoginWithCode"
          : "providerCliWaitingForLogin",
        { host: target.host },
      ),
      cancellable: true,
    },
    async (_progress, cancellation) => {
      const end = Date.now() + timeoutMs;
      while (Date.now() < end && !cancellation.isCancellationRequested) {
        const { token } = await getProviderCliToken(cli, target, {
          refresh: true,
        });
        if (token && token !== refusedToken) {
          return true;
        }
        await new Promise((resolve) =>
          setTimeout(resolve, LOGIN_POLL_INTERVAL_MS),
        );
      }
      return false;
    },
  );
  if (!loggedIn) {
    vscode.window.showInformationMessage(
      t("providerCliLoginNotFinished", labelVariables(cli)),
    );
  }
  return loggedIn;
}

function labelVariables(cli: ProviderCli) {
  return { cliName: cli.name, cli: cli.executable, company: cli.company };
}

// Whether Homebrew is installed, which lets the extension install a tool on macOS
function hasHomebrew(): boolean {
  return ["/opt/homebrew/bin/brew", "/usr/local/bin/brew"].some((brew) =>
    fs.existsSync(brew),
  );
}
