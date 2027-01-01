import * as assert from "assert";
import { AZURE_CLI } from "../../utils/gitProviders/utils/azureCli";
import { GITHUB_CLI } from "../../utils/gitProviders/utils/githubCli";
import { GITLAB_CLI } from "../../utils/gitProviders/utils/gitlabCli";
import {
  providerCliInstallAndLoginCommand,
  providerCliInstallPaths,
  providerCliLoginCommand,
} from "../../utils/gitProviders/utils/providerCliCommands";

const TENANT = "72f988bf-86f1-41af-91ab-2d7cd011db47";

suite("Provider CLI commands typed in a terminal", () => {
  test("logs in in the browser, in PowerShell on Windows", () => {
    assert.deepStrictEqual(
      providerCliLoginCommand(
        GITHUB_CLI,
        { host: "acme.ghe.com" },
        "gh",
        "win32",
      ),
      {
        shell: "powershell",
        command:
          "gh auth login --hostname acme.ghe.com --web --git-protocol https",
      },
    );
  });

  test("calls gh with its full path when it is not on the PATH yet", () => {
    assert.strictEqual(
      providerCliLoginCommand(
        GITHUB_CLI,
        { host: "acme.ghe.com" },
        "C:\\Program Files\\GitHub CLI\\gh.exe",
        "win32",
      )?.command,
      '& "C:\\Program Files\\GitHub CLI\\gh.exe" auth login --hostname acme.ghe.com --web --git-protocol https',
    );
    assert.deepStrictEqual(
      providerCliLoginCommand(
        GITHUB_CLI,
        { host: "github.com" },
        "/opt/homebrew/bin/gh",
        "darwin",
      ),
      {
        shell: "default",
        command:
          '"/opt/homebrew/bin/gh" auth login --hostname github.com --web --git-protocol https',
      },
    );
  });

  test("installs with winget then logs in, on Windows", () => {
    const command = providerCliInstallAndLoginCommand(
      GITHUB_CLI,
      { host: "acme.ghe.com" },
      "win32",
    );
    assert.strictEqual(command?.shell, "powershell");
    assert.ok(command?.command.startsWith("winget install --id GitHub.cli"));
    assert.ok(
      command?.command.includes(
        '"$env:ProgramFiles\\GitHub CLI\\gh.exe", "${env:ProgramFiles(x86)}\\GitHub CLI\\gh.exe", "$env:LOCALAPPDATA\\Programs\\GitHub CLI\\gh.exe"',
      ),
    );
    assert.ok(
      command?.command.endsWith(
        "if ($cli) { & $cli auth login --hostname acme.ghe.com --web --git-protocol https }",
      ),
    );
  });

  test("installs with Homebrew on macOS only when Homebrew is there", () => {
    assert.deepStrictEqual(
      providerCliInstallAndLoginCommand(
        GITHUB_CLI,
        { host: "github.com" },
        "darwin",
        true,
      ),
      {
        shell: "default",
        command:
          "brew install gh && gh auth login --hostname github.com --web --git-protocol https",
      },
    );
    assert.strictEqual(
      providerCliInstallAndLoginCommand(
        GITHUB_CLI,
        { host: "github.com" },
        "darwin",
        false,
      ),
      null,
    );
    assert.strictEqual(
      providerCliInstallAndLoginCommand(
        GITHUB_CLI,
        { host: "github.com" },
        "linux",
        true,
      ),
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
      assert.strictEqual(
        providerCliLoginCommand(GITHUB_CLI, { host }, "gh", "linux"),
        null,
      );
      assert.strictEqual(
        providerCliInstallAndLoginCommand(GITHUB_CLI, { host }, "win32"),
        null,
      );
    }
    assert.ok(
      providerCliLoginCommand(
        GITHUB_CLI,
        { host: "git.acme.com:8443" },
        "gh",
        "linux",
      ),
    );
  });

  test("looks for a tool where its installers put it", () => {
    assert.deepStrictEqual(
      providerCliInstallPaths(AZURE_CLI, "win32", {
        ProgramFiles: "C:\\Program Files",
        LOCALAPPDATA: "C:\\Users\\me\\AppData\\Local",
      }),
      [
        "C:\\Program Files\\Microsoft SDKs\\Azure\\CLI2\\wbin\\az.cmd",
        "C:\\Users\\me\\AppData\\Local\\Programs\\Microsoft SDKs\\Azure\\CLI2\\wbin\\az.cmd",
      ],
    );
    assert.deepStrictEqual(providerCliInstallPaths(GITLAB_CLI, "darwin", {}), [
      "/opt/homebrew/bin/glab",
      "/usr/local/bin/glab",
    ]);
  });

  test("lets glab ask for the kind of login on a server other than gitlab.com", () => {
    assert.strictEqual(
      providerCliLoginCommand(
        GITLAB_CLI,
        { host: "gitlab.acme.com" },
        "glab",
        "linux",
      )?.command,
      "glab auth login --hostname gitlab.acme.com --git-protocol https",
    );
    assert.ok(
      providerCliLoginCommand(
        GITLAB_CLI,
        { host: "gitlab.com" },
        "glab",
        "linux",
      )?.command.includes("--hostname gitlab.com --web"),
    );
  });

  test("logs az in to the tenant of the organization, without a subscription", () => {
    const host = "dev.azure.com";
    assert.strictEqual(
      providerCliLoginCommand(
        AZURE_CLI,
        { host, tenant: TENANT },
        "az",
        "linux",
      )?.command,
      `az login --allow-no-subscriptions --tenant ${TENANT}`,
    );
    assert.strictEqual(
      providerCliLoginCommand(AZURE_CLI, { host }, "az", "linux")?.command,
      "az login --allow-no-subscriptions",
    );
    assert.strictEqual(
      providerCliLoginCommand(
        AZURE_CLI,
        { host, tenant: "x; rm -rf ~" },
        "az",
        "linux",
      ),
      null,
    );
  });
});
