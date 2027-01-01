// Builds the manifest (list of commands and flags) of a linked sfdx-hardis plugin, started in the
// background by the extension: node build-linked-manifest.mjs <plugin root> <sf run.js> <folder>
// Without a manifest, the sf CLI imports every sfdx-hardis command at each launch (about 8 seconds).
// It is stored in the extension storage and never in the plugin folder, where the other tools that
// read it (documentation generation, a terminal of another program) could use an outdated one.
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { getStoredManifestPath } from "./linked-manifest.mjs";

const [root, sfRunJs, manifestDir] = process.argv.slice(2);
const target = getStoredManifestPath(root, manifestDir);
// A build that failed is not tried again after each command: only once the files change, or an hour later
const failure = `${target}.failed`;
const isRecent = (file) =>
  Date.now() - (fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0) <
  60 * 60 * 1000;

if (!fs.existsSync(target) && !isRecent(failure)) {
  try {
    os.setPriority(os.constants.priority.PRIORITY_BELOW_NORMAL);
  } catch {
    // Not allowed on this system: the build runs at the normal priority
  }
  globalThis.oclif = { enableAutoTranspile: false };
  // The oclif of the sf CLI itself, so the manifest is the one it would build
  const { Plugin } = createRequire(sfRunJs)("@oclif/core");
  const plugin = new Plugin({
    root,
    type: "link",
    ignoreManifest: true,
    // A command that cannot be loaded fails the build: no manifest rather than an incomplete one
    errorOnManifestCreate: true,
    respectNoCacheDefault: true,
  });
  fs.mkdirSync(manifestDir, { recursive: true });
  try {
    await preloadCommandBase();
    await plugin.load();
  } catch (error) {
    fs.writeFileSync(failure, String(error));
    throw error;
  }
  // Files compiled during the build: what was read is a mix of both versions, the next build stores it
  if (getStoredManifestPath(root, manifestDir) === target) {
    const temporary = `${target}.${process.pid}.tmp`;
    fs.writeFileSync(temporary, JSON.stringify(plugin.manifest));
    fs.renameSync(temporary, target);
    // Another VS Code window may build at the same time: its result and its temporary file are kept
    for (const name of fs.readdirSync(manifestDir)) {
      const file = path.join(manifestDir, name);
      if (
        name !== path.basename(target) &&
        !(name.endsWith(".tmp") && isRecent(file))
      ) {
        fs.rmSync(file, { force: true });
      }
    }
  }
}
// The commands just imported may keep timers or connections open
process.exit(0);

// oclif imports all the commands at once, which fails on Node 26.14 and later 26.x ("Cannot access
// 'default' before initialization") unless the package they all extend is already loaded
async function preloadCommandBase() {
  let entryPoint;
  try {
    entryPoint = createRequire(path.join(root, "package.json")).resolve(
      "@salesforce/sf-plugins-core",
    );
  } catch {
    return;
  }
  await import(pathToFileURL(entryPoint).href);
}
