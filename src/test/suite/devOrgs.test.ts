import * as assert from "assert";
import * as fs from "fs";
import * as path from "path";
import {
  buildDevOrgListCommand,
  buildDevOrgRegisterCommand,
  buildDevOrgRemoveCommand,
  devOrgNodeName,
  devOrgEditBranches,
  applySavedDevOrg,
  devOrgsAllowedTags,
  devOrgsReadStatus,
  devOrgTargetBranches,
  DevOrgView,
  isDevOrgsChangeCommand,
  isDevOrgsRegistryEnabled,
  isSameOrgId,
  readDevOrgsOutcome,
  resolveDevOrgConnection,
  sanitizeDevOrgs,
  selectOrgsToRegister,
  withoutDevOrg,
  withRegisteredDevOrg,
} from "../../utils/pipeline/devOrgsUtils";
import { BranchStrategyMermaidBuilder } from "../../utils/pipeline/branchStrategyMermaidBuilder";
import {
  assertFeatureKeysUsedAndClean,
  assertKeysTranslated,
  extractMember,
  readModuleFile,
  REPO_ROOT,
} from "./lwcSourceUtils";
import { buildMajorBranches } from "./pipelineFixtures";

/**
 * Development orgs of the DevOps Pipeline: developer sandboxes and scratch orgs registered by
 * sfdx-hardis (sf hardis:project:dev-org:list), each drawn next to the major branch it targets
 * with the number of Pull Requests it misses.
 *
 * sfdx-hardis is the engine: these tests cover what the extension does with its answer (keep the
 * documented fields, draw the nodes) and the commands it builds for the details window.
 */

const ORG_A = "00D000000000001AAA";
const ORG_B = "00D000000000002AAA";
const ORG_C = "00D000000000003AAA";

function rawOrg(overrides: Record<string, any> = {}): any {
  return {
    orgId: ORG_A,
    orgType: "sandbox",
    name: "dev-alpha",
    alias: "dev-alpha",
    instanceUrl: "https://acme--dev-alpha.sandbox.my.salesforce.com",
    expirationDate: null,
    targetBranch: "integration",
    owner: { name: "Jane Doe", email: "jane@example.com" },
    users: [{ name: "Jane Doe", email: "jane@example.com" }],
    featureBranches: [{ name: "feature/a", lastSeen: "2026-11-01T10:00:00Z" }],
    registeredAt: "2026-10-01T10:00:00Z",
    lastActivityAt: "2026-11-01T10:00:00Z",
    lastBackpromote: null,
    isMine: true,
    stale: false,
    startDate: "2026-10-01T10:00:00Z",
    behind: {
      count: 2,
      oldestMergedAt: "2026-10-10T10:00:00Z",
      oldestDays: 28,
      computedAt: "2026-11-06T10:00:00Z",
      cutOff: false,
      pullRequests: [
        {
          number: 12,
          title: "Older",
          url: "https://github.com/acme/repo/pull/12",
          mergedAt: "2026-10-10T10:00:00Z",
          sourceBranch: "feature/older",
          vehicle: false,
          carried: null,
        },
        {
          number: 15,
          title: "Newer",
          url: "https://github.com/acme/repo/pull/15",
          mergedAt: "2026-10-20T10:00:00Z",
          sourceBranch: "promotion/integration/uat/x",
          vehicle: true,
          carried: [
            {
              number: 14,
              title: "Carried",
              url: "https://github.com/acme/repo/pull/14",
            },
          ],
        },
      ],
    },
    ...overrides,
  };
}

function devOrgs(raws: any[]): DevOrgView[] {
  return sanitizeDevOrgs({ enabled: true, orgs: raws }).orgs;
}

suite("Development orgs", () => {
  suite("answer of sf hardis:project:dev-org:list", () => {
    test("the pipeline reads the list without --refresh, Refresh adds it", () => {
      assert.strictEqual(
        buildDevOrgListCommand(false),
        "sf hardis:project:dev-org:list --skip-connection-check --agent",
      );
      assert.strictEqual(
        buildDevOrgListCommand(true),
        "sf hardis:project:dev-org:list --refresh --skip-connection-check --agent",
      );
      // An older sfdx-hardis
      assert.strictEqual(
        buildDevOrgListCommand(false, false),
        "sf hardis:project:dev-org:list --agent",
      );
    });

    test("a successful answer is the list, with its documented fields only", () => {
      const outcome = readDevOrgsOutcome({
        status: 0,
        result: {
          status: 0,
          devOrgs: {
            enabled: true,
            dashboardUrl: "https://github.com/acme/repo/issues/3",
            currentUser: { name: "Jane", email: "jane@example.com" },
            staleDays: 30,
            orgs: [rawOrg({ secret: "nope" })],
            branches: [],
            warnings: ["one warning"],
          },
        },
      });
      assert.ok("devOrgs" in outcome);
      const view = (outcome as any).devOrgs;
      assert.strictEqual(
        view.dashboardUrl,
        "https://github.com/acme/repo/issues/3",
      );
      assert.strictEqual(view.staleDays, 30);
      assert.deepStrictEqual(view.warnings, ["one warning"]);
      assert.strictEqual(view.orgs.length, 1);
      assert.strictEqual(view.orgs[0].secret, undefined);
      assert.strictEqual(view.orgs[0].nodeName, `org${ORG_A}DevOrg`);
      assert.strictEqual("currentUser" in view, false);
    });

    test("the missing Pull Requests are listed newest first", () => {
      const [org] = devOrgs([rawOrg()]);
      assert.deepStrictEqual(
        org.behind!.pullRequests.map((pullRequest) => pullRequest.number),
        [15, 12],
      );
      assert.strictEqual(org.behind!.pullRequests[0].vehicle, true);
      assert.strictEqual(org.behind!.pullRequests[0].carried!.length, 1);
      assert.strictEqual(org.behind!.pullRequests[1].carried, null);
    });

    test("no git provider token is told apart from other failures", () => {
      const noToken = readDevOrgsOutcome({
        status: 0,
        result: {
          status: 1,
          errorKind: "noGitProvider",
          outputString: "No git provider token",
        },
      });
      assert.deepStrictEqual((noToken as any).error.kind, "noGitProvider");
      const failed = readDevOrgsOutcome({ status: 1, message: "boom" });
      assert.deepStrictEqual((failed as any).error, {
        kind: "other",
        message: "boom",
      });
    });

    test("a turned off registry answers an empty, disabled list", () => {
      const outcome = readDevOrgsOutcome({
        status: 0,
        result: { status: 0, devOrgs: { enabled: false, orgs: [] } },
      });
      assert.strictEqual((outcome as any).devOrgs.enabled, false);
      assert.strictEqual(isDevOrgsRegistryEnabled({}), true);
      assert.strictEqual(
        isDevOrgsRegistryEnabled({ enableDevOrgsRegistry: false }),
        false,
      );
    });

    test("an org without a valid org id is dropped, addresses that are not web ones are removed", () => {
      const orgs = devOrgs([
        rawOrg({ orgId: "not an id" }),
        rawOrg({
          orgId: ORG_B,
          instanceUrl: "javascript:alert(1)",
          behind: {
            count: 1,
            pullRequests: [
              { number: 3, url: "file:///etc/passwd", mergedAt: "x" },
            ],
          },
        }),
      ]);
      assert.strictEqual(orgs.length, 1);
      assert.strictEqual(orgs[0].instanceUrl, "");
      assert.strictEqual(orgs[0].behind!.pullRequests[0].url, "");
    });

    test("an org with no behind yet keeps it null", () => {
      const [org] = devOrgs([rawOrg({ behind: null })]);
      assert.strictEqual(org.behind, null);
    });
  });

  suite("view switch", () => {
    test("no setting keeps a view: the pipeline always opens on the feature branches", () => {
      const packageJson = JSON.parse(
        fs.readFileSync(path.join(REPO_ROOT, "package.json"), "utf8"),
      );
      assert.strictEqual(
        packageJson.contributes.configuration.properties[
          "vsCodeSfdxHardis.pipelineDisplayDevOrgs"
        ],
        undefined,
      );
      const js = readModuleFile("pipeline", "pipeline.js");
      assert.match(js, /@track diagramView = "featureBranches";/);
      assert.doesNotMatch(js, /setDevOrgsDisplay|displayDevOrgs/);
    });

    test("the diagram card has the Major branches / Pull Requests / Dev orgs switch, never the old toggle", () => {
      const html = readModuleFile("pipeline", "pipeline.html");
      assert.match(
        html,
        /<div class="pipeline-diagram-toolbar">[\s\S]*handleShowMajorBranchesView[\s\S]*handleShowFeatureBranchesView[\s\S]*handleShowDevOrgsView/,
      );
      // A row above the diagram: nothing covers it, and nothing follows its layout
      assert.ok(
        html.indexOf("pipeline-diagram-toolbar") <
          html.indexOf("mermaidViewportClass"),
      );
      const css = readModuleFile("pipeline", "pipeline.css");
      const toolbar = css.slice(css.indexOf(".pipeline-diagram-toolbar {"));
      assert.doesNotMatch(
        toolbar.slice(0, toolbar.indexOf("}")),
        /position: absolute/,
      );
      assert.doesNotMatch(
        html,
        /handleToggleFeatureBranches|showFeatureBranches/,
      );
      const js = readModuleFile("pipeline", "pipeline.js");
      assert.match(
        js,
        /this\.diagramView === "majorBranches" && data\.mermaidDiagramMajor/,
      );
      assert.match(
        js,
        /this\.diagramView === "devOrgs" && data\.mermaidDiagramDevOrgs/,
      );
      assert.doesNotMatch(
        js,
        /displayFeatureBranches|pipelineDisplayFeatureBranches/,
      );
      const packageJson = JSON.parse(
        fs.readFileSync(path.join(REPO_ROOT, "package.json"), "utf8"),
      );
      assert.strictEqual(
        packageJson.contributes.configuration.properties[
          "vsCodeSfdxHardis.pipelineDisplayFeatureBranches"
        ],
        undefined,
      );
    });

    test("the + of a list registers an org on its branch", () => {
      const js = readModuleFile("pipeline", "pipeline.js");
      assert.match(js, /case "addDevOrg":\s*this\.handleAddDevOrg\(key\);/);
      assert.match(
        js,
        /SAFE_BRANCH_NAME\.test\(group\.targetBranch \|\| ""\)[\s\S]*?this\._openDevOrgRegistration\(group\.targetBranch\)/,
      );
    });
  });

  suite("pipeline load", () => {
    test("a pass never waits for sf hardis:project:dev-org:list, and a credentials timeout runs nothing", () => {
      const source = fs.readFileSync(
        path.join(REPO_ROOT, "src", "commands", "showPipeline.ts"),
        "utf8",
      );
      const read = source.slice(
        source.indexOf("async function readDevOrgsForPipeline("),
        source.indexOf("function readDevOrgsInBackground("),
      );
      assert.match(read, /void readDevOrgsInBackground\(/);
      assert.doesNotMatch(read, /await loadDevOrgs\(/);
      const load = source.slice(source.indexOf("async function loadDevOrgs("));
      assert.match(
        load,
        /collectProviderCredentialEnvVarsWithStatus\(\);\s*if \(credentials\.timedOut\) \{\s*await refreshProviderCredentialEnvCache\(\);/,
      );
    });
  });

  suite("org just saved", () => {
    const since = "2026-12-29T10:00:00.000Z";
    const list = () => ({
      enabled: true,
      dashboardUrl: null,
      staleDays: 30,
      warnings: [],
      orgs: devOrgs([
        rawOrg({ name: "a", isDefault: true, tags: ["qa"] }),
        rawOrg({ orgId: ORG_B, name: "b", isDefault: false, tags: [] }),
        rawOrg({
          orgId: ORG_C,
          name: "c",
          targetBranch: "uat",
          isDefault: true,
          tags: [],
        }),
      ]),
    });
    const entry = (overrides: any) => ({
      ...rawOrg(),
      orgId: ORG_B,
      defaultSince: null,
      tags: [],
      ...overrides,
    });
    const shown = (view: any) =>
      view.orgs.map((org: DevOrgView) =>
        [org.name, org.targetBranch, org.isDefault, org.tags?.join("+")].join(),
      );

    test("its tags and its default show at once, in place of the previous default of the branch", () => {
      assert.deepStrictEqual(
        shown(
          applySavedDevOrg(
            list(),
            entry({ defaultSince: since, tags: ["run", "qa"] }),
            true,
          ),
        ),
        ["a,integration,false,qa", "b,integration,true,run+qa", "c,uat,true,"],
      );
    });

    test("an org is not shown as default for an old date a more recent default replaced", () => {
      const view = applySavedDevOrg(list(), entry({ defaultSince: since }));
      assert.deepStrictEqual(shown(view), shown(list()));
    });

    test("an org that moves to another branch forgets what it missed", () => {
      const view = applySavedDevOrg(
        list(),
        entry({ orgId: ORG_A, targetBranch: "uat" }),
      );
      assert.strictEqual(shown(view)[0], "a,uat,false,");
      assert.strictEqual(view.orgs[0].behind, null);
      assert.ok(view.orgs[1].behind);
    });

    test("an org just registered joins the list, and can take the place of the default one", () => {
      const list = sanitizeDevOrgs({
        orgs: [{ ...rawOrg(), isDefault: true }],
      });
      const [known] = list.orgs;
      const entry = {
        ...rawOrg(),
        orgId: "00D5f0000099XycEAE",
        name: "dev3",
        targetBranch: known.targetBranch,
        tags: ["qa"],
        defaultSince: "2026-12-31T10:00:00Z",
      };
      const after = withRegisteredDevOrg(list, entry, true).orgs;
      assert.deepStrictEqual(
        after.map((org) => [org.name, org.isDefault]),
        [
          [known.name, false],
          ["dev3", true],
        ],
      );
      assert.deepStrictEqual(after[1].tags, ["qa"]);
      assert.strictEqual(after[1].behind, null);
      assert.strictEqual(
        withRegisteredDevOrg({ ...list, orgs: after }, entry).orgs.length,
        2,
      );
    });

    test("the orgs offered are the logins that are neither a production org nor in the list", () => {
      const login = (username: string, orgId: string, orgType: any) =>
        ({ username, orgId, orgType, alias: username.split(".").pop() }) as any;
      assert.deepStrictEqual(
        selectOrgsToRegister(
          [
            login("me@example.com.prod", "00D5f0000000001EAA", "production"),
            login("me@example.com.dev", ORG_A, "sandbox"),
            login("me@example.com.dev3", "00D5f0000099XycEAE", "sandbox"),
            login('a"b@example.com', "00D5f0000088XycEAE", "scratch"),
          ],
          [{ orgId: ORG_A }],
        ),
        [{ username: "me@example.com.dev3", alias: "dev3" }],
      );
    });

    test("a removed org leaves the list, the others stay as they are", () => {
      const before = list();
      const view = withoutDevOrg(before, ORG_B.slice(0, 15));
      assert.deepStrictEqual(view.orgs, [before.orgs[0], before.orgs[2]]);
    });

    test("an org that is not in the list changes nothing", () => {
      const before = list();
      const orgId = "00D000000000009AAA";
      assert.strictEqual(applySavedDevOrg(before, entry({ orgId })), before);
      assert.strictEqual(applySavedDevOrg(before, null), before);
    });
  });

  suite("list still being read, or not read", () => {
    test("no list and no failure is a list still loading, never a project without orgs", () => {
      assert.strictEqual(devOrgsReadStatus(true, false, false), "loading");
      assert.strictEqual(devOrgsReadStatus(true, true, false), "done");
      assert.strictEqual(devOrgsReadStatus(true, false, true), "failed");
      // The last list stays drawn, with the reason it could not be read again
      assert.strictEqual(devOrgsReadStatus(true, true, true), "failed");
      assert.strictEqual(devOrgsReadStatus(false, false, false), "done");
    });

    test("the first load of the panel and a full reload both draw the orgs once they are read", () => {
      const source = fs.readFileSync(
        path.join(REPO_ROOT, "src", "commands", "showPipeline.ts"),
        "utf8",
      );
      const staged = source.slice(
        source.indexOf("const loadPipelineStaged = "),
        source.indexOf("const loadPipelineFull = "),
      );
      const full = source.slice(
        source.indexOf("const runPipelineFullLoad = "),
        source.indexOf("function showCommitReminder("),
      );
      assert.match(staged, /onDevOrgsChanged: onDevOrgsChanged/);
      assert.match(full, /onDevOrgsChanged: onDevOrgsChanged/);
    });

    test("the notes only show in the Dev orgs view", () => {
      const js = readModuleFile("pipeline", "pipeline.js");
      const html = readModuleFile("pipeline", "pipeline.html");
      assert.match(
        js,
        /get showDevOrgsLegend\(\) \{\s*return \(\s*this\.diagramView === "devOrgs"/,
      );
      assert.match(html, /if:true=\{showDevOrgsLoading\}/);
      assert.match(html, /if:true=\{devOrgsReadError\}/);
    });
  });

  suite("target branches", () => {
    test("developmentBranch then availableTargetBranches, each once, description cut", () => {
      assert.deepStrictEqual(
        devOrgTargetBranches({
          developmentBranch: "integration",
          availableTargetBranches: [
            "integration",
            "preprod,Hotfixes on production",
            "bad branch",
          ],
        }),
        ["integration", "preprod"],
      );
      assert.deepStrictEqual(devOrgTargetBranches({}), []);
    });

    test("the Edit form offers the target branches and the current one, never production otherwise", () => {
      const majors = ["integration", "uat", "preprod", "main"];
      assert.deepStrictEqual(
        devOrgEditBranches(["integration", "preprod"], majors, "uat"),
        ["integration", "preprod", "uat"],
      );
      assert.deepStrictEqual(
        devOrgEditBranches(["integration", "preprod"], majors, "integration"),
        ["integration", "preprod"],
      );
      assert.deepStrictEqual(devOrgEditBranches([], majors, null), majors);
      assert.deepStrictEqual(
        devOrgEditBranches(["integration"], majors, "gone"),
        ["integration"],
      );
    });
  });

  suite("commands of the details window", () => {
    const branches = ["integration", "uat", "main"];

    test("Edit writes the target branch, the owner and the users", () => {
      assert.strictEqual(
        buildDevOrgRegisterCommand(
          {
            orgId: ORG_A,
            targetBranch: "uat",
            owner: "Jane Doe <jane@example.com>",
            users: "Jane Doe <jane@example.com>, john@example.com",
          },
          branches,
        ),
        `sf hardis:project:dev-org:register --org-id ${ORG_A} --target-branch uat --owner "Jane Doe <jane@example.com>" --users "Jane Doe <jane@example.com>, john@example.com" --agent`,
      );
    });

    test("an empty owner keeps the registered one, empty users clear them without an empty argument", () => {
      const command = buildDevOrgRegisterCommand(
        { orgId: ORG_A, targetBranch: "integration", owner: " ", users: "" },
        branches,
      );
      assert.ok(!command.includes("--owner"));
      assert.ok(command.includes('--users ","'));
      assert.ok(!command.includes('""'));
    });

    test("the default org and the tags are passed when sfdx-hardis knows them", () => {
      const request = {
        orgId: ORG_A,
        targetBranch: "uat",
        owner: "",
        users: "",
      };
      const older = buildDevOrgRegisterCommand(request, branches);
      assert.ok(!/default|tags/.test(older), older);
      assert.ok(
        buildDevOrgRegisterCommand(
          { ...request, isDefault: true, tags: "agentforce, qa" },
          branches,
        ).endsWith('--default --tags "agentforce, qa" --agent'),
      );
      assert.ok(
        buildDevOrgRegisterCommand(
          { ...request, isDefault: false, tags: " " },
          branches,
        ).endsWith('--no-default --tags "," --agent'),
      );
      assert.throws(
        () =>
          buildDevOrgRegisterCommand(
            { ...request, isDefault: false, tags: "$(whoami)" },
            branches,
          ),
        /invalidCharacters/,
      );
    });

    test("the tags to pick from come from the project config", () => {
      assert.deepStrictEqual(devOrgsAllowedTags({}), []);
      assert.deepStrictEqual(devOrgsAllowedTags({ devOrgsTags: "qa" }), []);
      assert.deepStrictEqual(
        devOrgsAllowedTags({ devOrgsTags: ["QA", "", "agent", "qa"] }),
        ["qa", "agent"],
      );
    });

    test("an answer without tags comes from an older sfdx-hardis", () => {
      const view = sanitizeDevOrgs({
        orgs: [
          rawOrg(),
          rawOrg({ orgId: ORG_B, isDefault: true, tags: ["qa", 3, ""] }),
        ],
      });
      const [older, current] = view.orgs;
      assert.strictEqual(older.tags, null);
      assert.strictEqual(older.isDefault, false);
      assert.strictEqual(current.isDefault, true);
      assert.strictEqual(current.tags?.[0], "qa");
      assert.ok(!current.tags?.includes(""));
    });

    test("a target branch outside the pipeline, a bad org id or a shell character is refused", () => {
      assert.throws(
        () =>
          buildDevOrgRegisterCommand(
            { orgId: ORG_A, targetBranch: "other", owner: "", users: "" },
            branches,
          ),
        /invalidTargetBranch/,
      );
      assert.throws(
        () =>
          buildDevOrgRegisterCommand(
            { orgId: "00D; rm", targetBranch: "uat", owner: "", users: "" },
            branches,
          ),
        /invalidOrgId/,
      );
      for (const owner of [
        'a"b',
        "$(whoami)",
        "`id`",
        "%PATH%",
        "a\\b",
        "a && b",
      ]) {
        assert.throws(
          () =>
            buildDevOrgRegisterCommand(
              { orgId: ORG_A, targetBranch: "uat", owner, users: "" },
              branches,
            ),
          /invalidCharacters/,
          owner,
        );
      }
    });

    test("registering names the org by its login, which a shell cannot misread", () => {
      const request = {
        username: "me@example.com.dev3",
        targetBranch: "integration",
        owner: "",
        users: "",
        isDefault: true,
        tags: "agentforce, qa",
      };
      assert.strictEqual(
        buildDevOrgRegisterCommand(request, ["integration"]),
        'sf hardis:project:dev-org:register --target-org "me@example.com.dev3" --target-branch integration --default --tags "agentforce, qa" --agent',
      );
      assert.match(
        buildDevOrgRegisterCommand({ ...request, users: "tom@example.com" }, [
          "integration",
        ]),
        / --users "tom@example\.com" /,
      );
      assert.throws(
        () =>
          buildDevOrgRegisterCommand(
            { ...request, username: 'me@example.com" & calc' },
            ["integration"],
          ),
        /invalidOrgId/,
      );
    });

    test("Remove names the org by its id", () => {
      assert.strictEqual(
        buildDevOrgRemoveCommand(ORG_A),
        `sf hardis:project:dev-org:remove --org-id ${ORG_A} --agent`,
      );
      assert.throws(() => buildDevOrgRemoveCommand("bad"), /invalidOrgId/);
    });

    test("the list is read again when a command that changes it ends", () => {
      assert.ok(isDevOrgsChangeCommand("hardis:project:dev-org:register"));
      assert.ok(isDevOrgsChangeCommand("hardis:project:dev-org:remove"));
      // The commands that register the org they work with
      assert.ok(isDevOrgsChangeCommand("sf hardis:work:new --agent"));
      assert.ok(isDevOrgsChangeCommand("sf hardis:work:save"));
      assert.ok(
        isDevOrgsChangeCommand("sf hardis:work:backpromote --auto --json"),
      );
      assert.ok(isDevOrgsChangeCommand("sf hardis:org:create"));
      assert.ok(!isDevOrgsChangeCommand("hardis:project:dev-org:list"));
      assert.ok(!isDevOrgsChangeCommand("sf hardis:work:refresh"));
      assert.ok(!isDevOrgsChangeCommand(undefined));
    });

    test("an org id matches its 15 and 18 characters versions", () => {
      assert.ok(isSameOrgId("00D000000000001", ORG_A));
      assert.ok(isSameOrgId(ORG_A, ORG_A));
      assert.ok(!isSameOrgId(ORG_A, ORG_B));
      assert.ok(!isSameOrgId(undefined, ORG_A));
    });
  });

  suite("Open or Connect in the details window", () => {
    // The orgs of the cached list and of the uncached one, and the answer of sf org display for
    // each username. Records what was called.
    function runners(options: {
      cached?: any[];
      uncached?: any[];
      display?: Record<string, any>;
    }) {
      const calls: string[] = [];
      return {
        calls,
        runners: {
          listOrgs: async ({ useCache }: { useCache: boolean }) => {
            calls.push(useCache ? "list:cached" : "list:uncached");
            return (useCache ? options.cached : options.uncached) || [];
          },
          displayOrg: async (username: string) => {
            calls.push(`display:${username}`);
            const answer = options.display?.[username];
            if (answer instanceof Error) {
              throw answer;
            }
            return answer;
          },
        },
      };
    }

    test("a working login in the cached list shows Open, no uncached list", async () => {
      const r = runners({
        cached: [{ username: "me@acme.com", orgId: ORG_A }],
        display: { "me@acme.com": { connectedStatus: "Connected" } },
      });
      assert.deepStrictEqual(await resolveDevOrgConnection(ORG_A, r.runners), {
        username: "me@acme.com",
        connected: true,
        scratch: false,
      });
      assert.deepStrictEqual(r.calls, ["list:cached", "display:me@acme.com"]);
    });

    test("an expired login shows Connect and keeps the username to replace it", async () => {
      const r = runners({
        cached: [{ username: "me@acme.com", orgId: "00D000000000001" }],
        display: {
          "me@acme.com": { connectedStatus: "RefreshTokenAuthError" },
        },
      });
      assert.deepStrictEqual(await resolveDevOrgConnection(ORG_A, r.runners), {
        username: "me@acme.com",
        connected: false,
        scratch: false,
      });
    });

    test("a login missing from the cache is found in the uncached list", async () => {
      const r = runners({
        cached: [{ username: "other@acme.com", orgId: ORG_B }],
        uncached: [{ username: "me@acme.com", orgId: ORG_A }],
        display: { "me@acme.com": { connectedStatus: "Connected" } },
      });
      const connection = await resolveDevOrgConnection(ORG_A, r.runners);
      assert.strictEqual(connection.connected, true);
      assert.deepStrictEqual(r.calls, [
        "list:cached",
        "list:uncached",
        "display:me@acme.com",
      ]);
    });

    test("no login at all shows Connect without a username", async () => {
      const r = runners({ cached: [], uncached: [] });
      assert.deepStrictEqual(await resolveDevOrgConnection(ORG_A, r.runners), {
        username: null,
        connected: false,
        scratch: false,
      });
    });

    test("the first working login of the org wins, a failing check counts as not connected", async () => {
      const r = runners({
        cached: [
          { username: "old@acme.com", orgId: ORG_A },
          { username: "broken@acme.com", orgId: ORG_A },
          { username: "me@acme.com", orgId: ORG_A },
          { username: "me@acme.com", orgId: ORG_A },
        ],
        display: {
          "old@acme.com": { connectedStatus: "expired access/refresh token" },
          "broken@acme.com": new Error("no auth file"),
          "me@acme.com": { connectedStatus: "Connected" },
        },
      });
      assert.deepStrictEqual(await resolveDevOrgConnection(ORG_A, r.runners), {
        username: "me@acme.com",
        connected: true,
        scratch: false,
      });
      // Each login checked once
      assert.strictEqual(
        r.calls.filter((call) => call === "display:me@acme.com").length,
        1,
      );
    });

    test("an expired login also reads the uncached list: a newer login made in a terminal works", async () => {
      const r = runners({
        cached: [{ username: "old@acme.com", orgId: ORG_A }],
        uncached: [
          { username: "old@acme.com", orgId: ORG_A },
          { username: "me@acme.com", orgId: ORG_A },
        ],
        display: {
          "old@acme.com": { connectedStatus: "RefreshTokenAuthError" },
          "me@acme.com": { connectedStatus: "Connected" },
        },
      });
      assert.deepStrictEqual(await resolveDevOrgConnection(ORG_A, r.runners), {
        username: "me@acme.com",
        connected: true,
        scratch: false,
      });
      // The expired login is checked once, not again from the uncached list
      assert.deepStrictEqual(r.calls, [
        "list:cached",
        "display:old@acme.com",
        "list:uncached",
        "display:me@acme.com",
      ]);
    });

    test("a scratch org works until its Dev Hub says it ended, without sf org display", async () => {
      const active = runners({
        cached: [
          {
            username: "scratch@acme.com",
            orgId: ORG_A,
            orgType: "scratch",
            status: "Active",
          },
        ],
      });
      assert.deepStrictEqual(
        await resolveDevOrgConnection(ORG_A, active.runners),
        { username: "scratch@acme.com", connected: true, scratch: true },
      );
      assert.deepStrictEqual(active.calls, ["list:cached"]);
      // The Dev Hub could not be asked: the login is kept, never offered to Connect
      const unknown = runners({
        cached: [
          { username: "scratch@acme.com", orgId: ORG_A, orgType: "scratch" },
        ],
        display: { "scratch@acme.com": new Error("NoScratchInfo") },
      });
      assert.strictEqual(
        (await resolveDevOrgConnection(ORG_A, unknown.runners)).connected,
        true,
      );
      for (const status of ["Expired", "Deleted"]) {
        const ended = runners({
          cached: [
            {
              username: "scratch@acme.com",
              orgId: ORG_A,
              orgType: "scratch",
              status,
            },
          ],
        });
        assert.deepStrictEqual(
          await resolveDevOrgConnection(ORG_A, ended.runners),
          { username: "scratch@acme.com", connected: false, scratch: true },
          status,
        );
      }
    });

    test("a scratch org the org list did not tell apart is read from sf org display", async () => {
      const r = runners({
        cached: [{ username: "scratch@acme.com", orgId: ORG_A }],
        display: {
          "scratch@acme.com": { devHubId: "hub@acme.com", status: "Expired" },
        },
      });
      assert.strictEqual(
        (await resolveDevOrgConnection(ORG_A, r.runners)).connected,
        false,
      );
    });

    test("a bad org id or a username a shell reads is never checked", async () => {
      const r = runners({
        cached: [{ username: "me@acme.com; calc", orgId: ORG_A }],
      });
      assert.deepStrictEqual(await resolveDevOrgConnection("bad", r.runners), {
        username: null,
        connected: false,
        scratch: false,
      });
      assert.deepStrictEqual(await resolveDevOrgConnection(ORG_A, r.runners), {
        username: null,
        connected: false,
        scratch: false,
      });
      assert.ok(!r.calls.some((call) => call.startsWith("display:")));
    });

    test("Connect and Open use the shared org commands, a scratch org login is never replaced", () => {
      const source = fs.readFileSync(
        path.join(REPO_ROOT, "src", "commands", "showPipeline.ts"),
        "utf8",
      );
      const connect = source.slice(
        source.indexOf("function connectDevOrg("),
        source.indexOf("async function checkDevOrgConnection("),
      );
      // No setDefault: sfdx-hardis asks
      assert.match(
        connect,
        /buildOrgReconnectCommand\(\{\s*instanceUrl: devOrg\?\.instanceUrl,\s*username: isScratch \? null : connection\?\.username,\s*\}\)/,
      );
      const open = source.slice(
        source.indexOf('type === "openDevOrg"'),
        source.indexOf('type === "connectDevOrg"'),
      );
      assert.match(
        open,
        /connection\?\.connected && isSafeUsername\(connection\.username\)\s*\? buildOrgOpenCommand\(connection\.username\)/,
      );
    });

    test("the header shows Checking, then Open or Connect, and raises openorg / connectorg", () => {
      const html = readModuleFile("devOrgDetails", "devOrgDetails.html");
      const header = html.slice(
        html.indexOf("<header"),
        html.indexOf("</header>"),
      );
      assert.match(header, /if:true=\{isCheckingConnection\}/);
      assert.match(
        header,
        /if:true=\{showOpenButton\}[\s\S]*onclick=\{handleOpenOrg\}/,
      );
      assert.match(
        header,
        /if:true=\{showConnectButton\}[\s\S]*onclick=\{handleConnectOrg\}/,
      );
      const js = readModuleFile("devOrgDetails", "devOrgDetails.js");
      assert.match(js, /new CustomEvent\("openorg"\)/);
      assert.match(js, /new CustomEvent\("connectorg"\)/);
    });

    test("Backpromote reads as inactive while the org is not connected, its tooltip says to connect", () => {
      const html = readModuleFile("devOrgDetails", "devOrgDetails.html");
      // A disabled button shows no tooltip of its own: the title sits on a wrapper
      assert.match(
        html,
        /<span title=\{backpromoteTitle\}>\s*<lightning-button[^>]*label=\{i18n\.devOrgBackpromote\}[^>]*disabled=\{backpromoteDisabled\}/,
      );
      const en = JSON.parse(
        fs.readFileSync(path.join(REPO_ROOT, "src", "i18n", "en.json"), "utf8"),
      );
      assert.strictEqual(
        en.devOrgBackpromoteNotConnected,
        "Connect to activate backpromotion",
      );
      // Every tint loses its color when disabled, after the hover rules
      const theme = fs.readFileSync(
        path.join(REPO_ROOT, "resources", "global-theme.css"),
        "utf8",
      );
      for (const tint of ["green", "blue", "red", "amber"]) {
        const disabled = theme.indexOf(
          `.slds-scope[data-theme] .hardis-btn-tinted-${tint} .slds-button:disabled`,
        );
        const hover = theme.indexOf(
          `.slds-scope[data-theme] .hardis-btn-tinted-${tint} .slds-button:hover`,
        );
        assert.ok(disabled > 0, `${tint} disabled rule`);
        assert.ok(
          disabled > hover,
          `${tint} disabled rule after the hover one`,
        );
      }
    });

    test("the pipeline sends the org id only, VS Code picks the login and the URL", () => {
      const html = readModuleFile("pipeline", "pipeline.html");
      assert.match(html, /onopenorg=\{handleDevOrgOpen\}/);
      assert.match(html, /onconnectorg=\{handleDevOrgConnect\}/);
      const js = readModuleFile("pipeline", "pipeline.js");
      assert.match(
        js,
        /type: "openDevOrg",\s*data: \{ orgId: devOrg\.orgId \}/,
      );
      assert.match(
        js,
        /type: "connectDevOrg",\s*data: \{ orgId: devOrg\.orgId \}/,
      );
      // An answer that is not a working login leaves Open and Backpromote off
      assert.match(
        js,
        /this\.devOrgConnectionUsername =\s*data\.connected === true \? data\.username \|\| null : null;/,
      );
      const source = fs.readFileSync(
        path.join(REPO_ROOT, "src", "commands", "showPipeline.ts"),
        "utf8",
      );
      assert.match(
        source,
        /type === "openDevOrg"[\s\S]*?rememberedDevOrgConnection\(data\?\.orgId\)/,
      );
      assert.match(
        source,
        /type === "connectDevOrg"\) \{[^}]*?connectDevOrg\(\s*data\?\.orgId,/,
      );
    });

    test("a login that ends checks the open window again", () => {
      const source = fs.readFileSync(
        path.join(REPO_ROOT, "src", "commands", "showPipeline.ts"),
        "utf8",
      );
      assert.match(
        source,
        /onOrgsChanged\(\(\) => \{[\s\S]*?forgetCachedOrgList\(\)[\s\S]*?type: "devOrgConnectionChanged"/,
      );
      const js = readModuleFile("pipeline", "pipeline.js");
      assert.match(
        js,
        /case "devOrgConnectionChanged":[\s\S]*?if \(this\.showDevOrgModal && this\.selectedDevOrg\) \{\s*this\._requestDevOrgConnection\(\);/,
      );
    });
  });

  suite("nodes in the diagram", () => {
    const branches = buildMajorBranches([
      ["integration", 50, ["uat"]],
      ["uat", 70, ["main"]],
      ["main", 100, []],
    ]);

    function build(
      orgs: DevOrgView[],
      withDevOrgs: boolean,
      onlyMajor = false,
      addBranches: string[] = [],
    ) {
      const builder = new BranchStrategyMermaidBuilder(
        branches,
        true,
        [],
        null,
        "light",
        3,
        undefined,
        {},
        orgs,
      );
      const text = builder.build({
        format: "string",
        withMermaidTag: false,
        onlyMajorBranches: onlyMajor,
        devOrgs: withDevOrgs,
        devOrgAddBranches: addBranches,
      }) as string;
      return { text, groups: builder.getDevOrgGroups() };
    }

    function diagram(
      orgs: DevOrgView[],
      withDevOrgs: boolean,
      onlyMajor = false,
      addBranches: string[] = [],
    ): string {
      return build(orgs, withDevOrgs, onlyMajor, addBranches).text;
    }

    const orgs = devOrgs([
      rawOrg(),
      rawOrg({
        orgId: ORG_B,
        name: "dev-bravo",
        isMine: false,
        stale: true,
        targetBranch: "uat",
        owner: { name: "John", email: "john@example.com" },
      }),
      rawOrg({ orgId: ORG_C, name: "dev-charlie", behind: null }),
      rawOrg({
        orgId: "00D000000000004AAA",
        name: "elsewhere",
        targetBranch: "not-in-pipeline",
      }),
    ]);

    test("the orgs of a branch are one list linked to it without arrowhead", () => {
      const { text, groups } = build(orgs, true);
      assert.match(text, /integrationDevOrgList\(.*\):::diagramList\n/);
      assert.match(text, /integrationDevOrgList -\.+- integrationBranch\n/);
      assert.match(text, /uatDevOrgList -\.+- uatBranch\n/);
      // No arrowhead on either side: an org never deploys to a branch
      assert.doesNotMatch(text, /DevOrgList [^\n]*>/);
      assert.match(
        text,
        /linkStyle [0-9,]+ stroke:#0176d3,stroke-width:1.5px,color:#66788a/,
      );
      assert.deepStrictEqual(
        groups.map((group) => [group.targetBranch, group.devOrgNodeNames]),
        [
          ["integration", [devOrgNodeName(ORG_A), devOrgNodeName(ORG_C)]],
          ["uat", [devOrgNodeName(ORG_B)]],
        ],
      );
    });

    test("my orgs come first, then the default one, the inactive ones last", () => {
      const { groups } = build(
        devOrgs([
          rawOrg({ name: "a-stale", isMine: true, stale: true }),
          rawOrg({ orgId: ORG_B, name: "b-other", isMine: false }),
          rawOrg({
            orgId: ORG_C,
            name: "c-default",
            isMine: false,
            isDefault: true,
          }),
          rawOrg({ orgId: "00D000000000004AAA", name: "z-mine", isMine: true }),
        ]),
        true,
      );
      assert.deepStrictEqual(groups[0].devOrgNodeNames, [
        devOrgNodeName("00D000000000004AAA"),
        devOrgNodeName(ORG_C),
        devOrgNodeName(ORG_B),
        devOrgNodeName(ORG_A),
      ]);
    });

    test("no name of an org is written in the diagram, the webview draws the rows", () => {
      const { text } = build(
        devOrgs([rawOrg({ name: "<img src=x>", tags: ["<b>"] })]),
        true,
      );
      assert.doesNotMatch(text, /<img|<b>|Jane Doe/);
    });

    test("an org whose target branch is not drawn is left out", () => {
      const { text, groups } = build(orgs, true);
      assert.doesNotMatch(text, /not-in-pipeline/);
      assert.ok(!groups.some((g) => g.targetBranch === "not-in-pipeline"));
    });

    test("a target branch no org targets gets an empty list, to register one", () => {
      const { text, groups } = build(devOrgs([rawOrg()]), true, true, [
        "integration",
        "uat",
        "not-in-pipeline",
      ]);
      assert.match(text, /uatDevOrgList -\.+- uatBranch\n/);
      assert.deepStrictEqual(
        groups.map((group) => [
          group.targetBranch,
          group.devOrgNodeNames.length,
        ]),
        [
          ["integration", 1],
          ["uat", 0],
        ],
      );
    });

    test("no list without devOrgs", () => {
      const { text, groups } = build([], false, true, ["integration"]);
      assert.doesNotMatch(text, /DevOrgList/);
      assert.deepStrictEqual(groups, []);
    });

    test("without devOrgs, the full and the major branches diagrams are the ones without development orgs", () => {
      const without = diagram([], false);
      assert.strictEqual(diagram(orgs, false), without);
      assert.strictEqual(diagram(orgs, false, true), diagram([], false, true));
      assert.doesNotMatch(without, /DevOrg/);
    });
  });

  suite("webview", () => {
    test("the details window shows the name, the email and the picture of the owner and the users", () => {
      const person = new Function(
        "getInitials",
        "getUsernameInitials",
        "getUserAvatarClass",
        `return { ${extractMember(readModuleFile("devOrgDetails", "devOrgDetails.js"), "_person(person)")} };`,
      )(
        (name: string) => `initials of ${name}`,
        (name: string) => `username initials of ${name}`,
        (name: string) => `avatar of ${name}`,
      );
      assert.deepStrictEqual(
        person._person({ name: "Jane Doe", email: "jane@example.com" }),
        {
          key: "jane@example.com",
          name: "Jane Doe",
          email: "jane@example.com",
          emailClass: "dev-org-person-email muted",
          initials: "initials of Jane Doe",
          avatarClass: "avatar of Jane Doe",
        },
      );
      const onlyEmail = person._person({
        name: "jane@example.com",
        email: "jane@example.com",
      });
      assert.strictEqual(onlyEmail.name, "");
      assert.strictEqual(
        onlyEmail.initials,
        "username initials of jane@example.com",
      );
    });

    test("the missing Pull Requests go from the oldest to the newest, the older ones folded", () => {
      const js = readModuleFile("devOrgDetails", "devOrgDetails.js");
      const road = new Function(
        "SHOWN_MISSING_PULL_REQUESTS",
        `return { ${["get roadPullRequests()", "get hiddenMissingCount()"]
          .map((signature) => extractMember(js, signature))
          .join(",\n")} };`,
      )(3);
      road.missingPullRequests = [5, 4, 3, 2, 1];
      assert.deepStrictEqual(road.roadPullRequests, [3, 4, 5]);
      assert.strictEqual(road.hiddenMissingCount, 2);
      road.showsAllMissing = true;
      assert.deepStrictEqual(road.roadPullRequests, [1, 2, 3, 4, 5]);
      assert.strictEqual(road.hiddenMissingCount, 0);
    });

    test("the missing Pull Requests are counted from the start date of the org, whatever its last backpromote", () => {
      const js = readModuleFile("devOrgDetails", "devOrgDetails.js");
      const start = (devOrg: any) => {
        const road = new Function(
          `return { ${["get roadStartDate()", "get roadStartLabel()"]
            .map((signature) => extractMember(js, signature))
            .join(",\n")} };`,
        )();
        Object.assign(road, {
          devOrg,
          i18n: {
            devOrgRoadStartRegistered: "registered",
            devOrgRoadStartNever: "never",
          },
          t: (_key: string, { branch }: any) => `backpromote from ${branch}`,
          _formatDate: (date: string) => date,
        });
        return [road.roadStartDate, road.roadStartLabel];
      };
      const lastBackpromote = {
        date: "2026-11-20",
        parentBranch: "integration",
      };
      assert.deepStrictEqual(
        start({ startDate: "2026-11-20", lastBackpromote }),
        ["2026-11-20", "backpromote from integration"],
      );
      // The org targets another branch since
      assert.deepStrictEqual(
        start({ startDate: "2026-09-01", lastBackpromote }),
        ["2026-09-01", "registered"],
      );
      assert.deepStrictEqual(
        start({ startDate: "2026-09-01", lastBackpromote: null }),
        ["2026-09-01", "never"],
      );
    });

    test("registering an org sends its login, its tags and the default org, and waits for its own answers", () => {
      const pipeline = readModuleFile("pipeline", "pipeline.js");
      const sent: any[] = [];
      const panel = new Function(
        "window",
        `return { ${[
          "handleOrgsToRegister(data)",
          "handleDevOrgSave(event)",
          "handleDevOrgChanged(data)",
          "handleCloseDevOrgModal()",
          "_openDevOrgRegistration(targetBranch)",
          "_startDevOrgChange()",
        ]
          .map((signature) => extractMember(pipeline, signature))
          .join(",\n")} };`,
      )({ sendMessageToVSCode: (message: any) => sent.push(message) });
      Object.assign(panel, {
        _devOrgChangeRequestId: 0,
        _devOrgConnectionRequestId: 0,
        pipelineData: {
          devOrgs: [
            {
              name: "dev",
              targetBranch: "integration",
              isDefault: true,
              tags: [],
            },
            { name: "dev2", targetBranch: "integration" },
          ],
        },
      });
      panel._openDevOrgRegistration("integration");
      assert.strictEqual(panel.showDevOrgModal, true);
      assert.deepStrictEqual(panel.devOrgRegistration, {
        targetBranch: "integration",
        orgs: null,
        error: null,
        defaultOrgNames: { integration: "dev" },
        supportsTags: true,
      });
      const asked = sent.pop();
      assert.strictEqual(asked.type, "listOrgsToRegister");
      const orgs = [{ username: "me@example.com.dev3", alias: "dev3" }];
      panel.handleOrgsToRegister({ requestId: -1, orgs });
      assert.strictEqual(panel.devOrgRegistration.orgs, null);
      panel.handleOrgsToRegister({ requestId: asked.data.requestId, orgs });
      assert.deepStrictEqual(panel.devOrgRegistration.orgs, orgs);
      panel.handleDevOrgSave({
        detail: {
          username: "me@example.com.dev3",
          targetBranch: "integration",
          owner: "",
          users: "",
          isDefault: true,
          tags: "qa",
        },
      });
      const saved = sent.pop();
      assert.strictEqual(saved.type, "registerDevOrg");
      assert.strictEqual(saved.data.username, "me@example.com.dev3");
      assert.strictEqual(saved.data.orgId, undefined);
      assert.strictEqual(saved.data.isDefault, true);
      assert.strictEqual(saved.data.tags, "qa");
      panel.handleDevOrgChanged({
        requestId: saved.data.requestId,
        error: "refused",
      });
      assert.strictEqual(panel.showDevOrgModal, true);
      panel.handleDevOrgChanged({ requestId: panel._startDevOrgChange() });
      assert.strictEqual(panel.showDevOrgModal, false);
      assert.strictEqual(panel.devOrgRegistration, null);
    });

    test("the count bubbles are drawn again at every fit, never without a width", () => {
      const js = readModuleFile("pipeline", "pipeline.js");
      const fit = js.slice(
        js.indexOf("  _applyMermaidZoom(mermaidSvg) {"),
        js.indexOf("  _getAvailableMermaidViewportHeight("),
      );
      assert.match(fit, /this\._drawNodeCountBubbles\(mermaidSvg\);/);
      const draw = js.slice(
        js.indexOf("  _drawNodeCountBubbles(mermaidSvg) {"),
      );
      assert.match(draw, /viewport\.clientWidth <= 1/);
      assert.match(
        draw,
        /\.hardis-count-bubble"\)\s*\.forEach\(\(bubble\) => bubble\.remove\(\)\)/,
      );
    });

    test("the Dev orgs view only exists when the project keeps the list", () => {
      const html = readModuleFile("pipeline", "pipeline.html");
      assert.match(
        html,
        /<template if:true=\{devOrgsEnabled\}>\s*<button[^>]*onclick=\{handleShowDevOrgsView\}/,
      );
      const source = fs.readFileSync(
        path.join(REPO_ROOT, "src", "commands", "showPipeline.ts"),
        "utf8",
      );
      // A forced read of the dev orgs asked during a load runs after it, never merged into it
      assert.match(
        source,
        /if \(opts\?\.devOrgsMaxAgeMs !== undefined\) \{\s*return fullLoadInFlight\.then\(\(\) => loadPipelineFull\(opts\)\);/,
      );
    });

    test("a click in a list is routed before the nodes, the chip of an org to its backpromote", () => {
      const js = readModuleFile("pipeline", "pipeline.js");
      const listRoute = js.indexOf('target.closest("[data-list-action]")');
      const nodeLookup = js.indexOf(
        'const mermaidNode = target.closest("g.node");',
      );
      assert.ok(listRoute > 0, "list route");
      assert.ok(listRoute < nodeLookup, "list route before the node lookup");
      assert.match(
        js,
        /case "backpromote":\s*this\.handleBackpromoteDevOrgChip\(key\);/,
      );
      assert.match(js, /case "devOrg":\s*this\.handleOpenDevOrgNode\(key\);/);
      assert.match(
        js,
        /type: "backpromoteDevOrg",\s*data: \{ orgId: devOrg\.orgId, parentBranch: devOrg\.targetBranch \}/,
      );
      const source = fs.readFileSync(
        path.join(REPO_ROOT, "src", "commands", "showPipeline.ts"),
        "utf8",
      );
      assert.match(
        source,
        /type === "backpromoteDevOrg"[\s\S]*?vscode-sfdx-hardis\.showBackpromote/,
      );
    });

    test("a backpromote run from its panel refreshes the DevOps Pipeline", () => {
      const source = fs.readFileSync(
        path.join(REPO_ROOT, "src", "commands", "showBackpromote.ts"),
        "utf8",
      );
      assert.match(
        source,
        /emitCommandCompleted\("hardis:work:backpromote", "success"\)/,
      );
      assert.ok(isDevOrgsChangeCommand("hardis:work:backpromote"));
    });

    test("the Edit form sends the tags and the default org to sfdx-hardis, only when they changed", () => {
      const details = readModuleFile("devOrgDetails", "devOrgDetails.js");
      const pipeline = readModuleFile("pipeline", "pipeline.js");
      const sent: any[] = [];
      class CustomEventStub {
        detail: any;
        constructor(_name: string, init: any) {
          this.detail = init?.detail;
        }
      }
      const parent = new Function(
        "window",
        `return { handleCloseDevOrgModal() {}, ${extractMember(pipeline, "handleDevOrgSave(event)")}, ${extractMember(pipeline, "_startDevOrgChange()")} };`,
      )({ sendMessageToVSCode: (message: any) => sent.push(message.data) });
      const members = [
        "handleEdit()",
        "_openForm(devOrg)",
        "handleTargetBranchChange(event)",
        "handleDefaultChange(event)",
        "handleSave()",
        "_changedTagsAndDefault()",
      ].map((signature) => extractMember(details, signature));
      const openForm = (overrides: any = {}) => {
        const form = new Function(
          "CustomEvent",
          `return { ${members.join(",\n")} };`,
        )(CustomEventStub);
        Object.assign(form, {
          devOrg: rawOrg(),
          majorBranches: ["integration", "uat"],
          targetBranch: "integration",
          tags: ["qa"],
          isDefault: true,
          supportsTags: true,
          hasTagOptions: true,
          _formatPerson: () => "",
          dispatchEvent: (event: any) => parent.handleDevOrgSave(event),
          ...overrides,
        });
        form.handleEdit();
        return form;
      };
      const save = (form: any) => {
        form.handleSave();
        const { isDefault, tags } = sent.pop();
        return { isDefault, tags };
      };
      const moveTo = (form: any, value: string) =>
        form.handleTargetBranchChange({ detail: { value } });
      const unchanged = { isDefault: undefined, tags: undefined };

      assert.deepStrictEqual(save(openForm()), unchanged);
      let form = openForm();
      form.editTags = ["qa", "agent"];
      form.editIsDefault = false;
      assert.deepStrictEqual(save(form), {
        isDefault: false,
        tags: "qa, agent",
      });
      form = openForm();
      form.editTags = [];
      assert.deepStrictEqual(save(form), { isDefault: undefined, tags: "" });
      // Free text, when the project defines no tag
      form = openForm({ hasTagOptions: false });
      form.editTagsText = "qa , agent";
      assert.strictEqual(save(form).tags, "qa, agent");
      // Another target branch: not its default org, unless asked for
      form = openForm();
      moveTo(form, "uat");
      assert.strictEqual(form.editIsDefault, false);
      assert.notStrictEqual(save(form).isDefault, true);
      form.handleDefaultChange({ target: { checked: true } });
      assert.strictEqual(save(form).isDefault, true);
      moveTo(form, "integration");
      assert.deepStrictEqual(save(form), unchanged);
      // The list was read again while the form was open
      form = openForm();
      form.tags = ["qa", "added-by-somebody"];
      form.isDefault = false;
      assert.deepStrictEqual(save(form), unchanged);
      // Older sfdx-hardis
      form = openForm({ supportsTags: false });
      form.editIsDefault = false;
      assert.deepStrictEqual(save(form), unchanged);
    });

    test("the window shows Saving, closes once the org is saved, stays open with the reason when not", () => {
      const pipeline = readModuleFile("pipeline", "pipeline.js");
      const sent: any[] = [];
      const panel = new Function(
        "window",
        `return { ${[
          "handleCloseDevOrgModal()",
          "handleDevOrgSave(event)",
          "handleDevOrgRemove(event)",
          "handleDevOrgChanged(data)",
          "_startDevOrgChange()",
        ]
          .map((signature) => extractMember(pipeline, signature))
          .join(",\n")} };`,
      )({ sendMessageToVSCode: (message: any) => sent.push(message) });
      const save = () => {
        Object.assign(panel, { showDevOrgModal: true });
        panel.handleDevOrgSave({ detail: { orgId: ORG_A } });
        return sent.pop().data.requestId;
      };
      Object.assign(panel, {
        _devOrgChangeRequestId: 0,
        _devOrgConnectionRequestId: 0,
      });

      let requestId = save();
      assert.strictEqual(panel.devOrgChanging, true);
      assert.strictEqual(panel.showDevOrgModal, true);
      panel.handleDevOrgChanged({ requestId, error: "refused" });
      assert.strictEqual(panel.devOrgChanging, false);
      assert.strictEqual(panel.showDevOrgModal, true);
      assert.strictEqual(panel.devOrgChangeError, "refused");

      requestId = save();
      assert.strictEqual(panel.devOrgChangeError, null);
      panel.handleDevOrgChanged({ requestId, error: null });
      assert.strictEqual(panel.showDevOrgModal, false);

      // Closed by the user meanwhile, then another org opened: its window is not touched
      // Remove waits for its answer the same way
      Object.assign(panel, { showDevOrgModal: true });
      panel.handleDevOrgRemove({ detail: { orgId: ORG_A } });
      const removal = sent.pop();
      assert.strictEqual(removal.type, "removeDevOrg");
      assert.strictEqual(removal.data.orgId, ORG_A);
      assert.strictEqual(panel.devOrgChanging, true);
      assert.strictEqual(panel.showDevOrgModal, true);
      panel.handleDevOrgChanged({ requestId: removal.data.requestId });
      assert.strictEqual(panel.showDevOrgModal, false);

      requestId = save();
      panel.handleCloseDevOrgModal();
      panel.showDevOrgModal = true;
      panel.handleDevOrgChanged({ requestId, error: null });
      assert.strictEqual(panel.showDevOrgModal, true);
      panel.handleDevOrgChanged({ requestId, error: "refused" });
      assert.strictEqual(panel.devOrgChangeError, null);
      assert.deepStrictEqual(sent.pop(), {
        type: "devOrgChangeErrorNotShown",
        data: { error: "refused" },
      });
    });

    test("Save and Remove run in the background, never in a command tab", () => {
      const source = fs.readFileSync(
        path.join(REPO_ROOT, "src", "commands", "showPipeline.ts"),
        "utf8",
      );
      const handler = source.slice(
        source.indexOf('type === "registerDevOrg"'),
        source.indexOf('type === "devOrgChangeErrorNotShown"'),
      );
      assert.match(handler, /changeDevOrgFromWindow\([\s\S]*devOrgSave\(/);
      assert.match(handler, /changeDevOrgFromWindow\([\s\S]*devOrgRemoval\(/);
      assert.doesNotMatch(handler, /execute-command/);
    });

    test("the details window is a child component driven by props and events", () => {
      const html = readModuleFile("pipeline", "pipeline.html");
      assert.match(
        html,
        /<s-dev-org-details[\s\S]*onrefresh=\{handleDevOrgRefresh\}/,
      );
      const js = readModuleFile("devOrgDetails", "devOrgDetails.js");
      for (const event of ["close", "refresh", "backpromote", "remove"]) {
        assert.ok(js.includes(`new CustomEvent("${event}"`), event);
      }
      assert.ok(
        js.includes('new CustomEvent(this.isRegistering ? "register" : "save"'),
      );
      assert.match(html, /onregister=\{handleDevOrgSave\}/);
    });

    test("the Backpromote panel accepts the org and the parent branch it is opened for", () => {
      const command = fs.readFileSync(
        path.join(REPO_ROOT, "src", "commands", "showBackpromote.ts"),
        "utf8",
      );
      assert.match(command, /targetOrgUsername/);
      assert.match(
        command,
        /acceptRequestedChoices\(current, requestedChoices\)/,
      );
    });

    test("every label is translated in the 9 locales, used, and clean", () => {
      const sources = [
        readModuleFile("devOrgDetails", "devOrgDetails.js"),
        readModuleFile("devOrgDetails", "devOrgDetails.html"),
        readModuleFile("pipeline", "pipeline.js"),
        readModuleFile("pipeline", "pipeline.html"),
        readModuleFile("diagramListUtils", "diagramListUtils.js"),
        fs.readFileSync(
          path.join(REPO_ROOT, "src", "commands", "showPipeline.ts"),
          "utf8",
        ),
      ].join("\n");
      const used = new Set<string>();
      for (const match of sources.matchAll(
        /(?:i18n\.|\bt\(\s*")((?:devOrg|legendDevOrg|menuDevOrgs|menuRegisterDevOrg)\w*)/g,
      )) {
        used.add(match[1]);
      }
      assert.ok(used.size > 40, `only ${used.size} keys found`);
      assertKeysTranslated(used);
      assertFeatureKeysUsedAndClean(
        (key) =>
          /^(devOrg|legendDevOrg|menuDevOrgsDashboard|menuRegisterDevOrg)/.test(
            key,
          ),
        used,
      );
    });
  });
});
