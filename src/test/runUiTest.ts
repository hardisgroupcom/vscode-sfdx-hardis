import * as net from "net";
import * as path from "path";
import * as fs from "fs";
import * as os from "os";
import { execSync } from "child_process";

import { downloadAndUnzipVSCode, runTests } from "@vscode/test-electron";
import * as yaml from "js-yaml";

/**
 * SFDX_HARDIS_DOC_SCREENSHOTS_ACTIONS_KEEP: a comma-separated list of action
 * ids. The fixture Pull Request carries one action of each type so that every
 * action editor can be captured; a capture that shows the list a lab describes
 * (one action in Lab 2.3 of the training) keeps only those ids, in the copy of
 * the fixture the test opens.
 */
function keepOnlyDeploymentActions(workspaceDir: string): void {
  const keep = (process.env.SFDX_HARDIS_DOC_SCREENSHOTS_ACTIONS_KEEP || "")
    .split(",")
    .map((id) => id.trim())
    .filter((id) => id);
  const actionsDir = path.join(workspaceDir, "scripts", "actions");
  if (
    process.env.SFDX_HARDIS_DOC_SCREENSHOTS !== "true" ||
    keep.length === 0 ||
    !fs.existsSync(actionsDir)
  ) {
    return;
  }
  for (const file of fs.readdirSync(actionsDir)) {
    if (!/^\.sfdx-hardis\..+\.ya?ml$/.test(file)) {
      continue;
    }
    const filePath = path.join(actionsDir, file);
    const doc = (yaml.load(fs.readFileSync(filePath, "utf8")) || {}) as Record<
      string,
      any
    >;
    for (const key of ["commandsPreDeploy", "commandsPostDeploy"]) {
      if (Array.isArray(doc[key])) {
        doc[key] = doc[key].filter((action: any) => keep.includes(action?.id));
      }
    }
    fs.writeFileSync(filePath, yaml.dump(doc, { lineWidth: -1 }));
  }
}

/**
 * Launches the UI integration tests: a real VS Code (Extension Development
 * Host) opening a dummy SFDX project, with a mocked `sf` CLI on the PATH that
 * answers instantly and speaks the sfdx-hardis WebSocket protocol.
 *
 * Prerequisites (see the ui-test job in .github/workflows/test.yml):
 *   yarn dev      (webpack: webview bundle + assets)
 *   yarn compile  (tsc: out/extension.js + out/test)
 */
async function main() {
  const extensionDevelopmentPath = path.resolve(__dirname, "../../");
  const extensionTestsPath = path.resolve(__dirname, "./ui/index");

  // Documentation screenshot mode: a richer fixture (SFDMU workspaces, major
  // branch configs, several git branches) so every panel has realistic content
  // to display, and only the docScreenshots suite runs.
  const docScreenshots = process.env.SFDX_HARDIS_DOC_SCREENSHOTS === "true";

  // Promotion branches variant of the screenshot run: the feature
  // is off in the base fixture, so the ordinary screenshots show a project that
  // does not use it. This variant turns it on, adds the promotion branch to the
  // workspace and serves a git provider fixture holding the User Stories
  // waiting in uat and the open promotion carrying two of them to preprod.
  const promotionVariant =
    docScreenshots &&
    process.env.SFDX_HARDIS_DOC_SCREENSHOTS_PROMOTION === "true";
  // Major branch deployment check variant of the screenshot run: the feature is
  // off in the base fixture, so the ordinary screenshots keep their plain blue
  // branch nodes. This variant turns it on and gives each major branch a check
  // in another state (see majorBranchCheckFixture below).
  const majorBranchCheckVariant =
    docScreenshots &&
    process.env.SFDX_HARDIS_DOC_SCREENSHOTS_MAJOR_BRANCH_CHECK === "true";
  // Development orgs variant of the screenshot run: the base fixture registers
  // no development org, so the ordinary pipeline screenshots stay as they were.
  // This variant serves a list of them (see devOrgsFixture below).
  const devOrgsVariant =
    docScreenshots &&
    process.env.SFDX_HARDIS_DOC_SCREENSHOTS_DEV_ORGS === "true";
  // A post-deployment action failed after a merge, and its fix Pull Request is
  // open: only a universe bringing its own overlay has that state to show
  const actionRecoveryVariant =
    docScreenshots &&
    process.env.SFDX_HARDIS_DOC_SCREENSHOTS_ACTION_RECOVERY === "true";

  // Real-CLI performance gate: same Extension Development Host and dummy
  // project, but the REAL `sf` CLI stays on the PATH (no shim) and only the
  // realCliPerf suite runs. See src/test/ui/realCliPerf.test.ts.
  const realCliPerf =
    process.argv.includes("--real-cli-perf") ||
    process.env.SFDX_HARDIS_REAL_CLI_PERF === "true";

  // Lab driver run (yarn test:ui:labs): the real CLI, and the learner's own
  // clone as the workspace instead of a fixture project. It walks the labs of
  // the training course through the real panels, against real orgs. See
  // src/test/ui/labDriver.ts.
  // Real org run of the Metadata Retriever (SFDX_HARDIS_REAL_RETRIEVER=true): like the lab
  // driver, the real CLI and a real project given by SFDX_HARDIS_LAB_WORKSPACE, with the
  // debugging port of the screenshot run so the panel can be captured. See
  // src/test/ui/retrieverRealOrg.test.ts.
  const realRetriever = process.env.SFDX_HARDIS_REAL_RETRIEVER === "true";
  // Real git provider run of the Files button of the Pull Request view
  // (SFDX_HARDIS_REAL_JOB_ARTIFACTS=true): the same setting, on a clone of a repository whose
  // jobs still have artifacts. It opens no browser, so its window stays on the hidden desktop.
  // See src/test/ui/jobArtifactsReal.test.ts.
  // Real git provider run of the jobs still running in the Pull Request view
  // (SFDX_HARDIS_REAL_RUNNING_JOBS=true): same setting again, and it only reads. See
  // src/test/ui/runningJobsReal.test.ts.
  const realRunningJobs = process.env.SFDX_HARDIS_REAL_RUNNING_JOBS === "true";
  const realJobArtifacts =
    process.env.SFDX_HARDIS_REAL_JOB_ARTIFACTS === "true" || realRunningJobs;
  // Real git provider run of the release versions of the DevOps Pipeline
  // (SFDX_HARDIS_REAL_RELEASE_VERSIONS=true): same setting, it only reads and captures the panel
  // after each step of the release-versioning end to end scenario of sfdx-hardis. See
  // src/test/ui/releaseVersionsReal.test.ts.
  const realReleaseVersions =
    process.env.SFDX_HARDIS_REAL_RELEASE_VERSIONS === "true";

  // Command screenshots of sfdx-hardis (SFDX_HARDIS_COMMAND_SHOTS=true, started by its
  // scripts/command-screenshots/run.mjs): like the lab driver, a real project given by
  // SFDX_HARDIS_LAB_WORKSPACE and the real CLI against real orgs, but through the sf shim in
  // passthrough mode, so a command the machine can not run is replayed from a transcript. The
  // window stays on the hidden desktop and is captured through its debugging port. See
  // src/test/ui/commandShots.test.ts.
  const commandShots = process.env.SFDX_HARDIS_COMMAND_SHOTS === "true";

  const labDriver =
    commandShots ||
    realRetriever ||
    realJobArtifacts ||
    realReleaseVersions ||
    process.argv.includes("--labs") ||
    process.env.SFDX_HARDIS_LAB_DRIVER === "true";

  // Alternate fixture universe for the screenshot run (SF_MOCK_UNIVERSE).
  //
  // Unset keeps the MyCompany-CRM universe exactly as it is, byte for byte.
  // Set to a name, the run reads test/fixtures/screenshot/<name>/universe.json
  // and takes its SFDX project fixture, workspace name, branch topology, git
  // remote and provider fixtures from that folder instead. Nothing existing is
  // edited or repointed: a new universe is new files in new folders.
  //
  // "helios" is the sfdx-hardis training universe. See the training repository.
  const universeName = docScreenshots ? process.env.SF_MOCK_UNIVERSE || "" : "";
  const universeDir = universeName
    ? path.join(
        extensionDevelopmentPath,
        "test",
        "fixtures",
        "screenshot",
        universeName,
      )
    : "";
  const universe = universeName
    ? JSON.parse(
        fs.readFileSync(path.join(universeDir, "universe.json"), "utf8"),
      )
    : null;

  // 1. Copy the SFDX project fixture into a temp workspace
  const fixtureName = universe
    ? universe.fixtureProject
    : docScreenshots
      ? "doc-screenshots-project"
      : "dummy-sfdx-project";
  const fixtureSource = path.join(
    extensionDevelopmentPath,
    "test",
    "fixtures",
    fixtureName,
  );
  // VS Code creates a unix domain socket (IPC handle) inside --user-data-dir.
  // Unix sockets are limited to ~103 chars: on macOS os.tmpdir() is the long
  // /var/folders/<xx>/<hash>/T/ path, which makes the main process fail with
  // "listen EINVAL". /tmp (a symlink to /private/tmp) is short and writable.
  // Windows and Linux keep os.tmpdir().
  const tmpBase = process.platform === "darwin" ? "/tmp" : os.tmpdir();
  const workDir = fs.mkdtempSync(path.join(tmpBase, "sfh-uitest-"));
  // The workspace folder name is the project name shown in the VS Code title
  // bar, so the screenshot fixture uses a realistic one.
  const workspaceName = universe
    ? universe.workspaceName
    : docScreenshots
      ? "MyCompany-CRM"
      : "dummy-sfdx-project";
  // The lab driver opens the learner's own clone, in place: that repository,
  // with its real remote, its real branches and its real orgs, is the object
  // under test. Nothing is copied into it, initialized in it or written to it.
  const workspaceDir = labDriver
    ? path.resolve(process.env.SFDX_HARDIS_LAB_WORKSPACE || "")
    : path.join(workDir, workspaceName);
  if (labDriver) {
    if (!process.env.SFDX_HARDIS_LAB_WORKSPACE) {
      console.error(
        "SFDX_HARDIS_LAB_WORKSPACE must point at the learner's clone of the training repository",
      );
      process.exit(1);
    }
    if (!fs.existsSync(path.join(workspaceDir, ".git"))) {
      console.error(`Not a git repository: ${workspaceDir}`);
      process.exit(1);
    }
    // The fixture modes write into the workspace (branches, config files,
    // commits), which in lab mode is the learner's own repository. A leftover
    // variable from a screenshot session must not silently do that.
    if (docScreenshots || realCliPerf) {
      console.error(
        "The lab driver cannot be combined with the screenshot or perf modes: " +
          "unset SFDX_HARDIS_DOC_SCREENSHOTS / SFDX_HARDIS_REAL_CLI_PERF",
      );
      process.exit(1);
    }
  } else {
    fs.cpSync(fixtureSource, workspaceDir, { recursive: true });
    keepOnlyDeploymentActions(workspaceDir);
  }

  // 2. Make it a git repository (several extension features probe git)
  const git = (cmd: string) =>
    execSync(`git ${cmd}`, { cwd: workspaceDir, stdio: "pipe" });
  if (!labDriver) {
    git("init");
    git("config user.email uitest@example.com");
    git("config user.name UiTest");
    git("checkout -b integration");
    git("add -A");
    git("commit -m init --no-gpg-sign");
  }

  // A pipeline nobody has worked in yet: no feature branches, no open Pull
  // Requests, no jobs. It is what a learner's own fork looks like at the end of
  // the training setup, and the picture Level 1 has to show them.
  const pipelineState = process.env.SF_MOCK_PIPELINE_STATE || "";
  const freshPipeline = pipelineState.startsWith("fresh");
  // ...and before the extension itself was signed in to the git provider
  const disconnectedProvider = pipelineState === "fresh-disconnected";
  // ...and once the first Pull Request of the project is open: the universe names it, with its
  // branch, in git-provider-mock-first-pr.json
  const readUniverseFile = (name: string) =>
    JSON.parse(fs.readFileSync(path.join(universeDir, name), "utf8"));
  const firstPullRequest =
    pipelineState === "fresh-pr" && universeDir
      ? readUniverseFile("git-provider-mock-first-pr.json")
      : null;
  // Pull Requests a capture needs on top of any state, with their branches: a file of the
  // universe, named by SFDX_HARDIS_DOC_SCREENSHOTS_EXTRA_PRS
  const extraPullRequestsFile =
    process.env.SFDX_HARDIS_DOC_SCREENSHOTS_EXTRA_PRS || "";
  const extraPullRequests =
    extraPullRequestsFile && universeDir
      ? readUniverseFile(extraPullRequestsFile)
      : null;

  if (universe) {
    for (const branch of universe.branches || []) {
      if (
        freshPipeline &&
        /^(features|fixes|training)\//.test(branch) &&
        !(firstPullRequest?.branches || []).includes(branch)
      ) {
        continue;
      }
      git(`branch ${branch}`);
    }
    for (const branch of extraPullRequests?.branches || []) {
      if (!(universe.branches || []).includes(branch)) {
        git(`branch ${branch}`);
      }
    }
    git(`remote add origin ${universe.remote}`);
  } else if (docScreenshots) {
    // Major branches + feature branches, so the pipeline diagram has something
    // to draw. A fake "origin" remote makes the branches look tracked.
    for (const branch of ["uat", "preprod", "main"]) {
      git(`branch ${branch}`);
    }
    for (const branch of [
      "feature/CRM-1042-account-hierarchy",
      "feature/CRM-1055-quote-approval-process",
      "fix/CRM-1061-opportunity-trigger",
      "fix/CRM-1101-invoice-rounding",
      // Monitoring branch: feeds the "Copy from branch" menu of the
      // Monitoring Config workbench
      "monitoring_mycompany",
    ]) {
      git(`branch ${branch}`);
    }
    git("remote add origin https://github.com/mycompany/salesforce-crm.git");
  }

  // The pipeline as Level 3 of the training finishes it: four major branches,
  // each pointing at its org and merging into the next. Levels 1 and 2 stop at
  // uat, so the committed fixture does too, and the Level 3 captures need the
  // finished shape: a four column diagram, and a branch window that lists what
  // is waiting to be promoted rather than a go-live selector.
  // "level3-split" is the same pipeline halfway through Lab 3.1 step 8: uat is
  // still declared final, so the diagram draws integration -> uat and
  // preprod -> main as two separate chains.
  // Never in lab mode: workspaceDir is then the learner's own repository, and
  // this block writes config/branches/*.yml into it and commits them.
  if (
    (pipelineState === "level3" || pipelineState === "level3-split") &&
    !labDriver
  ) {
    const branchDir = path.join(workspaceDir, "config", "branches");
    fs.mkdirSync(branchDir, { recursive: true });
    const writeBranch = (
      branch: string,
      org: string,
      loginUrl: string,
      mergeTargets: string[],
    ) =>
      fs.writeFileSync(
        path.join(branchDir, `.sfdx-hardis.${branch}.yml`),
        [
          `# Helios ${org} org`,
          `targetUsername: helios.deploy+helios-${org}@heliostraining.invalid`,
          `instanceUrl: ${loginUrl}`,
          `mergeTargets: [${mergeTargets.join(", ")}]`,
          "",
        ].join("\n"),
        "utf8",
      );
    // integration and uat are scratch orgs, preprod and main Developer Editions
    writeBranch("integration", "integration", "https://test.salesforce.com", [
      "uat",
    ]);
    writeBranch(
      "uat",
      "uat",
      "https://test.salesforce.com",
      pipelineState === "level3-split" ? [] : ["preprod"],
    );
    writeBranch("preprod", "preprod", "https://login.salesforce.com", ["main"]);
    writeBranch("main", "prod", "https://login.salesforce.com", []);
    execSync("git add -A && git commit -m level3 --no-gpg-sign", {
      cwd: workspaceDir,
      stdio: "pipe",
    });
    // Halfway through Lab 3.1 the learner is on the User Story branch of step 4
    if (pipelineState === "level3-split") {
      execSync("git checkout -q -b features/US-050-pipeline-up-to-production", {
        cwd: workspaceDir,
        stdio: "pipe",
      });
    }
  }

  // Git provider fixture of the run: the promotion variant merges its overlay
  // into the base one and writes the result next to the temp workspace, so the
  // committed fixtures stay independent from each other.
  let gitProviderFixtureFile = universe
    ? path.join(universeDir, "git-provider-mock.json")
    : path.join(
        extensionDevelopmentPath,
        "test",
        "fixtures",
        "screenshot",
        "git-provider-mock.json",
      );
  if (extraPullRequests) {
    const fixture = JSON.parse(fs.readFileSync(gitProviderFixtureFile, "utf8"));
    fixture.openPullRequests = [
      ...(extraPullRequests.addOpenPullRequests || []),
      ...(fixture.openPullRequests || []),
    ];
    gitProviderFixtureFile = path.join(workDir, "git-provider-mock.json");
    fs.writeFileSync(
      gitProviderFixtureFile,
      JSON.stringify(fixture, null, 2),
      "utf8",
    );
  }
  if (freshPipeline) {
    const fixture = JSON.parse(fs.readFileSync(gitProviderFixtureFile, "utf8"));
    fixture.openPullRequests = firstPullRequest?.addOpenPullRequests || [];
    fixture.mergedPullRequestsByBranch = {};
    fixture.branchJobs = {};
    if (disconnectedProvider) {
      fixture.isActive = false;
    }
    gitProviderFixtureFile = path.join(workDir, "git-provider-mock.json");
    fs.writeFileSync(
      gitProviderFixtureFile,
      JSON.stringify(fixture, null, 2),
      "utf8",
    );
  }
  // Lab 3.1 step 8 compares this picture with the learner's own panel, which has none of the Pull
  // Requests of later labs: no open Pull Request, so the Pull Requests view draws the major
  // branches only (the panel has no toggle to hide feature branches anymore)
  if (pipelineState === "level3-split") {
    const fixture = JSON.parse(fs.readFileSync(gitProviderFixtureFile, "utf8"));
    fixture.openPullRequests = [];
    gitProviderFixtureFile = path.join(workDir, "git-provider-mock.json");
    fs.writeFileSync(
      gitProviderFixtureFile,
      JSON.stringify(fixture, null, 2),
      "utf8",
    );
  }
  if (promotionVariant) {
    // The promotion branch exists on the repository, like any branch pushed by
    // hardis:project:promotion:create. An alternate universe names its own, so
    // its screenshots tell the story of its own project rather than this one.
    const promotionBranch =
      (universe && universe.promotionBranch) ||
      "promotion/uat/preprod/2026-08-20-0930";
    git(`branch ${promotionBranch}`);
    // enablePromotionBranches + allowedPromotionSteps, the two project settings
    // the feature needs (see the promotion-branches documentation page)
    const configFile = path.join(workspaceDir, ".sfdx-hardis.yml");
    fs.appendFileSync(
      configFile,
      [
        "enablePromotionBranches: true",
        "allowedPromotionSteps:",
        "  - source: uat",
        "    target: preprod",
        "",
      ].join("\n"),
    );
    // Same rule as the base fixture: a universe brings its own overlay when it
    // has one, and falls back to the MyCompany-CRM one when it has not.
    const universeOverlay = universeDir
      ? path.join(universeDir, "git-provider-mock-promotion.json")
      : "";
    const overlayFile =
      universeOverlay && fs.existsSync(universeOverlay)
        ? universeOverlay
        : path.join(
            extensionDevelopmentPath,
            "test",
            "fixtures",
            "screenshot",
            "git-provider-mock-promotion.json",
          );
    const fixture = JSON.parse(fs.readFileSync(gitProviderFixtureFile, "utf8"));
    const overlay = JSON.parse(fs.readFileSync(overlayFile, "utf8"));
    fixture.openPullRequests = [
      ...(overlay.addOpenPullRequests || []),
      ...(fixture.openPullRequests || []),
    ];
    Object.assign(
      fixture.mergedPullRequestsByBranch,
      overlay.mergedPullRequestsByBranch || {},
    );
    gitProviderFixtureFile = path.join(workDir, "git-provider-mock.json");
    fs.writeFileSync(
      gitProviderFixtureFile,
      JSON.stringify(fixture, null, 2),
      "utf8",
    );
  }

  if (majorBranchCheckVariant && !universe) {
    // enableMajorBranchDeploymentCheck in the project config, and a fifth major
    // branch (uatrun, merged into preprod) so the five states of a branch node
    // show in one diagram
    fs.appendFileSync(
      path.join(workspaceDir, ".sfdx-hardis.yml"),
      ["enableMajorBranchDeploymentCheck: true", ""].join("\n"),
    );
    const branchDir = path.join(workspaceDir, "config", "branches");
    fs.writeFileSync(
      path.join(branchDir, ".sfdx-hardis.uatrun.yml"),
      [
        "instanceUrl: https://mycompany--uatrun.sandbox.my.salesforce.com",
        "targetUsername: deploy.user@mycompany.com.uatrun",
        "alias: UAT Run",
        "mergeTargets:",
        "  - preprod",
        "",
      ].join("\n"),
      "utf8",
    );
    fs.copyFileSync(
      path.join(branchDir, ".jwt", "uat.key"),
      path.join(branchDir, ".jwt", "uatrun.key"),
    );
    git("branch uatrun");
    const fixture = JSON.parse(fs.readFileSync(gitProviderFixtureFile, "utf8"));
    const overlay = majorBranchCheckFixture(Date.now());
    fixture.majorBranchChecks = overlay.majorBranchChecks;
    fixture.branchJobs = {
      ...(fixture.branchJobs || {}),
      ...overlay.branchJobs,
    };
    gitProviderFixtureFile = path.join(workDir, "git-provider-mock.json");
    fs.writeFileSync(
      gitProviderFixtureFile,
      JSON.stringify(fixture, null, 2),
      "utf8",
    );
  }

  // The development orgs the mocked CLI answers to hardis:project:dev-org:list.
  // Written at each run: whether an org is stale and how old a missing Pull
  // Request is depend on the time of the run.
  let devOrgsFixtureFile = "";
  // The recordings of the pipeline and of the backpromote show dev orgs in every run: they
  // serve this list by themselves
  let recordedDevOrgsFile = "";
  if (docScreenshots && !universe) {
    recordedDevOrgsFile = path.join(workDir, "recorded-dev-orgs-mock.json");
    fs.writeFileSync(
      recordedDevOrgsFile,
      JSON.stringify(devOrgsFixture(Date.now()), null, 2),
    );
  }
  if (devOrgsVariant && !universe) {
    fs.appendFileSync(
      path.join(workspaceDir, ".sfdx-hardis.yml"),
      ["devOrgsTags:", "  - agentforce", "  - demo", "  - qa", ""].join("\n"),
    );
    devOrgsFixtureFile = path.join(workDir, "dev-orgs-mock.json");
    fs.writeFileSync(
      devOrgsFixtureFile,
      JSON.stringify(
        // SFDX_HARDIS_DOC_SCREENSHOTS_DEV_ORGS_EMPTY: no org registered yet, the empty lists
        process.env.SFDX_HARDIS_DOC_SCREENSHOTS_DEV_ORGS_EMPTY === "true"
          ? { ...devOrgsFixture(Date.now()), orgs: [] }
          : devOrgsFixture(Date.now()),
        null,
        2,
      ),
      "utf8",
    );
  }

  // The action recovery variant: the merged Pull Request whose actions failed,
  // its fix Pull Request, their actions files in the workspace, and the
  // statuses the mocked CLI answers for them
  let actionRecoveryOverlayFile = "";
  if (actionRecoveryVariant && universeDir) {
    actionRecoveryOverlayFile = path.join(
      universeDir,
      "git-provider-mock-action-recovery.json",
    );
    if (!fs.existsSync(actionRecoveryOverlayFile)) {
      throw new Error(
        `The action recovery variant needs ${actionRecoveryOverlayFile}`,
      );
    }
    const overlay = JSON.parse(
      fs.readFileSync(actionRecoveryOverlayFile, "utf8"),
    );
    for (const [file, content] of Object.entries<string>(
      overlay.actionFiles || {},
    )) {
      const target = path.join(workspaceDir, file);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, content, "utf8");
    }
    execSync("git add -A && git commit -m action-recovery --no-gpg-sign", {
      cwd: workspaceDir,
      stdio: "pipe",
    });
    // After the commit, so the branches carry the actions files too
    for (const branch of overlay.branches || []) {
      git(`branch -f ${branch}`);
    }
    const fixture = JSON.parse(fs.readFileSync(gitProviderFixtureFile, "utf8"));
    fixture.openPullRequests = [
      ...(overlay.addOpenPullRequests || []),
      ...(fixture.openPullRequests || []),
    ];
    fixture.mergedPullRequestsByBranch =
      fixture.mergedPullRequestsByBranch || {};
    for (const [branch, prs] of Object.entries<any[]>(
      overlay.addMergedPullRequestsByBranch || {},
    )) {
      fixture.mergedPullRequestsByBranch[branch] = [
        ...prs,
        ...(fixture.mergedPullRequestsByBranch[branch] || []),
      ];
    }
    gitProviderFixtureFile = path.join(workDir, "git-provider-mock.json");
    fs.writeFileSync(
      gitProviderFixtureFile,
      JSON.stringify(fixture, null, 2),
      "utf8",
    );
  }

  // 3. Deterministic extension settings for the test workspace
  if (!labDriver) {
    fs.mkdirSync(path.join(workspaceDir, ".vscode"), { recursive: true });
  }
  const workspaceSettings: Record<string, unknown> = {
    "vsCodeSfdxHardis.showWelcomeAtStartup": false,
    "vsCodeSfdxHardis.disableGitBashCheck": true,
    "vsCodeSfdxHardis.orgColorMode": "off",
    "vsCodeSfdxHardis.showOrgStatusBarItem": false,
    // Keeps the status bar of the documentation screenshots unchanged
    "vsCodeSfdxHardis.showWelcomeStatusBarItem": false,
    "vsCodeSfdxHardis.userInput": "ui-lwc",
    "vsCodeSfdxHardis.userInputCommandLineIfLWC": "background",
    "telemetry.telemetryLevel": "off",
  };
  // Visual QA runs (SFDX_HARDIS_VISUAL_SHOWCASE) can force a VS Code theme,
  // e.g. SFDX_HARDIS_VISUAL_THEME=light to screenshot webviews in light mode
  if (process.env.SFDX_HARDIS_VISUAL_THEME === "light") {
    workspaceSettings["workbench.colorTheme"] = "Default Light Modern";
    workspaceSettings["vsCodeSfdxHardis.theme.colorTheme"] = "light";
  } else if (process.env.SFDX_HARDIS_VISUAL_THEME === "dark") {
    workspaceSettings["workbench.colorTheme"] = "Default Dark Modern";
    workspaceSettings["vsCodeSfdxHardis.theme.colorTheme"] = "dark";
  }
  if (docScreenshots || commandShots) {
    // Documentation screenshots are always taken in light mode, English, with
    // a clean chrome (no minimap, no breadcrumbs, no editor decorations).
    // SFDX_HARDIS_DOC_SCREENSHOTS_THEME=dark switches to dark for design QA:
    // every panel has to look right in both themes.
    const darkQa = process.env.SFDX_HARDIS_DOC_SCREENSHOTS_THEME === "dark";
    workspaceSettings["workbench.colorTheme"] = darkQa
      ? "Default Dark Modern"
      : "Default Light Modern";
    workspaceSettings["vsCodeSfdxHardis.theme.colorTheme"] = darkQa
      ? "dark"
      : "light";
    workspaceSettings["workbench.startupEditor"] = "none";
    workspaceSettings["workbench.editor.showTabs"] = "multiple";
    workspaceSettings["workbench.statusBar.visible"] = true;
    workspaceSettings["breadcrumbs.enabled"] = false;
    workspaceSettings["editor.minimap.enabled"] = false;
    workspaceSettings["window.commandCenter"] = false;
    workspaceSettings["workbench.layoutControl.enabled"] = false;
    workspaceSettings["window.zoomLevel"] = 0;
    workspaceSettings["update.showReleaseNotes"] = false;
    // Stable title: it is both what the screenshots show and what the capture
    // script matches on to find the window
    workspaceSettings["window.title"] = commandShots
      ? path.basename(workspaceDir)
      : workspaceName;
    workspaceSettings["workbench.secondarySideBar.defaultVisibility"] =
      "hidden";
    workspaceSettings["chat.commandCenter.enabled"] = false;
    workspaceSettings["workbench.activityBar.location"] = "default";
    workspaceSettings["workbench.tips.enabled"] = false;
    workspaceSettings["git.openRepositoryInParentFolders"] = "never";
    workspaceSettings["git.autofetch"] = false;
    workspaceSettings["extensions.ignoreRecommendations"] = true;
  }
  if (labDriver) {
    // The learner's repository is not ours to write in, and a settings.json
    // appearing in it would show up in their next commit. The same settings go
    // to the user level instead, inside the throwaway --user-data-dir.
    const userSettingsDir = path.join(workDir, "user-data", "User");
    fs.mkdirSync(userSettingsDir, { recursive: true });
    fs.writeFileSync(
      path.join(userSettingsDir, "settings.json"),
      JSON.stringify(workspaceSettings, null, 2),
    );
  } else {
    fs.writeFileSync(
      path.join(workspaceDir, ".vscode", "settings.json"),
      JSON.stringify(workspaceSettings, null, 2),
    );
  }

  // 4. Prepare the sf CLI shim (mock) and its invocation log
  let shimDir = path.join(
    extensionDevelopmentPath,
    "test",
    "fixtures",
    "sf-shim",
  );
  if (docScreenshots) {
    // The Setup panel warns when `sf` does not look like an npm global install
    // ("installed via the Salesforce native installer"). Serving the shim from
    // a path containing "npm" keeps that note out of the screenshots.
    const npmShimDir = path.join(workDir, "npm-global", "sf-shim");
    fs.cpSync(shimDir, npmShimDir, { recursive: true });
    // The mock reads the backpromote plan next to its own folder
    fs.cpSync(
      path.join(shimDir, "..", "backpromote"),
      path.join(workDir, "npm-global", "backpromote"),
      { recursive: true },
    );
    shimDir = npmShimDir;
  }
  if (process.platform !== "win32") {
    fs.chmodSync(path.join(shimDir, "sf"), 0o755);
  }
  const mockLogFile = path.join(workDir, "sf-mock-invocations.log");

  const userDataDir = path.join(workDir, "user-data");

  // Documentation screenshots run with their own extensions folder, seeded with
  // a stub of the Salesforce Extension Pack so the Setup panel reports it as
  // installed. It lives in the temp work dir because VS Code writes into it
  // (it downloads the real pack when it can reach the marketplace).
  const screenshotExtensionsDir = path.join(workDir, "extensions");
  if (docScreenshots) {
    fs.cpSync(
      path.join(
        extensionDevelopmentPath,
        "test",
        "fixtures",
        "screenshot",
        "extensions",
      ),
      screenshotExtensionsDir,
      { recursive: true },
    );
  }

  // Documentation screenshots drive the window through the Chrome DevTools Protocol (see
  // src/test/ui/cdpWindow.ts): clicks and captures go to the page, never to the desktop. The
  // ordinary run needs it too: pipelineDiagram.test.ts clicks in the diagram of the pipeline.
  // cspell:ignore backgrounding

  const cdpPort = await findFreePort();

  // The window itself is another matter: started the usual way, it opens in front of whoever is
  // working on the machine and takes the focus, at every run. On Windows it is created on a
  // desktop of its own instead (scripts/hidden-desktop): it is never drawn on the desktop in
  // use, and the page still renders. SFDX_HARDIS_UI_VISIBLE=true brings the window back, to
  // watch a run. Not in CI, which has no interactive desktop to protect, and not for the lab
  // driver, which opens browser windows somebody has to see.
  const hiddenDesktop =
    process.platform === "win32" &&
    !process.env.CI &&
    (!labDriver || realJobArtifacts || realReleaseVersions || commandShots) &&
    process.env.SFDX_HARDIS_UI_VISIBLE !== "true";
  let vscodeExecutablePath: string | undefined;
  if (hiddenDesktop) {
    process.env.SFDX_HARDIS_UI_CODE_EXE = await downloadAndUnzipVSCode();
    vscodeExecutablePath = path.join(
      extensionDevelopmentPath,
      "scripts",
      "hidden-desktop",
      "code-on-hidden-desktop.cmd",
    );
  }

  try {
    await runTests({
      ...(vscodeExecutablePath ? { vscodeExecutablePath } : {}),
      extensionDevelopmentPath,
      extensionTestsPath,
      launchArgs: [
        workspaceDir,
        ...(cdpPort ? [`--remote-debugging-port=${cdpPort}`] : []),
        ...(cdpPort || hiddenDesktop
          ? [
              // A window that is covered, in the background or on another desktop must keep
              // rendering and running its timers
              "--disable-renderer-backgrounding",
              "--disable-background-timer-throttling",
              "--disable-backgrounding-occluded-windows",
              "--disable-features=CalculateNativeWinOcclusion",
            ]
          : []),
        // Documentation screenshots need the Salesforce Extension Pack to look
        // installed (Setup panel), so they load a dedicated extensions folder
        // holding a stub of it instead of disabling extensions altogether.
        ...(docScreenshots
          ? [
              `--extensions-dir=${screenshotExtensionsDir}`,
              // Built-in Copilot would open a chat side bar over the panels
              "--disable-extension=github.copilot",
              "--disable-extension=github.copilot-chat",
              "--disable-extension=GitHub.copilot",
              "--disable-extension=GitHub.copilot-chat",
            ]
          : ["--disable-extensions"]),
        "--disable-workspace-trust",
        "--disable-gpu",
        `--user-data-dir=${userDataDir}`,
      ],
      extensionTestsEnv: {
        ...(cdpPort ? { SFDX_HARDIS_UI_CDP_PORT: String(cdpPort) } : {}),
        // The lab driver, like the perf gate, keeps the actual `sf` on the
        // PATH: it walks the course against real orgs, so a mock would prove
        // nothing. The CI markers go the same way, for the same reason.
        ...(labDriver
          ? {
              SFDX_HARDIS_LAB_DRIVER: "true",
              ...(realRetriever ? { SFDX_HARDIS_REAL_RETRIEVER: "true" } : {}),
              ...(realReleaseVersions
                ? { SFDX_HARDIS_REAL_RELEASE_VERSIONS: "true" }
                : {}),
              ...(realRunningJobs
                ? { SFDX_HARDIS_REAL_RUNNING_JOBS: "true" }
                : realJobArtifacts
                  ? { SFDX_HARDIS_REAL_JOB_ARTIFACTS: "true" }
                  : {}),
              SFDX_HARDIS_LAB_SPECS: process.env.SFDX_HARDIS_LAB_SPECS || "",
              SFDX_HARDIS_LAB_ONLY: process.env.SFDX_HARDIS_LAB_ONLY || "",
              CI: undefined,
              GITHUB_ACTIONS: undefined,
            }
          : {}),
        // Real-CLI perf mode keeps the actual `sf` on the PATH; every other
        // mode but the lab driver answers with the instant mocked CLI
        // (test/fixtures/sf-shim)
        ...(realCliPerf
          ? {
              SFDX_HARDIS_REAL_CLI_PERF: "true",
              // GitHub Actions marks the environment as CI, but sfdx-hardis
              // skips its WebSocket client (so panels, prompts and this test)
              // when CI is set: the gate needs the interactive behavior.
              // An undefined value removes the variable from the child env.
              CI: undefined,
              GITHUB_ACTIONS: undefined,
            }
          : labDriver && !commandShots
            ? {}
            : {
                PATH: `${shimDir}${path.delimiter}${process.env.PATH || ""}`,
                Path: `${shimDir}${path.delimiter}${process.env.Path || process.env.PATH || ""}`,
                SF_MOCK_LOG: mockLogFile,
                SF_MOCK_NODE_MODULES: path.join(
                  extensionDevelopmentPath,
                  "node_modules",
                ),
              }),
        ...(commandShots
          ? {
              SFDX_HARDIS_COMMAND_SHOTS: "true",
              // The specs of the run, resolved by the sfdx-hardis runner, and where the captures
              // and the result of each command go
              SFDX_HARDIS_COMMAND_SHOTS_SPECS:
                process.env.SFDX_HARDIS_COMMAND_SHOTS_SPECS || "",
              SFDX_HARDIS_COMMAND_SHOTS_OUT:
                process.env.SFDX_HARDIS_COMMAND_SHOTS_OUT || "",
              // The real CLI behind the shim, the transcripts it replays, and where it records
              SF_MOCK_PASSTHROUGH: process.env.SF_MOCK_PASSTHROUGH || "",
              SF_MOCK_TRANSCRIPTS: process.env.SF_MOCK_TRANSCRIPTS || "",
              SF_MOCK_RECORD_DIR: process.env.SF_MOCK_RECORD_DIR || "",
              // Reports are captured in Excel by the runner, never opened here
              NO_OPEN: "true",
            }
          : {}),
        VSCODE_SFDX_HARDIS_UI_TEST: "true",
        ...(docScreenshots
          ? {
              SFDX_HARDIS_DOC_SCREENSHOTS: "true",
              SFDX_HARDIS_DOC_SCREENSHOTS_DIR:
                process.env.SFDX_HARDIS_DOC_SCREENSHOTS_DIR ||
                path.join(extensionDevelopmentPath, "doc-screenshots"),
              SFDX_HARDIS_DOC_SCREENSHOTS_ONLY:
                process.env.SFDX_HARDIS_DOC_SCREENSHOTS_ONLY || "",
              SF_MOCK_PROFILE: "docs",
              // Git provider answers (open PRs with CI jobs, merged PRs,
              // go-lives) served from a fixture so the DevOps Pipeline shows
              // feature branches and running jobs (see gitProviderMock.ts)
              SFDX_HARDIS_MOCK_GIT_PROVIDER_FILE: gitProviderFixtureFile,
              // Connected JIRA ticketing provider with the tickets referenced
              // by the mocked pull requests (see ticketProviderMock.ts)
              SFDX_HARDIS_MOCK_TICKET_PROVIDER_FILE: universe
                ? path.join(universeDir, "ticket-provider-mock.json")
                : path.join(
                    extensionDevelopmentPath,
                    "test",
                    "fixtures",
                    "screenshot",
                    "ticket-provider-mock.json",
                  ),
              // Selects the fixture set inside the mocked CLI. Empty means the
              // base universe, unchanged.
              SF_MOCK_UNIVERSE: universeName,
              SF_MOCK_UNIVERSE_DIR: universeDir,
              // Feature branch the contribution cards are captured from. A
              // capture can name its own, like the Level 1 story of a fresh
              // pipeline.
              SFDX_HARDIS_DOC_SCREENSHOTS_BRANCH:
                process.env.SFDX_HARDIS_DOC_SCREENSHOTS_BRANCH ||
                (universe ? universe.featureBranch || "" : ""),
              // What the capture script matches on to find the window
              SFDX_HARDIS_DOC_SCREENSHOTS_TITLE: workspaceName,
              SFDX_HARDIS_DOC_SCREENSHOTS_PROMOTION: promotionVariant
                ? "true"
                : "",
              SFDX_HARDIS_DOC_SCREENSHOTS_ACTION_RECOVERY: actionRecoveryVariant
                ? "true"
                : "",
              SFDX_HARDIS_DOC_SCREENSHOTS_MAJOR_BRANCH_CHECK:
                majorBranchCheckVariant ? "true" : "",
              SFDX_HARDIS_DOC_SCREENSHOTS_DEV_ORGS: devOrgsVariant
                ? "true"
                : "",
              SFDX_HARDIS_DOC_SCREENSHOTS_DEV_ORGS_EMPTY:
                process.env.SFDX_HARDIS_DOC_SCREENSHOTS_DEV_ORGS_EMPTY || "",
              SFDX_HARDIS_DOC_SCREENSHOTS_RECORDED_DEV_ORGS_FILE:
                recordedDevOrgsFile,
              // Answer of hardis:project:dev-org:list in the dev orgs variant
              SF_MOCK_DEV_ORGS_FILE: devOrgsFixtureFile,
              // Statuses and command scenarios of the action recovery variant
              SF_MOCK_ACTION_RECOVERY_FILE: actionRecoveryOverlayFile,
              SF_MOCK_DEPS_STATE: process.env.SF_MOCK_DEPS_STATE || "ok",
              SF_MOCK_VERSIONS_FILE: process.env.SF_MOCK_VERSIONS_FILE || "",
              // Screenshots must not depend on what npm answers today: the
              // "latest version" cache is seeded by the suite instead, and an
              // unroutable proxy makes every outbound HTTP call fail fast.
              HTTP_PROXY: "http://127.0.0.1:9",
              HTTPS_PROXY: "http://127.0.0.1:9",
              NO_PROXY: "localhost,127.0.0.1",
            }
          : {}),
      },
    });
  } catch (err) {
    console.error("Failed to run UI tests", err);
    process.exit(1);
  } finally {
    // Best-effort cleanup of the temp workspace
    try {
      fs.rmSync(workDir, { recursive: true, force: true });
    } catch {
      // Files may still be locked by the just-closed VS Code on Windows
    }
  }
}

main();

/**
 * The checks the major branch deployment check variant serves, one state per
 * major branch of the MyCompany-CRM pipeline: integration running, uat
 * deployable, uatrun not deployable, preprod not deployable and older than the
 * validity, main deployable but deployed since. The dates are counted back from
 * `now`, since whether a check is stale depends on the time of the run. main
 * gets a deployment of the day for the same reason.
 */
function majorBranchCheckFixture(now: number): {
  majorBranchChecks: Record<string, any>;
  branchJobs: Record<string, any>;
} {
  const hoursAgo = (hours: number, extraSeconds = 0) =>
    new Date(now - hours * 3600 * 1000 + extraSeconds * 1000).toISOString();
  const runUrl = (run: number, job: number) =>
    `https://github.com/mycompany/salesforce-crm/actions/runs/${run}/job/${job}`;
  const check = (
    branch: string,
    status: string,
    run: number,
    startedHoursAgo: number,
    durationSeconds: number | null,
  ) => ({
    status,
    name: `Check Major Branch Deployment (${branch})`,
    webUrl: runUrl(run, run * 10),
    startedAt: hoursAgo(startedHoursAgo),
    finishedAt:
      durationSeconds === null
        ? undefined
        : hoursAgo(startedHoursAgo, durationSeconds),
  });
  return {
    majorBranchChecks: {
      integration: check("integration", "running", 1140, 0.08, null),
      uat: check("uat", "success", 1138, 3, 372),
      uatrun: check("uatrun", "failed", 1138, 3, 271),
      preprod: check("preprod", "failed", 1131, 50, 305),
      main: check("main", "success", 1137, 6, 398),
    },
    branchJobs: {
      uatrun: {
        jobs: [
          {
            name: "Deploy to uatrun",
            status: "success",
            webUrl:
              "https://github.com/mycompany/salesforce-crm/actions/runs/1101",
            updatedAt: hoursAgo(120),
          },
        ],
        jobsStatus: "success",
      },
      main: {
        jobs: [
          {
            name: "Deploy to production",
            status: "success",
            webUrl:
              "https://github.com/mycompany/salesforce-crm/actions/runs/1139",
            updatedAt: hoursAgo(1),
          },
        ],
        jobsStatus: "success",
      },
    },
  };
}

/**
 * The development orgs the dev orgs variant serves, as hardis:project:dev-org:list
 * answers them. On integration (BUILD): a sandbox of the current user shared
 * with two teammates and missing three Pull Requests, a shared sandbox up to
 * date, and a teammate's scratch org never backpromoted. On preprod (RUN): the
 * hotfix sandbox, missing a promotion. Developers work on these two target
 * branches, never on uat. The Pull Requests are the merged ones of the base git
 * provider fixture. The dates are counted back from `now`.
 */
function devOrgsFixture(now: number): Record<string, any> {
  const daysAgo = (days: number) =>
    new Date(now - days * 24 * 3600 * 1000).toISOString();
  const prUrl = (number: number) =>
    `https://github.com/mycompany/salesforce-crm/pull/${number}`;
  const alex = { name: "Alex Martin", email: "alex.martin@mycompany.com" };
  const sam = { name: "Sam Dubois", email: "sam.dubois@mycompany.com" };
  const jordan = { name: "Jordan Lee", email: "jordan.lee@mycompany.com" };
  const story = (
    number: number,
    title: string,
    sourceBranch: string,
    mergedDaysAgo: number,
  ) => ({
    number,
    title,
    url: prUrl(number),
    mergedAt: daysAgo(mergedDaysAgo),
    sourceBranch,
    vehicle: false,
    carried: null,
  });
  const pr124 = story(
    124,
    "CRM-1049 Opportunity stage notifications",
    "feature/CRM-1049-opportunity-stage-notification",
    1,
  );
  const pr123 = story(
    123,
    "CRM-1044 Segment field on Account",
    "feature/CRM-1044-account-segment-field",
    3,
  );
  const pr122 = story(
    122,
    "CRM-1038 Minimize Sales User profile",
    "feature/CRM-1038-minimize-sales-profile",
    6,
  );
  const behind = (pullRequests: any[], computedDaysAgo = 0.02) => ({
    count: pullRequests.length,
    oldestMergedAt: pullRequests.length
      ? pullRequests[pullRequests.length - 1].mergedAt
      : null,
    oldestDays: pullRequests.length
      ? Math.floor(
          (now - Date.parse(pullRequests[pullRequests.length - 1].mergedAt)) /
            (24 * 3600 * 1000),
        )
      : null,
    computedAt: daysAgo(computedDaysAgo),
    cutOff: false,
    pullRequests,
  });
  const orgs = [
    {
      orgId: "00D5f0000012XycEAE",
      orgType: "sandbox",
      name: "dev",
      alias: "dev",
      instanceUrl: "https://mycompany--dev.sandbox.my.salesforce.com",
      expirationDate: null,
      targetBranch: "integration",
      owner: alex,
      users: [sam, jordan],
      featureBranches: [
        { name: "feature/CRM-1042-account-hierarchy", lastSeen: daysAgo(1) },
      ],
      registeredAt: daysAgo(40),
      lastActivityAt: daysAgo(1),
      lastBackpromote: {
        date: daysAgo(9),
        parentBranch: "integration",
        pullRequest: 121,
      },
      isDefault: true,
      tags: ["agentforce"],
      isMine: true,
      stale: false,
      startDate: daysAgo(9),
      behind: behind([pr124, pr123, pr122]),
    },
    {
      orgId: "00D5f0000012XydEAE",
      orgType: "sandbox",
      name: "dev2",
      alias: "dev2",
      instanceUrl: "https://mycompany--dev2.sandbox.my.salesforce.com",
      expirationDate: null,
      targetBranch: "integration",
      owner: sam,
      users: [alex],
      featureBranches: [
        { name: "feature/CRM-1055-quote-approval", lastSeen: daysAgo(0.5) },
      ],
      registeredAt: daysAgo(62),
      lastActivityAt: daysAgo(0.5),
      lastBackpromote: {
        date: daysAgo(0.8),
        parentBranch: "integration",
        pullRequest: 124,
      },
      tags: ["demo", "qa"],
      isMine: true,
      stale: false,
      startDate: daysAgo(0.8),
      behind: behind([]),
    },
    {
      orgId: "00D5f0000012XyeEAE",
      orgType: "scratch",
      name: "crm-1061",
      alias: "crm-1061",
      instanceUrl: "https://flow-power-3821-dev-ed.scratch.my.salesforce.com",
      expirationDate: daysAgo(-5).slice(0, 10),
      targetBranch: "integration",
      owner: jordan,
      users: [],
      featureBranches: [
        {
          name: "feature/CRM-1061-opportunity-trigger-recursion",
          lastSeen: daysAgo(0.3),
        },
      ],
      registeredAt: daysAgo(2),
      lastActivityAt: daysAgo(0.3),
      lastBackpromote: null,
      isMine: false,
      stale: false,
      startDate: daysAgo(2),
      behind: behind([pr124]),
    },
    {
      orgId: "00D5f0000012XyfEAE",
      orgType: "sandbox",
      name: "devHotfix",
      alias: "devHotfix",
      instanceUrl: "https://mycompany--devhotfix.sandbox.my.salesforce.com",
      expirationDate: null,
      targetBranch: "preprod",
      owner: sam,
      users: [jordan],
      featureBranches: [
        { name: "fix/CRM-1101-invoice-rounding", lastSeen: daysAgo(0.2) },
      ],
      registeredAt: daysAgo(120),
      lastActivityAt: daysAgo(0.2),
      lastBackpromote: {
        date: daysAgo(50),
        parentBranch: "preprod",
        pullRequest: 108,
      },
      isMine: false,
      stale: false,
      startDate: daysAgo(50),
      behind: behind([
        {
          number: 112,
          title: "Promotion: uat to preprod",
          url: prUrl(112),
          mergedAt: daysAgo(4),
          sourceBranch: "uat",
          vehicle: true,
          carried: [
            {
              number: 117,
              title: "CRM-1024 Case auto escalation",
              url: prUrl(117),
            },
            {
              number: 116,
              title: "CRM-1018 Lead conversion assistant",
              url: prUrl(116),
            },
          ],
        },
      ]),
    },
  ];
  return {
    enabled: true,
    dashboardUrl: "https://github.com/mycompany/salesforce-crm/issues/87",
    currentUser: alex,
    staleDays: 30,
    orgs,
    branches: [],
    warnings: [],
  };
}

/** A TCP port nothing listens on, for the debugging port of the VS Code window. */
function findFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}
