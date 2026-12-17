import * as assert from "assert";
import * as vscode from "vscode";
import {
  checkSfCliUpgradeResult,
  finishSfCliUpgrade,
  isSfCliUpgradeCommand,
  recordSfCliVersion,
  rememberSfCliUpgrade,
  resetSfCliUpgradeCheck,
} from "../../utils/sfCliInstallUtils";

suite("Salesforce CLI upgrade check", () => {
  const originalShowWarningMessage = vscode.window.showWarningMessage;
  let warnings: string[];

  setup(() => {
    resetSfCliUpgradeCheck();
    warnings = [];
    (vscode.window as any).showWarningMessage = async (message: string) => {
      warnings.push(message);
      return undefined;
    };
  });

  teardown(() => {
    (vscode.window as any).showWarningMessage = originalShowWarningMessage;
    resetSfCliUpgradeCheck();
  });

  test("recognizes the upgrade commands the extension runs", () => {
    assert.strictEqual(
      isSfCliUpgradeCommand("sf update --version 2.1.0"),
      true,
    );
    assert.strictEqual(
      isSfCliUpgradeCommand(
        "npm install @salesforce/cli@2.1.0 -g && sf hardis:work:ws --event refreshPlugins",
      ),
      true,
    );
    assert.strictEqual(
      isSfCliUpgradeCommand(
        "sf git merge driver disable && sf update && echo y|sf plugins:install sfdx-hardis@latest",
      ),
      true,
    );
    assert.strictEqual(
      isSfCliUpgradeCommand("echo y|sf plugins:install sfdx-hardis@latest"),
      false,
    );
  });

  test("warns once when the version did not change", async () => {
    recordSfCliVersion("2.161.16");
    rememberSfCliUpgrade("sf update --version 2.162.7");
    finishSfCliUpgrade(true);
    await checkSfCliUpgradeResult("2.161.16", "2.162.7");
    assert.strictEqual(warnings.length, 1);
    assert.ok(warnings[0].includes("2.161.16"), warnings[0]);
    // Cleared after the first check
    await checkSfCliUpgradeResult("2.161.16", "2.162.7");
    assert.strictEqual(warnings.length, 1);
  });

  test("waits for the end of the upgrade before comparing", async () => {
    recordSfCliVersion("2.161.16");
    rememberSfCliUpgrade("sf update --version 2.162.7");
    // Read while the upgrade still runs: the old version, no warning
    await checkSfCliUpgradeResult("2.161.16", "2.162.7");
    assert.strictEqual(warnings.length, 0);
    finishSfCliUpgrade(true);
    await checkSfCliUpgradeResult("2.161.16", "2.162.7");
    assert.strictEqual(warnings.length, 1);
  });

  test("forgets an upgrade that failed", async () => {
    recordSfCliVersion("2.161.16");
    rememberSfCliUpgrade("npm install @salesforce/cli@2.162.7 -g");
    finishSfCliUpgrade(false);
    await checkSfCliUpgradeResult("2.161.16", "2.162.7");
    assert.strictEqual(warnings.length, 0);
  });

  test("stays silent when the version changed", async () => {
    recordSfCliVersion("2.161.16");
    rememberSfCliUpgrade("npm install @salesforce/cli@2.162.7 -g");
    await checkSfCliUpgradeResult("2.162.7", "2.162.7");
    assert.strictEqual(warnings.length, 0);
  });

  test("stays silent when no version was known before the upgrade", async () => {
    rememberSfCliUpgrade("sf update");
    finishSfCliUpgrade(true);
    await checkSfCliUpgradeResult("2.161.16", "2.162.7");
    assert.strictEqual(warnings.length, 0);
  });

  test("ignores commands that upgrade no Salesforce CLI", async () => {
    recordSfCliVersion("2.161.16");
    rememberSfCliUpgrade("echo y|sf plugins:install sfdx-hardis@latest");
    finishSfCliUpgrade(true);
    await checkSfCliUpgradeResult("2.161.16", "2.162.7");
    assert.strictEqual(warnings.length, 0);
  });
});
