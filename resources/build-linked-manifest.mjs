// Builds the manifest (list of commands and flags) of a linked sfdx-hardis plugin, started in the
// background by the extension: node build-linked-manifest.mjs <plugin root> <sf run.js> <folder>
// Without a manifest, the sf CLI imports every sfdx-hardis command at each launch (about 8 seconds).
// It is stored in the extension storage and never in the plugin folder, where the other tools that
// read it (documentation generation, a terminal of another program) could use an outdated one.
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { getStoredManifestPath } from "./linked-manifest.mjs";

const [root, sfRunJs, manifestDir] = process.argv.slice(2);
const target = getStoredManifestPath(root, manifestDir);
if (!fs.existsSync(target)) {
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
  await plugin.load();
  // Files compiled during the build: what was read is a mix of both versions, the next build stores it
  if (getStoredManifestPath(root, manifestDir) === target) {
    fs.mkdirSync(manifestDir, { recursive: true });
    const outdated = fs
      .readdirSync(manifestDir)
      .filter((file) => /\.(json|tmp)$/.test(file));
    const temporary = `${target}.${process.pid}.tmp`;
    fs.writeFileSync(temporary, JSON.stringify(plugin.manifest));
    fs.renameSync(temporary, target);
    for (const file of outdated) {
      fs.rmSync(path.join(manifestDir, file), { force: true });
    }
  }
}
// The commands just imported may keep timers or connections open
process.exit(0);
