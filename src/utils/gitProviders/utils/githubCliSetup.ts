import * as fs from "fs";
import * as vscode from "vscode";
import { t } from "../../../i18n/i18n";
import { GitHubCliTerminalCommand } from "./githubCliCommands";
import { getGitHubCliToken } from "./githubCliToken";

// How often the extension looks whether the login typed in the terminal is done
const LOGIN_POLL_INTERVAL_MS = 3000;

/** Opens a VS Code terminal and types a GitHub CLI command in it, for the user to follow */
export function openGitHubCliTerminal(command: GitHubCliTerminalCommand): void {
  const terminal = vscode.window.createTerminal({
    name: t("githubCliTerminalName"),
    shellPath: command.shell === "powershell" ? "powershell.exe" : undefined,
  });
  terminal.show();
  terminal.sendText(command.command, true);
}

/**
 * Waits for gh to have a login for a host, while the user follows the terminal (and the browser
 * gh opens), with a notification that can be cancelled. True as soon as the login is there, false
 * when it was cancelled or not done in time.
 */
export async function waitForGitHubCliLogin(
  host: string,
  timeoutMs: number,
): Promise<boolean> {
  return await vscode.window.withProgress(
    {
      location: vscode.ProgressLocation.Notification,
      title: t("githubCliWaitingForLogin", { host }),
      cancellable: true,
    },
    async (_progress, cancellation) => {
      const end = Date.now() + timeoutMs;
      while (Date.now() < end && !cancellation.isCancellationRequested) {
        if ((await getGitHubCliToken(host, { refresh: true })).token) {
          return true;
        }
        await new Promise((resolve) =>
          setTimeout(resolve, LOGIN_POLL_INTERVAL_MS),
        );
      }
      return false;
    },
  );
}

/** Whether Homebrew is installed, which lets the extension install gh on macOS */
export function hasHomebrew(): boolean {
  return ["/opt/homebrew/bin/brew", "/usr/local/bin/brew"].some((brew) =>
    fs.existsSync(brew),
  );
}
