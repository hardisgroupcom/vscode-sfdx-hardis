// The stored manifest of a linked sfdx-hardis plugin (sf plugins link), shared by the script that
// builds it (build-linked-manifest.mjs) and the preload that serves it (disable-auto-transpile.mjs).
// Its file name is the signature of the files it was built from: as soon as one of them changes, the
// stored manifest is not found any more, so a command never runs with an outdated one.
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

// What the description of the commands comes from: the compiled code and the messages
const SOURCE_FOLDERS = ["lib", "messages"];

export function getStoredManifestPath(root, manifestDir) {
  const hash = createHash("sha256");
  const addFile = (file) => {
    const stats = fs.statSync(file);
    hash.update(`${file}|${stats.mtimeMs}|${stats.size}\n`);
  };
  addFile(path.join(root, "package.json"));
  for (const folder of SOURCE_FOLDERS) {
    const files = fs
      .readdirSync(path.join(root, folder), { recursive: true })
      .map(String)
      .filter((file) => /\.(js|json|md)$/.test(file))
      .sort();
    for (const file of files) {
      addFile(path.join(root, folder, file));
    }
  }
  return path.join(manifestDir, `${hash.digest("hex").slice(0, 32)}.json`);
}
