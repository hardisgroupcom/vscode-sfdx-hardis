import { ChildProcess, exec, execFile } from "child_process";
import * as fs from "fs";
import { findExecutable } from "../../executableUtils";
import {
  isPlainTarget,
  ProviderCli,
  providerCliInstallPaths,
  ProviderCliOutput,
  ProviderCliTarget,
  ProviderCliToken,
} from "./providerCliCommands";

export type ProviderCliTokenResult =
  | (ProviderCliToken & { reason: null })
  | { token: null; reason: "notInstalled" | "notLoggedIn" | "failed" };

// az, the slowest, answers in 2 or 3 seconds: a longer wait means it is stuck on something else
const CLI_TIMEOUT_MS = 20000;
// glab and az give a new token only during the last 5 minutes of the one they keep
const RENEW_BEFORE_EXPIRY_MS = 4 * 60 * 1000;

// The token each tool gave for each target, kept in memory for the window and never written
// anywhere. It is used until it is about to expire, or until the provider refuses it: the login may
// have been refreshed or switched to another account in the meantime.
const cachedTokens = new Map<string, ProviderCliToken>();
// Concurrent callers share the same call
const pendingReads = new Map<string, Promise<ProviderCliTokenResult>>();

/**
 * The token of the login a provider tool has for a target: the cached one, or the one the tool
 * gives when there is none yet, when it is about to expire, or when refresh is asked (the provider
 * refused the cached one).
 */
export async function getProviderCliToken(
  cli: ProviderCli,
  target: ProviderCliTarget,
  options: {
    refresh?: boolean;
    // How the tool is asked, replaced by the unit tests
    read?: typeof readProviderCliToken;
  } = {},
): Promise<ProviderCliTokenResult> {
  const key = cacheKey(cli, target);
  const cached = cachedTokens.get(key);
  if (
    cached &&
    !options.refresh &&
    (cached.expiresAt === null ||
      Date.now() < cached.expiresAt - RENEW_BEFORE_EXPIRY_MS)
  ) {
    return { ...cached, reason: null };
  }
  let pending = pendingReads.get(key);
  if (!pending) {
    const read = options.read || readProviderCliToken;
    pending = read(cli, target).finally(() => pendingReads.delete(key));
    pendingReads.set(key, pending);
  }
  const result = await pending;
  if (result.token) {
    cachedTokens.set(key, {
      token: result.token,
      expiresAt: result.expiresAt,
    });
  } else {
    cachedTokens.delete(key);
  }
  return result;
}

/** The token last given for a target, whatever its age, without asking the tool */
export function getCachedProviderCliToken(
  cli: ProviderCli,
  target: ProviderCliTarget,
): string | null {
  return cachedTokens.get(cacheKey(cli, target))?.token || null;
}

/** Forgets the cached token of a target (disconnection) */
export function forgetProviderCliToken(
  cli: ProviderCli,
  target: ProviderCliTarget,
): void {
  cachedTokens.delete(cacheKey(cli, target));
}

/**
 * The executable of a tool: its name when it is on the PATH, else its full path (installed after
 * VS Code started). Null when it is not installed.
 */
export async function findProviderCli(
  cli: ProviderCli,
): Promise<{ name: string; path: string } | null> {
  try {
    return { name: cli.executable, path: await findExecutable(cli.executable) };
  } catch {
    const installed = providerCliInstallPaths(cli).find((candidate) =>
      fs.existsSync(candidate),
    );
    return installed ? { name: installed, path: installed } : null;
  }
}

/** What the output of a tool asked for its token means */
export function parseProviderCliOutput(
  cli: ProviderCli,
  output: ProviderCliOutput,
): ProviderCliTokenResult {
  const token = cli.parseToken(output);
  if (token) {
    return { ...token, reason: null };
  }
  return {
    token: null,
    reason: cli.notLoggedInPattern.test(`${output.stdout}\n${output.stderr}`)
      ? "notLoggedIn"
      : "failed",
  };
}

// Asks the tool for its token. The output holds a secret: it is never logged nor displayed.
async function readProviderCliToken(
  cli: ProviderCli,
  target: ProviderCliTarget,
): Promise<ProviderCliTokenResult> {
  if (!isPlainTarget(target)) {
    return { token: null, reason: "failed" };
  }
  const found = await findProviderCli(cli);
  if (!found) {
    return { token: null, reason: "notInstalled" };
  }
  const env: Record<string, string | undefined> = {
    ...process.env,
    ...cli.env,
  };
  for (const name of cli.ignoredEnvVars) {
    delete env[name];
  }
  return parseProviderCliOutput(
    cli,
    await runProviderCli(found.path, cli.tokenArguments(target), env),
  );
}

function runProviderCli(
  executable: string,
  args: string[],
  env: Record<string, string | undefined>,
): Promise<ProviderCliOutput> {
  return new Promise((resolve) => {
    const options = { env, timeout: CLI_TIMEOUT_MS, windowsHide: true };
    const done = (error: Error | null, stdout: string, stderr: string) =>
      resolve({ succeeded: !error, stdout, stderr });
    try {
      // Node refuses to start a .cmd file (az on Windows) without a shell. The arguments are the
      // constants of the tool and a target that carries no shell syntax.
      const child: ChildProcess = /\.(cmd|bat)$/i.test(executable)
        ? exec(`"${executable}" ${args.join(" ")}`, options, done)
        : execFile(executable, args, options, done);
      // No question can be asked: there is nobody to answer
      child.stdin?.end();
    } catch {
      resolve({ succeeded: false, stdout: "", stderr: "" });
    }
  });
}

function cacheKey(cli: ProviderCli, target: ProviderCliTarget): string {
  return `${cli.executable}|${target.host.toLowerCase()}|${target.tenant || ""}`;
}
