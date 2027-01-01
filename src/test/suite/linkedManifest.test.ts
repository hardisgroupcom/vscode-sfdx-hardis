import * as assert from "assert";
import { spawnSync } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { pathToFileURL } from "url";

const RESOURCES = path.join(__dirname, "..", "..", "..", "resources");

// A linked plugin, and a sf CLI whose oclif describes the commands found in lib/commands.json
function createFixture() {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "linked-manifest-"));
  const root = path.join(folder, "my plugin");
  const write = (file: string, content: string) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  };
  write(path.join(root, "package.json"), `{"version":"1.0.0"}`);
  write(path.join(root, "messages", "org.md"), "# summary");
  write(path.join(root, "lib", "commands.json"), `{"hardis:one":{}}`);
  const runJs = path.join(folder, "cli", "bin", "run.js");
  write(runJs, "");
  write(
    path.join(folder, "cli", "node_modules", "@oclif", "core", "index.js"),
    `const fs = require("fs"); const path = require("path");
     exports.Plugin = class {
       constructor(options) { this.options = options; }
       async load() {
         const file = path.join(this.options.root, "lib", "commands.json");
         const commands = JSON.parse(fs.readFileSync(file, "utf8"));
         if (commands.broken) { throw new Error("command that cannot be loaded"); }
         if (process.env.TOUCH) { fs.writeFileSync(file, '{"changed during the build":1}'); }
         this.manifest = { version: "1.0.0", commands };
       }
     };`,
  );
  return { folder, root, runJs, manifests: path.join(folder, "manifests") };
}

type Fixture = ReturnType<typeof createFixture>;

function build(fixture: Fixture, env: Record<string, string> = {}) {
  return spawnSync(
    "node",
    [
      path.join(RESOURCES, "build-linked-manifest.mjs"),
      fixture.root,
      fixture.runJs,
      fixture.manifests,
    ],
    { encoding: "utf8", env: { ...process.env, ...env } },
  );
}

function storedManifests(fixture: Fixture): string[] {
  return fs.existsSync(fixture.manifests)
    ? fs.readdirSync(fixture.manifests)
    : [];
}

// Reads a file the way oclif does, in a process started with the preload
function readWithPreload(
  fixture: Fixture,
  file = path.join(fixture.root, "oclif.manifest.json"),
  withManifests = true,
): string {
  const preload = pathToFileURL(
    path.join(RESOURCES, "disable-auto-transpile.mjs"),
  );
  if (withManifests) {
    preload.searchParams.set("root", fixture.root);
    preload.searchParams.set("manifests", fixture.manifests);
  }
  const result = spawnSync(
    "node",
    [
      "-e",
      `if (globalThis.oclif.enableAutoTranspile !== false) { throw new Error("no preload"); }
       require("node:fs/promises").readFile(process.argv[1], "utf8").then((c) => console.log(c), (e) => console.log(e.code));`,
      file,
    ],
    {
      encoding: "utf8",
      env: { ...process.env, NODE_OPTIONS: `--import ${preload.href}` },
    },
  );
  assert.strictEqual(result.status, 0, result.stderr);
  return result.stdout.trim();
}

suite("linkedManifest Test Suite", function () {
  this.timeout(60000);
  let fixture: Fixture;
  setup(() => {
    fixture = createFixture();
  });
  teardown(() => {
    fs.rmSync(fixture.folder, { recursive: true, force: true });
  });

  test("the manifest is served once built, and never written in the plugin", () => {
    assert.strictEqual(readWithPreload(fixture), "ENOENT");
    const result = build(fixture);
    assert.strictEqual(result.status, 0, result.stderr);
    assert.deepStrictEqual(JSON.parse(readWithPreload(fixture)), {
      version: "1.0.0",
      commands: { "hardis:one": {} },
    });
    assert.deepStrictEqual(fs.readdirSync(fixture.root).sort(), [
      "lib",
      "messages",
      "package.json",
    ]);
  });

  test("a change of the code or of the messages makes it unusable until the next build", () => {
    build(fixture);
    fs.writeFileSync(
      path.join(fixture.root, "messages", "org.md"),
      "# new summary",
    );
    assert.strictEqual(readWithPreload(fixture), "ENOENT");
    build(fixture);
    fs.writeFileSync(
      path.join(fixture.root, "lib", "commands.json"),
      `{"hardis:one":{},"hardis:two":{}}`,
    );
    assert.strictEqual(readWithPreload(fixture), "ENOENT");
    build(fixture);
    assert.deepStrictEqual(
      Object.keys(JSON.parse(readWithPreload(fixture)).commands),
      ["hardis:one", "hardis:two"],
    );
    assert.strictEqual(
      storedManifests(fixture).length,
      1,
      "the outdated manifests are removed",
    );
  });

  test("nothing is stored when a command fails to load or when files change during the build", () => {
    build(fixture, { TOUCH: "true" });
    assert.deepStrictEqual(storedManifests(fixture), []);
    fs.writeFileSync(
      path.join(fixture.root, "lib", "commands.json"),
      `{"broken":{}}`,
    );
    assert.notStrictEqual(build(fixture).status, 0);
    assert.deepStrictEqual(storedManifests(fixture), []);
  });

  test("a corrupted manifest is ignored, and a manifest of the plugin itself comes first", () => {
    build(fixture);
    const [stored] = storedManifests(fixture);
    fs.writeFileSync(path.join(fixture.manifests, stored), `{"version":`);
    assert.strictEqual(readWithPreload(fixture), "ENOENT");
    fs.writeFileSync(path.join(fixture.root, "oclif.manifest.json"), "own");
    assert.strictEqual(readWithPreload(fixture), "own");
  });

  test("other files, other plugins and a preload without parameters are left alone", () => {
    build(fixture);
    const other = path.join(fixture.folder, "other", "oclif.manifest.json");
    assert.strictEqual(readWithPreload(fixture, other), "ENOENT");
    assert.strictEqual(
      readWithPreload(fixture, path.join(fixture.root, "package.json")),
      `{"version":"1.0.0"}`,
    );
    assert.strictEqual(readWithPreload(fixture, undefined, false), "ENOENT");
  });
});
