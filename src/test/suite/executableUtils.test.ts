import * as assert from "assert";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import {
  findAllExecutables,
  findExecutable,
  resolveRealPath,
} from "../../utils/executableUtils";

suite("executableUtils Test Suite", () => {
  const originalPath = process.env.PATH;
  let tempDir: string;

  setup(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "sfdx-hardis-which-test-"));
  });

  teardown(() => {
    process.env.PATH = originalPath;
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  test("finds an executable prepended to PATH", async () => {
    const isWindows = process.platform === "win32";
    const fileName = isWindows ? "fake-tool.cmd" : "fake-tool";
    const filePath = path.join(tempDir, fileName);
    fs.writeFileSync(
      filePath,
      isWindows ? "@echo off\r\n" : "#!/bin/sh\necho hi\n",
    );
    if (!isWindows) {
      fs.chmodSync(filePath, 0o755);
    }
    process.env.PATH = `${tempDir}${path.delimiter}${originalPath || ""}`;

    const found = await findExecutable("fake-tool");
    // On Windows, the extension casing follows PATHEXT (e.g. ".CMD"), while the
    // filesystem itself is case-insensitive: compare case-insensitively there.
    if (isWindows) {
      assert.strictEqual(found.toLowerCase(), filePath.toLowerCase());
    } else {
      assert.strictEqual(found, filePath);
    }
  });

  test("rejects when the executable cannot be found", async () => {
    process.env.PATH = tempDir;
    await assert.rejects(() => findExecutable("this-tool-does-not-exist"));
  });

  test("finds an executable when its PATH entry is wrapped in double quotes", async () => {
    const isWindows = process.platform === "win32";
    const fileName = isWindows ? "quoted-tool.cmd" : "quoted-tool";
    const filePath = path.join(tempDir, fileName);
    fs.writeFileSync(
      filePath,
      isWindows ? "@echo off\r\n" : "#!/bin/sh\necho hi\n",
    );
    if (!isWindows) {
      fs.chmodSync(filePath, 0o755);
    }
    process.env.PATH = `"${tempDir}"${path.delimiter}${originalPath || ""}`;

    if (isWindows) {
      // node-which (and our replacement) strips surrounding double quotes from PATH
      // entries only on win32, where a quoted PATH entry is a common pattern
      // (e.g. `"C:\Program Files\sf\bin"`).
      const found = await findExecutable("quoted-tool");
      assert.strictEqual(found.toLowerCase(), filePath.toLowerCase());
    } else {
      // On POSIX, a literal '"' is not stripped from PATH entries (it could
      // theoretically be a valid path character), so the quoted entry does not match.
      await assert.rejects(() => findExecutable("quoted-tool"));
    }
  });

  test("lists the installs of every PATH folder, one per folder", async () => {
    const isWindows = process.platform === "win32";
    const dirA = path.join(tempDir, "a");
    const dirB = path.join(tempDir, "b");
    for (const dir of [dirA, dirB]) {
      fs.mkdirSync(dir);
      // On Windows, sf.cmd and sf.ps1 side by side are one install
      const names = isWindows
        ? ["many-tool.cmd", "many-tool.bat"]
        : ["many-tool"];
      for (const name of names) {
        const filePath = path.join(dir, name);
        fs.writeFileSync(filePath, isWindows ? "@echo off\r\n" : "#!/bin/sh\n");
        if (!isWindows) {
          fs.chmodSync(filePath, 0o755);
        }
      }
    }
    process.env.PATH = `${dirA}${path.delimiter}${dirB}`;

    const found = await findAllExecutables("many-tool");
    assert.strictEqual(found.length, 2);
    assert.strictEqual(path.dirname(found[0]), dirA);
    assert.strictEqual(path.dirname(found[1]), dirB);
  });

  test("counts once two PATH entries that link to the same file", async function () {
    if (process.platform === "win32") {
      // Symbolic links need a privilege Windows does not give by default
      this.skip();
    }
    const realDir = path.join(tempDir, "real");
    const linkDir = path.join(tempDir, "link");
    fs.mkdirSync(realDir);
    fs.mkdirSync(linkDir);
    const realFile = path.join(realDir, "linked-tool");
    fs.writeFileSync(realFile, "#!/bin/sh\n");
    fs.chmodSync(realFile, 0o755);
    fs.symlinkSync(realFile, path.join(linkDir, "linked-tool"));
    process.env.PATH = `${linkDir}${path.delimiter}${realDir}`;

    const found = await findAllExecutables("linked-tool");
    assert.deepStrictEqual(found, [path.join(linkDir, "linked-tool")]);
    assert.strictEqual(resolveRealPath(found[0]), fs.realpathSync(realFile));
  });

  test("resolveRealPath returns the path itself when it does not exist", () => {
    const missing = path.join(tempDir, "does-not-exist");
    assert.strictEqual(resolveRealPath(missing), missing);
  });
});
