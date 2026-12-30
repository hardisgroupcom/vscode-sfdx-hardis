import * as path from "path";

// Where the GitHub CLI can be downloaded, for every operating system
export const GITHUB_CLI_DOWNLOAD_URL = "https://cli.github.com/";

// A command typed in a VS Code terminal: PowerShell on Windows (its syntax is known whatever the
// default terminal of the user is), the default shell elsewhere
export interface GitHubCliTerminalCommand {
  shell: "powershell" | "default";
  command: string;
}

/**
 * Where gh is looked for: the PATH first, then the folders its installers use. A gh installed after
 * VS Code started is not on the PATH of VS Code yet, and must be found anyway to connect right
 * after the installation.
 */
export function ghExecutableCandidates(
  platform: string = process.platform,
  env: Record<string, string | undefined> = process.env,
): string[] {
  if (platform === "win32") {
    const folders = [
      env.ProgramFiles,
      env["ProgramFiles(x86)"],
      env.LOCALAPPDATA ? path.win32.join(env.LOCALAPPDATA, "Programs") : "",
    ].filter((folder): folder is string => !!folder);
    return [
      "gh",
      ...folders.map((folder) =>
        path.win32.join(folder, "GitHub CLI", "gh.exe"),
      ),
    ];
  }
  if (platform === "darwin") {
    return ["gh", "/opt/homebrew/bin/gh", "/usr/local/bin/gh"];
  }
  return [
    "gh",
    "/usr/bin/gh",
    "/usr/local/bin/gh",
    "/home/linuxbrew/.linuxbrew/bin/gh",
    "/snap/bin/gh",
  ];
}

/**
 * The command that logs gh in to a host in the browser (no token to copy), or null when the host
 * is not a plain host name: it comes from the git remote and is typed in a shell.
 */
export function githubCliLoginCommand(
  host: string,
  ghExecutable: string,
  platform: string = process.platform,
): GitHubCliTerminalCommand | null {
  if (!isPlainHost(host)) {
    return null;
  }
  const shell = platform === "win32" ? "powershell" : "default";
  return {
    shell,
    command: `${ghInvocation(ghExecutable, shell)} ${loginArguments(host)}`,
  };
}

/**
 * The command that installs gh then logs it in to a host, in one terminal: winget on Windows,
 * Homebrew on macOS when it is there. Null when the extension cannot install gh itself (Linux,
 * macOS without Homebrew): the download page is then the way.
 */
export function githubCliInstallAndLoginCommand(
  host: string,
  platform: string = process.platform,
  hasHomebrew = false,
): GitHubCliTerminalCommand | null {
  if (!isPlainHost(host)) {
    return null;
  }
  if (platform === "win32") {
    // The terminal keeps the PATH it started with: gh is called with its full path, the machine
    // one or the per-user one, whichever winget used. The exit code of winget is not trusted
    // (it fails when gh is already installed): gh logs in as soon as it is there.
    return {
      shell: "powershell",
      command:
        "winget install --id GitHub.cli --exact --source winget --accept-package-agreements --accept-source-agreements; " +
        '$gh = @("$env:ProgramFiles\\GitHub CLI\\gh.exe", "$env:LOCALAPPDATA\\Programs\\GitHub CLI\\gh.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1; ' +
        `if ($gh) { & $gh ${loginArguments(host)} }`,
    };
  }
  if (platform === "darwin" && hasHomebrew) {
    return {
      shell: "default",
      command: `brew install gh && gh ${loginArguments(host)}`,
    };
  }
  return null;
}

function loginArguments(host: string): string {
  return `auth login --hostname ${host} --web --git-protocol https`;
}

function ghInvocation(
  ghExecutable: string,
  shell: GitHubCliTerminalCommand["shell"],
): string {
  if (ghExecutable === "gh") {
    return "gh";
  }
  return shell === "powershell" ? `& "${ghExecutable}"` : `"${ghExecutable}"`;
}

function isPlainHost(host: string): boolean {
  return /^[A-Za-z0-9.-]+(:\d+)?$/.test(host || "");
}
