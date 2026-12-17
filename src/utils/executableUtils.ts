import * as fs from "fs";
import * as path from "path";

// Tiny local replacement for the "which" dependency.
// Scans process.env.PATH for the first matching executable, applying the
// PATHEXT extensions on Windows (case-insensitively), and rejects when not found,
// matching node-which's default (non-nothrow) behavior.

const DEFAULT_WIN32_PATHEXT = ".COM;.EXE;.BAT;.CMD";

function isExecutableFile(candidatePath: string): boolean {
  try {
    if (!fs.statSync(candidatePath).isFile()) {
      return false;
    }
  } catch {
    return false;
  }
  // On POSIX, matching "which"/"isexe" behavior, the file must also have an
  // executable permission bit. On Windows, file existence with a PATHEXT
  // extension is enough (there is no executable permission bit).
  if (process.platform === "win32") {
    return true;
  }
  try {
    fs.accessSync(candidatePath, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function stripSurroundingQuotes(dir: string): string {
  if (
    process.platform === "win32" &&
    dir.length >= 2 &&
    dir.startsWith('"') &&
    dir.endsWith('"')
  ) {
    return dir.slice(1, -1);
  }
  return dir;
}

// Session-level memoization: the PATH scan below performs hundreds of
// synchronous stat calls (PATH entries x PATHEXT on Windows) and executables
// do not move during a VS Code session.
const FOUND_EXECUTABLES: Map<string, string> = new Map();

export async function findExecutable(name: string): Promise<string> {
  const memoized = FOUND_EXECUTABLES.get(name);
  // One stat to drop an install removed since (the several Salesforce CLI
  // installs warning tells the user to uninstall the extra ones)
  if (memoized && isExecutableFile(memoized)) {
    return memoized;
  }
  const [first] = listExecutablesSync(name, true);
  if (!first) {
    throw new Error(`not found: ${name}`);
  }
  FOUND_EXECUTABLES.set(name, first);
  return first;
}

/**
 * Every install of an executable found in the PATH, in PATH order. Entries
 * that lead to the same file once links are followed count once (macOS:
 * /usr/local/bin/sf links to /usr/local/sf/bin/sf, and both folders can be in
 * the PATH). Empty when there is none.
 *
 * Not memoized: the user is told to uninstall the extra installs, and the next
 * check must see that they are gone without restarting VS Code.
 */
export async function findAllExecutables(name: string): Promise<string[]> {
  const seenRealPaths = new Set<string>();
  const result: string[] = [];
  for (const candidate of listExecutablesSync(name, false)) {
    // The native call also expands Windows 8.3 short names, so a folder in the
    // PATH under both its long and its short name counts once
    let realPath: string;
    try {
      realPath = fs.realpathSync.native(candidate);
    } catch {
      realPath = resolveRealPath(candidate);
    }
    const key =
      process.platform === "win32" ? realPath.toLowerCase() : realPath;
    if (!seenRealPaths.has(key)) {
      seenRealPaths.add(key);
      result.push(candidate);
    }
  }
  return result;
}

/**
 * The path a file really is at, links followed, or the path itself when it
 * cannot be resolved (missing file, broken link, no permission).
 */
export function resolveRealPath(filePath: string): string {
  try {
    return fs.realpathSync(filePath);
  } catch {
    return filePath;
  }
}

// Scans the PATH for the executable: one match per folder (on Windows, the first
// PATHEXT extension that exists), stopping at the first one when firstOnly is set
function listExecutablesSync(name: string, firstOnly: boolean): string[] {
  const pathDirs = (process.env.PATH || process.env.Path || "")
    .split(path.delimiter)
    .map(stripSurroundingQuotes);
  const isWindows = process.platform === "win32";
  // On Windows, an already-qualified name (with a known extension) is checked as-is;
  // otherwise every extension in PATHEXT is tried.
  const extensions = isWindows
    ? (process.env.PATHEXT || DEFAULT_WIN32_PATHEXT)
        .split(path.delimiter)
        .filter((ext) => ext.length > 0)
    : [""];
  const found: string[] = [];

  for (const dir of pathDirs) {
    if (!dir) {
      continue;
    }
    const candidates =
      isWindows && path.extname(name) !== ""
        ? [path.join(dir, name)]
        : extensions.map((ext) => path.join(dir, `${name}${ext}`));
    const match = candidates.find((candidatePath) =>
      isExecutableFile(candidatePath),
    );
    if (match) {
      found.push(match);
      if (firstOnly) {
        break;
      }
    }
  }
  return found;
}

/**
 * Walks up from the folder of an executable (symlinks resolved) and returns
 * the first candidate path, among those proposed for each ancestor folder,
 * that `accept` validates. Used to locate files of the Salesforce CLI install
 * from the `sf` executable of the PATH.
 */
export function findUpwardsFromExecutable(
  executablePath: string,
  candidatesForDir: (dir: string) => string[],
  accept: (candidate: string) => boolean,
): string | null {
  let dir = path.dirname(resolveRealPath(executablePath));
  const visited = new Set<string>();
  while (!visited.has(dir)) {
    visited.add(dir);
    for (const candidate of candidatesForDir(dir)) {
      if (accept(candidate)) {
        return candidate;
      }
    }
    const parent = path.dirname(dir);
    if (parent === dir) {
      break;
    }
    dir = parent;
  }
  return null;
}

/**
 * Where the worker bundle really is.
 *
 * webpack writes it as `out/worker.js`, next to the extension bundle, and the
 * code that loads it used to resolve it as `__dirname/worker.js`. That is right
 * for the bundle, whose `__dirname` is `out`, and wrong for a tsc build, where
 * this module lives in `out/utils` and the same expression points at
 * `out/utils/worker.js`, which nothing ever writes. Both builds write
 * `out/extension.js`, so whichever of `yarn dev` and `yarn compile` runs last
 * decides which one VS Code loads, and a tsc-last build lost the worker without
 * saying anything but a log line: every command then spawned its own CLI.
 *
 * Returns the path, or null when there is genuinely no worker to run.
 */
export function findWorkerScript(fromDir: string): string | null {
  for (const candidate of [
    path.join(fromDir, "worker.js"),
    path.join(fromDir, "..", "worker.js"),
  ]) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}
