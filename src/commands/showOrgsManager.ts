import * as vscode from "vscode";
import { LwcPanelManager } from "../lwc-panel-manager";
import { Commands } from "../commands";
import { execSfdxJson } from "../utils";
import { Logger } from "../logger";
import {
  applyAutomaticOrgGroups,
  assignOrgsToGroup,
  createOrgGroup,
  decorateOrgsWithGroups,
  deleteOrgGroup,
  emptyOrgGroupsState,
  findProjectOrgGroup,
  normalizeUsername,
  OrgGroupsState,
  pruneOrgGroupAssignments,
  readOrgGroupsState,
  renameOrgGroup,
  reorderOrgGroups,
  setOrgGroupCollapsed,
  setOrgGroupOrder,
  validateOrgGroupName,
  writeOrgGroupsState,
} from "../utils/orgGroupsUtils";
import { listAllOrgs, SalesforceOrg } from "../utils/orgUtils";
import {
  OrgBaseType,
  orgColorKindOf,
  OrgProjectContext,
  PRODUCTION_EDITIONS,
  projectContextOf,
  shortenOrgHost,
} from "../utils/orgColorUtils";
import { listMajorOrgInstanceUrls } from "../utils/orgConfigUtils";
import { buildOrgReconnectCommand } from "../utils/orgConnectionUtils";
import { t } from "../i18n/i18n";

type LoadOrgsRequest = {
  all: boolean;
  skipConnectionStatus: boolean;
  resolve: (value: any) => void;
  reject: (error: any) => void;
};

let loadOrgsInProgressPromise: Thenable<any> | null = null;
let loadOrgsQueue: LoadOrgsRequest[] = [];
// Increments on every new load sequence so a stale two-phase load (for example
// a refresh started while the previous one was still probing the orgs) never
// overwrites fresher rows.
let loadSequence = 0;

export function registerShowOrgsManager(commandThis: Commands) {
  const disposable = vscode.commands.registerCommand(
    "vscode-sfdx-hardis.openOrgsManager",
    async () => {
      const lwcManager = LwcPanelManager.getInstance();
      let orgs: SalesforceOrg[] = [];
      // Every org row the panel currently shows (phase-1 pending rows included):
      // the usernames group assignments are validated against
      let knownOrgs: SalesforceOrg[] = [];
      try {
        // Open the panel immediately with a loading flag so the LWC can render
        // a spinner while orgs are fetched asynchronously.
        const panel = lwcManager.getOrCreatePanel("s-org-manager", {
          orgs: [],
          loading: true,
          // A globalState read: nothing blocking on the instant-open path
          orgGroups: readOrgGroupsState(),
        });
        panel.updateTitle(t("orgsManager"));

        // What the opened sfdx-hardis project tells about the orgs (the ones
        // its CI/CD deploys to, its My Domains), read once per opening, in
        // parallel with the org list so the panel still opens at once
        const projectContextPromise: Promise<OrgProjectContext> =
          listMajorOrgInstanceUrls().then(projectContextOf);

        // Track the last requested 'all' flag so it persists between operations
        let currentAllFlag = false;

        // The automatic grouping of the rows about to be shown: ungrouped orgs
        // join the group of their My Domain. Written only when it changed
        // something; a failed write still shows the groups, they are rebuilt
        // at the next load.
        const groupStateFor = async (
          rows: SalesforceOrg[],
        ): Promise<OrgGroupsState> => {
          const stored = readOrgGroupsState();
          const state = applyAutomaticOrgGroups(rows, stored);
          if (JSON.stringify(state) !== JSON.stringify(stored)) {
            try {
              await writeOrgGroupsState(state);
            } catch (error: any) {
              Logger.log(
                `Could not persist the automatic org groups: ${error?.message || error}`,
              );
            }
          }
          return state;
        };

        // A loading-only update: the webview keeps its rows under the spinner,
        // and the stored state keeps the rows and groups a webview that boots
        // (or reloads) now must receive
        const setLoading = (loading: boolean) => {
          const previous = panel.getInitializationData() || {};
          panel.sendInitializationData({ loading: loading });
          panel.mergeInitializationData({ ...previous, loading: loading });
        };

        // Two-phase load: the rows appear without probing each org's
        // connection (badge = "Checking..."), then the connection status of
        // every org is probed and the rows are refreshed in place.
        const loadAndPushOrgs = async (
          all: boolean,
          forceReload: boolean,
        ): Promise<void> => {
          const sequence = ++loadSequence;
          setLoading(true);
          try {
            const pendingOrgs = await loadOrgsWithProgress(
              all,
              forceReload,
              true,
            );
            if (sequence !== loadSequence) {
              return;
            }
            // Rows are grouped and decorated before BOTH pushes, so the
            // phase-1 rows land in their section immediately
            knownOrgs = pendingOrgs;
            const pendingGroups = await groupStateFor(pendingOrgs);
            const projectContext = await projectContextPromise;
            // A newer load started while the project context was read: its
            // rows win, these ones would hide its spinner with stale rows
            if (sequence !== loadSequence) {
              return;
            }
            panel.sendInitializationData({
              orgs: rowsForPanel(pendingOrgs, pendingGroups, projectContext),
              loading: false,
              orgGroups: pendingGroups,
              projectGroup: findProjectOrgGroup(
                pendingGroups,
                pendingOrgs,
                projectContext.projectDomains,
              ),
            });
            const completeOrgs = await loadOrgsWithProgress(all, forceReload);
            if (sequence !== loadSequence) {
              return;
            }
            orgs = completeOrgs;
            knownOrgs = completeOrgs;
            const completeGroups = await groupStateFor(completeOrgs);
            panel.sendInitializationData({
              orgs: rowsForPanel(orgs, completeGroups, projectContext),
              loading: false,
              orgGroups: completeGroups,
              projectGroup: findProjectOrgGroup(
                completeGroups,
                completeOrgs,
                projectContext.projectDomains,
              ),
            });
          } catch (error) {
            if (sequence === loadSequence) {
              setLoading(false);
            }
            throw error;
          }
        };

        // Kick off the initial load in the background; the spinner stays up
        // until the first rows are sent to the panel.
        loadAndPushOrgs(false, false).catch((error: any) => {
          panel.sendInitializationData({ orgs: [], loading: false });
          vscode.window.showErrorMessage(
            t("failedToOpenOrgManager", { error: error?.message || error }),
          );
        });

        // Reload after an operation that changed the auth files (forget, alias)
        const reloadAfterChange = () => {
          setTimeout(() => {
            loadAndPushOrgs(currentAllFlag, true).catch((error: any) => {
              Logger.log(
                `Error reloading orgs: ${error?.message || JSON.stringify(error)}`,
              );
            });
          }, 1000);
        };

        // Persists a new group state and pushes it to the panel. The group
        // round trip never re-runs `sf org list`: the LWC re-buckets the rows
        // it already holds. The merged initialization data also refreshes the
        // decorated rows so a webview that boots later stays consistent.
        const pushGroups = async (state: OrgGroupsState): Promise<boolean> => {
          try {
            await writeOrgGroupsState(state);
          } catch (error: any) {
            vscode.window.showErrorMessage(
              t("orgGroupStorageError", { error: error?.message || error }),
            );
            return false;
          }
          const projectContext = await projectContextPromise;
          const projectGroup = findProjectOrgGroup(
            state,
            knownOrgs,
            projectContext.projectDomains,
          );
          panel.mergeInitializationData({
            orgGroups: state,
            orgs: rowsForPanel(knownOrgs, state, projectContext),
            projectGroup: projectGroup,
          });
          panel.sendMessage({
            type: "orgGroupsUpdated",
            data: { orgGroups: state, projectGroup: projectGroup },
          });
          return true;
        };

        // Only usernames of orgs the panel shows may be written to globalState
        const knownUsernamesOf = (usernames: any): string[] => {
          if (!Array.isArray(usernames)) {
            return [];
          }
          const known = new Set(
            knownOrgs
              .map((org) => normalizeUsername(org.username || ""))
              .filter(Boolean),
          );
          return usernames.filter(
            (username: any) =>
              typeof username === "string" &&
              known.has(normalizeUsername(username)),
          );
        };

        const pruneGroupsAfterForget = async (removedUsernames: string[]) => {
          if (removedUsernames.length === 0) {
            return;
          }
          // The forgotten rows leave the known orgs now: the write below must
          // not bring them back
          const removed = new Set(
            removedUsernames.map((username) => normalizeUsername(username)),
          );
          knownOrgs = knownOrgs.filter(
            (org) => !removed.has(normalizeUsername(org.username || "")),
          );
          const pruned = pruneOrgGroupAssignments(
            readOrgGroupsState(),
            removedUsernames,
          );
          await pushGroups(pruned);
        };

        panel.onMessage(async (type: string, data: any) => {
          if (type === "refreshOrgsFromUi") {
            const allFlag = !!(data && data.all === true);
            currentAllFlag = allFlag;
            await loadAndPushOrgs(allFlag, false);
          } else if (type === "connectOrg") {
            // run hardis:org:select to reconnect a disconnected org
            const command = buildOrgReconnectCommand({
              username: data?.username,
              instanceUrl: data?.instanceUrl,
              setDefault: false,
            });
            commandThis.commandRunner.executeCommand(command);
          } else if (type === "forgetOrgs") {
            try {
              const usernames = data?.usernames || [];
              if (usernames.length === 0) {
                vscode.window.showInformationMessage(
                  t("noOrgsSelectedToForget"),
                );
                return;
              }

              const result = await forgetOrgsWithProgress(
                usernames,
                t("forgettingNOrgs", { count: usernames.length }),
              );
              await pruneGroupsAfterForget(result.successUsernames);
              reloadAfterChange();
              vscode.window.showInformationMessage(
                t("forgotNOrgs", { count: result.successUsernames.length }),
              );
            } catch (error: any) {
              vscode.window.showErrorMessage(
                t("errorForgettingOrgs", { error: error?.message || error }),
              );
            }
          } else if (type === "removeRecommended") {
            // If LWC sent usernames, use them; otherwise fallback to detection
            let usernames: string[] = [];
            if (
              data &&
              Array.isArray(data.usernames) &&
              data.usernames.length > 0
            ) {
              usernames = data.usernames.filter(Boolean);
            }
            if (usernames.length === 0) {
              vscode.window.showInformationMessage(t("noRecommendedOrgsFound"));
              return;
            }
            try {
              const confirm = await vscode.window.showWarningMessage(
                t("confirmForgetNOrgs", { count: usernames.length }),
                {},
                t("yesLabel"),
                t("noLabel"),
              );
              if (confirm !== t("yesLabel")) {
                return;
              }
              const result = await forgetOrgsWithProgress(
                usernames,
                t("forgettingNOrgs", { count: usernames.length }),
              );
              await pruneGroupsAfterForget(result.successUsernames);
              vscode.window.showInformationMessage(
                t("forgotNRecommendedOrgs", {
                  count: result.successUsernames.length,
                }),
              );
              reloadAfterChange();
            } catch (error: any) {
              vscode.window.showErrorMessage(
                t("errorRemovingRecommendedOrgs", {
                  error: error?.message || error,
                }),
              );
            }
          } else if (type === "saveAliases") {
            try {
              const { aliasChanges } = data;
              if (!aliasChanges || aliasChanges.length === 0) {
                vscode.window.showInformationMessage(t("noAliasChangesToSave"));
                return;
              }
              // Execute all sf alias set commands in parallel with progress
              await vscode.window.withProgress(
                {
                  location: vscode.ProgressLocation.Notification,
                  title: t("settingNAliases", { count: aliasChanges.length }),
                  cancellable: false,
                },
                async () => {
                  const prevOrgs = [...orgs];
                  for (const change of aliasChanges) {
                    const alias = change.alias.trim();
                    const existingOrg = prevOrgs.find(
                      (o) => o.username === change.username,
                    );
                    if (alias) {
                      // If username found in prevOrgs, unset its alias first to avoid duplicates
                      if (existingOrg && existingOrg.alias) {
                        await execSfdxJson(
                          `sf alias unset ${existingOrg.alias}`,
                        );
                      }
                      await execSfdxJson(
                        `sf alias set ${alias}=${change.username}`,
                      );
                    } else {
                      // If alias is empty, unset it
                      if (existingOrg && existingOrg.alias) {
                        await execSfdxJson(
                          `sf alias unset ${existingOrg.alias}`,
                        );
                      }
                    }
                  }
                },
              );
              vscode.window.showInformationMessage(
                t("successfullyUpdatedNAliases", {
                  count: aliasChanges.length,
                }),
              );
              // Refresh the orgs list to show the updated aliases
              reloadAfterChange();
            } catch (error: any) {
              vscode.window.showErrorMessage(
                t("errorSettingAliases", { error: error?.message || error }),
              );
            }
          } else if (type === "createOrgGroup") {
            const name = typeof data?.name === "string" ? data.name.trim() : "";
            const state = readOrgGroupsState();
            const errorKey = validateOrgGroupName(
              name,
              state.groups.map((group) => group.name),
            );
            if (errorKey) {
              vscode.window.showWarningMessage(t(errorKey));
              return;
            }
            if (await pushGroups(createOrgGroup(state, name))) {
              vscode.window.showInformationMessage(
                t("orgGroupCreated", { group: name }),
              );
            }
          } else if (type === "moveOrgsToGroup") {
            // Drag and drop of org rows: group "" is Ungrouped
            const usernames = knownUsernamesOf(data?.usernames);
            const group = typeof data?.group === "string" ? data.group : null;
            if (usernames.length === 0 || group === null) {
              return;
            }
            const state = readOrgGroupsState();
            if (
              group !== "" &&
              !state.groups.some((groupDef) => groupDef.name === group)
            ) {
              // A stale panel must not resurrect a deleted group
              Logger.log("Org group move refused: unknown group");
              return;
            }
            // Dropped on a row: the new order of the target section comes along
            const order = Array.isArray(data?.order)
              ? knownUsernamesOf(data.order)
              : undefined;
            await pushGroups(assignOrgsToGroup(state, usernames, group, order));
          } else if (type === "setOrgGroupOrder") {
            // An org dragged inside its section, or [] to reset the section to
            // the default order
            const group = typeof data?.group === "string" ? data.group : null;
            if (group === null || !Array.isArray(data?.usernames)) {
              return;
            }
            const state = readOrgGroupsState();
            if (
              group !== "" &&
              !state.groups.some((groupDef) => groupDef.name === group)
            ) {
              Logger.log("Org order refused: unknown group");
              return;
            }
            await pushGroups(
              setOrgGroupOrder(state, group, knownUsernamesOf(data.usernames)),
            );
          } else if (type === "resetOrgGroups") {
            const confirm = await vscode.window.showWarningMessage(
              t("orgGroupResetAllConfirm"),
              {},
              t("yesLabel"),
              t("noLabel"),
            );
            if (confirm !== t("yesLabel")) {
              return;
            }
            // Back to what a first opening shows: the automatic groups of the
            // orgs listed now, in the default order. No org is disconnected.
            const state = applyAutomaticOrgGroups(
              knownOrgs,
              emptyOrgGroupsState(),
            );
            if (await pushGroups(state)) {
              vscode.window.showInformationMessage(t("orgGroupResetAllDone"));
            }
          } else if (type === "renameOrgGroup") {
            const name = typeof data?.name === "string" ? data.name : "";
            const newName =
              typeof data?.newName === "string" ? data.newName.trim() : "";
            const state = readOrgGroupsState();
            if (!state.groups.some((group) => group.name === name)) {
              return;
            }
            const errorKey = validateOrgGroupName(
              newName,
              state.groups.map((group) => group.name),
              name,
            );
            if (errorKey) {
              vscode.window.showWarningMessage(t(errorKey));
              return;
            }
            if (await pushGroups(renameOrgGroup(state, name, newName))) {
              vscode.window.showInformationMessage(
                t("orgGroupRenamed", { group: name, newGroup: newName }),
              );
            }
          } else if (type === "deleteOrgGroup") {
            const name = typeof data?.name === "string" ? data.name : "";
            const state = readOrgGroupsState();
            if (!state.groups.some((group) => group.name === name)) {
              return;
            }
            const count = Object.values(state.assignments).filter(
              (groupName) => groupName === name,
            ).length;
            const confirm = await vscode.window.showWarningMessage(
              t("orgGroupDeleteConfirm", { group: name, count: count }),
              {},
              t("yesLabel"),
              t("noLabel"),
            );
            if (confirm !== t("yesLabel")) {
              return;
            }
            // The dialog may have stayed open for a while: write on the state as
            // it is now, so a change made meanwhile is not reverted
            const current = readOrgGroupsState();
            if (!current.groups.some((group) => group.name === name)) {
              return;
            }
            // Deleting a group only drops its assignments: never an org logout
            if (await pushGroups(deleteOrgGroup(current, name))) {
              vscode.window.showInformationMessage(
                t("orgGroupDeleted", { group: name }),
              );
            }
          } else if (type === "setOrgGroupCollapsed") {
            const name = typeof data?.name === "string" ? data.name : "";
            const state = setOrgGroupCollapsed(
              readOrgGroupsState(),
              name,
              data?.collapsed === true,
            );
            // Persist only, no push: the LWC already moved, a push would
            // fight the user
            try {
              await writeOrgGroupsState(state);
            } catch (error: any) {
              Logger.log(
                `Could not persist the org group collapse: ${error?.message || error}`,
              );
            }
          } else if (type === "reorderOrgGroups") {
            const names = Array.isArray(data?.names)
              ? data.names.filter((name: any) => typeof name === "string")
              : [];
            if (names.length === 0) {
              return;
            }
            await pushGroups(reorderOrgGroups(readOrgGroupsState(), names));
          }
        });
      } catch (error: any) {
        Logger.log("Error opening orgs manager:\n" + JSON.stringify(error));
        vscode.window.showErrorMessage(
          t("failedToOpenOrgManager", { error: error?.message || error }),
        );
      }
    },
  );
  commandThis.disposables.push(disposable);
}

// The rows as the panel shows them: their group, their host without its
// Salesforce suffix (mycompany--uat), the part of the URL that tells orgs
// apart, and the color kind of their Type pill, by the same rule as the window
function rowsForPanel(
  rows: SalesforceOrg[],
  state: OrgGroupsState,
  projectContext: OrgProjectContext,
) {
  return decorateOrgsWithGroups(rows, state).map((org) => ({
    ...org,
    instanceHost: shortenOrgHost(org.instanceUrl || ""),
    ...orgTypeOf(org, projectContext),
  }));
}

function orgTypeOf(org: SalesforceOrg, projectContext: OrgProjectContext) {
  let baseType: OrgBaseType =
    org.orgType === "production" ||
    org.orgType === "sandbox" ||
    org.orgType === "scratch"
      ? org.orgType
      : "dev";
  // The edition, when the CLI reports it, decides production or dev like the
  // window does: the host only guesses (a Developer Edition with a custom My
  // Domain looks like a production, a demo org host like a Developer Edition)
  if (baseType !== "sandbox" && baseType !== "scratch" && org.orgEdition) {
    baseType = PRODUCTION_EDITIONS.includes(org.orgEdition)
      ? "production"
      : "dev";
  }
  const { kind, majorBranch, majorLevel } = orgColorKindOf(
    { type: baseType, instanceUrl: org.instanceUrl },
    projectContext,
  );
  // A major org keeps the word of its type: orange already says it is deployed by the CI/CD
  const typeLabel = t(ORG_TYPE_LABEL_KEYS[baseType]);
  let typeTooltip = "";
  if (kind === "major") {
    typeTooltip = t("orgTypeMajorTooltip", { branch: majorBranch });
  } else if (kind === "unknownSandbox") {
    typeTooltip = t("orgTypeUnknownSandboxTooltip");
  }
  return {
    colorKind: kind,
    // The project group lists the major orgs closest to production first
    majorLevel: majorLevel ?? 0,
    typeLabel: typeLabel,
    typeTooltip: typeTooltip,
  };
}

const ORG_TYPE_LABEL_KEYS: Record<OrgBaseType, string> = {
  production: "orgTypeProduction",
  sandbox: "orgTypeSandbox",
  scratch: "orgTypeScratch",
  dev: "orgTypeDeveloper",
};

// Helper: forget given org usernames with a VS Code progress notification and per-org steps
async function forgetOrgsWithProgress(usernames: string[], title: string) {
  return await vscode.window.withProgress(
    {
      location: vscode.ProgressLocation.Notification,
      title: title,
      cancellable: true,
    },
    async (progress, token) => {
      const successUsernames: string[] = [];
      const errorUsernames: string[] = [];
      const total = usernames.length;
      let cancelled = false;
      // When the user cancels, set a flag so we stop after the current iteration
      token.onCancellationRequested(() => {
        cancelled = true;
      });
      for (let i = 0; i < total; i++) {
        if (cancelled) {
          // Stop processing further orgs when cancelled by the user
          break;
        }
        const u = usernames[i];
        const increment = Math.round(100 / total);
        progress.report({
          message: t("forgettingOrgProgress", {
            username: u,
            current: i + 1,
            total,
          }),
          increment,
        });
        try {
          await execSfdxJson(`sf org logout --target-org ${u} --noprompt`);
          successUsernames.push(u);
        } catch (err) {
          void err;
          errorUsernames.push(u);
        }
      }
      return { successUsernames, errorUsernames, cancelled };
    },
  );
}

// Helper: load orgs without a VS Code progress notification (the org manager
// LWC renders its own spinner). Deduplicates concurrent requests via a queue.
async function loadOrgsWithProgress(
  all: boolean = false,
  forceReload: boolean = false,
  skipConnectionStatus: boolean = false,
): Promise<SalesforceOrg[]> {
  return new Promise((resolve, reject) => {
    // Add this request to the queue
    loadOrgsQueue.push({ all, skipConnectionStatus, resolve, reject });
    // If forceReload is true, cancel any in-progress operation and force a new load
    if (forceReload && loadOrgsInProgressPromise) {
      // Mark the current promise as cancelled by setting it to null
      // The new processLoadOrgsQueue will pick up all queued requests
      loadOrgsInProgressPromise = null;
    }
    // If there's already a load in progress and we're not forcing reload, just wait for it
    if (loadOrgsInProgressPromise && !forceReload) {
      return;
    }
    // Start processing the queue
    processLoadOrgsQueue();
  });
}

async function processLoadOrgsQueue(): Promise<void> {
  if (loadOrgsQueue.length === 0 || loadOrgsInProgressPromise) {
    return;
  }
  // Get the latest request from the queue (use the most recent parameters).
  // A complete list satisfies a pending "local only" request too, but not the
  // other way around: as soon as one queued request needs the connection
  // status, the whole batch is loaded with it.
  const latestRequest = loadOrgsQueue[loadOrgsQueue.length - 1];
  const allQueuedRequests = [...loadOrgsQueue];
  loadOrgsQueue = []; // Clear the queue
  const skipConnectionStatus = allQueuedRequests.every(
    (request) => request.skipConnectionStatus,
  );
  loadOrgsInProgressPromise = listAllOrgs(
    latestRequest.all,
    false,
    skipConnectionStatus,
  );

  try {
    // Wait for the actual loading to complete
    const result = await loadOrgsInProgressPromise;
    // Resolve all queued requests with the same result
    allQueuedRequests.forEach((request) => {
      request.resolve(result);
    });
  } catch (error) {
    // Reject all queued requests with the same error
    allQueuedRequests.forEach((request) => {
      request.reject(error);
    });
  } finally {
    // Clear the progress promise
    loadOrgsInProgressPromise = null;
    // Process any new requests that may have been queued while we were loading
    if (loadOrgsQueue.length > 0) {
      // Use setTimeout to avoid potential stack overflow with recursive calls
      setTimeout(() => processLoadOrgsQueue(), 0);
    }
  }
}
