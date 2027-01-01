import * as assert from "assert";
import * as fs from "fs";
import * as path from "path";
import * as vscode from "vscode";
import { inWebview } from "./cdpWindow";
import { activateExtension, resetProviders, waitFor } from "./uiTestUtils";
import { t } from "../../i18n/i18n";
import { CacheManager } from "../../utils/cache-manager";
import { GitProvider } from "../../utils/gitProviders/gitProvider";
import { TicketProvider } from "../../utils/ticketProviders/ticketProvider";
import { forgetLastKnownPipeline } from "../../utils/pipeline/lastKnownPipeline";

/**
 * What the DevOps Pipeline waits for before it is drawn. The git provider and the ticketing tool
 * are the mocked ones, held back by the tests: the last known state is shown meanwhile, and nothing
 * the diagram does not use delays it.
 */

const LWC_ID = "s-pipeline";
const STORY = 4101;

suite("DevOps Pipeline first display UI tests", function () {
  let panelManager: any;
  let root = "";
  let created: string[] = [];
  let projectConfig: { file: string; content: string };
  const gitFixtureBefore = process.env.SFDX_HARDIS_MOCK_GIT_PROVIDER_FILE;
  const originalGetTicketProvider = TicketProvider.getInstance;

  const write = (relativePath: string, content: string): string => {
    const file = path.join(root, relativePath);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
    created.push(file);
    return file;
  };

  /** A promise the test resolves itself */
  const gate = () => {
    let open: () => void = () => {};
    const opened = new Promise<void>((resolve) => (open = resolve));
    return { open, opened };
  };

  /** Opens the panel again, and records everything it receives */
  async function openPipeline(): Promise<{
    panel: any;
    payloads: any[];
    messages: any[];
  }> {
    panelManager.disposePanel(LWC_ID);
    const payloads: any[] = [];
    const messages: any[] = [];
    let panel: any;
    // From its creation: with the last known state, the first payload comes at once
    const create = panelManager.getOrCreatePanel;
    panelManager.getOrCreatePanel = (...args: any[]) => {
      panel = create.apply(panelManager, args);
      const sendData = panel.sendInitializationData.bind(panel);
      panel.sendInitializationData = (data: any) => {
        payloads.push({ ...data });
        sendData(data);
      };
      const sendMessage = panel.sendMessage.bind(panel);
      panel.sendMessage = (message: any) => {
        messages.push(message);
        sendMessage(message);
      };
      return panel;
    };
    try {
      await vscode.commands.executeCommand("vscode-sfdx-hardis.showPipeline");
      await waitFor(() => panel, 10000, "the pipeline panel to open");
    } finally {
      delete panelManager.getOrCreatePanel;
    }
    return { panel, payloads, messages };
  }

  const loaded = (payloads: any[]) =>
    waitFor(
      () =>
        payloads.find((data) => data.pipelineData && data.prLoading === false),
      30000,
      "the pipeline to be loaded with its Pull Requests",
    );

  const storiesOf = (data: any, branch: string) =>
    (
      data.pipelineData.orgs.find((org: any) => org.name === branch)
        ?.pullRequestsInBranchSinceLastMerge || []
    ).map((pullRequest: any) => pullRequest.number);

  suiteSetup(async function () {
    const api = await activateExtension();
    panelManager = api.getLwcPanelManager();
    root = vscode.workspace.workspaceFolders![0].uri.fsPath;
    write(
      "config/branches/.sfdx-hardis.first-uat.yml",
      "instanceUrl: https://test.salesforce.com\nmergeTargets: [first-main]\n",
    );
    write(
      "config/branches/.sfdx-hardis.first-main.yml",
      "instanceUrl: https://login.salesforce.com\nmergeTargets: []\n",
    );
    write(
      "force-app/main/default/classes/FirstDisplay_Test.cls",
      "@IsTest\nprivate class FirstDisplay_Test {}\n",
    );
    const file = path.join(root, "config", ".sfdx-hardis.yml");
    const content = fs.readFileSync(file, "utf8");
    projectConfig = { file, content };
    fs.writeFileSync(
      file,
      `${content.trimEnd()}\nenableDeploymentApexTestClasses: true\n`,
    );
    process.env.SFDX_HARDIS_MOCK_GIT_PROVIDER_FILE = write(
      "first-display-git.json",
      JSON.stringify({
        repoInfo: {
          providerName: "github",
          host: "github.com",
          owner: "acme",
          repo: "first-display",
          remoteUrl: "https://github.com/acme/first-display.git",
          webUrl: "https://github.com/acme/first-display",
        },
        openPullRequests: [],
        mergedPullRequestsByBranch: {
          "first-uat": [
            {
              id: String(STORY),
              number: STORY,
              title: "A story waiting in uat",
              state: "merged",
              authorLabel: "Jane Doe",
              sourceBranch: "features/story",
              targetBranch: "first-uat",
              mergeDate: "2026-12-20T10:00:00Z",
              jobsStatus: "unknown",
            },
          ],
        },
      }),
    );
    await resetProviders();
    await forgetLastKnownPipeline(root);
  });

  teardown(() => {
    (TicketProvider as any).getInstance = originalGetTicketProvider;
  });

  suiteTeardown(async function () {
    panelManager?.disposePanel(LWC_ID);
    if (projectConfig) {
      fs.writeFileSync(projectConfig.file, projectConfig.content);
    }
    for (const file of created) {
      fs.rmSync(file, { force: true });
    }
    if (gitFixtureBefore === undefined) {
      delete process.env.SFDX_HARDIS_MOCK_GIT_PROVIDER_FILE;
    } else {
      process.env.SFDX_HARDIS_MOCK_GIT_PROVIDER_FILE = gitFixtureBefore;
    }
    await resetProviders();
    await forgetLastKnownPipeline(root);
    await CacheManager.delete("project", "projectApexTestClasses");
  });

  test("the first time, there is nothing known: the diagram has the spinner over it", async function () {
    const { payloads } = await openPipeline();
    const full = await loaded(payloads);
    const fast = payloads.find((data) => data.pipelineData);
    assert.notStrictEqual(fast, full);
    assert.strictEqual(fast.mermaidRefreshing, true);
    assert.strictEqual(fast.lastKnownAt, undefined);
    assert.deepStrictEqual(storiesOf(fast, "first-uat"), []);
    assert.deepStrictEqual(storiesOf(full, "first-uat"), [STORY]);
    assert.strictEqual(full.mermaidRefreshing, false);
    assert.strictEqual(full.lastKnownAt, undefined);
  });

  test("the next time, the last known state is shown with its date until the answer", async function () {
    const provider: any = await GitProvider.getInstance();
    const { open, opened } = gate();
    provider.listPullRequestsInBranchSinceLastMerge = async () => {
      await opened;
      return []; // The story left the branch since
    };
    const notice = () =>
      inWebview(`
        const [toolbar] = deepAll(panelDocument, ".pipeline-diagram-toolbar");
        const [svg] = deepAll(panelDocument, ".mermaid svg");
        return toolbar && svg ? {
          text: toolbar.innerText,
          overlays: deepAll(panelDocument, ".pipeline-loading-overlay").length } : null;`);
    const updating = t("pipelineLastKnownState", { date: "" }).trim();
    const openWindow = () =>
      inWebview(`
        const [node] = deepAll(panelDocument, '.mermaid g.node[id*="flowchart-first-uat"]');
        if (!node) { return null; } // Another panel, or not drawn yet
        node.dispatchEvent(new MouseEvent("click", { bubbles: true, composed: true }));
        return true;`);
    const storiesInWindow = () =>
      inWebview(`
        const [modal] = deepAll(panelDocument, ".slds-modal");
        if (!modal) { return null; }
        return deepAll(modal, "*").some((element) =>
          element.children.length === 0 && element.textContent.includes("A story waiting in uat"));`);
    try {
      const { panel, payloads, messages } = await openPipeline();
      const fast = await waitFor(
        () => payloads.find((data) => data.pipelineData),
        30000,
        "the last known state",
      );
      assert.ok(!isNaN(Date.parse(fast.lastKnownAt)));
      assert.deepStrictEqual(storiesOf(fast, "first-uat"), [STORY]);
      assert.strictEqual(fast.mermaidRefreshing, false, "no spinner over it");
      assert.strictEqual(fast.prLoading, true, "and still loading");
      assert.strictEqual(fast.gitAuthenticated, false, "not connected yet");
      const shown = await waitFor(notice, 30000, "the diagram to be drawn");
      assert.ok(shown.text.includes(updating), shown.text);
      assert.strictEqual(shown.overlays, 0);
      // A Pull Request opened from that state is read again
      const known = fast.pipelineData.orgs.find(
        (org: any) => org.name === "first-uat",
      ).pullRequestsInBranchSinceLastMerge[0];
      provider.getPullRequestByNumber = async () => ({
        ...known,
        title: "Renamed since",
      });
      panel.simulateWebviewMessage({
        type: "getPrInfoForModal",
        data: { pullRequest: known, requestId: 77 },
      });
      const details = await waitFor(
        () =>
          messages.find(
            (message) =>
              message.type === "returnGetPrInfoForModal" &&
              JSON.stringify(message.data).includes(known.sourceBranch),
          ),
        15000,
        "the details of the Pull Request",
      );
      assert.ok(JSON.stringify(details.data).includes("Renamed since"));
      await waitFor(openWindow, 15000, "the node of the branch");
      await waitFor(storiesInWindow, 15000, "the window with the old story");

      open();
      const full = await loaded(payloads);
      assert.deepStrictEqual(storiesOf(full, "first-uat"), []);
      assert.strictEqual(full.lastKnownAt, undefined);
      await waitFor(
        async () => {
          const page = await notice();
          return page && !page.text.includes(updating);
        },
        15000,
        "the notice to leave",
      );
      await waitFor(
        async () => (await storiesInWindow()) === false,
        15000,
        "the open window to follow the answer",
      );
    } finally {
      open();
      delete provider.listPullRequestsInBranchSinceLastMerge;
      delete provider.getPullRequestByNumber;
    }
  });

  test("the Apex test classes come after the pipeline, and a reload keeps them", async function () {
    await CacheManager.delete("project", "projectApexTestClasses");
    // The reading of the classes ends when the test says so
    const { open, opened } = gate();
    const set = CacheManager.set;
    (CacheManager as any).set = async (...args: any[]) => {
      if (args[1] === "projectApexTestClasses") {
        await opened;
      }
      return (set as any).apply(CacheManager, args);
    };
    let opening: Awaited<ReturnType<typeof openPipeline>>;
    try {
      opening = await openPipeline();
      const full = await loaded(opening.payloads);
      assert.strictEqual(full.enableDeploymentApexTestClasses, true);
      assert.strictEqual(full.availableApexTestClasses, undefined);
    } finally {
      open();
      (CacheManager as any).set = set;
    }
    const { panel, payloads, messages } = opening;
    const answer = await waitFor(
      () =>
        messages.find((message) => message.type === "apexTestClassesLoaded"),
      30000,
      "the Apex test classes",
    );
    assert.ok(answer.data.includes("FirstDisplay_Test"));
    // A page that boots later receives them too
    assert.deepStrictEqual(
      panel.getInitializationData().availableApexTestClasses,
      answer.data,
    );
    const before = payloads.length;
    panel.simulateWebviewMessage({
      type: "refreshPipeline",
      data: { manual: false },
    });
    const reloaded = await loaded(
      await waitFor(
        () => payloads.length > before && payloads.slice(before),
        30000,
        "the reload",
      ),
    );
    assert.deepStrictEqual(reloaded.availableApexTestClasses, answer.data);
  });

  test("a ticketing tool that does not answer does not hold the pipeline", async function () {
    const { open, opened } = gate();
    const slow: any = {
      isAuthenticated: false,
      getProviderLabel: () => "ServiceNow",
      getProviderIconKey: () => "servicenow",
      getTicketsFromString: async () => [],
    };
    const instanceBefore = TicketProvider.instance;
    TicketProvider.instance = slow;
    let asked = 0;
    (TicketProvider as any).getInstance = async () => {
      // Like the real one: only the first caller waits for the connection
      if (asked++ === 0) {
        await opened;
      }
      return slow;
    };
    try {
      const { payloads, messages } = await openPipeline();
      const full = await loaded(payloads);
      assert.strictEqual(full.ticketAuthenticated, false);
      assert.strictEqual(full.ticketProviderName, "ServiceNow");
      slow.isAuthenticated = true;
      open();
      const late = await waitFor(
        () =>
          messages.find(
            (message) => message.type === "ticketProviderConnected",
          ),
        10000,
        "the ticketing tool to be told to the panel",
      );
      assert.deepStrictEqual(late.data, {
        ticketAuthenticated: true,
        ticketProviderName: "ServiceNow",
        ticketProviderKey: "servicenow",
      });
    } finally {
      open();
      TicketProvider.instance = instanceBefore;
    }
  });

  test("a ticketing tool that connects during a refresh turns its button on", async function () {
    const { panel, payloads, messages } = await openPipeline();
    await loaded(payloads);
    const { open, opened } = gate();
    const slow: any = {
      isAuthenticated: false,
      getProviderLabel: () => "ServiceNow",
      getProviderIconKey: () => "servicenow",
      getTicketsFromString: async () => [],
    };
    const instanceBefore = TicketProvider.instance;
    TicketProvider.instance = slow;
    let asked = 0;
    (TicketProvider as any).getInstance = async () => {
      if (asked++ === 0) {
        await opened;
      }
      return slow;
    };
    const before = payloads.length;
    try {
      panel.simulateWebviewMessage({
        type: "refreshPipeline",
        data: { manual: false },
      });
      const reloaded = await waitFor(
        () =>
          payloads
            .slice(before)
            .find((data) => data.ticketProviderName === "ServiceNow"),
        30000,
        "the refresh",
      );
      assert.strictEqual(reloaded.ticketAuthenticated, false);
      slow.isAuthenticated = true;
      open();
      await waitFor(
        () =>
          messages.some(
            (message) =>
              message.type === "ticketProviderConnected" &&
              message.data.ticketAuthenticated === true,
          ),
        10000,
        "the ticketing tool to be told to the panel",
      );
      assert.strictEqual(
        panel.getInitializationData().ticketAuthenticated,
        true,
      );
    } finally {
      open();
      TicketProvider.instance = instanceBefore;
    }
  });

  test("once the git provider is disconnected, its last state is not shown", async function () {
    const { panel, payloads } = await openPipeline();
    await loaded(payloads);
    const original = vscode.window.showInformationMessage;
    (vscode.window as any).showInformationMessage = async () => t("disconnect");
    const before = payloads.length;
    try {
      panel.simulateWebviewMessage({
        type: "promptGitProviderAction",
        data: { providerName: "GitHub" },
      });
      const fast = await waitFor(
        () => payloads.slice(before).find((data) => data.pipelineData),
        30000,
        "the pipeline to be drawn again",
      );
      assert.strictEqual(fast.lastKnownAt, undefined);
      assert.deepStrictEqual(storiesOf(fast, "first-uat"), []);
    } finally {
      (vscode.window as any).showInformationMessage = original;
    }
  });
});
