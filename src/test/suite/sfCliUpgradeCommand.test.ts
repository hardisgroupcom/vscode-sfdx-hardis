import * as assert from "assert";
import { buildPluginsInstallCommand } from "../../utils/setupUtils";
import {
  buildSfCliAlternativeUpgradeCommand,
  buildSfCliUpgradeCommand,
  isNativeSfCliInstall,
  parseSfCliVersion,
} from "../../utils/sfCliInstallUtils";

// A native installer path (Windows MSI) and an npm global path
const NATIVE_PATH = "C:/Program Files/sf/bin/sf.cmd";
const NPM_PATH = "C:/Users/me/AppData/Roaming/npm/sf.cmd";

// PATH entry, the file it links to, and whether it is a native installer
const DETECTION_CASES: Array<[string, string, boolean]> = [
  [NATIVE_PATH, NATIVE_PATH, true],
  [NPM_PATH, NPM_PATH, false],
  // npm under Homebrew Node on Apple Silicon (#653)
  [
    "/opt/homebrew/bin/sf",
    "/opt/homebrew/lib/node_modules/@salesforce/cli/bin/run.js",
    false,
  ],
  // npm under Intel Homebrew or the nodejs.org installer
  [
    "/usr/local/bin/sf",
    "/usr/local/lib/node_modules/@salesforce/cli/bin/run.js",
    false,
  ],
  // macOS pkg installer (#2492)
  ["/usr/local/bin/sf", "/usr/local/sf/bin/sf", true],
  // Linux tarball
  ["/home/me/sf/bin/sf", "/home/me/sf/bin/sf", true],
  // Node version manager shims
  ["/Users/me/.volta/bin/sf", "/Users/me/.volta/bin/volta-shim", false],
  ["/Users/me/.asdf/shims/sf", "/Users/me/.asdf/shims/sf", false],
  [
    "/Users/me/.local/share/mise/shims/sf",
    "/Users/me/.local/share/mise/shims/sf",
    false,
  ],
  // A folder that only contains the name of a version manager
  ["/Users/promise/sf/bin/sf", "/Users/promise/sf/bin/sf", true],
];

suite("buildSfCliUpgradeCommand", () => {
  test("detects native vs npm installs", () => {
    for (const [sfPath, realPath, native] of DETECTION_CASES) {
      assert.strictEqual(
        isNativeSfCliInstall(sfPath, realPath),
        native,
        `${sfPath} -> ${realPath}`,
      );
    }
    assert.strictEqual(isNativeSfCliInstall("missing"), false);
    assert.strictEqual(isNativeSfCliInstall(null), false);
  });

  test("offers the other kind of command when the detected one did nothing", () => {
    assert.strictEqual(
      buildSfCliAlternativeUpgradeCommand(NATIVE_PATH, "2.151.6"),
      "npm install @salesforce/cli@2.151.6 -g",
    );
    assert.strictEqual(
      buildSfCliAlternativeUpgradeCommand(NPM_PATH, "2.151.6"),
      "sf update --version 2.151.6",
    );
  });

  test("reads the version out of sf --version", () => {
    assert.deepStrictEqual(
      parseSfCliVersion("@salesforce/cli/2.162.7 darwin-arm64 node-v22.11.0"),
      { version: "2.162.7", legacy: false },
    );
    assert.deepStrictEqual(
      parseSfCliVersion("sfdx-cli/7.209.6 win32-x64 node-v18.0.0"),
      { version: "7.209.6", legacy: true },
    );
    assert.deepStrictEqual(parseSfCliVersion(""), {
      version: null,
      legacy: false,
    });
  });

  test("pins the recommended version on npm installs", () => {
    assert.strictEqual(
      buildSfCliUpgradeCommand(NPM_PATH, "2.151.6"),
      "npm install @salesforce/cli@2.151.6 -g",
    );
  });

  test("pins the recommended version on native installs too", () => {
    assert.strictEqual(
      buildSfCliUpgradeCommand(NATIVE_PATH, "2.151.6"),
      "sf update --version 2.151.6",
    );
  });

  test("falls back to the generic commands when no version is known", () => {
    assert.strictEqual(
      buildSfCliUpgradeCommand(NATIVE_PATH, null),
      "sf update",
    );
    assert.strictEqual(
      buildSfCliUpgradeCommand(NPM_PATH, null),
      "npm install @salesforce/cli@latest -g",
    );
  });
});

suite("buildPluginsInstallCommand", () => {
  const plugins = [
    { name: "sfdx-hardis" },
    { name: "sfdx-browserforce-plugin" },
    { name: "sfdx-git-delta" },
    { name: "sf-git-merge-driver" },
  ];

  test("installs Browserforce last, after the other plugins", () => {
    const command = buildPluginsInstallCommand(plugins, "beta");
    const installs = [
      ...command.matchAll(/sf plugins:install ([^@\s]+)@(\S+)/g),
    ].map((match) => `${match[1]}@${match[2]}`);
    assert.deepStrictEqual(installs, [
      "sfdx-hardis@beta",
      "sfdx-git-delta@latest",
      "sf-git-merge-driver@latest",
      "sfdx-browserforce-plugin@latest",
    ]);
  });

  test("a failed install never skips the next ones", () => {
    const command = buildPluginsInstallCommand(plugins, "latest");
    const steps = command.split(" && ");
    assert.strictEqual(steps.length, plugins.length);
    for (const step of steps) {
      assert.match(
        step,
        /^echo y\|sf plugins:install \S+ \|\| echo \[sfdx-hardis\] Unable to install \S+, continuing with the next steps$/,
      );
    }
  });
});
