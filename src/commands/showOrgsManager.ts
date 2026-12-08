import * as vscode from "vscode";
import { LwcPanelManager } from "../lwc-panel-manager";
import { Commands } from "../commands";
import { execSfdxJson } from "../utils";
import { Logger } from "../logger";
import {
  assignOrgsToGroup,
  createOrgGroup,
  decorateOrgsWithGroups,
  deleteOrgGroup,
  normalizeUsername,
  OrgGroupsState,
  pruneOrgGroupAssignments,
  readOrgGroupsState,
  renameOrgGroup,
  reorderOrgGroups,
  setOrgGroupCollapsed,
  suggestOrgGroups,
  validateOrgGroupName,
  writeOrgGroupsState,
} from "../utils/orgGroupsUtils";
import { listAllOrgs, SalesforceOrg } from "../utils/orgUtils";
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

        // Track the last requested 'all' flag so it persists between operations
        let currentAllFlag = false;

        // Two-phase load: the rows appear without probing each org's
        // connection (badge = "Checking..."), then the connection status of
        // every org is probed and the rows are refreshed in place.
        const loadAndPushOrgs = async (
          all: boolean,
          forceReload: boolean,
        ): Promise<void> => {
          const sequence = ++loadSequence;
          panel.sendInitializationData({ loading: true });
          try {
            const pendingOrgs = await loadOrgsWithProgress(
              all,
              forceReload,
              true,
            );
            if (sequence !== loadSequence) {
              return;
            }
            // Rows are decorated with their group before BOTH pushes, so the
            // phase-1 rows land in their section immediately
            knownOrgs = pendingOrgs;
            panel.sendInitializationData({
              orgs: decorateOrgsWithGroups(pendingOrgs, readOrgGroupsState()),
              loading: false,
              orgGroups: readOrgGroupsState(),
            });
            const completeOrgs = await loadOrgsWithProgress(all, forceReload);
            if (sequence !== loadSequence) {
              return;
            }
            orgs = completeOrgs;
            knownOrgs = completeOrgs;
            panel.sendInitializationData({
              orgs: decorateOrgsWithGroups(orgs, readOrgGroupsState()),
              loading: false,
              orgGroups: readOrgGroupsState(),
            });
          } catch (error) {
            if (sequence === loadSequence) {
              panel.sendInitializationData({ loading: false });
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
          panel.mergeInitializationData({
            orgGroups: state,
            orgs: decorateOrgsWithGroups(knownOrgs, state),
          });
          panel.sendMessage({
            type: "orgGroupsUpdated",
            data: { orgGroups: state },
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
            // The UI test harness cannot click a native dialog; deleting a
            // group is reversible (it only ungroups), so the harness flag the
            // provider mocks key on skips the confirmation there
            const confirm =
              process.env.VSCODE_SFDX_HARDIS_UI_TEST === "true"
                ? t("yesLabel")
                : await vscode.window.showWarningMessage(
                    t("orgGroupDeleteConfirm", { group: name, count: count }),
                    {},
                    t("yesLabel"),
                    t("noLabel"),
                  );
            if (confirm !== t("yesLabel")) {
              return;
            }
            // Deleting a group only drops its assignments: never an org logout
            if (await pushGroups(deleteOrgGroup(state, name))) {
              vscode.window.showInformationMessage(
                t("orgGroupDeleted", { group: name }),
              );
            }
          } else if (type === "assignOrgsToGroup") {
            const usernames = knownUsernamesOf(data?.usernames);
            if (usernames.length === 0) {
              Logger.log("Org group assignment refused: no known username");
              return;
            }
            const group =
              data?.group === null || data?.group === ""
                ? null
                : typeof data?.group === "string"
                  ? data.group
                  : undefined;
            if (group === undefined) {
              return;
            }
            const state = readOrgGroupsState();
            if (
              group !== null &&
              !state.groups.some((groupDef) => groupDef.name === group)
            ) {
              // Groups are only ever created through createOrgGroup or the
              // suggestions: a stale panel must not resurrect a deleted one
              Logger.log("Org group assignment refused: unknown group");
              return;
            }
            if (await pushGroups(assignOrgsToGroup(state, usernames, group))) {
              vscode.window.showInformationMessage(
                t("orgGroupAssigned", {
                  count: usernames.length,
                  group: group || t("orgGroupUngrouped"),
                }),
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
          } else if (type === "suggestOrgGroups") {
            const suggestions = suggestOrgGroups(
              knownOrgs,
              readOrgGroupsState(),
            );
            if (suggestions.length === 0) {
              vscode.window.showInformationMessage(t("orgGroupNoSuggestions"));
              return;
            }
            const state = readOrgGroupsState();
            const ungroupedCount = knownOrgs.filter(
              (org) =>
                org.username &&
                !state.assignments[normalizeUsername(org.username)],
            ).length;
            panel.sendMessage({
              type: "orgGroupSuggestions",
              data: { suggestions: suggestions, ungroupedCount: ungroupedCount },
            });
          } else if (type === "applyOrgGroupSuggestions") {
            const entries = Array.isArray(data?.suggestions)
              ? data.suggestions
              : [];
            let state = readOrgGroupsState();
            let assignedCount = 0;
            for (const entry of entries) {
              const group =
                typeof entry?.group === "string" ? entry.group.trim() : "";
              const usernames = knownUsernamesOf(entry?.usernames);
              if (!group || usernames.length === 0) {
                continue;
              }
              const existing = state.groups.find(
                (groupDef) =>
                  groupDef.name.toLowerCase() === group.toLowerCase(),
              );
              let targetName = existing?.name || "";
              if (!existing) {
                if (
                  validateOrgGroupName(
                    group,
                    state.groups.map((groupDef) => groupDef.name),
                  )
                ) {
                  continue;
                }
                state = createOrgGroup(state, group);
                targetName = group;
              }
              state = assignOrgsToGroup(state, usernames, targetName);
              assignedCount += usernames.length;
            }
            if (assignedCount === 0) {
              return;
            }
            // One write for the whole application of the suggestions
            if (await pushGroups(state)) {
              vscode.window.showInformationMessage(
                t("orgGroupAssigned", {
                  count: assignedCount,
                  group: entries
                    .map((entry: any) => entry?.group)
                    .filter(Boolean)
                    .join(", "),
                }),
              );
            }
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
