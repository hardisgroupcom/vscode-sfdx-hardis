import * as path from "path";
import { getAccessTokenExpiresAt } from "../../providerCredentials";

// What a login is for: the host of the repository, and the Microsoft Entra tenant of the
// organization when the provider has one
export interface ProviderCliTarget {
  host: string;
  tenant?: string;
}

/**
 * The command line tool of a git provider (gh, glab, az), whose login can connect the extension.
 * One file per tool describes it (githubCli, gitlabCli, azureCli): nothing else names a provider.
 */
export interface ProviderCli {
  // Name of the executable, also shown to the user
  executable: string;
  // Brand names, not translated
  name: string;
  company: string;
  downloadUrl: string;
  wingetId: string;
  brewFormula: string;
  // Where the Windows installers put it, under Program Files or the per-user programs folder
  windowsPath: string;
  // The login page asks for a one-time code displayed in the terminal
  asksOneTimeCode: boolean;
  loginArguments: (target: ProviderCliTarget) => string;
  tokenArguments: (target: ProviderCliTarget) => string[];
  // Variables the tool would otherwise answer with, instead of its own login
  ignoredEnvVars: string[];
  env: Record<string, string>;
  // The token in the output of tokenArguments, null when there is none that can be used
  parseToken: (output: ProviderCliOutput) => ProviderCliToken | null;
  notLoggedInPattern: RegExp;
}

export interface ProviderCliToken {
  token: string;
  // Milliseconds since epoch, null when it is not known: the token is kept until it is refused
  expiresAt: number | null;
}

export interface ProviderCliOutput {
  succeeded: boolean;
  stdout: string;
  stderr: string;
}

// A command typed in a VS Code terminal: PowerShell on Windows (its syntax is known whatever the
// default terminal of the user is), the default shell elsewhere
export interface ProviderCliTerminalCommand {
  shell: "powershell" | "default";
  command: string;
}

/**
 * Where a tool is looked for when it is not on the PATH: the folders its installers use. A tool
 * installed after VS Code started is not on the PATH of VS Code yet, and must be found anyway to
 * connect right after the installation.
 */
export function providerCliInstallPaths(
  cli: ProviderCli,
  platform: string = process.platform,
  env: Record<string, string | undefined> = process.env,
): string[] {
  if (platform === "win32") {
    return [
      env.ProgramFiles,
      env["ProgramFiles(x86)"],
      env.LOCALAPPDATA ? path.win32.join(env.LOCALAPPDATA, "Programs") : "",
    ]
      .filter((folder): folder is string => !!folder)
      .map((folder) => path.win32.join(folder, cli.windowsPath));
  }
  const folders =
    platform === "darwin"
      ? ["/opt/homebrew/bin", "/usr/local/bin"]
      : [
          "/usr/bin",
          "/usr/local/bin",
          "/home/linuxbrew/.linuxbrew/bin",
          "/snap/bin",
        ];
  return folders.map((folder) => `${folder}/${cli.executable}`);
}

/**
 * The command that logs a tool in, or null when the host or the tenant is not a plain value: they
 * come from the git remote and from the server, and are typed in a shell.
 */
export function providerCliLoginCommand(
  cli: ProviderCli,
  target: ProviderCliTarget,
  executable: string,
  platform: string = process.platform,
): ProviderCliTerminalCommand | null {
  if (!isPlainTarget(target)) {
    return null;
  }
  const shell = platform === "win32" ? "powershell" : "default";
  return {
    shell,
    command: `${invocation(cli, executable, shell)} ${cli.loginArguments(target)}`,
  };
}

/**
 * The command that installs a tool then logs it in, in one terminal: winget on Windows, Homebrew
 * on macOS when it is there. Null when the extension cannot install it itself (Linux, macOS
 * without Homebrew): the download page is then the way.
 */
export function providerCliInstallAndLoginCommand(
  cli: ProviderCli,
  target: ProviderCliTarget,
  platform: string = process.platform,
  hasHomebrew = false,
): ProviderCliTerminalCommand | null {
  if (!isPlainTarget(target)) {
    return null;
  }
  if (platform === "win32") {
    // The terminal keeps the PATH it started with: the tool is called with its full path, one of
    // the folders of providerCliInstallPaths, whichever winget used. The exit code of winget is not
    // trusted (it fails when the tool is already installed): the login starts as soon as it is there.
    return {
      shell: "powershell",
      command:
        `winget install --id ${cli.wingetId} --exact --source winget --accept-package-agreements --accept-source-agreements; ` +
        `$cli = @("$env:ProgramFiles\\${cli.windowsPath}", "\${env:ProgramFiles(x86)}\\${cli.windowsPath}", "$env:LOCALAPPDATA\\Programs\\${cli.windowsPath}") | Where-Object { Test-Path $_ } | Select-Object -First 1; ` +
        `if ($cli) { & $cli ${cli.loginArguments(target)} }`,
    };
  }
  if (platform === "darwin" && hasHomebrew) {
    return {
      shell: "default",
      command: `brew install ${cli.brewFormula} && ${cli.executable} ${cli.loginArguments(target)}`,
    };
  }
  return null;
}

/** The token of a command that prints it alone: a message is never taken for a token */
export function parseSingleToken(
  output: ProviderCliOutput,
): ProviderCliToken | null {
  const token = output.stdout.trim();
  return output.succeeded && token && !/\s/.test(token)
    ? { token, expiresAt: getAccessTokenExpiresAt(token) }
    : null;
}

/** The values of a target come from the git remote and the server: none may carry shell syntax */
export function isPlainTarget(target: ProviderCliTarget): boolean {
  return (
    /^[A-Za-z0-9.-]+(:\d+)?$/.test(target.host || "") &&
    (target.tenant === undefined || /^[0-9a-f-]{36}$/i.test(target.tenant))
  );
}

function invocation(
  cli: ProviderCli,
  executable: string,
  shell: ProviderCliTerminalCommand["shell"],
): string {
  if (executable === cli.executable) {
    return executable;
  }
  return shell === "powershell" ? `& "${executable}"` : `"${executable}"`;
}
