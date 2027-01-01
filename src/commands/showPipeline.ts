import * as vscode from "vscode";
import { PipelineDataProvider } from "../pipeline-data-provider";
import { Logger } from "../logger";
import { waitAtMost } from "../utils/boundedWait";
import { failedCommandMessage } from "../utils/cliAnswerUtils";
import { GitProvider } from "../utils/gitProviders/gitProvider";
import { LwcPanelManager } from "../lwc-panel-manager";
import { LwcUiPanel } from "../webviews/lwc-ui-panel";
import { Commands } from "../commands";
import { showPackageXmlPanel } from "./packageXml";
import { Job, JobKind, PullRequest } from "../utils/gitProviders/types";
import { jobDurationSeconds } from "../utils/pipeline/jobKindUtils";
import { TicketProvider } from "../utils/ticketProviders/ticketProvider";
import { Ticket } from "../utils/ticketProviders/types";
import { mapWithConcurrencySettled } from "../utils/concurrency";
import {
  deletePrePostCommand,
  getCachedProjectApexTestClasses,
  listProjectApexScripts,
  listProjectDataWorkspaces,
  listProjectApexTestClasses,
  saveDeploymentApexTestClasses,
  savePrePostCommand,
} from "../utils/prePostCommandsUtils";
import {
  getConfig,
  getCurrentGitBranch,
} from "../utils/pipeline/sfdxHardisConfig";
import { handleDeploymentActionPickerMessage } from "../utils/pipeline/deploymentActionPickers";
import { extractTicketIdsFromText } from "../utils/pipeline/pastedListUtils";
import {
  getCachedReleaseVersions,
  getReleaseVersionsStatus,
  invalidateReleaseVersionsCache,
  loadReleaseVersions,
  ReleaseVersionsStatus,
} from "../utils/pipeline/releaseVersionUtils";
import {
  getCachedCustomFunctions,
  refreshCustomFunctionsCache,
} from "../utils/customFunctionsUtils";
import { execSfdxJson, getWorkspaceRoot } from "../utils";
import {
  collectProviderCredentialEnvVars,
  collectProviderCredentialEnvVarsWithStatus,
  execSfdxJsonWithProviderCredentials,
  refreshProviderCredentialEnvCache,
} from "../utils/providerCredentials";
import { connectGitProvider } from "../utils/gitProviders/utils/connectGitProvider";
import { isSafeJobUrl } from "../utils/pullRequestUrlUtils";
import { t } from "../i18n/i18n";
import path from "path";
import * as fs from "fs";
import { createSimpleGit } from "../utils/simpleGitInstance";
import {
  forgetCachedOrgList,
  listAllOrgs,
  openOrgFromCommand,
  showOrgOpenFailure,
} from "../utils/orgUtils";
import { onOrgsChanged } from "../utils/orgChangeEvents";
import {
  buildOrgOpenCommand,
  buildOrgReconnectCommand,
  isSafeUsername,
} from "../utils/orgConnectionUtils";
import { getChildBranchNames, listMajorOrgs } from "../utils/orgConfigUtils";
import {
  forgetLastKnownPipeline,
  readLastKnownPipeline,
  saveLastKnownPipeline,
  withLastKnownState,
} from "../utils/pipeline/lastKnownPipeline";
import { readSfdxHardisConfig } from "../utils/sfdx-hardis-config-utils";
import {
  isMergedPullRequest,
  isPromotionPullRequest,
  parsePromotionPullRequestIds,
  PromotionBranchConfig,
} from "../utils/pipeline/promotionBranchUtils";
import { CacheManager } from "../utils/cache-manager";
import { onCommandCompleted } from "../utils/commandCompletionEvents";
import {
  applySavedDevOrg,
  buildDevOrgListCommand,
  buildDevOrgRegisterCommand,
  buildDevOrgRemoveCommand,
  DevOrgConnection,
  DevOrgEditRequest,
  devOrgsCacheKey,
  DevOrgsError,
  DevOrgsOutcome,
  DevOrgsView,
  DevOrgView,
  isDevOrgsChangeCommand,
  isDevOrgsRegistryEnabled,
  devOrgEditBranches,
  isSafeOrgId,
  isSameOrgId,
  readDevOrgsOutcome,
  resolveDevOrgConnection,
  sanitizeDevOrgs,
  selectOrgsToRegister,
  withoutDevOrg,
  withRegisteredDevOrg,
} from "../utils/pipeline/devOrgsUtils";

const GIT_PULL_REFUSAL_COOLDOWN_MS = 60 * 60 * 1000;
const promptedRemoteUpdatesByBranch = new Map<string, string>();
const declinedRemotePullPromptUntilByBranch = new Map<string, number>();
// One listener for the pipeline panel. It is disposed with the panel, and
// replaced when the command runs again over a panel that is still open.
let windowFocusListener: vscode.Disposable | undefined;
// Same rule for the listener that reads the development orgs again after a command changed them
let devOrgsCommandListener: vscode.Disposable | undefined;
// Same rule for the listener that checks the connection to a development org again after a login
let devOrgsLoginListener: vscode.Disposable | undefined;
// The last connection check of each development org: Open and Connect use it, never a username
// sent by the webview
const devOrgConnections = new Map<string, DevOrgConnection>();
// The backpromote that waits for the login to its development org
let backpromoteAfterLogin: DevOrgBackpromote | null = null;
// Same rule for the listener of the setting behind the Versions toggle
let showReleaseVersionsListener: vscode.Disposable | undefined;
// Raised each time the command runs: release versions asked by an earlier run are not sent
let releaseVersionsSession = 0;
async function getOriginBranchUpdateStatus(branchName: string): Promise<{
  remoteHeadSha: string | null;
  hasNewRemoteCommit: boolean;
}> {
  try {
    const git = createSimpleGit(getWorkspaceRoot());
    await git.raw(["fetch", "origin", branchName]);
    const remoteHeadSha = (await git.revparse([`origin/${branchName}`])).trim();
    const revListOutput = await git.raw([
      "rev-list",
      "--left-right",
      "--count",
      `HEAD...origin/${branchName}`,
    ]);
    const counts = revListOutput.trim().split(/\s+/);
    const behindCount = Number.parseInt(counts[1] || "0", 10);
    return {
      remoteHeadSha,
      hasNewRemoteCommit: Number.isFinite(behindCount) && behindCount > 0,
    };
  } catch (error: any) {
    Logger.log(
      `Unable to check origin/${branchName} update status: ${error?.message || error}`,
    );
    return {
      remoteHeadSha: null,
      hasNewRemoteCommit: false,
    };
  }
}

// One check at a time: the timer of the panel must not start a git fetch over a slow one
let originBranchCheck: Promise<void> | null = null;

/** Offers to pull the current branch when it has new commits. Runs behind the pipeline load. */
function checkOriginBranchUpdate(
  branchName: string,
  pullRequestLabel: string,
): Promise<void> {
  originBranchCheck ??= getOriginBranchUpdateStatus(branchName)
    .then(async (status) => {
      // Another branch was checked out meanwhile: "git pull" would pull that one
      if ((await getCurrentGitBranch()) !== branchName) {
        return;
      }
      if (status.hasNewRemoteCommit && status.remoteHeadSha) {
        void promptToPullOriginBranchUpdate(
          branchName,
          pullRequestLabel,
          status.remoteHeadSha,
        );
      } else {
        promptedRemoteUpdatesByBranch.delete(branchName);
      }
    })
    .finally(() => {
      originBranchCheck = null;
    });
  return originBranchCheck;
}

async function promptToPullOriginBranchUpdate(
  branchName: string,
  pullRequestLabel: string,
  remoteHeadSha: string,
): Promise<void> {
  const now = Date.now();
  const declineCooldownUntil =
    declinedRemotePullPromptUntilByBranch.get(branchName) || 0;
  if (declineCooldownUntil > now) {
    return;
  }
  declinedRemotePullPromptUntilByBranch.delete(branchName);

  if (promptedRemoteUpdatesByBranch.get(branchName) === remoteHeadSha) {
    return;
  }
  promptedRemoteUpdatesByBranch.set(branchName, remoteHeadSha);
  const pullLatestBranchChangesLabel = t("pullLatestBranchChanges");
  const action = await vscode.window.showInformationMessage(
    t("remoteBranchUpdatedPrompt", {
      branch: branchName,
      prLabel: pullRequestLabel,
    }),
    pullLatestBranchChangesLabel,
  );
  if (action !== pullLatestBranchChangesLabel) {
    declinedRemotePullPromptUntilByBranch.set(
      branchName,
      Date.now() + GIT_PULL_REFUSAL_COOLDOWN_MS,
    );
    // Allow a new prompt after the cooldown even if remote HEAD did not change.
    promptedRemoteUpdatesByBranch.delete(branchName);
    return;
  }
  try {
    await vscode.commands.executeCommand("git.pull");
  } catch (error: any) {
    promptedRemoteUpdatesByBranch.delete(branchName);
    Logger.log(
      `Unable to run VS Code Git pull for branch ${branchName}: ${error?.message || error}`,
    );
  }
}

export function registerShowPipeline(commands: Commands) {
  let loadInProgress: Promise<PipelineInfo> | null = null;

  const disposable = vscode.commands.registerCommand(
    "vscode-sfdx-hardis.showPipeline",
    async (deepLink?: any) => {
      // Optional deep-link request: the deployment actions of the current branch (sent by the
      // CLI at the end of hardis:work:save), or one Pull Request (a Pull Request link of another
      // panel). The payload is rebuilt here so nothing else from the message reaches the webview.
      const pipelineDeepLink = buildPipelineDeepLink(deepLink);
      if (pipelineDeepLink) {
        Logger.log(
          `[vscode-sfdx-hardis] pipeline deep link requested: ${pipelineDeepLink.focus} ${pipelineDeepLink.prNumber ? "#" + pipelineDeepLink.prNumber : deepLink.sourceBranch || "(current branch)"}`,
        );
      }

      // State of the Versions toggle, kept here so that a payload built before a click carries
      // the value of that click
      let showReleaseVersions = vscode.workspace
        .getConfiguration("vsCodeSfdxHardis")
        .get<boolean>("pipelineShowReleaseVersions", false);

      // Open the panel immediately with spinner flags so the LWC can render
      // partial content while pipeline data is fetched asynchronously.
      const panel = LwcPanelManager.getInstance().getOrCreatePanel(
        "s-pipeline",
        {
          deepLink: pipelineDeepLink,
          mermaidLoading: true,
          prLoading: true,
          showReleaseVersions: showReleaseVersions,
          releaseVersionsStatus: "notLoaded",
          imagePaths: {
            git: ["icons", "git.svg"],
            ticket: ["icons", "ticket.svg"],
            github: ["icons", "github.svg"],
            gitlab: ["icons", "gitlab.svg"],
            bitbucket: ["icons", "bitbucket.svg"],
            azure: ["icons", "azure.svg"],
            gitea: ["icons", "gitea.svg"],
            jira: ["icons", "jira.svg"],
            azureboards: ["icons", "azureboards.svg"],
            servicenow: ["icons", "servicenow.svg"],
            aha: ["icons", "aha.svg"],
          },
        },
      );

      panel.updateTitle(t("devOpsPipeline"));

      // Coming back to VS Code is the moment the pipeline is looked at again,
      // most often right after a Pull Request was created or merged in the
      // browser. The webview is not told when the window gets the focus back,
      // so it is told here, and decides whether there is anything to ask.
      windowFocusListener?.dispose();
      windowFocusListener = vscode.window.onDidChangeWindowState((state) => {
        if (state.focused && !panel.isDisposed()) {
          panel.sendMessage({ type: "windowFocused", data: {} });
        }
      });
      panel.addDisposable(windowFocusListener);

      let pipelineProperties: PipelineInfo | null = null;

      // The deep link travels with the staged payloads: the webview applies
      // the data embedded in its HTML only when no "initialize" message got
      // there first, and every sendInitializationData() call replaces the
      // data re-sent on webviewReady. On a fast load, the pipeline data
      // arrives before the page finished booting, so a deep link carried
      // by the first payload only would be lost and the panel would open on
      // its home view. Consumed by the last stage of the first load.
      let pendingDeepLink = pipelineDeepLink;

      // Release versions: never part of a pipeline load. Asked by the panel when somebody wants
      // to see them, listed by the CLI in the background, then drawn on the last data sent.
      const versionsSession = ++releaseVersionsSession;
      let releaseVersionLoads = 0;
      const currentReleaseVersionsStatus = (): ReleaseVersionsStatus =>
        releaseVersionLoads > 0
          ? "loading"
          : getReleaseVersionsStatus(getWorkspaceRoot());
      // Each payload replaces the data a booting webview receives, so each one carries the toggle
      const sendPanelData = (data: any) => {
        panel.sendInitializationData({
          ...data,
          showReleaseVersions: showReleaseVersions,
          releaseVersionsStatus: currentReleaseVersionsStatus(),
        });
      };
      // A load started before the answer of the CLI must not send a diagram without its versions
      const withCurrentReleaseVersions = (info: PipelineInfo): PipelineInfo => {
        info.pipelineData = new PipelineDataProvider().applyReleaseVersions(
          info.pipelineData,
          getCachedReleaseVersions(getWorkspaceRoot()),
          info.repoInfo || null,
        );
        return info;
      };
      // Same for a load started before an org was saved or removed: it must not bring the old
      // list back
      const withCurrentAnswers = (info: PipelineInfo): PipelineInfo => {
        withCurrentReleaseVersions(info);
        info.pipelineData = new PipelineDataProvider().applyDevOrgs(
          info.pipelineData,
          readLastDevOrgs(),
        );
        // Listed while the rest was loading: this payload replaces the one they were added to
        if (info.enableDeploymentApexTestClasses) {
          info.availableApexTestClasses =
            getCachedProjectApexTestClasses() ?? info.availableApexTestClasses;
        }
        return info;
      };
      const requestReleaseVersions = async (force = false) => {
        // A Refresh that ends after the panel was closed or opened again: nobody waits for it, and
        // its answer would not be sent
        if (panel.isDisposed() || versionsSession !== releaseVersionsSession) {
          return;
        }
        // The load already running will send its answer. Only a Refresh needs a newer one
        if (releaseVersionLoads > 0 && !force) {
          return;
        }
        releaseVersionLoads++;
        panel.mergeInitializationData({ releaseVersionsStatus: "loading" });
        panel.sendMessage({
          type: "releaseVersionsStatus",
          data: { status: "loading" },
        });
        try {
          await loadReleaseVersions({ force });
        } catch (e: any) {
          Logger.log(
            `[vscode-sfdx-hardis] Release versions not loaded: ${e?.message || e}`,
          );
        } finally {
          releaseVersionLoads--;
        }
        if (panel.isDisposed() || versionsSession !== releaseVersionsSession) {
          return;
        }
        const status = currentReleaseVersionsStatus();
        const pipelineData = pipelineProperties
          ? withCurrentReleaseVersions(pipelineProperties).pipelineData
          : null;
        panel.mergeInitializationData({
          releaseVersionsStatus: status,
          ...(pipelineData ? { pipelineData } : {}),
        });
        panel.sendMessage({
          type: "releaseVersionsLoaded",
          data: { status, pipelineData },
        });
      };

      // The setting changed elsewhere (settings panel, another window): the panel follows it. The
      // writes of the toggle itself are ignored, their events can arrive after a later click.
      let showReleaseVersionsWrites = 0;
      let showReleaseVersionsWriteChain: Promise<void> = Promise.resolve();
      showReleaseVersionsListener?.dispose();
      showReleaseVersionsListener = vscode.workspace.onDidChangeConfiguration(
        (event) => {
          if (
            !event.affectsConfiguration(
              "vsCodeSfdxHardis.pipelineShowReleaseVersions",
            ) ||
            showReleaseVersionsWrites > 0 ||
            panel.isDisposed()
          ) {
            return;
          }
          const value = vscode.workspace
            .getConfiguration("vsCodeSfdxHardis")
            .get<boolean>("pipelineShowReleaseVersions", false);
          if (value === showReleaseVersions) {
            return;
          }
          showReleaseVersions = value;
          panel.mergeInitializationData({ showReleaseVersions: value });
          panel.sendMessage({
            type: "showReleaseVersionsChanged",
            data: { value },
          });
        },
      );
      panel.addDisposable(showReleaseVersionsListener);

      // Staged 3-step pipeline loader:
      // Step 1: spinner flags already sent via getOrCreatePanel init data.
      // Step 2: fast load (no git provider) — renders diagram without PR annotations.
      // Step 3: full load (with git provider) — renders diagram with PRs + populates PR list.
      const loadPipelineStaged = async (opts?: { resetGit?: boolean }) => {
        const stagedT0 = Date.now();
        Logger.logPerf("[pipeline-perf] staged load START (step 2: no git)");
        sendPanelData({
          mermaidLoading: true,
          prLoading: true,
          deepLink: pendingDeepLink,
        });
        try {
          const fast = await loadAllPipelineInfo({
            browseGitProvider: false,
            resetGit: opts?.resetGit ?? false,
            withProgress: false,
          });
          pipelineProperties = withCurrentAnswers(fast);
          Logger.logPerf(
            `[pipeline-perf] STEP 2 done (mermaid without PRs ready): ${Date.now() - stagedT0}ms`,
          );
          // Step 2: render the diagram while the git provider data loads for
          // step 3: as it was last known, with its date, else without PR
          // annotations and with a spinner overlaid on it.
          sendPanelData({
            ...fast,
            mermaidLoading: false,
            mermaidRefreshing: !fast.lastKnownAt,
            prLoading: true,
            deepLink: pendingDeepLink,
          });
          const full = await loadAllPipelineInfo({
            browseGitProvider: true,
            resetGit: opts?.resetGit ?? false,
            withProgress: false,
            onLateGitProvider: onLateGitProvider,
            onLateTicketProvider: onLateTicketProvider,
            onDevOrgsChanged: onDevOrgsChanged,
          });
          pipelineProperties = withCurrentAnswers(full);
          Logger.logPerf(
            `[pipeline-perf] STEP 3 done (mermaid with PRs ready): ${Date.now() - stagedT0}ms total`,
          );
          // Step 3: re-render with PR annotations and clear the overlay.
          sendPanelData({
            ...full,
            mermaidLoading: false,
            mermaidRefreshing: false,
            prLoading: false,
            deepLink: pendingDeepLink,
          });
          // Applied by the webview with this payload: a later staged reload
          // (refresh with git reset) must not open the modal again
          pendingDeepLink = null;
        } catch (e: any) {
          Logger.log(
            "[vscode-sfdx-hardis] pipeline staged load failed: " +
              (e?.message || e),
          );
          sendPanelData({
            mermaidLoading: false,
            mermaidRefreshing: false,
            prLoading: false,
            loadError: String(e?.message || e),
          });
        }
      };

      // Single-step full reload (used by the Refresh button): load everything
      // including git jobs & PRs and render the diagram once. Unlike the staged
      // loader, it skips the intermediate PR-less render. The refresh spinner is
      // driven by the LWC itself (overlay on the existing diagram for a manual
      // refresh, nothing for an auto/interval refresh), so this routine does NOT
      // push mermaidLoading:true up front — that would replace the diagram.
      // One at a time. The timer of the panel, its Refresh button and the
      // check for a new Pull Request can all ask for a reload within the same
      // second. Two of them running together both rename the draft actions
      // file of a Pull Request that was just found, and the second fails on a
      // file that is no longer there. Whoever asks while a load runs gets that
      // load: it is as fresh as theirs would have been.
      let fullLoadInFlight: Promise<void> | null = null;
      const loadPipelineFull = (opts?: {
        resetGit?: boolean;
        devOrgsMaxAgeMs?: number;
      }): Promise<void> => {
        if (!fullLoadInFlight) {
          fullLoadInFlight = runPipelineFullLoad(opts).finally(() => {
            fullLoadInFlight = null;
          });
          return fullLoadInFlight;
        }
        // A pass asked with its own age of the development orgs (a manual Refresh, a command that
        // changed an org, a list just read) runs after the one in progress: that one read the
        // list with the default age, and what was asked would be lost
        if (opts?.devOrgsMaxAgeMs !== undefined) {
          return fullLoadInFlight.then(() => loadPipelineFull(opts));
        }
        return fullLoadInFlight;
      };
      // The load that gave up waiting for the git provider may still run: a reload asked now would
      // only get its result, without the Pull Requests
      const reloadAfterCurrentLoad = (opts?: { devOrgsMaxAgeMs?: number }) =>
        Promise.allSettled([loadInProgress])
          .then(() => Promise.allSettled([fullLoadInFlight]))
          .then(() =>
            panel.isDisposed() ? undefined : loadPipelineFull(opts),
          );
      const onLateGitProvider = () => {
        void reloadAfterCurrentLoad();
      };
      // The ticketing tool connected after the pipeline was drawn: only its button changes
      const onLateTicketProvider = (ticketInfo: TicketProviderInfo) => {
        if (pipelineProperties) {
          Object.assign(pipelineProperties, ticketInfo);
        }
        panel.mergeInitializationData(ticketInfo);
        panel.sendMessage({
          type: "ticketProviderConnected",
          data: ticketInfo,
        });
      };
      // sfdx-hardis read the development orgs in the background, and what the panel shows about
      // them changed: draw it from that result. Several passes can wait for the same read.
      let devOrgsRedrawPlanned = false;
      const onDevOrgsChanged = () => {
        if (devOrgsRedrawPlanned) {
          return;
        }
        devOrgsRedrawPlanned = true;
        void reloadAfterCurrentLoad({
          devOrgsMaxAgeMs: Number.POSITIVE_INFINITY,
        }).finally(() => {
          devOrgsRedrawPlanned = false;
        });
      };
      // Save and Remove of the details window. The change is drawn at once, then the list is read
      // again
      const changeDevOrgFromWindow = async (
        requestId: unknown,
        change: DevOrgChange,
      ) => {
        const error = await changeDevOrg(change, () => {
          if (panel.isDisposed()) {
            return;
          }
          if (pipelineProperties) {
            pipelineProperties = withCurrentAnswers(pipelineProperties);
            sendPanelData(pipelineProperties);
          }
          void loadPipelineFull({ devOrgsMaxAgeMs: 0 });
        });
        if (!panel.isDisposed()) {
          panel.sendMessage({
            type: "devOrgChanged",
            data: { requestId, error },
          });
        } else if (error) {
          vscode.window.showErrorMessage(error);
        }
      };
      const runPipelineFullLoad = async (opts?: {
        resetGit?: boolean;
        devOrgsMaxAgeMs?: number;
      }) => {
        try {
          const full = await loadAllPipelineInfo({
            browseGitProvider: true,
            resetGit: opts?.resetGit ?? false,
            withProgress: false,
            devOrgsMaxAgeMs: opts?.devOrgsMaxAgeMs,
            onLateGitProvider: onLateGitProvider,
            onLateTicketProvider: onLateTicketProvider,
            onDevOrgsChanged: onDevOrgsChanged,
          });
          pipelineProperties = withCurrentAnswers(full);
          sendPanelData({
            ...full,
            mermaidLoading: false,
            mermaidRefreshing: false,
            prLoading: false,
          });
        } catch (e: any) {
          Logger.log(
            "[vscode-sfdx-hardis] pipeline full reload failed: " +
              (e?.message || e),
          );
          sendPanelData({
            mermaidLoading: false,
            mermaidRefreshing: false,
            prLoading: false,
            loadError: String(e?.message || e),
          });
        }
      };

      function showCommitReminder(prNumber: number, msg: string) {
        if (prNumber === -1) {
          vscode.window.showInformationMessage(msg);
        } else {
          const openGitLabel = t("openGit");
          vscode.window
            .showInformationMessage(msg, openGitLabel)
            .then((action) => {
              if (action === openGitLabel) {
                vscode.commands.executeCommand("workbench.view.scm");
              }
            });
        }
      }

      // A development org was registered, edited or removed in the command runner: the list is
      // read again with the pipeline. One listener, replaced like the focus one when the command
      // runs again over a panel that is still open.
      devOrgsCommandListener?.dispose();
      devOrgsCommandListener = onCommandCompleted((command, status) => {
        if (isDevOrgsChangeCommand(command) && !panel.isDisposed()) {
          void loadPipelineFull({ devOrgsMaxAgeMs: 0 });
        }
        if (command === "hardis:org:select") {
          void resumeDevOrgBackpromote(status);
        }
      });
      panel.addDisposable(devOrgsCommandListener);

      // A login ended (hardis:org:select asks for a status refresh) or the default org changed:
      // the cached org list is forgotten and an open details window checks its org again
      devOrgsLoginListener?.dispose();
      devOrgConnections.clear();
      devOrgsLoginListener = onOrgsChanged(() => {
        if (panel.isDisposed()) {
          return;
        }
        devOrgConnections.clear();
        void forgetCachedOrgList().then(() => {
          if (!panel.isDisposed()) {
            panel.sendMessage({ type: "devOrgConnectionChanged", data: {} });
          }
        });
      });
      panel.addDisposable(devOrgsLoginListener);

      panel.onMessage(async (type, data) => {
        // Retry after initial load error
        if (type === "retryInit") {
          await loadPipelineStaged();
          return;
        }
        // Refresh (Refresh button) — full single-step reload (mermaid with jobs
        // & PRs), keeps top bar visible; no intermediate PR-less render.
        if (type === "refreshPipeline") {
          ticketDetailsCache.clear();
          // A refresh asked by the user lists the release versions again if somebody asked for
          // them in this session, once the pipeline is drawn. The last answer stays on the diagram
          // meanwhile, and the timer of the panel reuses it
          const reloadReleaseVersions =
            data?.manual === true &&
            currentReleaseVersionsStatus() !== "notLoaded";
          if (data?.manual === true) {
            invalidateReleaseVersionsCache({
              keepAnswer: reloadReleaseVersions,
            });
          }
          // The timer of the panel reloads for the job statuses: the development orgs are read
          // again once an hour, or when somebody clicks Refresh
          await loadPipelineFull({
            devOrgsMaxAgeMs: data?.manual === true ? 0 : undefined,
          });
          if (reloadReleaseVersions) {
            void requestReleaseVersions(true);
          }
        }
        // Somebody wants to see the versions: the CLI lists them in the background
        else if (type === "loadReleaseVersions") {
          void requestReleaseVersions();
        }
        // Versions toggle: saved without any notification. The writes run one at a time, so the
        // last click is the value that stays
        else if (type === "saveShowReleaseVersions") {
          const value = data?.value === true;
          showReleaseVersions = value;
          panel.mergeInitializationData({ showReleaseVersions: value });
          showReleaseVersionsWrites++;
          showReleaseVersionsWriteChain = showReleaseVersionsWriteChain
            .then(async () => {
              await vscode.workspace
                .getConfiguration("vsCodeSfdxHardis")
                .update(
                  "pipelineShowReleaseVersions",
                  value,
                  vscode.ConfigurationTarget.Global,
                );
            })
            .catch((e: any) => {
              Logger.log(
                `[vscode-sfdx-hardis] Versions toggle not saved: ${e?.message || e}`,
              );
            })
            .finally(() => {
              showReleaseVersionsWrites--;
            });
        }
        // The card says the current branch has no Pull Request, and somebody
        // came back to the panel: one call to know whether it has one now, and
        // a reload only if it does. Never a reload to find out.
        else if (type === "checkCurrentBranchPullRequest") {
          try {
            const branch = await getCurrentGitBranch();
            // A major branch is merged into, it has no Pull Request to wait
            // for: somebody who works on integration all day must not cost a
            // call each time they come back to VS Code
            const majorBranches: string[] = (
              pipelineProperties?.pipelineData?.orgs || []
            ).map((org: any) => org?.name);
            if (!branch || majorBranches.includes(branch)) {
              return;
            }
            const provider = await GitProvider.getInstance();
            if (provider?.isActive) {
              const found =
                await provider.getActivePullRequestFromBranch(branch);
              if (found) {
                await loadPipelineFull();
              }
            }
          } catch (e: any) {
            Logger.log(
              "[vscode-sfdx-hardis] Pull Request check failed: " +
                (e?.message || e),
            );
          }
        }
        // Update panel title
        else if (type === "updatePanelTitle") {
          panel.updateTitle(data.title);
        }
        // Open Package XML Panel
        else if (type === "showPackageXml") {
          // Handle package XML display requests from pipeline
          await showPackageXmlPanel(data);
        }
        // Show Metadata Retriever panel from pipeline quick action
        else if (type === "showMetadataRetriever") {
          try {
            await vscode.commands.executeCommand(
              "vscode-sfdx-hardis.showMetadataRetriever",
            );
          } catch (e) {
            Logger.log(
              `Error executing showMetadataRetriever command: ${String(e)}`,
            );
          }
        }
        // Save Deployment Action
        else if (type === "saveDeploymentAction") {
          // call savePrePostCommand to save the command
          const updatedFile = await savePrePostCommand(
            data.prNumber,
            data.command,
            data.originalCommand,
          );
          Logger.log(
            `Saved deployment action for PR #${data.prNumber}: ${JSON.stringify(
              data.command,
            )}`,
          );
          const prLabel =
            pipelineProperties?.prButtonInfo?.pullRequestLabel ||
            "Pull Request";
          const msg =
            data.prNumber === -1
              ? t("deploymentActionSavedDraft", { prLabel })
              : t("deploymentActionSaved", {
                  prLabel,
                  prNumber: data.prNumber,
                  updatedFile,
                });
          showCommitReminder(data.prNumber, msg);
          warnAboutOtherPullRequest(data);
        }
        // Delete Deployment Action
        else if (type === "deleteDeploymentAction") {
          const updatedFile = await deletePrePostCommand(
            data.prNumber,
            data.commandId,
            data.when,
          );
          Logger.log(
            `Deleted deployment action ${data.commandId} for PR #${data.prNumber}`,
          );
          if (updatedFile) {
            Logger.log(`Updated file after deletion: ${updatedFile}`);
          }
          warnAboutOtherPullRequest(data);
        }
        // Save Deployment Apex Test Classes
        else if (type === "saveDeploymentApexTestClasses") {
          const updatedFile = await saveDeploymentApexTestClasses(
            data.prNumber,
            data.deploymentApexTestClasses,
          );
          Logger.log(
            `Saved deployment apex test classes for PR #${data.prNumber}: ${JSON.stringify(
              data.deploymentApexTestClasses,
            )}`,
          );
          const prLabel =
            pipelineProperties?.prButtonInfo?.pullRequestLabel ||
            "Pull Request";
          const msg =
            data.prNumber === -1
              ? t("apexTestsSavedDraft", { prLabel })
              : t("apexTestsSaved", {
                  prLabel,
                  prNumber: data.prNumber,
                  updatedFile,
                });
          showCommitReminder(data.prNumber, msg);
          warnAboutOtherPullRequest(data);
        }
        // Lazy-load the schedulable classes, batchable classes and communities of the deployment
        // action editor, which the Pipeline Settings panel also opens
        else if (await handleDeploymentActionPickerMessage(panel, type, data)) {
          // Message handled by the shared deployment action pickers
        }
        // A list pasted to select Pull Requests: its ticket ids, read by the ticketing provider
        else if (type === "extractTicketIdsFromText") {
          panel.sendMessage({
            type: "ticketIdsFromText",
            data: {
              requestId: data?.requestId || null,
              ids: await extractTicketIdsFromText(String(data?.text || "")),
            },
          });
        }
        // Mark as done: recorded by sfdx-hardis in the background, no command panel for it
        else if (type === "markDeploymentActionDone") {
          const outcome = await markDeploymentActionDone(data);
          panel.sendMessage({
            type: "deploymentActionMarkDoneResult",
            data: { key: data?.key, ...outcome },
          });
        }
        // Status of the deployment actions in each org branch, read by sfdx-hardis from the
        // "Deployment Actions" Pull Request comments
        else if (type === "loadDeploymentActionBackpromotes") {
          const prNumber = Number(data?.prNumber);
          panel.sendMessage({
            type: "returnDeploymentActionBackpromotes",
            data: {
              prNumber,
              rows: await loadDeploymentActionBackpromotes(prNumber),
            },
          });
        } else if (type === "loadDeploymentActionStatuses") {
          panel.sendMessage({
            type: "returnDeploymentActionStatuses",
            data: await loadDeploymentActionStatuses(data),
          });
        }
        // Jobs still running for the Pull Request shown, and on the branches of its path
        else if (type === "loadPullRequestRunningJobs") {
          panel.sendMessage({
            type: "returnPullRequestRunningJobs",
            data: await loadPullRequestRunningJobs(data),
          });
        }
        // Time the finished jobs of the Pull Request took
        else if (type === "loadJobDurations") {
          panel.sendMessage({
            type: "returnJobDurations",
            data: await loadJobDurations(data),
          });
        }
        // Files a job of the Pull Request published as artifacts
        else if (type === "loadJobArtifacts") {
          panel.sendMessage({
            type: "returnJobArtifacts",
            data: await loadJobArtifacts(data),
          });
        }
        // Get PR info for modal
        else if (type === "getPrInfoForModal") {
          const fromLastKnown = !!pipelineProperties?.lastKnownAt;
          const gitProvider = await GitProvider.getInstance();
          if (!gitProvider) {
            Logger.log("No Git provider available for getPrInfoForModal");
            // Let the webview know the request failed so it can clear any state
            // (ex: the tab a deep link asked to open) it was holding for the
            // modal that will never open.
            panel.sendMessage({
              type: "returnGetPrInfoForModal",
              data: { notFound: true, requestId: Number(data?.requestId) || 0 },
            });
            return;
          }
          try {
            // A Pull Request known by its number only (lookup, reference, deep link) is read first
            let requestedPr: PullRequest | null = data?.pullRequest
              ? { ...data.pullRequest }
              : null;
            const requestedNumber = Number(data?.prNumber);
            if (
              !requestedPr &&
              Number.isInteger(requestedNumber) &&
              requestedNumber > 0
            ) {
              // The Pull Request the pipeline already loaded carries the jobs of its last commit,
              // which a read by number does not collect
              const loaded: PullRequest[] = [
                ...(((pipelineProperties as any)?.openPullRequests ||
                  []) as PullRequest[]),
                ...(pipelineProperties?.pipelineData?.orgs || []).flatMap(
                  (org: any) => org.pullRequestsInBranchSinceLastMerge || [],
                ),
              ];
              const known = loaded.find(
                (pullRequest) => pullRequest.number === requestedNumber,
              );
              requestedPr = known
                ? { ...known }
                : await gitProvider.getPullRequestByNumber(requestedNumber);
            }
            if (!requestedPr) {
              vscode.window.showWarningMessage(
                t("prViewNotFound", {
                  prLabel:
                    pipelineProperties?.prButtonInfo?.pullRequestLabel ||
                    "Pull Request",
                  number: String(data?.prNumber ?? ""),
                }),
              );
              panel.sendMessage({
                type: "returnGetPrInfoForModal",
                data: {
                  notFound: true,
                  requestId: Number(data?.requestId) || 0,
                },
              });
              return;
            }
            // Opened on the last known state: it may have been merged or closed since
            if (fromLastKnown && requestedPr.number && requestedPr.number > 0) {
              requestedPr =
                (await gitProvider.getPullRequestByNumber(requestedPr.number, {
                  withJobs: true,
                })) ?? requestedPr;
            }
            // Get full PR details with tickets and deployment actions
            // Its branch is fetched when its actions file is not in the checked out one, so the
            // window of one Pull Request shows what its branch holds now
            let prList: any[] = [requestedPr];
            prList = await gitProvider.completePullRequestsWithPrePostCommands(
              prList,
              { fetch: true },
            );
            prList = await gitProvider.completePullRequestsWithTickets(prList, {
              fetchDetails: true,
            });
            const prDetails = prList[0];
            // A Pull Request between two major branches (ex: integration ->
            // uat) carries no deployment action of its own: sfdx-hardis runs
            // the actions declared on the feature Pull Requests merged in its
            // source branch since the last promotion. The modal lists those,
            // read-only, instead of proposing to create actions on it.
            const sourceMajorOrg = (
              pipelineProperties?.pipelineData?.orgs || []
            ).find((org: any) => org?.name === prDetails?.sourceBranch);
            if (prDetails && sourceMajorOrg) {
              prDetails.isMajorToMajor = true;
              // Only an open one will carry what waits in its source branch. Once merged or
              // closed, the stories merged in that branch since then are not its own: listing
              // them would offer to run their actions as if this Pull Request had brought them
              prDetails.aggregatedPullRequests =
                prDetails.state === "open" || !prDetails.state
                  ? sourceMajorOrg.pullRequestsInBranchSinceLastMerge || []
                  : [];
            }
            // A promotion Pull Request (promotion/ branch declaring the stories it
            // carries) is read-only like a major-to-major one: it lists the actions,
            // tickets and test classes of the declared Pull Requests. Those are looked
            // up in the windows already loaded, the others are fetched by number.
            const promotionConfig: PromotionBranchConfig | undefined =
              pipelineProperties?.pipelineData?.promotionBranches;
            // What tells a promotion here is what it says of itself: its branch name and the
            // stories its description declares. The setting of the project is not asked: it is
            // read from the files of the branch checked out, and a promotion left with conflict
            // markers in config/.sfdx-hardis.yml makes that file unreadable, which showed the
            // promotion as an ordinary Pull Request carrying nothing.
            if (
              prDetails &&
              !prDetails.isMajorToMajor &&
              isPromotionPullRequest(prDetails, {
                allowedSteps: promotionConfig?.allowedSteps || [],
                enabled: true,
              })
            ) {
              const declared =
                parsePromotionPullRequestIds(prDetails.description) || [];
              const loadedPrs: PullRequest[] = (
                pipelineProperties?.pipelineData?.orgs || []
              ).flatMap(
                (org: any) => org.pullRequestsInBranchSinceLastMerge || [],
              );
              // The stories already loaded cost nothing; the others are fetched in parallel and
              // completed in one batch each. One story at a time meant three serialized provider
              // round trips per declared Pull Request, and a promotion carrying forty of them
              // froze the modal.
              const carried: PullRequest[] = [];
              const unresolved: number[] = [];
              const alreadyLoaded = new Map<number, PullRequest>();
              const toFetch: number[] = [];
              for (const number of declared) {
                const known = loadedPrs.find(
                  (pr: PullRequest) => pr.number === number,
                );
                if (known) {
                  alreadyLoaded.set(number, known);
                } else {
                  toFetch.push(number);
                }
              }
              const fetched = await Promise.all(
                toFetch.map(async (number) => ({
                  number,
                  story: await gitProvider.getPullRequestByNumber(number),
                })),
              );
              const fetchedStories = fetched
                .map((entry) => entry.story)
                .filter((story): story is PullRequest => !!story);
              if (fetchedStories.length > 0) {
                await gitProvider.completePullRequestsWithPrePostCommands(
                  fetchedStories,
                );
                await gitProvider.completePullRequestsWithTickets(
                  fetchedStories,
                  { fetchDetails: true },
                );
              }
              const fetchedByNumber = new Map<number, PullRequest>(
                fetched
                  .filter((entry) => entry.story)
                  .map((entry) => [entry.number, entry.story as PullRequest]),
              );
              for (const number of declared) {
                const story =
                  alreadyLoaded.get(number) || fetchedByNumber.get(number);
                // An open or declined Pull Request cannot be in the branch: the CLI skips it
                // with promotionDeclaredPrNotMerged, and listing its deployment actions as running
                // with this promotion would be wrong
                if (story && isMergedPullRequest(story)) {
                  carried.push(story);
                } else {
                  unresolved.push(number);
                }
              }
              prDetails.isPromotion = true;
              prDetails.promotionPullRequests = declared;
              prDetails.aggregatedPullRequests = carried;
              prDetails.unresolvedPromotionPullRequests = unresolved;
              // The tickets of the carried stories belong to the promotion as well
              const seenTickets = new Set(
                (prDetails.relatedTickets || []).map(
                  (ticket: any) => ticket.id,
                ),
              );
              for (const story of carried) {
                for (const ticket of story.relatedTickets || []) {
                  if (!seenTickets.has(ticket.id)) {
                    seenTickets.add(ticket.id);
                    // Found in the story, not in the promotion: its tooltip names the story
                    prDetails.relatedTickets = [
                      ...(prDetails.relatedTickets || []),
                      {
                        ...ticket,
                        foundIn: [
                          {
                            source: "carried",
                            excerpt: story.title || "",
                            pullRequest: story.number,
                          },
                        ],
                      },
                    ];
                  }
                }
              }
            }
            // The deployment actions and test classes shown come from the local checkout, and an
            // edit is written in it: the view says which branch that is, and whether it is behind
            if (prDetails) {
              (prDetails as any).checkout = await getCheckoutInfo();
              // The id of the request goes back, so the panel can drop a late answer
              (prDetails as any).requestId = Number(data?.requestId) || 0;
            }
            panel.sendMessage({
              type: "returnGetPrInfoForModal",
              data: prDetails || {
                notFound: true,
                requestId: Number(data?.requestId) || 0,
              },
            });
          } catch (e) {
            const prLabel =
              pipelineProperties?.prButtonInfo?.pullRequestLabel ||
              "Pull Request";
            Logger.log(`Error getting ${prLabel} info for modal: ${String(e)}`);
            vscode.window.showErrorMessage(
              t("errorGettingPrInfo", { prLabel }),
            );
            panel.sendMessage({
              type: "returnGetPrInfoForModal",
              data: { notFound: true, requestId: Number(data?.requestId) || 0 },
            });
          }
        }
        // Subject, status and assignee of the tickets of the window on screen
        else if (type === "loadTicketDetails") {
          panel.sendMessage({
            type: "returnTicketDetails",
            data: await loadTicketDetailsForPanel(data),
          });
        }
        // Pull Requests explorer: text search on the git provider, after the Pull Requests the
        // panel already holds have been filtered in the webview
        else if (type === "searchPullRequests") {
          panel.sendMessage({
            type: "returnSearchPullRequests",
            data: await searchPullRequestsForLookup(data),
          });
        }
        // Lazy-load the list of go-lives for a top branch (selector content only)
        else if (type === "loadGoLives") {
          const requestId = data?.requestId || null;
          const branchName = data?.branchName || "";
          try {
            const gitProvider = await GitProvider.getInstance();
            const goLives =
              gitProvider && branchName
                ? await gitProvider.listGoLives(branchName)
                : [];
            panel.sendMessage({
              type: "returnGoLives",
              data: { requestId, branchName, goLives },
            });
          } catch (error: any) {
            Logger.log(
              `Error loading go-lives for branch ${branchName}: ${error?.message || error}`,
            );
            panel.sendMessage({
              type: "returnGoLives",
              data: { requestId, branchName, goLives: [] },
            });
          }
        }
        // Lazy-load the Pull Requests carried by a selected go-live
        else if (type === "loadGoLivePullRequests") {
          const requestId = data?.requestId || null;
          const branchName = data?.branchName || "";
          const mergeCommitId = data?.mergeCommitId || "";
          try {
            const gitProvider = await GitProvider.getInstance();
            let pullRequests: PullRequest[] = [];
            if (gitProvider && branchName && mergeCommitId) {
              const childBranchesNames = await getChildBranchNames(branchName);
              pullRequests = await gitProvider.listPullRequestsInGoLive(
                branchName,
                childBranchesNames,
                mergeCommitId,
              );
              // Enrich like the pipeline load does (tickets + deployment actions)
              await gitProvider.completePullRequestsWithTickets(pullRequests, {
                fetchDetails: true,
              });
              await gitProvider.completePullRequestsWithPrePostCommands(
                pullRequests,
              );
            }
            panel.sendMessage({
              type: "returnGoLivePullRequests",
              data: { requestId, branchName, mergeCommitId, pullRequests },
            });
          } catch (error: any) {
            Logger.log(
              `Error loading go-live pull requests for branch ${branchName} (${mergeCommitId}): ${error?.message || error}`,
            );
            panel.sendMessage({
              type: "returnGoLivePullRequests",
              data: {
                requestId,
                branchName,
                mergeCommitId,
                pullRequests: [],
              },
            });
          }
        }
        // Development orgs: the actions of the details window
        else if (type === "refreshDevOrgs") {
          await refreshDevOrgs(panel, () =>
            loadPipelineFull({ devOrgsMaxAgeMs: Number.POSITIVE_INFINITY }),
          );
        } else if (type === "backpromoteDevOrg") {
          // The chip on the line of an org: its backpromote, from its target branch
          await backpromoteDevOrg({
            orgId: data?.orgId,
            devOrg: findDevOrgView(
              pipelineProperties?.pipelineData?.devOrgs,
              data?.orgId,
            ),
            parentBranch:
              typeof data?.parentBranch === "string" &&
              /^[\w./-]+$/.test(data.parentBranch)
                ? data.parentBranch
                : null,
          });
        } else if (type === "getDevOrgConnection") {
          const connection = await checkDevOrgConnection(data?.orgId);
          panel.sendMessage({
            type: "devOrgConnection",
            data: {
              requestId: data?.requestId ?? null,
              orgId: data?.orgId ?? null,
              username: connection.connected ? connection.username : null,
              connected: connection.connected,
            },
          });
        } else if (type === "openDevOrg") {
          // The Open button: the login the last check found working, never a value of the webview
          const connection = rememberedDevOrgConnection(data?.orgId);
          const devOrg = findDevOrgView(
            pipelineProperties?.pipelineData?.devOrgs,
            data?.orgId,
          );
          const command =
            connection?.connected && isSafeUsername(connection.username)
              ? buildOrgOpenCommand(connection.username)
              : null;
          await openOrgOrInstanceUrl(
            command,
            t("openingOrgNamed", {
              name: connection?.username || devOrg?.name || "",
            }),
            devOrg?.instanceUrl,
          );
        } else if (type === "connectDevOrg") {
          // The Connect button
          connectDevOrg(
            data?.orgId,
            findDevOrgView(
              pipelineProperties?.pipelineData?.devOrgs,
              data?.orgId,
            ),
          );
        } else if (type === "listOrgsToRegister") {
          panel.sendMessage({
            type: "orgsToRegister",
            data: {
              requestId: data?.requestId,
              ...(await readOrgsToRegister(
                pipelineProperties?.pipelineData?.devOrgs || [],
              )),
            },
          });
        } else if (type === "registerDevOrg") {
          const pipelineData = pipelineProperties?.pipelineData;
          const registered = (pipelineData?.devOrgs || []).find((org: any) =>
            isSameOrgId(org?.orgId, data?.orgId),
          );
          await changeDevOrgFromWindow(
            data?.requestId,
            devOrgSave(
              data || {},
              devOrgEditBranches(
                pipelineData?.devOrgTargetBranches || [],
                (pipelineData?.orgs || []).map((org: any) => org?.name),
                registered?.targetBranch,
              ),
            ),
          );
        } else if (type === "removeDevOrg") {
          await changeDevOrgFromWindow(
            data?.requestId,
            devOrgRemoval(data?.orgId),
          );
        } else if (type === "devOrgChangeErrorNotShown") {
          // The details window was closed before the change failed
          vscode.window.showErrorMessage(String(data?.error || ""));
        }
        // Update VS Code configuration
        else if (type === "updateVsCodeSfdxHardisConfiguration") {
          const config = vscode.workspace.getConfiguration("vsCodeSfdxHardis");
          await config.update(
            data.configKey,
            data.value,
            vscode.ConfigurationTarget.Global,
          );
          Logger.log(
            `Updated configuration: ${data.configKey} = ${data.value}`,
          );
        }
        // Open org via sf org open, preferring a known username when available
        else if (type === "openOrg") {
          const instanceUrl: string | undefined = data?.instanceUrl;
          const alias: string | undefined = data?.alias;
          const normalizeUrl = (url?: string) =>
            (url || "").replace(/\/*$/, "").toLowerCase();
          let targetOrgUsername: string | undefined;
          if (instanceUrl) {
            try {
              const orgs = await vscode.window.withProgress(
                {
                  location: vscode.ProgressLocation.Notification,
                  title: t("searchingOrgsForInstanceUrl"),
                  cancellable: false,
                },
                async () => {
                  return await listAllOrgs(false, true);
                },
              );
              const normalizedTarget = normalizeUrl(instanceUrl);
              const match = orgs.find(
                (org) => normalizeUrl(org.instanceUrl) === normalizedTarget,
              );
              if (match?.username) {
                targetOrgUsername = match.username;
              }
            } catch (error: any) {
              Logger.log(
                `Error while listing orgs for openOrg: ${error?.message || error}`,
              );
            }
          }

          let command: string | null = null;
          if (targetOrgUsername) {
            command = buildOrgOpenCommand(targetOrgUsername);
          } else if (alias) {
            command = buildOrgOpenCommand(alias);
          }

          const progressLabel = targetOrgUsername
            ? t("openingOrgNamed", { name: targetOrgUsername })
            : alias
              ? t("openingOrgNamed", { name: alias })
              : t("openingOrg");
          await openOrgOrInstanceUrl(command, progressLabel, instanceUrl);
        }
        // Authenticate or re-authenticate to Git provider
        else if (type === "connectToGit") {
          if (await connectGitProvider()) {
            // Reuse the just-authenticated provider instance instead of rebuilding it
            // (resetGit: false). Rebuilding would re-run initialize() and call
            // getSession({ createIfNone: false }) immediately after the new VS Code
            // sign-in, which can momentarily return no session and wrongly report the
            // provider as not connected.
            await loadPipelineStaged();
          }
        } else if (type === "connectToTicketing") {
          const ticketProvider = await TicketProvider.getInstance({
            reset: true,
            authenticate: true,
          });
          if (!ticketProvider) {
            const pipelineSettingsLabel = t("pipelineConfig");
            vscode.window
              .showErrorMessage(
                t("noTicketingProviderDetected"),
                pipelineSettingsLabel,
              )
              .then((action) => {
                if (action === pipelineSettingsLabel) {
                  vscode.commands.executeCommand(
                    "vscode-sfdx-hardis.showPipelineConfig",
                    null,
                    "Ticketing",
                  );
                }
              });
            return;
          }
          if (!ticketProvider.isAuthenticated) {
            if (ticketProvider.loginFailureShown) {
              return;
            }
            const viewLogsLabel = t("viewLogs");
            vscode.window
              .showErrorMessage(
                t("failedConnectToProvider", {
                  providerName: ticketProvider.getProviderLabel(),
                }),
                viewLogsLabel,
              )
              .then((action) => {
                if (action === viewLogsLabel) {
                  Logger.showOutputChannel();
                }
              });
            return;
          }
          vscode.window.showInformationMessage(
            t("successfullyConnectedToProvider", {
              providerName: ticketProvider.getProviderLabel(),
            }),
          );
          await loadPipelineStaged();
        }
        // Prompt user for Git provider action when already connected
        else if (type === "promptGitProviderAction") {
          const providerName = data?.providerName || "Git";
          const openRemoteLabel = t("openRemoteRepository");
          const disconnectLabel = t("disconnect");
          const choice = await vscode.window.showInformationMessage(
            t("connectedToProviderAction", { providerName }),
            { modal: true },
            openRemoteLabel,
            disconnectLabel,
          );
          if (choice === openRemoteLabel) {
            const gitProvider = await GitProvider.getInstance();
            const repoUrl = gitProvider?.repoInfo?.webUrl || "";
            if (!repoUrl) {
              vscode.window.showWarningMessage(
                t("noWebUrlForRepo", { providerName }),
              );
              return;
            }
            vscode.env.openExternal(vscode.Uri.parse(repoUrl));
          } else if (choice === disconnectLabel) {
            const gitProvider = await GitProvider.getInstance();
            if (gitProvider) {
              await gitProvider.disconnect();
              await forgetLastKnownPipeline(getWorkspaceRoot());
              vscode.window.showInformationMessage(
                t("disconnectedFrom", { providerName }),
              );
              // Refresh pipeline with unauthenticated state
              await loadPipelineStaged({ resetGit: true });
            }
          }
        }
        // Prompt user for Ticketing provider action when already connected
        else if (type === "promptTicketProviderAction") {
          const providerName = data?.providerName || "Ticketing";
          const openProviderLabel = t("openProviderButton", { providerName });
          const disconnectLabel = t("disconnect");
          const choice = await vscode.window.showInformationMessage(
            t("connectedToProviderAction", { providerName }),
            { modal: true },
            openProviderLabel,
            disconnectLabel,
          );
          if (choice === openProviderLabel) {
            const ticketProvider = await TicketProvider.getInstance({
              reset: false,
              authenticate: false,
            });
            if (!ticketProvider) {
              vscode.window.showWarningMessage(
                t("unableToFindTicketingConnection"),
              );
              return;
            }
            const ticketingUrl = await ticketProvider.getTicketingWebUrl();
            if (!ticketingUrl) {
              vscode.window.showWarningMessage(
                t("noWebUrlForTicketing", { providerName }),
              );
              return;
            }
            vscode.env.openExternal(vscode.Uri.parse(ticketingUrl));
          } else if (choice === disconnectLabel) {
            const ticketProvider = await TicketProvider.getInstance({
              reset: false,
              authenticate: false,
            });

            if (ticketProvider) {
              await ticketProvider.disconnect();
              vscode.window.showInformationMessage(
                t("disconnectedFrom", { providerName }),
              );
            } else {
              vscode.window.showWarningMessage(
                t("unableToFindTicketingConnection"),
              );
            }

            // Refresh pipeline with unauthenticated ticketing state
            await loadPipelineStaged();
          }
        }
      });

      // Start the staged background load — panel shows partial content immediately.
      // A new panel session forgets the release versions: they are listed when the panel asks
      invalidateReleaseVersionsCache();
      loadPipelineStaged();
    },
  );
  commands.disposables.push(disposable);

  async function loadAllPipelineInfo(
    options: LoadPipelineOptions,
  ): Promise<PipelineInfo> {
    // If a load is already in progress, wait for it to complete
    if (loadInProgress) {
      Logger.log(
        "Pipeline load already in progress, waiting for completion...",
      );
      return await loadInProgress;
    }
    // Start new load and track it
    loadInProgress = loadWithinTimeLimit(options);
    try {
      const result = await loadInProgress;
      return result;
    } finally {
      // Clear the in-progress flag when done
      loadInProgress = null;
    }
  }

  // A load that never ends would keep the spinner, and every later refresh would wait for it
  async function loadWithinTimeLimit(
    options: LoadPipelineOptions,
  ): Promise<PipelineInfo> {
    const load = await waitAtMost(
      processLoadAllPipelineInfo(options),
      PIPELINE_LOAD_MAX_MS,
    );
    if (!load.done) {
      throw new Error(
        t("pipelineLoadTooLong", { minutes: PIPELINE_LOAD_MAX_MS / 60000 }),
      );
    }
    return load.value;
  }

  async function processLoadAllPipelineInfo(
    options: LoadPipelineOptions,
  ): Promise<PipelineInfo> {
    const withProgress = options?.withProgress ?? true;

    const loadData = async () => {
      const browseGitProvider = options?.browseGitProvider ?? true;
      const resetGit = options?.resetGit ?? false;
      // ── [pipeline-perf] timing instrumentation ──────────────────────────────
      const perfT0 = Date.now();
      let perfLast = perfT0;
      const perfStep = (label: string) => {
        const now = Date.now();
        Logger.logPerf(
          `[pipeline-perf][browseGit=${browseGitProvider}] ${label}: ${now - perfLast}ms (total ${now - perfT0}ms)`,
        );
        perfLast = now;
      };
      Logger.logPerf(
        `[pipeline-perf][browseGit=${browseGitProvider}] loadData START`,
      );
      // Release versions (releaseVersioning): the CLI fetches the tags, which costs seconds, so a
      // load never asks for them and never waits for them. It only draws the answer of the session
      // if there is one (see requestReleaseVersions). The extension never fetches the tags itself
      // (it fetches one branch at most), so the CLI keeps its own git fetch --tags
      const releaseVersions = getCachedReleaseVersions(getWorkspaceRoot());
      // Step 2 (browseGitProvider=false) renders the mermaid from local config
      // only — skip the git provider init entirely (its cold detection + token
      // validation costs ~10s on first run). It is initialized in step 3.
      // Same rule for the ticketing provider: step 2 only shows it when it is already there.
      // Both connect at the same time, so a server that does not answer delays the load only once.
      const [gitProvider, ticketProvider] = browseGitProvider
        ? await connectProvidersForPipeline(resetGit, options)
        : [null, TicketProvider.instance];
      perfStep("GitProvider.getInstance + TicketProvider.getInstance");
      // Step 2 draws what was last known of the git provider, while step 3 asks it again
      const lastKnown = browseGitProvider
        ? null
        : readLastKnownPipeline(getWorkspaceRoot());
      let openPullRequests: PullRequest[] = lastKnown?.openPullRequests || [];
      const majorOrgsPromise = listMajorOrgs({ browseGitProvider }).then(
        (majorOrgs) =>
          lastKnown ? withLastKnownState(majorOrgs, lastKnown) : majorOrgs,
      );
      // Awaited below: a failure before that must not be reported as unhandled
      majorOrgsPromise.catch(() => {});
      let gitAuthenticated = false;
      let currentBranchPullRequest: PullRequest | null = null;

      // Determine theme for Mermaid diagram colors
      const config = vscode.workspace.getConfiguration("vsCodeSfdxHardis");
      const colorThemeConfig = config.get("theme.colorTheme", "light");
      const themeConfig = LwcUiPanel.resolveTheme(colorThemeConfig);
      const colorTheme = themeConfig.colorTheme;

      // Development orgs: the last result, always. In the full pass, when it is older than
      // devOrgsMaxAgeMs (one hour by default), sfdx-hardis reads them again in the background:
      // the pipeline never waits for that command, it is drawn again if the list changed.
      const devOrgsPromise = readDevOrgsForPipeline(
        browseGitProvider
          ? (options?.devOrgsMaxAgeMs ?? DEV_ORGS_READ_INTERVAL_MS)
          : Number.POSITIVE_INFINITY,
        browseGitProvider ? options?.onDevOrgsChanged : undefined,
      );

      const prButtonInfo: any = {};
      let repoPlatformLabel = "";
      if (gitProvider?.repoInfo) {
        const desc = gitProvider.describeGitProvider();
        prButtonInfo.url = desc.pullRequestsWebUrl;
        prButtonInfo.label = `View ${desc.pullRequestLabel}s on ${desc.providerLabel}`;
        prButtonInfo.icon = gitProvider.repoInfo.providerName;
        prButtonInfo.pullRequestLabel = desc.pullRequestLabel;
        repoPlatformLabel = desc.providerLabel;
      } else {
        prButtonInfo.url = "";
        prButtonInfo.label = t("viewPullRequests");
        prButtonInfo.icon = "";
      }

      if (gitProvider?.isActive) {
        gitAuthenticated = true;
        if (browseGitProvider) {
          // Read at the same time as the Pull Request of the current branch
          const openPullRequestsPromise = gitProvider.listOpenPullRequests();
          openPullRequestsPromise.catch(() => {});
          const currentGitBranch = await getCurrentGitBranch();
          if (currentGitBranch) {
            const prActionsFileDraft = path.join(
              getWorkspaceRoot(),
              "scripts",
              "actions",
              ".sfdx-hardis.draft.yml",
            );
            currentBranchPullRequest =
              await gitProvider.getActivePullRequestFromBranch(
                currentGitBranch,
              );
            perfStep("getActivePullRequestFromBranch");
            if (currentBranchPullRequest) {
              if (fs.existsSync(prActionsFileDraft)) {
                // Rename draft file to associate it with the current PR
                const prNumber = currentBranchPullRequest.number;
                const prActionsFileNewName = path.join(
                  getWorkspaceRoot(),
                  "scripts",
                  "actions",
                  `.sfdx-hardis.${prNumber}.yml`,
                );
                await fs.promises.rename(
                  prActionsFileDraft,
                  prActionsFileNewName,
                );
                const commitAndPushLabel = t("commitAndPushFile", {
                  fileName: `.sfdx-hardis.${prNumber}.yml`,
                });
                const openGitLabel = t("openGit");
                vscode.window
                  .showInformationMessage(
                    t("draftActionsFileAssociated", {
                      prLabel: prButtonInfo.pullRequestLabel || "Pull Request",
                      prNumber: currentBranchPullRequest.number,
                    }),
                    commitAndPushLabel,
                    openGitLabel,
                  )
                  .then((action) => {
                    if (
                      action === commitAndPushLabel ||
                      action === openGitLabel
                    ) {
                      vscode.commands.executeCommand("workbench.view.scm");
                    }
                  });
              }
              // Complete with tickets and deployment actions
              const prList =
                await gitProvider.completePullRequestsWithPrePostCommands([
                  currentBranchPullRequest,
                ]);
              // Like for the other Pull Requests, the window that shows the tickets asks for
              // their subject and status
              const prListWithTickets =
                await gitProvider.completePullRequestsWithTickets(prList, {
                  fetchDetails: false,
                });
              currentBranchPullRequest = prListWithTickets[0];
            } else {
              // No PR found for current branch but draft file exists
              currentBranchPullRequest = {
                id: "",
                authorLabel: "",
                jobsStatus: "unknown",
                number: -1,
                title: t("prLabelNotCreatedYet", {
                  prLabel: prButtonInfo.pullRequestLabel,
                }),
              };
              const prList =
                await gitProvider.completePullRequestsWithPrePostCommands([
                  currentBranchPullRequest,
                ]);
              currentBranchPullRequest = prList[0];
            }

            if (
              currentBranchPullRequest &&
              currentBranchPullRequest.number !== -1
            ) {
              void checkOriginBranchUpdate(
                currentGitBranch,
                prButtonInfo.pullRequestLabel || t("pullRequestLabel"),
              );
            } else {
              promptedRemoteUpdatesByBranch.delete(currentGitBranch);
            }
          }
          openPullRequests = await openPullRequestsPromise;
          perfStep("gitProvider.listOpenPullRequests");
        }
      }
      const featureBranchGroupThreshold = config.get<number>(
        "pipelineFeatureBranchGroupThreshold",
        5,
      );
      const devOrgs = await devOrgsPromise;
      perfStep("devOrgs");
      const pipelineDataProvider = new PipelineDataProvider();
      const pipelineData = await pipelineDataProvider.getPipelineData(
        gitAuthenticated || lastKnown !== null,
        {
          openPullRequests: openPullRequests,
          browseGitProvider: browseGitProvider,
          majorOrgs: majorOrgsPromise,
          colorTheme: colorTheme,
          featureBranchGroupThreshold: featureBranchGroupThreshold,
          releaseVersions: releaseVersions,
          devOrgs: devOrgs,
          devOrgsReadError: lastDevOrgsReadError(devOrgs !== null),
        },
      );
      perfStep("getPipelineData (mermaid)");
      // Not when the git provider was disconnected meanwhile: its last state was just forgotten
      if (gitAuthenticated && GitProvider.instance === gitProvider) {
        void majorOrgsPromise
          .then((majorOrgs) =>
            saveLastKnownPipeline(
              getWorkspaceRoot(),
              majorOrgs,
              openPullRequests,
            ),
          )
          .catch((e: any) => {
            Logger.log(
              `[vscode-sfdx-hardis] Last state of the pipeline not kept: ${e?.message || e}`,
            );
          });
      }

      // Deployment-action modal data (apex scripts, SFDMU workspaces, apex test
      // classes) is only used once the user opens that modal from a PR — never
      // by the mermaid. Load it ONLY in the full pass (browseGitProvider) so the
      // fast step-2 mermaid render is never blocked by scanning the project
      // (listProjectApexTestClasses reads every .cls file).
      const projectApexScripts = browseGitProvider
        ? await listProjectApexScripts()
        : [];
      perfStep("listProjectApexScripts");
      const projectDataWorkspaces = browseGitProvider
        ? await listProjectDataWorkspaces()
        : [];
      perfStep("listProjectDataWorkspaces");
      // Custom functions are deployment action types, so the action editor needs the catalog.
      // Same rule as the lists above: full pass only, the mermaid render never uses it.
      // Listing them costs a whole sfdx-hardis start (several seconds): the load never waits for
      // it. The catalog already read for the current configuration is used at once, else it is
      // read in the background and sent to the panel when it is there.
      const cachedCustomFunctions = getCachedCustomFunctions();
      const customFunctions = cachedCustomFunctions ?? [];
      if (browseGitProvider && cachedCustomFunctions === null) {
        void refreshCustomFunctionsCache().then((functions) => {
          LwcPanelManager.getInstance()
            .getPanel("s-pipeline")
            ?.sendMessage({ type: "customFunctionsLoaded", data: functions });
        });
      }
      perfStep("customFunctions (cache)");

      // Read enableDeploymentApexTestClasses from config/.sfdx-hardis.yml
      const projectHardisConfig = await readSfdxHardisConfig();
      perfStep("readSfdxHardisConfig");
      const enableDeploymentApexTestClasses =
        projectHardisConfig?.enableDeploymentApexTestClasses === true;

      // Every Apex class is read to list them, and only the Pull Request window uses them: same
      // rule as the custom functions above. Without the key, the panel keeps the list it has
      const availableApexTestClasses = enableDeploymentApexTestClasses
        ? getCachedProjectApexTestClasses()
        : [];
      if (browseGitProvider && availableApexTestClasses === null) {
        void sendApexTestClassesToPanel();
      }
      perfStep("listProjectApexTestClasses (cache)");
      Logger.logPerf(
        `[pipeline-perf][browseGit=${browseGitProvider}] loadData TOTAL: ${Date.now() - perfT0}ms`,
      );

      return {
        pipelineData: pipelineData,
        prButtonInfo: prButtonInfo,
        gitAuthenticated: gitAuthenticated,
        // It may have connected since this load stopped waiting for it
        ...ticketProviderInfo(ticketProvider ?? TicketProvider.instance),
        currentBranchPullRequest: currentBranchPullRequest,
        openPullRequests: openPullRequests,
        repoPlatformLabel: repoPlatformLabel,
        repoInfo: gitProvider?.repoInfo || null,
        projectApexScripts: projectApexScripts,
        projectSfdmuWorkspaces: projectDataWorkspaces,
        projectCommunities: [],
        customFunctions: customFunctions,
        enableDeploymentApexTestClasses: enableDeploymentApexTestClasses,
        ...(availableApexTestClasses ? { availableApexTestClasses } : {}),
        ...(lastKnown ? { lastKnownAt: lastKnown.savedAt } : {}),
      };
    };

    if (withProgress) {
      return await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: t("loadingPipelineInformation"),
          cancellable: false,
        },
        loadData,
      );
    } else {
      return await loadData();
    }
  }
}

// Longest wait for the connection to the git provider: the pipeline is then drawn without it
const GIT_CONNECTION_WAIT_MS = 15000;
// Longest wait for the ticketing tool once the git provider is connected: only its button needs it
const TICKET_CONNECTION_WAIT_MS = 1000;
// Longest load of the pipeline: an error with a Retry button is then shown
const PIPELINE_LOAD_MAX_MS = 3 * 60 * 1000;

type LoadPipelineOptions = {
  browseGitProvider: boolean;
  resetGit: boolean;
  withProgress?: boolean;
  // Age of the last development orgs result above which sfdx-hardis reads them again
  devOrgsMaxAgeMs?: number;
  // Called when that background read changed what the panel shows: the list, or a failure
  onDevOrgsChanged?: () => void;
  // Called when the git provider connects after the load stopped waiting for it
  onLateGitProvider?: () => void;
  // Same for the ticketing tool
  onLateTicketProvider?: (ticketInfo: TicketProviderInfo) => void;
};

type TicketProviderInfo = {
  ticketAuthenticated: boolean;
  // Brand name shown in the UI ("Jira", "ServiceNow"), and the separate key
  // of its icon: the label is not always a usable file name ("Azure Boards")
  ticketProviderName: string;
  ticketProviderKey: string;
};

type PipelineInfo = {
  pipelineData: any;
  gitAuthenticated: boolean;
  ticketAuthenticated?: boolean;
  ticketProviderName?: string;
  ticketProviderKey?: string;
  prButtonInfo: any;
  currentBranchPullRequest?: PullRequest | null;
  openPullRequests: PullRequest[];
  repoPlatformLabel: string;
  repoInfo?: any;
  projectApexScripts: any[];
  projectSfdmuWorkspaces: any[];
  projectCommunities: any[];
  customFunctions: any[];
  enableDeploymentApexTestClasses: boolean;
  // Not set while they are read in the background
  availableApexTestClasses?: string[];
  // Date of the state shown, when it is the last known one and not an answer of the git provider
  lastKnownAt?: string;
};

/**
 * A change was written for a Pull Request that is not the one of the checked out branch: the
 * panel sends the sentence that says where it went, shown once the file is written. Nothing is
 * said while the Pull Request is only read.
 */
function warnAboutOtherPullRequest(data: any): void {
  const warning = typeof data?.warning === "string" ? data.warning.trim() : "";
  if (warning !== "") {
    vscode.window.showWarningMessage(warning.slice(0, 600));
  }
}

// True once the installed sfdx-hardis refused --with-workflows: not asked again this session
let workflowsFlagRefused = false;

// Ticket details already read in this session, by ticket id: a window opened again, or a
// ticket shared by several branches, costs nothing
const TICKET_DETAILS_TTL_MS = 2 * 60 * 1000;
const ticketDetailsCache = new Map<string, { ticket: Ticket; at: number }>();

/**
 * The git provider of the pipeline, or null when it does not answer in time. The connection goes
 * on: if it succeeds later, onLateGitProvider is called so the panel can load the Pull Requests.
 */
async function getGitProviderForPipeline(
  reset: boolean,
  onLateGitProvider?: () => void,
): Promise<GitProvider | null> {
  const connection = GitProvider.getInstance(reset);
  const connected = await waitAtMost(connection, GIT_CONNECTION_WAIT_MS);
  if (connected.done) {
    return connected.value;
  }
  Logger.log(
    `The git provider did not answer after ${GIT_CONNECTION_WAIT_MS / 1000} s: the pipeline is shown without Pull Requests`,
  );
  connection
    .then((gitProvider) => {
      if (gitProvider?.isActive) {
        onLateGitProvider?.();
      }
    })
    .catch((e: any) => {
      Logger.log(`Git provider connection failed: ${e?.message || e}`);
    });
  return null;
}

/**
 * The git provider and the ticketing tool of a full load. Both connect at the same time, and the
 * git provider is the one that is waited for: a ticketing tool that is slow to answer is told to
 * the panel when it is connected.
 */
async function connectProvidersForPipeline(
  resetGit: boolean,
  options: LoadPipelineOptions,
): Promise<[GitProvider | null, TicketProvider | null]> {
  const ticketConnection = TicketProvider.getInstance({
    reset: false,
    authenticate: false,
  });
  ticketConnection.catch(() => {});
  const gitProvider = await getGitProviderForPipeline(
    resetGit,
    options.onLateGitProvider,
  );
  const connected = await waitAtMost(
    ticketConnection,
    TICKET_CONNECTION_WAIT_MS,
  );
  if (connected.done) {
    return [gitProvider, connected.value];
  }
  ticketConnection
    .then((ticketProvider) => {
      if (ticketProvider) {
        options.onLateTicketProvider?.(ticketProviderInfo(ticketProvider));
      }
    })
    .catch((e: any) => {
      Logger.log(`Ticketing connection failed: ${e?.message || e}`);
    });
  return [gitProvider, TicketProvider.instance];
}

function ticketProviderInfo(
  ticketProvider: TicketProvider | null,
): TicketProviderInfo {
  return {
    ticketAuthenticated: ticketProvider?.isAuthenticated === true,
    ticketProviderName: ticketProvider?.getProviderLabel() || "",
    ticketProviderKey: ticketProvider?.getProviderIconKey() || "",
  };
}

// One reading of the Apex classes at a time, for every load that asks
let apexTestClassesRead: Promise<void> | null = null;

/** Lists the Apex test classes of the project in the background, then sends them to the panel */
function sendApexTestClassesToPanel(): Promise<void> {
  apexTestClassesRead ??= listProjectApexTestClasses()
    .then((availableApexTestClasses) => {
      const panel = LwcPanelManager.getInstance().getPanel("s-pipeline");
      panel?.mergeInitializationData({ availableApexTestClasses });
      panel?.sendMessage({
        type: "apexTestClassesLoaded",
        data: availableApexTestClasses,
      });
    })
    .catch((e: any) => {
      Logger.log(
        `[vscode-sfdx-hardis] Apex test classes not listed: ${e?.message || e}`,
      );
    })
    .finally(() => {
      apexTestClassesRead = null;
    });
  return apexTestClassesRead;
}

/**
 * Subject, status and assignee of some tickets, read from the ticketing tool in the batches of
 * its provider. Asked by the panel when a window shows its tickets, so the diagram never waits
 * for them. The request id goes back so the panel can drop a late answer.
 */
async function loadTicketDetailsForPanel(data: any): Promise<{
  requestId: number;
  tickets: Ticket[];
}> {
  const requestId = Number(data?.requestId) || 0;
  const requested: Ticket[] = (Array.isArray(data?.tickets) ? data.tickets : [])
    .filter((ticket: any) => ticket && typeof ticket.id === "string")
    .slice(0, 500);
  try {
    const ticketProvider = await TicketProvider.getInstance({
      reset: false,
      authenticate: false,
    });
    if (!ticketProvider?.isAuthenticated || requested.length === 0) {
      return { requestId, tickets: [] };
    }
    const now = Date.now();
    const detailed = await mapWithConcurrencySettled(
      requested,
      async (ticket) => {
        const cached = ticketDetailsCache.get(ticket.id);
        if (cached && now - cached.at < TICKET_DETAILS_TTL_MS) {
          return cached.ticket;
        }
        const result =
          (await ticketProvider.completeTicketDetails({ ...ticket })) ?? ticket;
        // A ticket that came back without details (ticketing error, throttling, a provider
        // that has none) is not remembered: it is asked again next time
        if (result.subject) {
          ticketDetailsCache.set(ticket.id, { ticket: result, at: Date.now() });
        }
        return result;
      },
      ticketProvider.batchSizes,
      (err: any, ticket) =>
        Logger.log(
          `completeTicketDetails failed for ticket=${ticket.id}: ${err?.message || err}`,
        ),
    );
    return {
      requestId,
      tickets: detailed.filter((ticket): ticket is Ticket => !!ticket),
    };
  } catch (e: any) {
    Logger.log(
      `[vscode-sfdx-hardis] ticket details not loaded: ${e?.message || e}`,
    );
    return { requestId, tickets: [] };
  }
}

const PULL_REQUEST_VIEW_TABS = [
  "general",
  "carried",
  "tickets",
  "actions",
  "apexTests",
  "validation",
  "deployment",
  "megalinter",
];

/**
 * The deep link the webview is allowed to receive, rebuilt from what the caller sent.
 */
function buildPipelineDeepLink(
  deepLink: any,
): { focus: string; prNumber?: number; tab?: string } | null {
  if (deepLink && deepLink.focus === "deploymentActions") {
    return { focus: "deploymentActions" };
  }
  if (deepLink && deepLink.focus === "explorer") {
    return { focus: "explorer" };
  }
  const prNumber = Number(deepLink?.prNumber);
  if (
    deepLink &&
    deepLink.focus === "pullRequest" &&
    Number.isInteger(prNumber) &&
    prNumber > 0
  ) {
    return {
      focus: "pullRequest",
      prNumber,
      ...(PULL_REQUEST_VIEW_TABS.includes(deepLink.tab)
        ? { tab: deepLink.tab }
        : {}),
    };
  }
  return null;
}

/**
 * The branch checked out in the workspace, and whether origin holds commits it does not have.
 * Never fails: without git information the view simply shows no warning about it.
 */
async function getCheckoutInfo(): Promise<{
  branch: string;
  behindOrigin: boolean;
}> {
  try {
    const git = createSimpleGit(getWorkspaceRoot());
    const branch = (await git.revparse(["--abbrev-ref", "HEAD"])).trim();
    if (!branch || branch === "HEAD") {
      return { branch: "", behindOrigin: false };
    }
    // No fetch here: opening a Pull Request must stay instant. The remote-tracking ref is what
    // the last fetch of the panel (or of the user) left.
    const counts = (
      await git.raw([
        "rev-list",
        "--left-right",
        "--count",
        `HEAD...origin/${branch}`,
      ])
    )
      .trim()
      .split(/\s+/);
    const behind = Number.parseInt(counts[1] || "0", 10);
    return { branch, behindOrigin: Number.isFinite(behind) && behind > 0 };
  } catch (e: any) {
    Logger.log(
      `[vscode-sfdx-hardis] checkout status not available: ${e?.message || e}`,
    );
    return { branch: "", behindOrigin: false };
  }
}

/**
 * Text search of Pull Requests on the git provider, for the lookup of the Pull Requests explorer.
 * supported false: the provider cannot search, the lookup then only lists what the panel holds.
 * The request id goes back so the lookup can drop a late answer.
 */
async function searchPullRequestsForLookup(data: any): Promise<{
  requestId: number;
  supported: boolean;
  truncated: boolean;
  pullRequests: PullRequest[];
}> {
  const requestId = Number(data?.requestId) || 0;
  const query = String(data?.query || "")
    .trim()
    .slice(0, 200);
  const empty = {
    requestId,
    supported: true,
    truncated: false,
    pullRequests: [],
  };
  if (query.length < 3) {
    return empty;
  }
  try {
    const gitProvider = await GitProvider.getInstance();
    if (!gitProvider) {
      return { ...empty, supported: false };
    }
    const result = await gitProvider.searchPullRequests(query, { limit: 20 });
    if (!result) {
      return { ...empty, supported: false };
    }
    return {
      requestId,
      supported: true,
      truncated: result.truncated === true,
      pullRequests: result.pullRequests || [],
    };
  } catch (e: any) {
    Logger.log(
      `[vscode-sfdx-hardis] Pull Request search failed: ${e?.message || e}`,
    );
    return empty;
  }
}

/**
 * True when sfdx-hardis refused a command line because it does not know one of its flags
 * (oclif: "Nonexistent flag: --with-workflows").
 */
export function isUnknownFlagError(message: string): boolean {
  return /nonexistent flags?\b|unknown flag|unexpected argument/i.test(
    String(message || ""),
  );
}

/**
 * Run sf hardis:project:action:list with these flags and the git provider credentials the command
 * runner also passes. Returns its JSON result, or null when the CLI cannot answer.
 */
async function runActionListJson(
  flags: string,
  purpose: string,
  onError?: (message: string) => void,
): Promise<any | null> {
  return await execSfdxJsonWithProviderCredentials(
    `sf hardis:project:action:list --with-status ${flags}`,
    purpose,
    onError,
  );
}

/**
 * Status of the deployment actions of some Pull Requests in each org branch, read by sfdx-hardis
 * from the "Deployment Actions" Pull Request comments. In "Next promotion" mode, the same call also
 * returns the forecast of the promotion (forecastBranch, fromBranch): one CLI process for both.
 * Null statuses when the CLI cannot provide them (older version, no token): the panel then hides
 * the status column. The request id goes back so the panel can drop a late answer.
 */
async function loadDeploymentActionStatuses(data: any): Promise<{
  statuses: Record<string, any[]> | null;
  forecast?: any;
  workflows?: Record<string, any[]> | null;
  artifactsSupported?: boolean;
  requestId: number;
}> {
  const requestId = Number(data?.requestId) || 0;
  // Pull Request numbers, and "draft" for the actions file of a branch without Pull Request
  const numbers = (Array.isArray(data?.prNumbers) ? data.prNumbers : []).filter(
    (prNumber: any) =>
      prNumber === "draft" || (Number.isInteger(prNumber) && prNumber > 0),
  );
  // Pull Request view: the validation, deployment and MegaLinter comments of the Pull Request
  // shown, read by the same sfdx-hardis process as the statuses, for that Pull Request only
  const workflowNumbers: number[] = (
    Array.isArray(data?.workflowPrNumbers) ? data.workflowPrNumbers : []
  ).filter((prNumber: any) => Number.isInteger(prNumber) && prNumber > 0);
  const withWorkflows = workflowNumbers.length > 0;
  // --with-status needs at least one Pull Request: a Pull Request without action still has runs
  if (numbers.length === 0) {
    numbers.push(...workflowNumbers);
  }
  if (numbers.length === 0) {
    return { statuses: {}, requestId };
  }
  const forecastBranch = String(data?.forecastBranch || "");
  const fromBranch = String(data?.fromBranch || "");
  const withForecast =
    /^[\w./-]+$/.test(forecastBranch) && /^[\w./-]+$/.test(fromBranch);
  const flags = (workflows: boolean) =>
    `--pr-ids ${numbers.join(",")}` +
    (workflows
      ? ` --with-workflows --workflow-pr-ids ${workflowNumbers.join(",")}`
      : "") +
    (withForecast
      ? ` --forecast ${forecastBranch} --from-branch ${fromBranch}`
      : "");
  let firstError = "";
  let result = await runActionListJson(
    flags(withWorkflows && !workflowsFlagRefused),
    "Deployment action statuses",
    (message) => {
      firstError = message;
    },
  );
  // A sfdx-hardis older than --with-workflows refuses the flag and answers nothing at all: the
  // statuses are asked again without it, so the Deployment Actions tab keeps its status column.
  // Remembered for the session, so the next Pull Request does not pay two CLI starts: but only
  // when the CLI said it does not know the flag. A throttled provider or a network error also
  // fails the first call, and giving the flag up for those would hide the Validation, Code
  // Quality and Deployment tabs until VS Code is reloaded.
  if (!result && withWorkflows && !workflowsFlagRefused) {
    result = await runActionListJson(
      flags(false),
      "Deployment action statuses (without workflows)",
    );
    if (result && isUnknownFlagError(firstError)) {
      workflowsFlagRefused = true;
    }
  }
  // gitProvider false: no git provider credentials, so the Pull Request comments were not read.
  // Hide the column rather than show every action as "Not run yet"
  if (!result || result.gitProvider === false || !result.statuses) {
    return {
      statuses: null,
      ...(withForecast ? { forecast: null } : {}),
      ...(withWorkflows
        ? {
            workflows: result?.workflows || null,
            artifactsSupported: result?.artifactsSupported === true,
          }
        : {}),
      requestId,
    };
  }
  return {
    statuses: result.statuses,
    ...(withForecast ? { forecast: result.forecast || null } : {}),
    // null with a CLI older than --with-workflows: the panel then hides its Workflows tab
    ...(withWorkflows
      ? {
          workflows: result.workflows || null,
          // Absent with a sfdx-hardis older than sf hardis:git:artifacts:download
          artifactsSupported: result.artifactsSupported === true,
        }
      : {}),
    requestId,
  };
}

/**
 * The jobs that are still running or queued for a Pull Request and on the major branches of its
 * path, read from the git provider: the tabs of the Pull Request view show them until the job
 * posts its comment. The panel decides which branch run concerns the Pull Request.
 *
 * Never fails. What the provider could not answer is null, for the Pull Request or for one
 * branch, and is not an empty list: the panel keeps what it showed instead of taking an error
 * for a job that ended. The request id goes back so the panel can drop a late answer.
 */
async function loadPullRequestRunningJobs(data: any): Promise<{
  requestId: number;
  prNumber: number;
  pullRequest: Job[] | null;
  branches: Record<string, Job[] | null>;
}> {
  const requestId = Number(data?.requestId) || 0;
  const prNumber = Number(data?.prNumber) || 0;
  const answer = {
    requestId,
    prNumber,
    pullRequest: [] as Job[] | null,
    branches: {} as Record<string, Job[] | null>,
  };
  const branchNames: string[] = (
    Array.isArray(data?.branches) ? data.branches : []
  )
    .filter(
      (branch: any) => typeof branch === "string" && /^[\w./-]+$/.test(branch),
    )
    .slice(0, 10);
  let gitProvider: GitProvider | null = null;
  try {
    gitProvider = await GitProvider.getInstance();
  } catch (e: any) {
    Logger.log(
      `[vscode-sfdx-hardis] Git provider not available for the running jobs: ${e?.message || e}`,
    );
  }
  if (!gitProvider?.isActive) {
    return answer;
  }
  const provider = gitProvider;
  // One lookup that fails says nothing about the others
  const orUnknown = async (
    what: string,
    lookup: () => Promise<Job[] | null>,
  ): Promise<Job[] | null> => {
    try {
      return await lookup();
    } catch (e: any) {
      Logger.log(
        `[vscode-sfdx-hardis] Running jobs of ${what} not available: ${e?.message || e}`,
      );
      return null;
    }
  };
  const [pullRequestJobs, ...branchJobs] = await Promise.all([
    prNumber > 0 && data?.open === true
      ? orUnknown(`Pull Request #${prNumber}`, () =>
          provider.listUnfinishedJobsOfPullRequest(prNumber),
        )
      : Promise.resolve([] as Job[]),
    ...branchNames.map((branch) =>
      orUnknown(`branch ${branch}`, () =>
        provider.listUnfinishedJobsOfBranch(branch),
      ),
    ),
  ]);
  answer.pullRequest = pullRequestJobs;
  branchNames.forEach((branch, index) => {
    const jobs = branchJobs[index];
    if (jobs === null || jobs.length > 0) {
      answer.branches[branch] = jobs;
    }
  });
  return answer;
}

// Seconds each finished job took, by kind and job link: what is over does not change
const jobDurationCache = new Map<string, number>();
const JOB_KIND_OF_TAB: Record<string, JobKind> = {
  validation: "validation",
  megalinter: "codeQuality",
  deployment: "deployment",
};

/**
 * The time the jobs behind the comments of a Pull Request took, in seconds, read from the git
 * provider: a comment says when it was posted, not how long its job ran.
 *
 * Answered by the key the panel gave to each job (its kind and its link: one pipeline link can
 * hold the validation and the code quality check). Null for a job that is not over or cannot be
 * read, so the panel does not ask for it at every load. `refresh` asks again for a job that may
 * have been run again under the same link. Never fails.
 */
async function loadJobDurations(data: any): Promise<{
  durations: Record<string, number | null>;
}> {
  const answer = { durations: {} as Record<string, number | null> };
  const asked: { key: string; url: string; kind: string }[] = [];
  for (const job of Array.isArray(data?.jobs) ? data.jobs.slice(0, 30) : []) {
    const url = typeof job?.url === "string" ? job.url : "";
    const key = typeof job?.key === "string" ? job.key : "";
    if (!key || !/^https?:\/\//.test(url)) {
      continue;
    }
    const known =
      data?.refresh === true ? undefined : jobDurationCache.get(key);
    if (known !== undefined) {
      answer.durations[key] = known;
    } else {
      answer.durations[key] = null;
      asked.push({ key, url, kind: String(job.kind || "") });
    }
  }
  if (asked.length === 0) {
    return answer;
  }
  let gitProvider: GitProvider | null = null;
  try {
    gitProvider = await GitProvider.getInstance();
  } catch (e: any) {
    Logger.log(
      `[vscode-sfdx-hardis] Git provider not available for the job durations: ${e?.message || e}`,
    );
  }
  if (!gitProvider?.isActive) {
    return answer;
  }
  const provider = gitProvider;
  await mapWithConcurrencySettled(
    asked,
    async (job) => {
      const seconds = jobDurationSeconds(
        await provider.getJobTiming(job.url, JOB_KIND_OF_TAB[job.kind]),
      );
      if (seconds !== null) {
        jobDurationCache.set(job.key, seconds);
        answer.durations[job.key] = seconds;
      }
    },
    undefined,
    (e: any, job) =>
      Logger.log(
        `[vscode-sfdx-hardis] Duration of ${job.url} not available: ${e?.message || e}`,
      ),
  );
  return answer;
}

/**
 * The files a CI job published as artifacts, downloaded and extracted in the workspace by
 * sf hardis:git:artifacts:download, which only downloads when its local copy is not the current
 * one. requestedAt goes back so the list can tell this answer from the one of an older request.
 */
async function loadJobArtifacts(data: any): Promise<{
  jobUrl: string;
  requestedAt: number;
  status: string;
  folder: string;
  files: { path: string; sizeBytes: number }[];
  message: string;
}> {
  const jobUrl = String(data?.jobUrl || "");
  const answer = {
    jobUrl,
    requestedAt: Number(data?.requestedAt) || 0,
    status: "error",
    folder: "",
    files: [],
    message: "",
  };
  if (!isSafeJobUrl(jobUrl)) {
    return answer;
  }
  let env: Record<string, string> = {};
  try {
    env = await collectProviderCredentialEnvVars();
  } catch (e: any) {
    Logger.log(
      `[vscode-sfdx-hardis] Job artifacts: provider credentials not collected: ${e?.message || e}`,
    );
  }
  try {
    const result = await execSfdxJson(
      `sf hardis:git:artifacts:download --agent --job-url "${jobUrl}"`,
      {
        fail: false,
        output: false,
        debug: false,
        reuseRecentResult: false,
        env,
      },
    );
    if (result?.status === 0 && result?.result) {
      return {
        ...answer,
        status: String(result.result.status || "error"),
        folder: String(result.result.folder || ""),
        files: Array.isArray(result.result.files) ? result.result.files : [],
        message: String(result.result.message || ""),
      };
    }
    const message = String(result?.errorMessage || result?.message || "");
    Logger.log(`[vscode-sfdx-hardis] Job artifacts not available: ${message}`);
    return { ...answer, message };
  } catch (e: any) {
    Logger.log(
      `[vscode-sfdx-hardis] Job artifacts not available: ${e?.message || e}`,
    );
    return { ...answer, message: String(e?.message || "") };
  }
}

/**
 * The rows of the Backpromotes comment of one Pull Request: the deployment actions run in each
 * developer org, read by sfdx-hardis when a status is expanded in the Deployment Actions tab.
 */
async function loadDeploymentActionBackpromotes(
  prNumber: number,
): Promise<any[]> {
  if (!Number.isInteger(prNumber) || prNumber < 1) {
    return [];
  }
  const result = await runActionListJson(
    `--with-backpromotes --pr-ids ${prNumber}`,
    "Deployment action backpromotes",
  );
  const rows = result?.backpromotes?.[String(prNumber)];
  return Array.isArray(rows) ? rows : [];
}

/**
 * Record a failed or stopped deployment action as done by hand, in the background: the value of
 * every flag comes from the panel, so nothing is asked, and the user only needs the outcome.
 */
async function markDeploymentActionDone(
  data: any,
): Promise<{ ok: boolean; statuses?: Record<string, any[]> }> {
  const prNumber = Number(data?.prNumber);
  // Passed to a command line: refused below unless it only holds plain characters
  const actionId = String(data?.actionId || "");
  const orgBranch = String(data?.orgBranch || "");
  const label = String(data?.label || actionId);
  if (
    !Number.isInteger(prNumber) ||
    prNumber < 1 ||
    !/^[\w .:@/+-]+$/.test(actionId) ||
    !/^[\w./-]+$/.test(orgBranch)
  ) {
    return { ok: false };
  }
  let env: Record<string, string> = {};
  try {
    env = await collectProviderCredentialEnvVars();
  } catch (e: any) {
    Logger.log(
      `[vscode-sfdx-hardis] Mark as done: provider credentials not collected: ${e?.message || e}`,
    );
  }
  // No progress notification and no success message: the button of the panel
  // spins, then the status of the action turns to Done
  const result = await execSfdxJson(
    `sf hardis:project:action:set-status --agent --pr ${prNumber} --action-id "${actionId}" --org-branch ${orgBranch} --status success`,
    {
      fail: false,
      output: false,
      debug: false,
      reuseRecentResult: false,
      env,
    } as any,
  );
  if (result?.status === 0) {
    // sfdx-hardis answers with the statuses of the Pull Request after its write: the panel shows
    // them as they are. Reading them back with action:list costs a second start of the CLI, as
    // long as the write itself. An older sfdx-hardis answers without them, and the panel asks.
    const statuses = result?.result?.statuses;
    return statuses && typeof statuses === "object"
      ? { ok: true, statuses }
      : { ok: true };
  } else {
    vscode.window.showErrorMessage(
      t("deploymentActionMarkDoneError", {
        label,
        message: result?.errorMessage || result?.message || "unknown error",
      }),
    );
  }
  return { ok: false };
}

// The last list of development orgs is what the fast pass draws while sfdx-hardis reads it again
const DEV_ORGS_LAST_RESULT_TTL_MS = 1000 * 60 * 60 * 24 * 30;

// The automatic reloads of the panel are for the job statuses: the development orgs are read
// again at most once an hour, unless somebody clicks Refresh
const DEV_ORGS_READ_INTERVAL_MS = 1000 * 60 * 60;

// When the last read of the development orgs failed, by cache key of the workspace: a failure
// waits the same interval as a success before the automatic reloads try again
const devOrgsFailedAt = new Map<string, number>();

// Longest read of the development orgs: the panel then tells it instead of showing them as loading
const DEV_ORGS_READ_MAX_MS = 5 * 60 * 1000;

// Longest wait for a development org to be saved or removed: the details window then tells it
const DEV_ORG_CHANGE_MAX_MS = 5 * 60 * 1000;

// Counts the orgs saved or removed from the panel: a read started before holds the old list
let devOrgsChanges = 0;

// Why the last read of the development orgs failed, by cache key of the workspace: the Dev orgs
// view shows it. Forgotten when a new read starts.
const devOrgsReadErrors = new Map<string, DevOrgsError>();

/**
 * The development orgs a pass of the pipeline draws: the last result, at once. Nothing when the
 * project turned the list off. When the last result (or the last failed read) is older than
 * maxAgeMs, sfdx-hardis reads the list again in the background, and onChanged is called when what
 * the panel shows about it is no longer true: another list, or a failure. Never throws: a failure,
 * or no git provider token, leaves the development orgs out and lastDevOrgsReadError tells why.
 */
async function readDevOrgsForPipeline(
  maxAgeMs: number,
  onChanged?: () => void,
): Promise<DevOrgsView | null> {
  try {
    if (!isDevOrgsRegistryEnabled(await getConfig("project"))) {
      return null;
    }
    if (Math.min(lastDevOrgsAgeMs(), lastDevOrgsFailureAgeMs()) > maxAgeMs) {
      void readDevOrgsInBackground(onChanged).then((changed) => {
        if (changed && onChanged) {
          onChanged();
        }
      });
    }
    return readLastDevOrgs();
  } catch (e: any) {
    Logger.log(
      `[vscode-sfdx-hardis] Development orgs not read: ${e?.message || e}`,
    );
    return null;
  }
}

// One background read of the development orgs at a time, for every pass that asks
let devOrgsBackgroundRead: Promise<boolean> | null = null;

/** Reads the list with sfdx-hardis. True when the panel must be drawn again. */
function readDevOrgsInBackground(onLateAnswer?: () => void): Promise<boolean> {
  if (!devOrgsBackgroundRead) {
    devOrgsBackgroundRead = readDevOrgsWithinTimeLimit(onLateAnswer).finally(
      () => {
        devOrgsBackgroundRead = null;
      },
    );
  }
  return devOrgsBackgroundRead;
}

/**
 * A read that lasts too long counts as failed, so that the panel tells it and Refresh starts
 * another one. The command is not stopped: onLateAnswer is called if it ends later.
 */
async function readDevOrgsWithinTimeLimit(
  onLateAnswer?: () => void,
): Promise<boolean> {
  const cacheKey = devOrgsCacheKey(getWorkspaceRoot());
  const before = JSON.stringify(readLastDevOrgs()?.orgs ?? null);
  const read = loadDevOrgs(false).catch((e: any): DevOrgsOutcome => {
    const error: DevOrgsError = {
      kind: "other",
      message: String(e?.message || e),
    };
    devOrgsReadErrors.set(cacheKey, error);
    return { error };
  });
  const answer = await waitAtMost(read, DEV_ORGS_READ_MAX_MS);
  if (!answer.done) {
    devOrgsFailedAt.set(cacheKey, Date.now());
    devOrgsReadErrors.set(cacheKey, {
      kind: "other",
      message: t("devOrgsReadTooLong", {
        minutes: DEV_ORGS_READ_MAX_MS / 60000,
      }),
    });
    void read.then(() => onLateAnswer?.());
    return true;
  }
  return (
    "error" in answer.value ||
    JSON.stringify(readLastDevOrgs()?.orgs ?? null) !== before
  );
}

/**
 * Reads the list with sf hardis:project:dev-org:list and keeps it as the last result. With
 * refresh, sfdx-hardis first lists again the Pull Requests merged into the target branches.
 */
async function loadDevOrgs(refresh: boolean): Promise<DevOrgsOutcome> {
  const cacheKey = devOrgsCacheKey(getWorkspaceRoot());
  devOrgsReadErrors.delete(cacheKey);
  // Credentials not read in time: this read runs in the background (or behind the spinner of
  // Refresh), so it waits for them rather than run without them. Without them, sfdx-hardis would
  // answer "no token" after a whole command run, and that answer would delete the last result.
  const changesBefore = devOrgsChanges;
  let credentials = await collectProviderCredentialEnvVarsWithStatus();
  if (credentials.timedOut) {
    await refreshProviderCredentialEnvCache();
    credentials = await collectProviderCredentialEnvVarsWithStatus();
  }
  if (credentials.timedOut) {
    Logger.log(
      "[vscode-sfdx-hardis] Development orgs not read: provider credentials not read in time",
    );
    const error: DevOrgsError = {
      kind: "other",
      message: "provider credentials not read in time",
    };
    devOrgsReadErrors.set(cacheKey, error);
    return { error };
  }
  let errorMessage = "unknown error";
  let answer: any = null;
  try {
    const readList = (skipConnectionCheck: boolean) =>
      execSfdxJson(buildDevOrgListCommand(refresh, skipConnectionCheck), {
        fail: false,
        output: false,
        debug: false,
        reuseRecentResult: false,
        env: credentials.env,
      });
    let result = await readList(true);
    if (isUnknownFlagError(result?.errorMessage || result?.message)) {
      result = await readList(false);
    }
    if (result?.status === 0 && result?.result) {
      answer = result.result;
    } else {
      errorMessage = String(
        result?.errorMessage || result?.message || errorMessage,
      );
    }
  } catch (e: any) {
    errorMessage = String(e?.message || e);
  }
  if (changesBefore !== devOrgsChanges) {
    return loadDevOrgs(refresh);
  }
  const outcome: DevOrgsOutcome = answer
    ? readDevOrgsOutcome({ status: 0, result: answer })
    : { error: { kind: "other", message: errorMessage } };
  if ("devOrgs" in outcome) {
    devOrgsFailedAt.delete(cacheKey);
    devOrgsReadErrors.delete(cacheKey);
    void CacheManager.set(
      "project",
      cacheKey,
      { devOrgs: outcome.devOrgs, readAt: new Date().toISOString() },
      DEV_ORGS_LAST_RESULT_TTL_MS,
    );
  } else {
    Logger.log(
      `[vscode-sfdx-hardis] Development orgs not read (${outcome.error.kind}): ${outcome.error.message}`,
    );
    // The automatic reloads do not start the CLI again before the interval
    devOrgsFailedAt.set(cacheKey, Date.now());
    devOrgsReadErrors.set(cacheKey, outcome.error);
    // Without a token, the orgs of the last result must not come back at the next fast pass
    if (outcome.error.kind === "noGitProvider") {
      await CacheManager.delete("project", cacheKey);
    }
  }
  return outcome;
}

// What the Dev orgs view tells about the last read, null when it did not fail
function lastDevOrgsReadError(hasList: boolean): string | null {
  const error = devOrgsReadErrors.get(devOrgsCacheKey(getWorkspaceRoot()));
  if (!error) {
    return null;
  }
  if (error.kind === "noGitProvider") {
    return t("devOrgsNoGitProvider");
  }
  const message = error.message || "unknown error";
  return hasList
    ? t("devOrgsRefreshFailed", { message })
    : t("devOrgsReadFailed", { message });
}

// Infinity when the last read of the development orgs of this workspace did not fail
function lastDevOrgsFailureAgeMs(): number {
  const failedAt = devOrgsFailedAt.get(devOrgsCacheKey(getWorkspaceRoot()));
  return failedAt ? Date.now() - failedAt : Number.POSITIVE_INFINITY;
}

// Infinity when there is no last result, or when its date cannot be read
function lastDevOrgsAgeMs(): number {
  const last = CacheManager.get<{ devOrgs: DevOrgsView; readAt: string }>(
    "project",
    devOrgsCacheKey(getWorkspaceRoot()),
  );
  const readAt = Date.parse(last?.readAt || "");
  return last?.devOrgs && !isNaN(readAt)
    ? Date.now() - readAt
    : Number.POSITIVE_INFINITY;
}

function readLastDevOrgs(): DevOrgsView | null {
  const last = CacheManager.get<{ devOrgs: DevOrgsView; readAt: string }>(
    "project",
    devOrgsCacheKey(getWorkspaceRoot()),
  );
  if (!last || !last.devOrgs || typeof last.devOrgs !== "object") {
    return null;
  }
  return sanitizeDevOrgs(last.devOrgs);
}

/**
 * Refresh of the details window: sfdx-hardis lists again the merged Pull Requests, then the
 * pipeline is drawn again with that list. The window shows a spinner meanwhile.
 */
async function refreshDevOrgs(
  panel: LwcUiPanel,
  reloadPipeline: () => Promise<void>,
): Promise<void> {
  panel.sendMessage({ type: "devOrgsRefreshing", data: { refreshing: true } });
  try {
    const outcome = await loadDevOrgs(true);
    if ("error" in outcome) {
      vscode.window.showErrorMessage(
        outcome.error.kind === "noGitProvider"
          ? t("devOrgsNoGitProvider")
          : t("devOrgsRefreshFailed", {
              message: outcome.error.message || "unknown error",
            }),
      );
    }
    await reloadPipeline();
  } finally {
    if (!panel.isDisposed()) {
      panel.sendMessage({
        type: "devOrgsRefreshing",
        data: { refreshing: false },
      });
    }
  }
}

// A backpromote asked on the line of a development org
interface DevOrgBackpromote {
  orgId: unknown;
  devOrg: DevOrgView | null;
  parentBranch: string | null;
}

/**
 * Opens the Backpromote panel on a development org. Without a working login on this computer, the
 * user is asked to connect to the org first: the panel opens once the login ends.
 */
async function backpromoteDevOrg(request: DevOrgBackpromote): Promise<void> {
  backpromoteAfterLogin = null;
  const connection = await vscode.window.withProgress(
    {
      location: vscode.ProgressLocation.Notification,
      title: t("devOrgConnectionChecking"),
    },
    () => checkDevOrgConnection(request.orgId),
  );
  if (connection.connected && connection.username) {
    await vscode.commands.executeCommand("vscode-sfdx-hardis.showBackpromote", {
      targetOrgUsername: connection.username,
      parentBranch: request.parentBranch,
    });
    return;
  }
  const connect = t("devOrgConnect");
  const choice = await vscode.window.showWarningMessage(
    t("devOrgBackpromoteConnectFirst", {
      name: request.devOrg?.name || String(request.orgId || ""),
    }),
    { modal: true },
    connect,
  );
  if (choice === connect) {
    backpromoteAfterLogin = request;
    connectDevOrg(request.orgId, request.devOrg);
  }
}

/**
 * The login asked before a backpromote ended: the backpromote goes on, and asks again when the
 * login was made to another org. A login that failed or was stopped drops it.
 */
async function resumeDevOrgBackpromote(loginStatus: string): Promise<void> {
  const request = backpromoteAfterLogin;
  backpromoteAfterLogin = null;
  if (request && loginStatus === "success") {
    await backpromoteDevOrg(request);
  }
}

/**
 * A new login through the instance URL of the org, replacing the login the last check found when
 * it no longer works. A scratch org login is never replaced: sfdx-hardis would delete it first,
 * and its user rarely has a password.
 */
function connectDevOrg(orgId: unknown, devOrg: DevOrgView | null): void {
  const connection = rememberedDevOrgConnection(orgId);
  const isScratch =
    connection?.scratch === true || devOrg?.orgType === "scratch";
  // No setDefault: sfdx-hardis asks whether the org becomes the default one
  const command = buildOrgReconnectCommand({
    instanceUrl: devOrg?.instanceUrl,
    username: isScratch ? null : connection?.username,
  });
  void vscode.commands.executeCommand(
    "vscode-sfdx-hardis.execute-command",
    command,
  );
}

/**
 * Whether this computer has a working login to a development org, remembered for its Open and
 * Connect buttons. Runs when the details window opens, never before.
 */
async function checkDevOrgConnection(
  orgId: unknown,
): Promise<DevOrgConnection> {
  const connection = await resolveDevOrgConnection(orgId, {
    listOrgs: ({ useCache }) => listAllOrgs(false, useCache, true),
    displayOrg: async (username) => {
      const result = await execSfdxJson(
        `sf org display --target-org "${username}" --json`,
        {
          fail: false,
          output: false,
          reuseRecentResult: false,
          shareInFlightRun: false,
        },
      );
      return result?.result;
    },
  }).catch((e: any): DevOrgConnection => {
    Logger.log(
      `[vscode-sfdx-hardis] Connection to a development org not checked: ${e?.message || e}`,
    );
    return { username: null, connected: false, scratch: false };
  });
  if (isSafeOrgId(orgId)) {
    devOrgConnections.set(orgId.slice(0, 15), connection);
  }
  return connection;
}

// The last connection check of a development org, null before one
function rememberedDevOrgConnection(orgId: unknown): DevOrgConnection | null {
  return isSafeOrgId(orgId)
    ? devOrgConnections.get(orgId.slice(0, 15)) || null
    : null;
}

// A development org of the pipeline, as the extension sanitized it
function findDevOrgView(
  devOrgs: DevOrgView[] | undefined,
  orgId: unknown,
): DevOrgView | null {
  return (devOrgs || []).find((org) => isSameOrgId(org?.orgId, orgId)) || null;
}

/**
 * Opens an org from a `sf org open` command, VS Code opening the link itself (`sf org open` opens
 * nothing in a browser-hosted VS Code). Falls back to the instance URL when the command fails or
 * when there is none.
 */
async function openOrgOrInstanceUrl(
  command: string | null,
  progressLabel: string,
  instanceUrl: string | undefined,
): Promise<void> {
  if (command) {
    const opened = await openOrgFromCommand(command, progressLabel);
    if (opened.ok) {
      return;
    }
    if (!instanceUrl) {
      showOrgOpenFailure(opened);
      return;
    }
  }
  if (!instanceUrl) {
    vscode.window.showWarningMessage(t("unableToOpenOrg"));
    return;
  }
  try {
    await vscode.env.openExternal(vscode.Uri.parse(instanceUrl));
  } catch (error: any) {
    vscode.window.showErrorMessage(
      command
        ? t("failedToOpenOrgCliAndUrl", { error: error?.message || error })
        : t("failedToOpenOrgUrl", { error: error?.message || error }),
    );
  }
}

// A change the details window asks sfdx-hardis for: the command, whether its answer tells it was
// done, the last list with that change, and the text of a failure
interface DevOrgChange {
  buildCommand: () => string;
  isDone: (answer: any) => boolean;
  apply: (devOrgs: DevOrgsView, answer: any) => DevOrgsView;
  failure: (message: string) => string;
}

/** The Edit form of the details window */
function devOrgSave(
  request: DevOrgEditRequest,
  targetBranches: string[],
): DevOrgChange {
  return {
    buildCommand: () => buildDevOrgRegisterCommand(request, targetBranches),
    isDone: (answer) => !!answer?.devOrg,
    apply: (devOrgs, answer) =>
      request.orgId
        ? applySavedDevOrg(devOrgs, answer.devOrg, request.isDefault)
        : withRegisteredDevOrg(devOrgs, answer.devOrg, request.isDefault),
    failure: (message) =>
      request.orgId
        ? t("devOrgSaveFailed", { message })
        : t("devOrgRegisterFailed", { message }),
  };
}

/** The orgs the form offers to register. Not the list kept for a week: a login may be recent */
async function readOrgsToRegister(registered: DevOrgView[]): Promise<any> {
  try {
    return {
      orgs: selectOrgsToRegister(
        await listAllOrgs(false, false, true, true),
        registered,
      ),
    };
  } catch (e: any) {
    return {
      error: t("devOrgRegisterOrgsFailed", {
        message: String(e?.message || e),
      }),
    };
  }
}

/** The Remove button of the details window, confirmed there */
function devOrgRemoval(orgId: string): DevOrgChange {
  return {
    buildCommand: () => buildDevOrgRemoveCommand(orgId),
    isDone: (answer) => !!answer?.removed,
    apply: (devOrgs) => withoutDevOrg(devOrgs, orgId),
    failure: (message) => t("devOrgRemoveFailed", { message }),
  };
}

/**
 * Changes a development org with sfdx-hardis, in the background: the details window shows that it
 * is running, then closes or shows the error.
 * @param onChanged called once it is done, with the change in the last result. It can be called
 * after this function gave up waiting
 * @returns why it was not done, null when it was
 */
async function changeDevOrg(
  change: DevOrgChange,
  onChanged: () => void,
): Promise<string | null> {
  let command: string;
  try {
    command = change.buildCommand();
  } catch (e: any) {
    return String(e?.message || e) === "invalidCharacters"
      ? t("devOrgEditInvalidCharacters")
      : t("devOrgEditInvalid");
  }
  const run = runDevOrgChange(command, change).catch((e: any) =>
    change.failure(String(e?.message || e)),
  );
  void run.then((error) => {
    if (error === null) {
      onChanged();
    }
  });
  const answer = await waitAtMost(run, DEV_ORG_CHANGE_MAX_MS);
  return answer.done
    ? answer.value
    : t("devOrgChangeTooLong", { minutes: DEV_ORG_CHANGE_MAX_MS / 60000 });
}

/** Runs the command of a change, and puts the change in the last result */
async function runDevOrgChange(
  command: string,
  change: DevOrgChange,
): Promise<string | null> {
  let credentials = await collectProviderCredentialEnvVarsWithStatus();
  if (credentials.timedOut) {
    await refreshProviderCredentialEnvCache();
    credentials = await collectProviderCredentialEnvVarsWithStatus();
  }
  const result = await execSfdxJson(command, {
    fail: false,
    output: false,
    debug: false,
    // Asking twice for the same change is two runs
    shareInFlightRun: false,
    env: credentials.env,
  });
  if (result?.status !== 0 || !change.isDone(result.result)) {
    return change.failure(
      failedCommandMessage(result, 2000) || "unknown error",
    );
  }
  devOrgsChanges++;
  const last = readLastDevOrgs();
  if (last) {
    void CacheManager.set(
      "project",
      devOrgsCacheKey(getWorkspaceRoot()),
      {
        devOrgs: change.apply(last, result.result),
        readAt: new Date().toISOString(),
      },
      DEV_ORGS_LAST_RESULT_TTL_MS,
    );
  }
  return null;
}
