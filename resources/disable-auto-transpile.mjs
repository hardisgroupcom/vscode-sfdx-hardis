// Preloaded via NODE_OPTIONS --import into the sf CLI processes started by the
// extension when the sfdx-hardis plugin is linked (sf plugins link).
// oclif always auto-transpiles a linked plugin from its TypeScript sources at
// every command (several seconds per run, and the transpilation starves the
// event loop, delaying the WebSocket exchanges with this extension). Setting
// this flag makes oclif load the plugin's compiled lib folder instead, like an
// installed plugin - the sfdx-hardis contribution flow keeps lib fresh with
// `tsc --watch`. See the "linkedSfdxHardisAutoTranspile" extension setting.
import fs from "node:fs";
import path from "node:path";

globalThis.oclif = { enableAutoTranspile: false };

// oclif also imports every command of a plugin that has no oclif.manifest.json, which a linked
// plugin never has. When it looks for that file, it gets the one built in the background by
// build-linked-manifest.mjs, if it is still up to date. In any other case nothing changes: oclif
// gets its "file not found" and imports the commands.
// Every node process started by the command loads this script too: nothing is read before oclif asks.
const parameters = new URL(import.meta.url).searchParams;
const root = parameters.get("root");
const manifestDir = parameters.get("manifests");

if (root && manifestDir) {
  const normalize = (file) =>
    process.platform === "win32"
      ? path.resolve(file).toLowerCase()
      : path.resolve(file);
  const manifestPath = normalize(path.join(root, "oclif.manifest.json"));
  const readFile = fs.promises.readFile;
  const readManifest = async (file, options) => {
    try {
      return await readFile(file, options);
    } catch (error) {
      try {
        const { getStoredManifestPath } = await import("./linked-manifest.mjs");
        const content = await readFile(
          getStoredManifestPath(root, manifestDir),
          "utf8",
        );
        JSON.parse(content);
        return content;
      } catch {
        throw error;
      }
    }
  };
  fs.promises.readFile = function (file, options) {
    return typeof file === "string" &&
      file.endsWith("oclif.manifest.json") &&
      normalize(file) === manifestPath
      ? readManifest(file, options)
      : readFile.call(this, file, options);
  };
}
