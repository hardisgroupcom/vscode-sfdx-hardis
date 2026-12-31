import * as assert from "assert";
import * as vscode from "vscode";
import { BranchStrategyMermaidBuilder } from "../../utils/pipeline/branchStrategyMermaidBuilder";
import { PullRequest } from "../../utils/gitProviders/types";
import { DevOrgView } from "../../utils/pipeline/devOrgsUtils";
import {
  buildMajorBranches,
  buildPullRequest,
} from "../suite/pipelineFixtures";
import { inWebview } from "./cdpWindow";
import {
  activateExtension,
  waitFor,
  waitForLoadedPipeline,
} from "./uiTestUtils";

/**
 * The diagram of the DevOps Pipeline, drawn by the real panel in its page: what each view shows,
 * where mermaid puts it, and what every element does when it is clicked. The data is made up
 * (35 Pull Requests, a run branch and a project branch), and the messages the page would send to
 * the extension are kept in the page, so nothing is opened nor run.
 */

const LWC_ID = "s-pipeline";
const JOB_URL = "https://git.example.com/job/35";

function buildPullRequests(): PullRequest[] {
  const pullRequests = Array.from({ length: 33 }, (_, index) =>
    buildPullRequest({ number: index + 1 }),
  );
  return [
    ...pullRequests,
    buildPullRequest({ number: 34, targetBranch: "preprod" }),
    buildPullRequest({
      number: 35,
      title: "<b>Quote</b> approval",
      jobsStatus: "running",
      createdAt: "2026-12-01T10:00:00Z",
      jobs: [{ name: "check", status: "running", webUrl: JOB_URL }] as any,
    }),
  ];
}

function buildDevOrg(name: string, overrides: Partial<DevOrgView> = {}) {
  return {
    orgId: `org-${name}`,
    orgType: "sandbox",
    name,
    alias: name,
    instanceUrl: `https://mycompany--${name}.sandbox.my.salesforce.com`,
    expirationDate: null,
    targetBranch: "integration",
    owner: { name: "Jane Doe", email: "jane.doe@mycompany.com" },
    users: [],
    featureBranches: [],
    registeredAt: "2026-09-01T10:00:00Z",
    lastActivityAt: "2026-12-01T10:00:00Z",
    lastBackpromote: null,
    isDefault: false,
    tags: [],
    isMine: true,
    stale: false,
    startDate: "2026-09-01T10:00:00Z",
    behind: { count: 0, cutOff: false },
    nodeName: `${name}DevOrg`,
    ...overrides,
  } as DevOrgView;
}

function buildPipelineData(loaded: any): any {
  const branches = buildMajorBranches([
    ["main", 100, []],
    ["preprod", 90, ["main"]],
    ["uat_project", 70, ["preprod"]],
    ["uat_run", 70, ["preprod"]],
    ["integration", 50, ["uat_project"]],
  ]);
  const openPullRequests = buildPullRequests();
  const devOrgs = [
    buildDevOrg("devAlpha", {
      isDefault: true,
      tags: ["agentforce", "demo"],
      behind: { count: 3, cutOff: false } as any,
    }),
    buildDevOrg("devBeta"),
    buildDevOrg("devHotfix", { targetBranch: "preprod" }),
  ];
  const builder = new BranchStrategyMermaidBuilder(
    branches,
    true,
    openPullRequests,
    null,
    "light",
    5,
    { enabled: false, allowedSteps: [] },
    {},
    devOrgs,
  );
  const common = { format: "string" as const, withMermaidTag: true };
  const mermaidDiagram = builder.build(common);
  const featureBranchGroups = builder.getFeatureBranchGroups();
  const mermaidDiagramMajor = builder.build({
    ...common,
    onlyMajorBranches: true,
  });
  const mermaidDiagramDevOrgs = builder.build({
    ...common,
    onlyMajorBranches: true,
    devOrgs: true,
    devOrgAddBranches: ["integration", "preprod", "uat_run"],
  });
  return {
    ...loaded,
    orgs: branches.map((branch) => ({
      name: branch.branchName,
      nodeName: `${branch.branchName}Org`,
      type: "major",
      level: branch.level,
      isTopBranch: branch.mergeTargets.length === 0,
      mergeTargets: branch.mergeTargets,
      pullRequestsInBranchSinceLastMerge: [],
    })),
    mermaidDiagram,
    mermaidDiagramMajor,
    mermaidDiagramDevOrgs,
    featureBranchGroups,
    devOrgs,
    devOrgsEnabled: true,
    devOrgGroups: builder.getDevOrgGroups(),
    warnings: [],
  };
}

suite("DevOps Pipeline diagram UI tests", function () {
  let panelManager: any;

  /** Runs a script in the page of the pipeline only: another panel answers null */
  const inPipeline = (script: string) =>
    inWebview(`
      const [toolbar] = deepAll(panelDocument, ".pipeline-diagram-toolbar");
      const [svg] = deepAll(panelDocument, ".mermaid svg");
      if (!toolbar || !svg) {
        return null;
      }
      const page = panelDocument.defaultView;
      const actions = (name) => deepAll(svg, '[data-list-action="' + name + '"]');
      const branch = (name) => svg.querySelector('g.node[id*="flowchart-' + name + '-"]');
      ${script}
    `);

  const clickAction = async (name: string, text: string) => {
    const clicked = await inPipeline(`
      const element = actions(${JSON.stringify(name)}).find((candidate) =>
        candidate.parentElement.textContent.includes(${JSON.stringify(text)}));
      if (!element) {
        return null;
      }
      page.keptMessages = [];
      element.click();
      return true;
    `);
    assert.ok(clicked, `${name} of "${text}" is in the diagram`);
  };

  const keptMessage = (type: string) =>
    waitFor(
      () =>
        inPipeline(
          `return (page.keptMessages || []).find((message) => message.type === ${JSON.stringify(type)}) || null;`,
        ),
      10000,
      `the page to send ${type}`,
    );

  const toolbarButtons = () =>
    inPipeline(
      `return [...toolbar.querySelectorAll("button")].map((button) => ({
        text: button.textContent.trim(), pressed: button.getAttribute("aria-pressed") }));`,
    );

  /** Opens a view from the toolbar, by its position, and waits for its diagram */
  const showView = async (index: number, listAction: string | null) => {
    await inPipeline(
      `toolbar.querySelectorAll(".pipeline-view-switch button")[${index}].click(); return true;`,
    );
    await waitFor(
      () =>
        inPipeline(
          listAction
            ? `return actions("${listAction}").length > 0 || null;`
            : `return deepAll(svg, "[data-list-action]").length === 0 || null;`,
        ),
      15000,
      `the diagram of view ${index}`,
    );
  };

  const windowText = () =>
    waitFor(
      () =>
        inPipeline(`
          const [modal] = deepAll(panelDocument, ".slds-modal");
          return (modal && modal.textContent.trim()) || null;`),
      10000,
      "a window to open",
    );

  const closeWindow = async () => {
    await inPipeline(`
      const [close] = deepAll(panelDocument, ".slds-modal__close");
      if (close) { close.click(); }
      return true;`);
    await waitFor(
      () =>
        inPipeline(
          `return deepAll(panelDocument, ".slds-modal").length === 0 || null;`,
        ),
      10000,
      "the window to close",
    );
  };

  suiteSetup(async function () {
    this.timeout(120000);
    const api = await activateExtension();
    panelManager = api.getLwcPanelManager();
    panelManager.disposePanel(LWC_ID);
    await vscode.commands.executeCommand("vscode-sfdx-hardis.showPipeline");
    const { panel, data } = await waitForLoadedPipeline(panelManager);
    // Nothing leaves the page from now on, automatic refreshes included. The workspace of the tests
    // has no major branch, so there is no diagram yet.
    await waitFor(
      () =>
        inWebview(`
          if (deepAll(panelDocument, "s-pipeline").length === 0) {
            return null;
          }
          const page = panelDocument.defaultView;
          page.keptMessages = [];
          page.sendMessageToVSCode = (message) =>
            page.keptMessages.push(JSON.parse(JSON.stringify(message)));
          return true;`),
      30000,
      "the page of the pipeline to load",
    );
    panel.sendInitializationData({
      ...data,
      pipelineData: buildPipelineData(data.pipelineData),
    });
    await waitFor(
      () => inPipeline(`return !!branch("uat_runBranch") || null;`),
      30000,
      "the made-up pipeline to be drawn",
    );
    await showView(1, "pullRequest");
  });

  suiteTeardown(function () {
    panelManager?.disposePanel(LWC_ID);
  });

  test("the buttons are above the diagram, with their counts", async function () {
    const buttons = await toolbarButtons();
    assert.deepStrictEqual(
      buttons.slice(0, 3).map((button: any) => button.text.match(/\d+$/)?.[0]),
      ["5", "35", "3"],
    );
    assert.deepStrictEqual(
      buttons.slice(0, 3).map((button: any) => button.pressed),
      ["false", "true", "false"],
    );
    const boxes = await inPipeline(`return {
      toolbarBottom: toolbar.getBoundingClientRect().bottom,
      diagramTop: svg.getBoundingClientRect().top };`);
    assert.ok(boxes.toolbarBottom <= boxes.diagramTop + 1, "no overlap");
  });

  test("35 Pull Requests hold in one list per target branch", async function () {
    const lists = await inPipeline(`
      return [...svg.querySelectorAll(".hardis-dlist")].map((list) => ({
        head: list.querySelector(".hardis-dlist-head").textContent,
        rows: list.querySelectorAll(".hardis-dlist-row").length,
        more: (list.querySelector(".hardis-dlist-more") || {}).textContent || "",
        cut: list.scrollHeight > list.clientHeight + 1 }));`);
    assert.strictEqual(lists.length, 2);
    const integration = lists.find((list: any) =>
      list.head.startsWith("integration"),
    );
    assert.match(integration.head, /^integration34/);
    assert.strictEqual(integration.rows, 5);
    assert.match(integration.more, /29/);
    assert.ok(
      lists.every((list: any) => !list.cut),
      "every row is inside its frame",
    );
  });

  test("the lists are on the left, and the branch with more behind it is lower", async function () {
    const boxes = await inPipeline(`
      const box = (element) => {
        const { left, right, top, bottom } = element.getBoundingClientRect();
        return { left, right, top, bottom };
      };
      return {
        lists: [...svg.querySelectorAll(".hardis-dlist")].map(box),
        nodes: ["main", "preprod", "uat_run", "uat_project", "integration"]
          .map((name) => box(branch(name + "Branch"))) };`);
    const [main, preprod, run, project, integration] = boxes.nodes;
    assert.ok(run.bottom < project.top, "uat_run is above uat_project");
    assert.ok(main.left > preprod.right && preprod.left > run.right);
    for (const list of boxes.lists) {
      assert.ok(
        list.right < integration.left,
        "a list is left of every branch",
      );
    }
  });

  test("a title coming from the git provider is never read as HTML", async function () {
    const drawn = await inPipeline(`
      const row = actions("pullRequest").find((element) => element.textContent.includes("#35"));
      return { bold: row.querySelectorAll("b").length, text: row.textContent };`);
    assert.strictEqual(drawn.bold, 0);
    assert.match(drawn.text, /<b>Quote<\/b> approval/);
  });

  test("the pill of an active job moves, and opens the job", async function () {
    const animations = await inPipeline(`
      return actions("job").concat(deepAll(svg, "span.hardis-dlist-job")).map((pill) => ({
        running: pill.classList.contains("hardis-status-running"),
        moves: page.getComputedStyle(pill).animationName !== "none" }));`);
    assert.ok(animations.some((pill: any) => pill.running));
    if (
      !(await inPipeline(
        `return page.matchMedia("(prefers-reduced-motion: reduce)").matches;`,
      ))
    ) {
      for (const pill of animations) {
        assert.strictEqual(pill.moves, pill.running);
      }
    }
    await clickAction("job", "#35");
    assert.strictEqual(
      (await keptMessage("openExternal")).data.url,
      JOB_URL,
      "the job, not the Pull Request",
    );
  });

  test("the link of a list with an active job is the one that moves", async function () {
    const moving = await waitFor(
      () =>
        inPipeline(`
          const paths = [...svg.querySelectorAll(".edge-animation-fast")].map((path) => path.id);
          return paths.length > 0 ? paths : null;`),
      5000,
      "a link to move",
    );
    assert.ok(moving.length > 0);
    assert.ok(
      moving.every((id: string) => id.includes("integrationPrList")),
      `only the list of integration: ${moving}`,
    );
  });

  test("a row opens its Pull Request, the others row opens them all, a branch opens its window", async function () {
    await clickAction("pullRequest", "#35");
    assert.match(await windowText(), /#35/);
    await closeWindow();

    await clickAction("others", "29");
    const all = await windowText();
    assert.match(all, /integration/);
    assert.match(all, /34/);
    await closeWindow();

    await inPipeline(`
      branch("uat_runBranch").querySelector("rect, path, polygon")
        .dispatchEvent(new MouseEvent("click", { bubbles: true }));
      return true;`);
    assert.match(await windowText(), /uat_run/);
    await closeWindow();
  });

  test("Major branches has no list", async function () {
    await showView(0, null);
    const buttons = await toolbarButtons();
    assert.strictEqual(buttons[0].pressed, "true");
    assert.ok(await inPipeline(`return !!branch("integrationBranch");`));
  });

  test("Dev orgs lists the orgs of each branch, and one empty list to register one", async function () {
    await showView(2, "devOrg");
    const lists = await inPipeline(`
      return [...svg.querySelectorAll(".hardis-dlist")].map((list) => ({
        text: list.textContent, rows: list.querySelectorAll(".hardis-dlist-row").length }));`);
    const rowsOf = (name: string) =>
      lists.find((list: any) => list.text.startsWith(name))?.rows;
    assert.strictEqual(rowsOf("integration"), 2);
    assert.strictEqual(rowsOf("preprod"), 1);
    assert.strictEqual(rowsOf("uat_run"), 0);

    await clickAction("backpromote", "devAlpha");
    assert.deepStrictEqual((await keptMessage("backpromoteDevOrg")).data, {
      orgId: "org-devAlpha",
      parentBranch: "integration",
    });
    await clickAction("addDevOrg", "uat_run");
    assert.strictEqual(
      (await keptMessage("runCommand")).data.command,
      "sf hardis:project:dev-org:register --target-branch uat_run",
    );
    await clickAction("devOrg", "devBeta");
    assert.match(await windowText(), /devBeta/);
    await closeWindow();
  });

  test("the legend opens and closes, the zoom changes the size of the diagram", async function () {
    const legends = () =>
      inPipeline(
        `return { count: deepAll(panelDocument, ".pipeline-legend").length };`,
      );
    const toggle = () =>
      inPipeline(
        `toolbar.querySelector(".pipeline-legend-switch button").click(); return true;`,
      );
    assert.strictEqual((await legends()).count, 0, "closed at first");
    await toggle();
    assert.strictEqual((await legends()).count, 1);
    await toggle();
    assert.strictEqual((await legends()).count, 0);

    const width = () => inPipeline(`return svg.getBoundingClientRect().width;`);
    const before = await width();
    const press = (index: number) =>
      inPipeline(`
        deepAll(toolbar, "lightning-button-icon")[${index}].click(); return true;`);
    await press(0);
    const zoomed = await waitFor(
      async () => {
        const value = await width();
        return value > before + 1 ? value : null;
      },
      5000,
      "the diagram to grow",
    );
    await press(1);
    await waitFor(
      async () => (await width()) < zoomed - 1,
      5000,
      "the diagram to shrink",
    );
  });
});
