import { execFile } from "child_process";
import { ghExecutableCandidates } from "./githubCliCommands";

export type GitHubCliTokenResult =
  | { token: string; reason: null }
  | { token: null; reason: "notInstalled" | "notLoggedIn" | "failed" };

// gh answers instantly from its keyring: a longer wait means it is stuck on something else
const GH_TIMEOUT_MS = 15000;

// The token gh gave for each host, kept in memory for the window and never written anywhere. It
// is used until GitHub refuses it: then gh is asked again (refresh), as the login may have been
// refreshed or switched to another account in the meantime.
const cachedTokens = new Map<string, string>();
// Concurrent callers share the same gh call
const pendingReads = new Map<string, Promise<GitHubCliTokenResult>>();

/**
 * The token of the GitHub CLI (gh) for a host: the cached one, or the one gh gives when there is
 * none yet or when refresh is asked (GitHub refused the cached one).
 */
export async function getGitHubCliToken(
  host: string,
  options: {
    refresh?: boolean;
    // How gh is asked, replaced by the unit tests
    read?: (host: string) => Promise<GitHubCliTokenResult>;
  } = {},
): Promise<GitHubCliTokenResult> {
  const key = host.toLowerCase();
  const cached = cachedTokens.get(key);
  if (cached && !options.refresh) {
    return { token: cached, reason: null };
  }
  let pending = pendingReads.get(key);
  if (!pending) {
    const read = options.read || readGitHubCliToken;
    pending = read(host).finally(() => pendingReads.delete(key));
    pendingReads.set(key, pending);
  }
  const result = await pending;
  if (result.token) {
    cachedTokens.set(key, result.token);
  } else {
    cachedTokens.delete(key);
  }
  return result;
}

/** Forgets the cached token of a host (disconnection) */
export function forgetGitHubCliToken(host: string): void {
  cachedTokens.delete(host.toLowerCase());
}

/**
 * The token of the GitHub CLI (gh) for a host, the one `gh auth login --hostname <host>` stored.
 * gh does not create a token here: it hands out the OAuth token it already holds, with the scopes
 * of that login (repo, read:org...).
 *
 * The token variables gh would otherwise return instead of its own login are removed, and gh is
 * told never to prompt.
 */
export async function readGitHubCliToken(
  host: string,
): Promise<GitHubCliTokenResult> {
  const env: Record<string, string | undefined> = {
    ...process.env,
    GH_PROMPT_DISABLED: "1",
  };
  for (const name of [
    "GH_TOKEN",
    "GITHUB_TOKEN",
    "GH_ENTERPRISE_TOKEN",
    "GITHUB_ENTERPRISE_TOKEN",
    "GH_HOST",
  ]) {
    delete env[name];
  }
  for (const executable of ghExecutableCandidates()) {
    const result = await runGhAuthToken(executable, host, env);
    if (result.reason !== "notInstalled") {
      foundGhExecutable = executable;
      return result;
    }
  }
  foundGhExecutable = null;
  return { token: null, reason: "notInstalled" };
}

/**
 * The gh executable the last read found: "gh" when it is on the PATH, else its full path (a gh
 * installed after VS Code started). Null when gh was not found.
 */
export function getFoundGitHubCliExecutable(): string | null {
  return foundGhExecutable;
}

let foundGhExecutable: string | null = null;

function runGhAuthToken(
  executable: string,
  host: string,
  env: Record<string, string | undefined>,
): Promise<GitHubCliTokenResult> {
  return new Promise((resolve) => {
    try {
      execFile(
        executable,
        ["auth", "token", "--hostname", host],
        { env, timeout: GH_TIMEOUT_MS, windowsHide: true },
        (error, stdout, stderr) => {
          resolve(
            parseGitHubCliTokenOutput(
              error as (Error & { code?: number | string }) | null,
              String(stdout || ""),
              String(stderr || ""),
            ),
          );
        },
      );
    } catch {
      resolve({ token: null, reason: "notInstalled" });
    }
  });
}

/** What the output of `gh auth token --hostname <host>` means */
export function parseGitHubCliTokenOutput(
  error: (Error & { code?: number | string }) | null,
  stdout: string,
  stderr: string,
): GitHubCliTokenResult {
  if (error?.code === "ENOENT") {
    return { token: null, reason: "notInstalled" };
  }
  const token = stdout.trim();
  if (!error && token && !/\s/.test(token)) {
    return { token, reason: null };
  }
  return {
    token: null,
    reason: /not logged|no oauth token|gh auth login/i.test(stderr)
      ? "notLoggedIn"
      : "failed",
  };
}
