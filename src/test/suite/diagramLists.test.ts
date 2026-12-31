import * as assert from "assert";
import * as fs from "fs";
import * as path from "path";
import { PullRequest } from "../../utils/gitProviders/types";
import { BranchStrategyMermaidBuilder } from "../../utils/pipeline/branchStrategyMermaidBuilder";
import { computeDiagramLayout } from "../../utils/pipeline/diagramLayoutUtils";
import {
  assertFeatureKeysUsedAndClean,
  assertKeysTranslated,
  readModuleFile,
  REPO_ROOT,
} from "./lwcSourceUtils";
import { buildMajorBranches, buildPullRequest as pr } from "./pipelineFixtures";

/**
 * Lists of the DevOps Pipeline diagram: the feature branches or the development orgs of a target
 * branch, in one box left of it. The extension reserves the box and orders the branches, the
 * webview draws the rows (s/diagramListUtils, run here on a small stand-in for the DOM).
 */

const BRANCHES = buildMajorBranches([
  ["integration", 50, ["uat_project"]],
  ["uat_project", 70, ["preprod"]],
  ["uat_run", 80, ["preprod"]],
  ["preprod", 90, ["main"]],
  ["main", 100, []],
]);

function build(pullRequests: PullRequest[], onlyMajorBranches = false) {
  const builder = new BranchStrategyMermaidBuilder(
    BRANCHES,
    true,
    pullRequests,
    null,
    "light",
  );
  const text = builder.build({
    format: "string",
    withMermaidTag: false,
    onlyMajorBranches,
  }) as string;
  return { text, groups: builder.getFeatureBranchGroups() };
}

/** What the module uses of a DOM element */
class FakeElement {
  children: Array<FakeElement | string> = [];
  attributes: Record<string, string> = {};
  className = "";
  classList = {
    add: (name: string) => {
      this.className = `${this.className} ${name}`;
    },
  };
  title = "";
  type = "";
  constructor(readonly tag: string) {}
  append(...nodes: Array<FakeElement | string>) {
    this.children.push(...nodes);
  }
  setAttribute(name: string, value: string) {
    this.attributes[name] = value;
  }
  getAttribute(name: string) {
    return this.attributes[name] ?? null;
  }
  querySelector(tag: string) {
    return this.all().find((element) => element.tag === tag) || null;
  }
  set textContent(value: string) {
    this.children = [value];
  }
  get textContent(): string {
    return this.children
      .map((child) => (typeof child === "string" ? child : child.textContent))
      .join("");
  }
  all(): FakeElement[] {
    return this.children.flatMap((child) =>
      typeof child === "string" ? [] : [child, ...child.all()],
    );
  }
  withClass(name: string) {
    return this.all().filter((element) =>
      element.className.split(" ").includes(name),
    );
  }
  withAction(name: string) {
    return this.all().filter(
      (element) => element.attributes["data-list-action"] === name,
    );
  }
}

const lists = (() => {
  const source = readModuleFile("diagramListUtils", "diagramListUtils.js")
    .replace(/^import .*$/gm, "")
    .replace(/^export function/gm, "function");
  return new Function(
    "document",
    "getUserAvatarClass",
    "getInitials",
    `${source}\nreturn { sortFeaturePullRequests, getActiveJobUrl, drawFeatureList, drawDevOrgList };`,
  )(
    {
      createElement: (tag: string) => new FakeElement(tag),
      createElementNS: (_ns: string, tag: string) => new FakeElement(tag),
    },
    () => "hardis-avatar",
    (name: string) => (name || "").slice(0, 2),
  );
})();

const t = (key: string, params: Record<string, unknown> = {}) =>
  [key, ...Object.values(params)].join(" ");

function node(): FakeElement {
  const created = new FakeElement("g");
  const frame = new FakeElement("rect");
  Object.assign(frame.attributes, {
    x: "-140",
    y: "-90",
    width: "280",
    height: "180",
  });
  created.append(frame);
  return created;
}

suite("DevOps Pipeline diagram lists", () => {
  suite("order of the branches", () => {
    const links = [
      { source: "integration", target: "uat_project" },
      { source: "uat_project", target: "preprod" },
      { source: "uat_run", target: "preprod" },
      { source: "preprod", target: "main" },
    ];

    test("mermaid does not cut the lists, at any zoom level", () => {
      const { text } = build([pr({ number: 1 })]);
      const wrappingWidth = Number(/"wrappingWidth": (\d+)/.exec(text)?.[1]);
      const labels = [...text.matchAll(/display:block;width:(\d+)px/g)];
      assert.strictEqual(labels.length, 1);
      assert.ok(labels.every((label) => Number(label[1]) <= wrappingWidth));
    });

    test("the branch with the most branches behind it is at the bottom", () => {
      for (const names of [
        ["main", "preprod", "uat_project", "uat_run", "integration"],
        ["integration", "uat_run", "uat_project", "preprod", "main"],
      ]) {
        const { order } = computeDiagramLayout(names, links);
        assert.deepStrictEqual(order, [
          "main",
          "preprod",
          "uat_run",
          "uat_project",
          "integration",
        ]);
      }
    });

    test("the columns count from the farthest branch", () => {
      const { columns, starts } = computeDiagramLayout(
        ["main", "preprod", "uat_project", "uat_run", "integration"],
        links,
      );
      assert.deepStrictEqual(
        [...columns],
        [
          ["main", 3],
          ["preprod", 2],
          ["uat_project", 1],
          ["uat_run", 1],
          ["integration", 0],
        ],
      );
      assert.deepStrictEqual(starts, ["uat_run", "integration"]);
    });

    test("a loop in the merge targets ends, with every branch once", () => {
      const { order } = computeDiagramLayout(
        ["a", "b", "c"],
        [
          { source: "a", target: "b" },
          { source: "b", target: "a" },
          { source: "c", target: "unknown" },
        ],
      );
      assert.deepStrictEqual([...order].sort(), ["a", "b", "c"]);
    });

    test("the major branches view follows the same order, without list nor invisible node", () => {
      const { text } = build([pr({ number: 1 })], true);
      assert.ok(
        text.indexOf("uat_runBranch(") < text.indexOf("uat_projectBranch("),
      );
      assert.doesNotMatch(text, /PrList|Space/);
    });
  });

  suite("boxes", () => {
    test("every list is in the first column, however far its branch is", () => {
      const { text } = build([
        pr({ number: 1 }),
        pr({ number: 2, targetBranch: "preprod" }),
      ]);
      assert.match(text, /integrationPrList -\.- integrationBranch\n/);
      assert.match(text, /preprodPrList -\.\.\.- preprodBranch\n/);
      // uat_run is the first of its line and has no list: an invisible node holds its place
      assert.match(text, /uat_runBranchSpace ~~~~ uat_runBranch\n/);
      assert.match(text, /style integrationPrListBox fill:none,stroke:none;/);
      // The links of the lists are declared first: the order of the branches depends on it
      assert.ok(text.indexOf("PrList -.") < text.indexOf(" ==>"));
    });

    test("the branch of another Pull Request keeps its link to its own target", () => {
      const { text } = build([
        pr({ number: 1, sourceBranch: "feature/a" }),
        pr({
          number: 2,
          sourceBranch: "feature/b",
          targetBranch: "feature/a",
        }),
      ]);
      assert.match(text, /feature_aPrList -\.+- feature_aBranch\n/);
      assert.match(
        text,
        /feature_aBranch \S+\|"<a href='https:\/\/git\.example\.com\/pr\/1'.*#1.*\| integrationBranch\n/,
      );
    });

    test("a merge target without configuration is drawn only when a Pull Request targets it", () => {
      const branches = buildMajorBranches([["uat", 70, ["preprod"]]]);
      const view = (pullRequests: PullRequest[], onlyMajorBranches: boolean) =>
        new BranchStrategyMermaidBuilder(
          branches,
          true,
          pullRequests,
          null,
          "light",
        ).build({
          format: "string",
          withMermaidTag: false,
          onlyMajorBranches,
        }) as string;
      assert.doesNotMatch(view([], true), /preprodBranch/);
      assert.doesNotMatch(view([], false), /preprodBranch/);
      const targeted = view(
        [pr({ number: 1, targetBranch: "preprod" })],
        false,
      );
      assert.match(targeted, /uatBranch ==>.* preprodBranch\n/);
      assert.match(targeted, /preprodBranch[[(].*preprod/);
    });

    test("the style of a link is the one of the link at its position", () => {
      const { text } = build([
        pr({ number: 1, jobsStatus: "running" }),
        pr({ number: 2, targetBranch: "preprod" }),
      ]);
      const links = text
        .split("\n")
        .filter((line) => /\w (-\.+-|~~~+|==>|-\.->)/.test(line));
      const promotions = links
        .map((line, index) => (line.includes("==>") ? index : -1))
        .filter((index) => index >= 0);
      const styled = [...text.matchAll(/linkStyle ([0-9,]+) /g)].flatMap(
        (match) => match[1].split(",").map(Number),
      );
      assert.ok(promotions.length > 0);
      assert.ok(
        styled.every((index) => index < links.length),
        `${styled} of ${links.length}`,
      );
      const promotionStyle = [...text.matchAll(/linkStyle ([0-9,]+) (.*)/g)]
        .filter((match) =>
          match[1].split(",").map(Number).includes(promotions[0]),
        )
        .map((match) => match[1].split(",").map(Number));
      assert.ok(
        promotionStyle.flat().every((index) => promotions.includes(index)),
        "a promotion shares its style with promotions only",
      );
    });

    test("a list holds 5 rows, and a sixth Pull Request takes the place of the last row", () => {
      const many = (count: number) =>
        build(
          Array.from({ length: count }, (_, index) =>
            pr({ number: index + 1 }),
          ),
        ).groups[0];
      assert.strictEqual(many(5).visibleCount, 5);
      assert.strictEqual(many(6).visibleCount, 6);
      assert.strictEqual(many(7).visibleCount, 5);
      assert.strictEqual(many(28).visibleCount, 5);
      assert.strictEqual(many(28).pullRequests.length, 28);
    });

    test("no title nor branch of a Pull Request is written in the diagram", () => {
      const { text } = build([
        pr({ number: 1, title: "<img src=x>", sourceBranch: "feature/<b>" }),
      ]);
      assert.doesNotMatch(text, /<img|<b>|feature/);
    });
  });

  suite("rows of the feature branches", () => {
    const group = (pullRequests: PullRequest[], visibleCount = 5) => ({
      nodeName: "integrationPrList",
      targetBranch: "integration",
      visibleCount,
      pullRequests,
    });

    test("my Pull Request first, then the ones that need someone, then the newest", () => {
      const sorted = lists.sortFeaturePullRequests(
        group([
          pr({ number: 9 }),
          pr({ number: 8, mergeStatus: "conflicts" }),
          pr({ number: 7 }),
          pr({ number: 6, jobsStatus: "failed" }),
          pr({ number: 5 }),
        ]),
        5,
      );
      assert.deepStrictEqual(
        sorted.map((item: PullRequest) => item.number),
        [5, 8, 6, 9, 7],
      );
    });

    test("the pill opens the running job, else the pending, the failed or the latest one", () => {
      const job = (status: string) => ({
        name: status,
        status,
        webUrl: `https://git.example.com/job/${status}`,
      });
      const url = (...statuses: string[]) =>
        lists
          .getActiveJobUrl({ jobs: statuses.map(job) })
          .split("/")
          .pop();
      assert.strictEqual(
        url("success", "failed", "pending", "running"),
        "running",
      );
      assert.strictEqual(url("success", "failed", "pending"), "pending");
      assert.strictEqual(url("success", "failed"), "failed");
      assert.strictEqual(url("success"), "success");
      assert.strictEqual(lists.getActiveJobUrl({}), "");
    });

    test("a row has a pill that opens the job and a button that opens the Pull Request", () => {
      const drawn = node();
      lists.drawFeatureList(
        drawn,
        group([
          pr({
            number: 7,
            jobsStatus: "running",
            jobs: [
              {
                name: "check",
                status: "running",
                webUrl: "https://git.example.com/job/7",
              },
            ] as any,
          }),
          pr({ number: 6, title: "<b>raw</b>", mergeStatus: "conflicts" }),
        ]),
        { currentPrNumber: 7, t },
      );
      const [running] = drawn.withAction("job");
      assert.strictEqual(running.attributes["data-list-key"], "7");
      assert.ok(running.className.includes("hardis-status-running"));
      // Without a job, the pill tells the status and opens nothing
      assert.strictEqual(drawn.withAction("job").length, 1);
      assert.strictEqual(drawn.withClass("hardis-dlist-job").length, 2);
      assert.strictEqual(drawn.withAction("pullRequest").length, 2);
      assert.strictEqual(drawn.withClass("current").length, 1);
      // The title is text, never HTML
      assert.strictEqual(
        drawn.withClass("hardis-dlist-name")[1].textContent,
        "<b>raw</b>",
      );
      // The header counts the Pull Requests, the running jobs and the conflicts
      const head = drawn.withClass("hardis-dlist-head")[0];
      assert.strictEqual(head.textContent, "integration21⚠1");
      assert.strictEqual(drawn.withAction("others").length, 1);
    });

    test("the other Pull Requests open from the last row", () => {
      const drawn = node();
      lists.drawFeatureList(
        drawn,
        group(
          Array.from({ length: 9 }, (_, index) => pr({ number: 9 - index })),
        ),
        { currentPrNumber: 0, t },
      );
      assert.strictEqual(drawn.withClass("hardis-dlist-row").length, 5);
      const more = drawn.withClass("hardis-dlist-more")[0];
      assert.strictEqual(more.textContent, "diagramListSeeOthers 4");
      assert.strictEqual(more.attributes["data-list-key"], "integrationPrList");
    });

    test("the moving links are found by the id of their label, never by position", () => {
      const js = readModuleFile("pipeline", "pipeline.js");
      const start = js.indexOf("  applyLinkAnimations() {");
      const body = js.slice(start, js.indexOf("handleMessage(", start));
      // An invisible link has a label and no path: pairing by position shifts every link after it
      assert.match(body, /g\.edgeLabels g\.label\[data-id\]/);
      assert.match(
        body,
        /path\[id\$="\$\{label\.getAttribute\("data-id"\)\}"\]/,
      );
      assert.doesNotMatch(body, /edgePaths\[/);
    });

    test("the pill pulses while its job is active, never when motion is reduced", () => {
      const css = fs.readFileSync(
        path.join(REPO_ROOT, "resources", "global-theme.css"),
        "utf8",
      );
      assert.match(
        css,
        /\.hardis-dlist-job\.hardis-status-running,\s*#graphDiv \.hardis-dlist-job\.hardis-status-pending \{\s*animation: hardis-dot-pulse/,
      );
      assert.match(
        css,
        /prefers-reduced-motion: reduce\) \{\s*#graphDiv \.hardis-dlist-job\.hardis-status-running,[\s\S]*?animation: none;/,
      );
    });
  });

  suite("rows of the development orgs", () => {
    const org = (overrides: Record<string, unknown> = {}) => ({
      nodeName: "orgADevOrg",
      name: "dev-alpha",
      orgType: "sandbox",
      targetBranch: "integration",
      owner: { name: "Jane Doe", email: "jane@example.com" },
      tags: null,
      isDefault: false,
      stale: false,
      behind: null,
      ...overrides,
    });
    const draw = (...orgs: any[]) => {
      const drawn = node();
      lists.drawDevOrgList(
        drawn,
        { nodeName: "integrationDevOrgList", targetBranch: "integration" },
        orgs,
        { t },
      );
      return drawn;
    };

    test("a row opens the details, its chip the backpromote", () => {
      const drawn = draw(org({ behind: { count: 3, cutOff: false } }));
      assert.strictEqual(
        drawn.withAction("devOrg")[0].attributes["data-list-key"],
        "orgADevOrg",
      );
      const chip = drawn.withAction("backpromote")[0];
      assert.strictEqual(chip.textContent, "devOrgBehindChip 3");
      assert.strictEqual(chip.attributes["data-list-key"], "orgADevOrg");
    });

    test("one missing Pull Request, a cut off count, none, and not known yet", () => {
      const chip = (behind: unknown) =>
        draw(org({ behind })).withAction("backpromote")[0]?.textContent;
      assert.strictEqual(chip({ count: 1 }), "devOrgBehindChipOne");
      assert.strictEqual(
        chip({ count: 7, cutOff: true }),
        "devOrgBehindChip 7+",
      );
      const upToDate = draw(org({ behind: { count: 0 } }));
      assert.strictEqual(upToDate.withAction("backpromote").length, 0);
      assert.strictEqual(upToDate.withClass("hardis-status-success").length, 1);
      assert.strictEqual(draw(org()).withClass("hardis-chip").length, 0);
    });

    test("the star of the default org, the first tag and the number of the others", () => {
      const row = (overrides: Record<string, unknown>) =>
        draw(org(overrides)).withAction("devOrg")[0].textContent;
      assert.strictEqual(row({}), "dev-alpha");
      assert.strictEqual(
        row({ isDefault: true, tags: ["agentforce", "qa", "x"] }),
        "dev-alpha★agentforce+2",
      );
      assert.strictEqual(
        row({ stale: true, orgType: "scratch" }),
        "dev-alphadevOrgTypeScratch, devOrgStaleBadgeShort",
      );
    });

    test("a cloud tells the kind of org, the owner is in the tooltip", () => {
      const cloud = (overrides: Record<string, unknown>) =>
        draw(org(overrides)).withAction("devOrg")[0].all()[0].className;
      assert.strictEqual(cloud({}), "hardis-glyph hardis-glyph-cloud");
      assert.strictEqual(
        cloud({ orgType: "scratch" }),
        "hardis-glyph hardis-glyph-cloud scratch",
      );
      assert.strictEqual(
        cloud({ orgType: "scratch", stale: true }),
        "hardis-glyph hardis-glyph-cloud-off",
      );
      const drawn = draw(org());
      assert.strictEqual(drawn.withClass("hardis-avatar").length, 0);
      assert.match(
        drawn.withAction("devOrg")[0].title,
        /^dev-alpha\ndevOrgOwner: Jane Doe$/,
      );
      assert.doesNotMatch(
        draw(org({ owner: null })).withAction("devOrg")[0].title,
        /devOrgOwner/,
      );
    });

    test("the two kinds of lists do not look the same", () => {
      const orgs = draw(org()).withClass("hardis-dlist")[0];
      assert.ok(orgs.className.split(" ").includes("orgs"));
      const branches = node();
      lists.drawFeatureList(
        branches,
        {
          nodeName: "integrationOthersNode",
          targetBranch: "integration",
          pullRequests: [pr({ number: 1 })],
          visibleCount: 5,
        },
        { currentPrNumber: 0, prLabel: "Pull Requests", t },
      );
      const list = branches.withClass("hardis-dlist")[0];
      assert.ok(!list.className.split(" ").includes("orgs"));
      assert.strictEqual(list.withClass("hardis-glyph-pull-request").length, 1);
      assert.strictEqual(list.withClass("hardis-glyph-cloud").length, 0);
      // The initials are drawn by the style sheet: they are not in the text
      const avatar = list.withClass("hardis-avatar")[0];
      assert.strictEqual(avatar.textContent, "");
      assert.ok(avatar.attributes["data-initials"]);
    });

    test("an empty list still registers an org", () => {
      const drawn = draw();
      assert.strictEqual(
        drawn.withAction("addDevOrg")[0].attributes["data-list-key"],
        "integrationDevOrgList",
      );
    });
  });

  test("the labels are translated and used", () => {
    const sources = [
      readModuleFile("diagramListUtils", "diagramListUtils.js"),
      readModuleFile("pipeline", "pipeline.html"),
    ].join("\n");
    const used = new Set(
      [
        ...sources.matchAll(
          /(?:i18n\.|\bt\(\s*")((?:diagramList|pipelineLegend)\w*)/g,
        ),
      ].map((match) => match[1]),
    );
    assertKeysTranslated(used);
    assertFeatureKeysUsedAndClean(
      (key) => /^(diagramList|pipelineLegend)/.test(key),
      used,
    );
  });
});
