import * as assert from "assert";
import {
  ghExecutableCandidates,
  githubCliInstallAndLoginCommand,
  githubCliLoginCommand,
} from "../../utils/gitProviders/utils/githubCliCommands";

suite("GitHub CLI commands typed in a terminal", () => {
  test("logs in in the browser, in PowerShell on Windows", () => {
    assert.deepStrictEqual(
      githubCliLoginCommand("acme.ghe.com", "gh", "win32"),
      {
        shell: "powershell",
        command:
          "gh auth login --hostname acme.ghe.com --web --git-protocol https",
      },
    );
  });

  test("calls gh with its full path when it is not on the PATH yet", () => {
    assert.strictEqual(
      githubCliLoginCommand(
        "acme.ghe.com",
        "C:\\Program Files\\GitHub CLI\\gh.exe",
        "win32",
      )?.command,
      '& "C:\\Program Files\\GitHub CLI\\gh.exe" auth login --hostname acme.ghe.com --web --git-protocol https',
    );
    assert.deepStrictEqual(
      githubCliLoginCommand("github.com", "/opt/homebrew/bin/gh", "darwin"),
      {
        shell: "default",
        command:
          '"/opt/homebrew/bin/gh" auth login --hostname github.com --web --git-protocol https',
      },
    );
  });

  test("installs with winget then logs in, on Windows", () => {
    const command = githubCliInstallAndLoginCommand("acme.ghe.com", "win32");
    assert.strictEqual(command?.shell, "powershell");
    assert.ok(command?.command.startsWith("winget install --id GitHub.cli"));
    assert.ok(
      command?.command.includes(
        '"$env:ProgramFiles\\GitHub CLI\\gh.exe", "$env:LOCALAPPDATA\\Programs\\GitHub CLI\\gh.exe"',
      ),
    );
    assert.ok(
      command?.command.endsWith(
        "if ($gh) { & $gh auth login --hostname acme.ghe.com --web --git-protocol https }",
      ),
    );
  });

  test("installs with Homebrew on macOS only when Homebrew is there", () => {
    assert.deepStrictEqual(
      githubCliInstallAndLoginCommand("github.com", "darwin", true),
      {
        shell: "default",
        command:
          "brew install gh && gh auth login --hostname github.com --web --git-protocol https",
      },
    );
    assert.strictEqual(
      githubCliInstallAndLoginCommand("github.com", "darwin", false),
      null,
    );
    assert.strictEqual(
      githubCliInstallAndLoginCommand("github.com", "linux", true),
      null,
    );
  });

  test("never types a host that is not a plain host name", () => {
    for (const host of [
      "acme.com; rm -rf ~",
      "a$(whoami).com",
      "a b.com",
      "",
    ]) {
      assert.strictEqual(githubCliLoginCommand(host, "gh", "linux"), null);
      assert.strictEqual(githubCliInstallAndLoginCommand(host, "win32"), null);
    }
    assert.ok(githubCliLoginCommand("git.acme.com:8443", "gh", "linux"));
  });

  test("looks for gh on the PATH first, then where its installers put it", () => {
    const windows = ghExecutableCandidates("win32", {
      ProgramFiles: "C:\\Program Files",
      LOCALAPPDATA: "C:\\Users\\me\\AppData\\Local",
    });
    assert.deepStrictEqual(windows, [
      "gh",
      "C:\\Program Files\\GitHub CLI\\gh.exe",
      "C:\\Users\\me\\AppData\\Local\\Programs\\GitHub CLI\\gh.exe",
    ]);
    assert.strictEqual(ghExecutableCandidates("darwin", {})[0], "gh");
    assert.ok(
      ghExecutableCandidates("darwin", {}).includes("/opt/homebrew/bin/gh"),
    );
  });
});
