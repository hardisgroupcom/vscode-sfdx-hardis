import * as assert from "assert";
import * as vscode from "vscode";
import { BranchStrategyMermaidBuilder } from "../../utils/pipeline/branchStrategyMermaidBuilder";
import { PullRequest } from "../../utils/gitProviders/types";
import { resetCache } from "../../utils";
import { DevOrgView } from "../../utils/pipeline/devOrgsUtils";
import {
  buildMajorBranches,
  buildPullRequest,
} from "../suite/pipelineFixtures";
import { inWebview } from "./cdpWindow";
import { emitCommandCompleted } from "../../utils/commandCompletionEvents";
import {
  activateExtension,
  waitFor,
  waitForLoadedPipeline,
  waitForTabsToSettle,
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
    buildPullRequest({
      number: index + 1,
      ...(index === 32 ? { authorLabel: "Tom Damaged" } : {}),
    }),
  );
  return [
    ...pullRequests,
    buildPullRequest({ number: 34, targetBranch: "preprod" }),
    buildPullRequest({
      number: 35,
      title: "<b>Quote</b> approval",
      authorLabel: "Ann Photo",
      authorPictureUrl: "https://pictures.example.com/ann.png",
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
      users: [{ name: "Tom Lee", email: "tom.lee@mycompany.com" }],
      lastBackpromote: {
        date: "2026-11-20T10:00:00Z",
        parentBranch: "integration",
      } as any,
      startDate: "2026-11-20T10:00:00Z",
      behind: {
        count: 10,
        cutOff: false,
        computedAt: "2026-12-10T10:00:00Z",
        pullRequests: Array.from({ length: 10 }, (_, index) => ({
          number: 60 - index,
          title: `Story ${60 - index}`,
          url: `https://git.example.com/pull/${60 - index}`,
          mergedAt: `2026-12-${String(10 - index).padStart(2, "0")}T10:00:00Z`,
          ...(index === 0
            ? { vehicle: true, carried: [{ number: 12, title: "Carried" }] }
            : {}),
        })),
      } as any,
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
    madeUp: true,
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
    releaseVersioningDeclared: true,
    devOrgGroups: builder.getDevOrgGroups(),
    warnings: [],
  };
}

/**
 * The dev orgs and the versions of the real pipeline may still be on their way (slow runners):
 * they would replace the made-up one. They are held here, since the page of the panel reads a
 * message before any listener a test adds to it.
 */
function holdRealPipeline(panel: any): void {
  const isReal = (data: any) => data?.pipelineData && !data.pipelineData.madeUp;
  const sendData = panel.sendInitializationData.bind(panel);
  panel.sendInitializationData = (data: any) => {
    if (!isReal(data)) {
      sendData(data);
    }
  };
  const sendMessage = panel.sendMessage.bind(panel);
  panel.sendMessage = (message: any) => {
    if (!isReal(message?.data)) {
      sendMessage(message);
    }
  };
}

suite("DevOps Pipeline diagram UI tests", function () {
  let panelManager: any;
  let pipelinePanel: any;
  let loadedData: any;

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
    await waitForDrawing(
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

  /** What the page shows when the diagram does not come, and whether mermaid still draws */
  const pageState = async () => {
    const inPage = (script: string) =>
      inWebview(`
        if (deepAll(panelDocument, "s-pipeline").length === 0) {
          return null;
        }
        const page = panelDocument.defaultView;
        ${script}`);
    await inPage(`
      page.mermaidAnswer = "none";
      page.mermaid.render("probe", "flowchart LR\\n a --> b").then(
        () => { page.mermaidAnswer = "drawn"; },
        (error) => { page.mermaidAnswer = String(error); });
      return true;`);
    await new Promise((resolve) => setTimeout(resolve, 3000));
    return JSON.stringify(
      await inPage(`
        const text = (selector) => deepAll(panelDocument, selector)
          .map((element) => element.textContent.trim().slice(0, 200));
        return {
          visibility: panelDocument.visibilityState,
          mermaid: page.mermaidAnswer,
          containers: deepAll(panelDocument, ".mermaid").length,
          drawings: deepAll(panelDocument, ".mermaid svg").length,
          toolbars: deepAll(panelDocument, ".pipeline-diagram-toolbar").length,
          spinners: text("lightning-spinner").length,
          errors: text(".slds-text-color_error"),
          text: panelDocument.body.innerText.slice(0, 900),
          pages: deepAll(panelDocument, "s-pipeline").length,
          failures: page.failures,
          received: page.receivedMessages,
          sent: page.keptMessages.map((message) => message.type),
        };`),
    );
  };

  /** waitFor, whose failure also tells what the page shows */
  const waitForDrawing = async (
    drawn: () => Promise<any>,
    timeoutMs: number,
    label: string,
  ) => {
    try {
      return await waitFor(drawn, timeoutMs, label);
    } catch (error: any) {
      throw new Error(`${error.message}. Page: ${await pageState()}`, {
        cause: error,
      });
    }
  };

  suiteSetup(async function () {
    this.timeout(120000);
    const api = await activateExtension();
    panelManager = api.getLwcPanelManager();
    panelManager.disposePanel(LWC_ID);
    // Another suite may have listed other made-up orgs
    await resetCache();
    await waitForTabsToSettle();
    await vscode.commands.executeCommand("vscode-sfdx-hardis.showPipeline");
    const { panel, data } = await waitForLoadedPipeline(panelManager);
    pipelinePanel = panel;
    loadedData = data;
    holdRealPipeline(panel);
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
          page.askedPeople = [];
          page.receivedMessages = [];
          page.failures = [];
          page.addEventListener("error", (event) =>
            page.failures.push(event.message + " " + (event.error?.stack || "").slice(0, 1500)), true);
          page.addEventListener("unhandledrejection", (event) =>
            page.failures.push(String(event.reason?.stack || event.reason).slice(0, 1500)));
          page.addEventListener("message", (event) => {
            const pipelineData = event.data?.data?.pipelineData;
            page.receivedMessages.push(
              event.data?.type + (pipelineData ? (pipelineData.madeUp ? " made-up" : " real") : ""));
          }, true);
          // A window hidden behind others (Windows runners) draws no frame
          page.requestAnimationFrame = (callback) => page.setTimeout(callback, 16);
          page.sendMessageToVSCode = (message) => {
            page.keptMessages.push(JSON.parse(JSON.stringify(message)));
            if (message.type === "requestUserPictures") {
              page.askedPeople.push(...message.data.people);
            }
          };
          return true;`),
      30000,
      "the page of the pipeline to load",
    );
    panel.sendInitializationData({
      ...data,
      pipelineData: buildPipelineData(data.pipelineData),
    });
    await waitForDrawing(
      () => inPipeline(`return !!branch("uat_runBranch") || null;`),
      30000,
      "the made-up pipeline to be drawn",
    );
    await showView(1, "pullRequest");
  });

  // A test that failed may have left a window open
  setup(closeWindow);

  suiteTeardown(function () {
    panelManager?.disposePanel(LWC_ID);
  });

  test("the buttons are above the diagram, with their counts", async function () {
    const buttons = await toolbarButtons();
    assert.deepStrictEqual(
      buttons.slice(0, 3).map((button: any) => button.text.match(/\d+$/)?.[0]),
      ["5", "35", "3"],
    );
    assert.match(buttons[1].text, /^Pull Requests/);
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
    await clickAction("devOrg", "devBeta");
    assert.match(await windowText(), /devBeta/);
    await closeWindow();
  });

  test("the window of an org shows what it misses, oldest first, with who and when on the side", async function () {
    await clickAction("devOrg", "devAlpha");
    await windowText();
    const { data } = await keptMessage("getDevOrgConnection");
    pipelinePanel.sendMessage({
      type: "devOrgConnection",
      data: {
        ...data,
        connected: true,
        username: "me@mycompany.com.alpha",
      },
    });
    const readWindow = () =>
      inPipeline(`
        const [modal] = deepAll(panelDocument, ".slds-modal__container");
        const one = (selector) => deepAll(modal, selector)[0];
        const box = (selector) => {
          const rect = one(selector).getBoundingClientRect();
          return { top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right };
        };
        const content = one(".dev-org-content");
        return {
          callout: one(".dev-org-callout-title").textContent.trim(),
          road: deepAll(modal, ".dev-org-road > li").map((step) => step.textContent.trim()),
          people: deepAll(modal, ".dev-org-person-text").map((person) =>
            [...person.children].map((text) => text.textContent.trim()).join(" ")),
          disabled: deepAll(modal, ".dev-org-callout lightning-button").map((button) => button.disabled),
          calloutBox: box(".dev-org-callout"),
          roadBox: box(".dev-org-road"),
          factsBox: box(".dev-org-facts"),
          onTheSide: page.matchMedia("(min-width: 45rem)").matches,
          overflow: content.scrollWidth - content.clientWidth,
        };`);
    const shown = await waitFor(
      async () => {
        const read = await readWindow();
        return read?.disabled[0] === false ? read : null;
      },
      10000,
      "the backpromote of the connected org to be available",
    );
    assert.match(shown.callout, /10/);
    // The start, the link to the older ones, then the 8 newest
    assert.strictEqual(shown.road.length, 10);
    assert.match(shown.road[0], /integration/);
    assert.match(shown.road[1], /2/);
    assert.match(shown.road[2], /#53 Story 53/);
    assert.match(shown.road[9], /#60 Story 60[\s\S]*#12 Carried/);
    assert.deepStrictEqual(shown.people, [
      "Jane Doe jane.doe@mycompany.com",
      "Tom Lee tom.lee@mycompany.com",
    ]);
    const { calloutBox, roadBox, factsBox } = shown;
    assert.ok(roadBox.top >= calloutBox.bottom);
    // Below in a narrow panel
    if (shown.onTheSide) {
      assert.ok(factsBox.left >= calloutBox.right, "on the side");
      assert.ok(factsBox.top <= calloutBox.top, "from the top");
    } else {
      assert.ok(factsBox.top >= roadBox.bottom, "below");
    }
    assert.ok(shown.overflow <= 1, "nothing is wider than the window");

    await inPipeline(
      `deepAll(panelDocument, ".dev-org-road .more button")[0].click(); return true;`,
    );
    await waitFor(
      async () => (await readWindow())?.road.length === 11 || null,
      10000,
      "the older Pull Requests",
    );
    await closeWindow();
  });

  test("the + of a list opens the form that registers an org, with its tags and the default org", async function () {
    await clickAction("addDevOrg", "integration");
    const { data } = await keptMessage("listOrgsToRegister");
    assert.match(await windowText(), /devAlpha/);
    pipelinePanel.sendMessage({
      type: "orgsToRegister",
      data: {
        requestId: data.requestId,
        orgs: [{ username: "me@mycompany.com.gamma", alias: "devGamma" }],
      },
    });
    const inForm = (script: string) =>
      inPipeline(`
        const [form] = deepAll(panelDocument, ".dev-org-form");
        const [footer] = deepAll(panelDocument, ".dev-org-footer");
        if (!form) { return null; }
        const register = [...footer.querySelectorAll("lightning-button")].pop();
        ${script}`);
    await waitFor(
      () =>
        inForm(
          `return deepAll(form, "lightning-combobox")[0].options?.length === 1 || null;`,
        ),
      10000,
      "the orgs to choose from",
    );
    assert.strictEqual(await inForm(`return register.disabled;`), true);
    // The form has the color of the lists, over the one of every other window
    const colors = await inPipeline(`
      const color = (selector) =>
        page.getComputedStyle(deepAll(panelDocument, selector)[0]).backgroundColor;
      return [color(".dev-org-header"), color(".dev-org-content")];`);
    assert.notStrictEqual(colors[0], colors[1]);
    await inForm(`
      const change = (element, detail) =>
        element.dispatchEvent(new page.CustomEvent("change", { detail }));
      change(deepAll(form, "lightning-combobox")[0], { value: "me@mycompany.com.gamma" });
      const toggle = deepAll(form, "lightning-input").find((input) => input.type === "toggle");
      toggle.checked = true;
      change(toggle, { checked: true });
      return true;`);
    await waitFor(
      () => inForm(`return register.disabled === false || null;`),
      10000,
      "the org to be chosen",
    );
    await inForm(`register.click(); return true;`);
    const sent = (await keptMessage("registerDevOrg")).data;
    assert.strictEqual(sent.username, "me@mycompany.com.gamma");
    assert.strictEqual(sent.targetBranch, "integration");
    assert.strictEqual(sent.isDefault, true);
    // A refusal stays in the window, with what was typed
    pipelinePanel.sendMessage({
      type: "devOrgChanged",
      data: { requestId: sent.requestId, error: "The org was refused" },
    });
    await waitFor(
      async () => /The org was refused/.test(await windowText()) || null,
      10000,
      "the reason of the refusal",
    );
    await closeWindow();
  });

  test("the backpromote of an org asks to connect to it first, and never takes another org", async function () {
    const originalWarning = vscode.window.showWarningMessage;
    const originalExecute = vscode.commands.executeCommand;
    const asked: string[] = [];
    const executed: any[][] = [];
    let answer: string | undefined;
    (vscode.window as any).showWarningMessage = async (
      message: string,
      _options: any,
      connect: string,
    ) => {
      asked.push(message);
      return answer === "connect" ? connect : undefined;
    };
    (vscode.commands as any).executeCommand = async (...args: any[]) => {
      if (/showBackpromote|execute-command/.test(args[0])) {
        executed.push(args);
        return undefined;
      }
      return (originalExecute as any).apply(vscode.commands, args);
    };
    const backpromote = (orgId: string) =>
      pipelinePanel.simulateWebviewMessage({
        type: "backpromoteDevOrg",
        data: { orgId, parentBranch: "integration" },
      });
    const until = (count: number, list: any[], label: string) =>
      waitFor(() => list.length === count || null, 20000, label);
    try {
      backpromote("00D5g000004ABCDEAA");
      await until(1, executed, "the panel of a connected org");
      assert.deepStrictEqual(executed[0], [
        "vscode-sfdx-hardis.showBackpromote",
        {
          targetOrgUsername: "sam.dubois@mycompany.com.dev1",
          parentBranch: "integration",
        },
      ]);
      assert.strictEqual(asked.length, 0);

      // Not connected: nothing runs without an answer
      backpromote("00D000000000009EAA");
      await until(1, asked, "the question");
      await new Promise((resolve) => setTimeout(resolve, 500));
      assert.strictEqual(executed.length, 1);

      // Connect: the login runs, and its end checks the same org again
      answer = "connect";
      backpromote("00D000000000009EAA");
      await until(2, executed, "the login command");
      assert.strictEqual(executed[1][0], "vscode-sfdx-hardis.execute-command");
      assert.match(executed[1][1], /^sf hardis:org:select/);
      answer = undefined;
      emitCommandCompleted("hardis:org:select", "success");
      await until(3, asked, "the question after a login to another org");
      emitCommandCompleted("hardis:org:select", "success");
      await new Promise((resolve) => setTimeout(resolve, 1500));
      assert.strictEqual(asked.length, 3, "a later login resumes nothing");
      assert.strictEqual(executed.length, 2);
    } finally {
      (vscode.window as any).showWarningMessage = originalWarning;
      (vscode.commands as any).executeCommand = originalExecute;
    }
  });

  test("the names of the lists can be read next to the names of the branches", async function () {
    await showView(2, "devOrg");
    const sizes = await inPipeline(`
      const size = (element) => parseFloat(page.getComputedStyle(element).fontSize);
      const row = actions("devOrg")[0].parentElement;
      return {
        name: size(row.querySelector(".hardis-dlist-name")),
        branch: size(branch("integrationBranch").querySelector(".nodeLabel")),
        cut: [...svg.querySelectorAll(".hardis-dlist-name")].filter((name) =>
          name.scrollWidth > name.clientWidth + 1).map((name) => name.textContent) };`);
    assert.ok(sizes.name >= sizes.branch, JSON.stringify(sizes));
    assert.deepStrictEqual(sizes.cut, []);
  });

  test("the picture of an author replaces the initials, a damaged one does not", async function () {
    await showView(1, "pullRequest");
    const avatarOf = (number: number) => `
      const avatar = actions("pullRequest").find((row) =>
        row.getAttribute("data-list-key") === "${number}").querySelector(".hardis-avatar");
      const key = [...avatar.classList].find((name) => name.startsWith("hardis-user-"));
      const look = {
        key,
        text: avatar.textContent,
        initials: page.getComputedStyle(avatar, "::before").content,
        image: page.getComputedStyle(avatar).backgroundImage.slice(0, 20),
        size: avatar.offsetWidth,
      };`;
    const look = (number: number) =>
      inPipeline(`${avatarOf(number)} return look;`);
    const [ann, tom] = [await look(35), await look(33)];
    assert.deepStrictEqual(
      [ann.initials, tom.initials, ann.image, ann.text],
      ['"AP"', '"TD"', "none", ""],
    );
    const asked = await inPipeline(`return page.askedPeople;`);
    assert.deepStrictEqual(
      asked.find((person: any) => person.name === "Ann Photo"),
      {
        key: ann.key,
        name: "Ann Photo",
        url: "https://pictures.example.com/ann.png",
        source: "git",
      },
    );
    const svg = Buffer.from(
      "<svg xmlns='http://www.w3.org/2000/svg' width='8' height='8'><rect width='8' height='8' fill='red'/></svg>",
    ).toString("base64");
    pipelinePanel.sendMessage({
      type: "userPictures",
      data: {
        pictures: {
          [tom.key]: "data:image/png;base64,AAAA",
          "x} body {": `data:image/svg+xml;base64,${svg}`,
          [ann.key]: `data:image/svg+xml;base64,${svg}`,
        },
      },
    });
    const withPicture = await waitFor(
      async () => {
        const now = await look(35);
        return now.initials === "none" ? now : null;
      },
      10000,
      "the picture to replace the initials",
    );
    assert.match(withPicture.image, /^url\("data:image/);
    assert.strictEqual(withPicture.size, ann.size, "same size");
    assert.deepStrictEqual(await look(33), tom);
  });

  test("the development orgs have clouds, the Pull Requests do not", async function () {
    const glyphs = () =>
      inPipeline(`return [...svg.querySelectorAll(".hardis-dlist")].map((list) => {
        const glyphs = [...list.querySelectorAll(".hardis-glyph")];
        return {
          clouds: glyphs.filter((glyph) => glyph.className.includes("cloud")).length,
          rows: list.querySelectorAll(".hardis-dlist-row").length,
          avatars: list.querySelectorAll(".hardis-avatar").length,
          drawn: glyphs.every((glyph) => glyph.offsetWidth > 10 &&
            page.getComputedStyle(glyph).maskImage.startsWith("url(")),
          head: page.getComputedStyle(list.querySelector(".hardis-dlist-head")).backgroundColor };
      });`);
    const pullRequests = await glyphs();
    await showView(2, "devOrg");
    const devOrgs = await glyphs();
    for (const list of pullRequests) {
      assert.deepStrictEqual([list.clouds, list.drawn], [0, true]);
      assert.ok(list.avatars > 0);
    }
    for (const list of devOrgs) {
      // One for the header, one per org
      assert.deepStrictEqual(
        [list.clouds, list.drawn, list.avatars],
        [list.rows + 1, true, 0],
      );
      assert.notStrictEqual(list.head, pullRequests[0].head);
    }
    await showView(1, "pullRequest");
  });

  test("the Pull Requests view is named as the git provider names them", async function () {
    const rename = async (pullRequestLabel: string) => {
      pipelinePanel.sendInitializationData({
        ...loadedData,
        prButtonInfo: { pullRequestLabel },
        pipelineData: buildPipelineData(loadedData.pipelineData),
      });
      await waitFor(
        async () =>
          (await toolbarButtons())?.[1].text.startsWith(
            `${pullRequestLabel}s`,
          ) || null,
        10000,
        `the button to say ${pullRequestLabel}s`,
      );
    };
    await rename("Merge Request");
    await rename("Pull Request");
  });

  test("Versions is a toggle that saves its value", async function () {
    for (const value of [true, false]) {
      const clicked = await inPipeline(`
        const input = deepAll(toolbar, ".pipeline-versions-switch input")[0];
        if (!input) { return null; }
        page.keptMessages = [];
        input.click();
        return { type: input.type, checked: input.checked };`);
      assert.deepStrictEqual(clicked, { type: "checkbox", checked: value });
      assert.deepStrictEqual(
        (await keptMessage("saveShowReleaseVersions")).data,
        { value },
      );
    }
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
