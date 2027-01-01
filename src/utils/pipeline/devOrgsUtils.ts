/*
Helpers of the development orgs shown in the DevOps Pipeline (developer sandboxes and scratch orgs
registered by sfdx-hardis, each with the major branch it targets).

sfdx-hardis is the only engine: it keeps the list in a dashboard of the git provider, tells which
orgs belong to the git user of the checkout and counts the Pull Requests each org misses. The
extension reads the answer of sf hardis:project:dev-org:list, keeps only the documented fields,
and builds the commands that edit the list. No vscode import, so it runs in the unit tests as is.
*/

import {
  asAnswerCount,
  asAnswerObjects,
  cleanAnswerText,
  failedCommandMessage,
} from "../cliAnswerUtils";
import { safeWebUrl } from "../doraReportUtils";
import { isOrgConnected, isSafeUsername } from "../orgConnectionUtils";
import type { SalesforceOrg } from "../orgUtils";

export const DEV_ORGS_DOC_URL =
  "https://sfdx-hardis.cloudity.com/salesforce-devops-dev-orgs/";

// Suffix of the node of a development org in the diagram (the click router of the webview reads it)
export const DEV_ORG_NODE_SUFFIX = "DevOrg";

export interface DevOrgPersonView {
  name: string;
  email: string;
}

export interface DevOrgCarriedPullRequestView {
  number: number;
  title: string;
  url: string;
}

export interface DevOrgPullRequestView {
  number: number;
  title: string;
  url: string;
  mergedAt: string;
  sourceBranch: string;
  // A Pull Request that only moves others (a major branch, a promotion)
  vehicle: boolean;
  // What a vehicle carries, null when sfdx-hardis does not know it
  carried: DevOrgCarriedPullRequestView[] | null;
}

export interface DevOrgBehindView {
  count: number;
  oldestMergedAt: string | null;
  oldestDays: number | null;
  computedAt: string;
  // Some missing Pull Requests are older than the lookback limit of sfdx-hardis
  cutOff: boolean;
  // Newest first
  pullRequests: DevOrgPullRequestView[];
}

// Everything the webview receives about a development org: the fields listed here and no other
export interface DevOrgView {
  orgId: string;
  orgType: string;
  name: string;
  alias: string | null;
  instanceUrl: string;
  expirationDate: string | null;
  targetBranch: string;
  owner: DevOrgPersonView | null;
  users: DevOrgPersonView[];
  featureBranches: Array<{ name: string; lastSeen: string }>;
  registeredAt: string;
  lastActivityAt: string;
  lastBackpromote: {
    date: string;
    parentBranch: string;
    pullRequest: number | null;
  } | null;
  // The default org of its target branch, for the whole team
  isDefault: boolean;
  // Null with a sfdx-hardis version that knows neither tags nor default orgs
  tags: string[] | null;
  isMine: boolean;
  stale: boolean;
  startDate: string;
  // Null until sfdx-hardis listed the Pull Requests merged into the target branch
  behind: DevOrgBehindView | null;
  // Node of the org in the diagram
  nodeName: string;
}

export interface DevOrgsView {
  enabled: boolean;
  dashboardUrl: string | null;
  staleDays: number;
  orgs: DevOrgView[];
  warnings: string[];
}

// noGitProvider: no token to read the dashboard of the git provider
// other: anything else, with the message of sfdx-hardis
export interface DevOrgsError {
  kind: "noGitProvider" | "other";
  message: string;
}

// What the Dev orgs view tells about its list. loading: never read yet, the answer is coming.
// failed: the last read failed. done: the list is the one drawn.
export type DevOrgsReadStatus = "loading" | "failed" | "done";

export type DevOrgsOutcome = { devOrgs: DevOrgsView } | { error: DevOrgsError };

// Whether this computer can use a development org: the username of its login, kept even when
// the login no longer works (Connect passes it so sfdx-hardis replaces it)
export interface DevOrgConnection {
  username: string | null;
  connected: boolean;
  // The login is the one of a scratch org: Connect never replaces it, a scratch org user rarely
  // has a password for a web login
  scratch: boolean;
}

// A login of the org list: its username, whether it is a scratch org, the status its Dev Hub gave
interface DevOrgLogin {
  username: string;
  scratch: boolean;
  status: string;
}

// What resolveDevOrgConnection reads, replaceable in tests
export interface DevOrgConnectionRunners {
  // The orgs authenticated on this computer, as listAllOrgs returns them
  listOrgs: (options: { useCache: boolean }) => Promise<any[]>;
  // The answer of sf org display --json for one username (its result)
  displayOrg: (username: string) => Promise<any>;
}

// What the Edit form of the details window asks sfdx-hardis to write
export interface DevOrgEditRequest {
  // The registered org to edit
  orgId?: string;
  // Or the login of the org to register
  username?: string;
  targetBranch: string;
  owner: string;
  users: string;
  // Both left out when sfdx-hardis knows neither tags nor default orgs
  isDefault?: boolean;
  tags?: string;
}

const MAX_ORGS = 300;
const MAX_ROWS = 300;
const MAX_TEXT_LENGTH = 300;
const MAX_ERROR_LENGTH = 2000;
// A Salesforce org id: 15 or 18 characters, starting with 00D
const ORG_ID_PATTERN = /^00D[A-Za-z0-9]{12}([A-Za-z0-9]{3})?$/;
const BRANCH_NAME_PATTERN = /^[\w./-]+$/;
// Characters some shell of the command runner (cmd.exe, bash, PowerShell) reads inside double
// quotes: a value holding one is refused, never escaped
const UNSAFE_QUOTED_VALUE = /["\\`$%!]/;

/**
 * The branches a development org can target: developmentBranch, then availableTargetBranches
 * (an entry can be "branch,description"). Each one once, in that order.
 */
export function devOrgTargetBranches(projectConfig: any): string[] {
  const branches: string[] = [];
  const candidates = [
    projectConfig?.developmentBranch,
    ...(Array.isArray(projectConfig?.availableTargetBranches)
      ? projectConfig.availableTargetBranches
      : []),
  ];
  for (const candidate of candidates) {
    const branch =
      typeof candidate === "string" ? candidate.split(",")[0].trim() : "";
    if (
      branch &&
      BRANCH_NAME_PATTERN.test(branch) &&
      !branches.includes(branch)
    ) {
      branches.push(branch);
    }
  }
  return branches;
}

/**
 * The tags the project allows on its orgs (devOrgsTags), empty when any tag is accepted. Read from
 * the project config, not from the last list: a tag added in the settings can be picked at once.
 */
export function devOrgsAllowedTags(projectConfig: any): string[] {
  const tags = sanitizeTags(projectConfig?.devOrgsTags) || [];
  return [...new Set(tags.map((tag) => tag.toLowerCase()))];
}

/**
 * Target branches the Edit form of an org offers and accepts: the target branches of the project,
 * or every major branch when the project declares none, and the branch the org targets now.
 */
export function devOrgEditBranches(
  targetBranches: string[],
  majorBranches: string[],
  currentTargetBranch?: string | null,
): string[] {
  const branches = (
    targetBranches.length > 0 ? targetBranches : majorBranches
  ).filter((branch) => typeof branch === "string" && branch !== "");
  if (
    currentTargetBranch &&
    majorBranches.includes(currentTargetBranch) &&
    !branches.includes(currentTargetBranch)
  ) {
    branches.push(currentTargetBranch);
  }
  return [...new Set(branches)];
}

/** False only when the project turned the list off (enableDevOrgsRegistry: false) */
export function isDevOrgsRegistryEnabled(projectConfig: any): boolean {
  return projectConfig?.enableDevOrgsRegistry !== false;
}

/**
 * What the Dev orgs view tells about its list. No list and no failure is a list still being read,
 * never a project without development orgs.
 */
export function devOrgsReadStatus(
  registryEnabled: boolean,
  hasList: boolean,
  hasFailed: boolean,
): DevOrgsReadStatus {
  if (!registryEnabled) {
    return "done";
  }
  if (hasFailed) {
    return "failed";
  }
  return hasList ? "done" : "loading";
}

/** Key of the last list kept for a workspace */
export function devOrgsCacheKey(workspaceRoot: string): string {
  return `dev-orgs:${workspaceRoot}`;
}

/**
 * The command the pipeline reads the list with. --refresh lists again the merged Pull Requests
 * from the git provider: only when the user asks for it, never on a load. The logins to the orgs
 * are not tested: the window of an org checks its own. Older sfdx-hardis versions never test them
 * and do not know that flag: skipConnectionCheck is false for them.
 */
export function buildDevOrgListCommand(
  refresh: boolean,
  skipConnectionCheck = true,
): string {
  return (
    "sf hardis:project:dev-org:list" +
    (refresh ? " --refresh" : "") +
    (skipConnectionCheck ? " --skip-connection-check" : "") +
    " --agent"
  );
}

/**
 * Node of a development org in the diagram, built from its org id. An org id starts with digits:
 * the "org" prefix keeps the node id a name for mermaid.
 */
export function devOrgNodeName(orgId: string): string {
  const sanitized = String(orgId || "")
    .replace(/[^a-zA-Z0-9_-]/g, "_")
    .replace(/_{2,}/g, "_")
    .replace(/^_+|_+$/g, "");
  return "org" + (sanitized || "unknown") + DEV_ORG_NODE_SUFFIX;
}

/** True for a Salesforce org id */
export function isSafeOrgId(value: unknown): value is string {
  return typeof value === "string" && ORG_ID_PATTERN.test(value);
}

/**
 * True when both ids are the same org: sfdx-hardis and sf org list may give the 15 or the 18
 * characters version of it.
 */
export function isSameOrgId(first: unknown, second: unknown): boolean {
  if (!isSafeOrgId(first) || !isSafeOrgId(second)) {
    return false;
  }
  return first.slice(0, 15) === second.slice(0, 15);
}

/**
 * The outcome of sf hardis:project:dev-org:list --json, as execSfdxJson parsed it.
 */
export function readDevOrgsOutcome(result: any): DevOrgsOutcome {
  const answer = result?.result;
  if (result?.status === 0 && answer && typeof answer === "object") {
    if (answer.devOrgs && typeof answer.devOrgs === "object") {
      return { devOrgs: sanitizeDevOrgs(answer.devOrgs) };
    }
    const message = cleanAnswerText(
      answer.errorMessage || answer.outputString,
      MAX_ERROR_LENGTH,
    );
    if (answer.errorKind === "noGitProvider") {
      return { error: { kind: "noGitProvider", message } };
    }
    return { error: { kind: "other", message } };
  }
  return {
    error: {
      kind: "other",
      message: failedCommandMessage(result, MAX_ERROR_LENGTH),
    },
  };
}

/**
 * The list with only the fields the pipeline draws, each one of the type it expects, and every
 * address that is not http(s) removed.
 */
export function sanitizeDevOrgs(devOrgs: any): DevOrgsView {
  return {
    enabled: devOrgs?.enabled !== false,
    dashboardUrl: safeWebUrl(devOrgs?.dashboardUrl) || null,
    staleDays: asAnswerCount(devOrgs?.staleDays),
    orgs: asAnswerObjects(devOrgs?.orgs, MAX_ORGS)
      .map(sanitizeDevOrg)
      .filter((org): org is DevOrgView => org !== null),
    warnings: (Array.isArray(devOrgs?.warnings) ? devOrgs.warnings : [])
      .map((warning: unknown) => cleanText(warning, MAX_ERROR_LENGTH))
      .filter((warning: string) => warning !== "")
      .slice(0, 20),
  };
}

/**
 * The list once sf hardis:project:dev-org:register saved an org, so that the pipeline shows it at
 * once: reading the list again takes several seconds.
 * @param entry the org as the command answered it (devOrg). It tells since when the org is a
 * default one, not whether a more recent one replaced it: only what was asked tells it
 * @param isDefaultAsked what the form asked for, undefined when it did not change
 */
export function applySavedDevOrg(
  devOrgs: DevOrgsView,
  entry: any,
  isDefaultAsked?: boolean,
): DevOrgsView {
  const previous = devOrgs.orgs.find((org) =>
    isSameOrgId(org.orgId, entry?.orgId),
  );
  if (!previous) {
    return devOrgs;
  }
  const isMoved = entry.targetBranch !== previous.targetBranch;
  const isDefault =
    !!entry.defaultSince &&
    (isDefaultAsked === true || (previous.isDefault && !isMoved));
  const saved = {
    ...previous,
    targetBranch: entry.targetBranch,
    owner: entry.owner,
    users: entry.users,
    // Null with a sfdx-hardis version that knows no tags
    tags: Array.isArray(entry.tags) ? entry.tags : previous.tags,
    isDefault,
    // The Pull Requests it misses are those of its target branch
    behind: isMoved ? null : previous.behind,
  };
  return sanitizeDevOrgs({
    ...devOrgs,
    orgs: devOrgs.orgs.map((org) => {
      if (org === previous) {
        return saved;
      }
      // One default org by target branch
      return isDefault && org.targetBranch === saved.targetBranch
        ? { ...org, isDefault: false }
        : org;
    }),
  });
}

/** The list once sf hardis:project:dev-org:register added an org to it */
export function withRegisteredDevOrg(
  devOrgs: DevOrgsView,
  entry: any,
  isDefaultAsked?: boolean,
): DevOrgsView {
  const isKnown = devOrgs.orgs.some((org) =>
    isSameOrgId(org.orgId, entry?.orgId),
  );
  return applySavedDevOrg(
    isKnown
      ? devOrgs
      : sanitizeDevOrgs({
          ...devOrgs,
          orgs: [...devOrgs.orgs, { ...entry, isDefault: false, behind: null }],
        }),
    entry,
    isDefaultAsked,
  );
}

/** The logins of this computer that can be registered: no production org, none already in the list */
export function selectOrgsToRegister(
  orgs: SalesforceOrg[],
  registered: Array<Pick<DevOrgView, "orgId">>,
): Array<{ username: string; alias: string }> {
  return orgs
    .filter(
      (org) =>
        org.orgType !== "production" &&
        isSafeUsername(org.username) &&
        !registered.some((devOrg) => isSameOrgId(devOrg.orgId, org.orgId)),
    )
    .map((org) => ({
      username: String(org.username),
      alias: cleanText(org.alias, MAX_TEXT_LENGTH),
    }));
}

/** The list once sf hardis:project:dev-org:remove removed an org */
export function withoutDevOrg(
  devOrgs: DevOrgsView,
  orgId: string,
): DevOrgsView {
  return {
    ...devOrgs,
    orgs: devOrgs.orgs.filter((org) => !isSameOrgId(org.orgId, orgId)),
  };
}

/**
 * The command the form of the details window runs, to edit an org or to register one. Throws with the reason when a value
 * cannot be passed on a command line.
 * @param request what the form holds
 * @param majorBranches the major branches of the pipeline: the only target branches offered
 */
export function buildDevOrgRegisterCommand(
  request: DevOrgEditRequest,
  majorBranches: string[],
): string {
  const isRegistering = !request?.orgId && !!request?.username;
  if (
    isRegistering
      ? !isSafeUsername(request.username)
      : !isSafeOrgId(request?.orgId)
  ) {
    throw new Error("invalidOrgId");
  }
  const targetBranch = String(request?.targetBranch || "").trim();
  if (
    !BRANCH_NAME_PATTERN.test(targetBranch) ||
    !majorBranches.includes(targetBranch)
  ) {
    throw new Error("invalidTargetBranch");
  }
  const owner = normalizePersonText(request?.owner);
  const users = normalizePersonText(request?.users);
  const tags = normalizePersonText(request?.tags);
  if (![owner, users, tags].every(isSafeQuotedValue)) {
    throw new Error("invalidCharacters");
  }
  const parts = [
    "sf hardis:project:dev-org:register",
    isRegistering
      ? `--target-org "${request.username}"`
      : `--org-id ${request.orgId}`,
    `--target-branch ${targetBranch}`,
  ];
  // No owner keeps the registered one: an empty value is dropped by some shells, the flag
  // would then swallow the next one
  if (owner !== "") {
    parts.push(`--owner "${owner}"`);
  }
  // Users replace the registered ones. A lone comma is a list of nobody that every shell keeps.
  // Not when registering: the org can be in the list already, with users this computer has not read
  if (users !== "" || !isRegistering) {
    parts.push(`--users "${users !== "" ? users : ","}"`);
  }
  if (typeof request.isDefault === "boolean") {
    parts.push(request.isDefault ? "--default" : "--no-default");
  }
  if (typeof request.tags === "string") {
    parts.push(`--tags "${tags !== "" ? tags : ","}"`);
  }
  parts.push("--agent");
  return parts.join(" ");
}

/** The command the Remove button of the details window runs */
export function buildDevOrgRemoveCommand(orgId: string): string {
  if (!isSafeOrgId(orgId)) {
    throw new Error("invalidOrgId");
  }
  return `sf hardis:project:dev-org:remove --org-id ${orgId} --agent`;
}

/**
 * True for a command that changes the list: registering, editing or removing an org. The
 * pipeline reads the list again when one of them ends.
 */
export function isDevOrgsChangeCommand(command: unknown): boolean {
  return (
    typeof command === "string" &&
    /(^|\s)hardis:(project:dev-org:(register|remove)|work:(new|save|backpromote)|org:create)(\s|$)/.test(
      command,
    )
  );
}

/**
 * Whether this computer has a working login to a development org: the logins of its org id, from
 * the cached org list, then from an uncached one when none of them works (a login made in a
 * terminal is not in the cache). Each login is checked once, until one works.
 * @returns the first working login, else the first login with connected false, else no username
 */
export async function resolveDevOrgConnection(
  orgId: unknown,
  runners: DevOrgConnectionRunners,
): Promise<DevOrgConnection> {
  if (!isSafeOrgId(orgId)) {
    return { username: null, connected: false, scratch: false };
  }
  const checked = new Set<string>();
  let firstLogin: DevOrgLogin | null = null;
  for (const useCache of [true, false]) {
    for (const login of await listDevOrgLogins(orgId, runners, useCache)) {
      if (checked.has(login.username)) {
        continue;
      }
      checked.add(login.username);
      firstLogin = firstLogin || login;
      if (await isWorkingLogin(login, runners)) {
        return {
          username: login.username,
          connected: true,
          scratch: login.scratch,
        };
      }
    }
  }
  return {
    username: firstLogin?.username || null,
    connected: false,
    scratch: firstLogin?.scratch === true,
  };
}

function sanitizeDevOrg(org: any): DevOrgView | null {
  if (!isSafeOrgId(org?.orgId)) {
    return null;
  }
  const targetBranch = cleanText(org?.targetBranch);
  return {
    orgId: org.orgId,
    orgType: ["sandbox", "scratch", "developer"].includes(org?.orgType)
      ? org.orgType
      : "sandbox",
    name: cleanText(org?.name) || org.orgId,
    alias: cleanText(org?.alias) || null,
    instanceUrl: safeWebUrl(org?.instanceUrl),
    expirationDate: cleanText(org?.expirationDate, 50) || null,
    targetBranch,
    owner: sanitizePerson(org?.owner),
    users: asAnswerObjects(org?.users, MAX_ROWS)
      .map(sanitizePerson)
      .filter((person): person is DevOrgPersonView => person !== null),
    featureBranches: asAnswerObjects(org?.featureBranches, MAX_ROWS)
      .map((branch) => ({
        name: cleanText(branch.name),
        lastSeen: cleanText(branch.lastSeen, 50),
      }))
      .filter((branch) => branch.name !== ""),
    registeredAt: cleanText(org?.registeredAt, 50),
    lastActivityAt: cleanText(org?.lastActivityAt, 50),
    lastBackpromote:
      org?.lastBackpromote && typeof org.lastBackpromote === "object"
        ? {
            date: cleanText(org.lastBackpromote.date, 50),
            parentBranch: cleanText(org.lastBackpromote.parentBranch),
            pullRequest: positiveNumber(org.lastBackpromote.pullRequest),
          }
        : null,
    isDefault: org?.isDefault === true,
    tags: sanitizeTags(org?.tags),
    isMine: org?.isMine === true,
    stale: org?.stale === true,
    startDate: cleanText(org?.startDate, 50),
    behind: sanitizeBehind(org?.behind),
    nodeName: devOrgNodeName(org.orgId),
  };
}

function sanitizeBehind(behind: any): DevOrgBehindView | null {
  if (!behind || typeof behind !== "object") {
    return null;
  }
  const pullRequests = asAnswerObjects(behind.pullRequests, MAX_ROWS)
    .map((pullRequest) => ({
      number: positiveNumber(pullRequest.number) || 0,
      title: cleanText(pullRequest.title),
      url: safeWebUrl(pullRequest.url),
      mergedAt: cleanText(pullRequest.mergedAt, 50),
      sourceBranch: cleanText(pullRequest.sourceBranch),
      vehicle: pullRequest.vehicle === true,
      carried: Array.isArray(pullRequest.carried)
        ? asAnswerObjects(pullRequest.carried, MAX_ROWS).map((carried) => ({
            number: positiveNumber(carried.number) || 0,
            title: cleanText(carried.title),
            url: safeWebUrl(carried.url),
          }))
        : null,
    }))
    // Newest first, whatever the order of the answer
    .sort((a, b) => b.mergedAt.localeCompare(a.mergedAt));
  return {
    count: asAnswerCount(behind.count),
    oldestMergedAt: cleanText(behind.oldestMergedAt, 50) || null,
    oldestDays:
      typeof behind.oldestDays === "number" &&
      Number.isFinite(behind.oldestDays)
        ? behind.oldestDays
        : null,
    computedAt: cleanText(behind.computedAt, 50),
    cutOff: behind.cutOff === true,
    pullRequests,
  };
}

function sanitizePerson(person: any): DevOrgPersonView | null {
  if (!person || typeof person !== "object") {
    return null;
  }
  const email = cleanText(person.email);
  if (email === "") {
    return null;
  }
  return { name: cleanText(person.name) || email, email };
}

// Null when the answer has no list of tags: it comes from an older sfdx-hardis
function sanitizeTags(tags: unknown): string[] | null {
  return Array.isArray(tags)
    ? tags
        .slice(0, MAX_ROWS)
        .map((tag: unknown) => cleanText(tag, 50))
        .filter((tag: string) => tag !== "")
    : null;
}

// The text of an owner, users or tags field on one line, separators kept
function normalizePersonText(value: unknown): string {
  return String(value ?? "")
    .replace(/[\r\n]+/g, ",")
    .replace(/\s+/g, " ")
    .trim();
}

function isSafeQuotedValue(value: string): boolean {
  // The command runner refuses any command line chaining others
  if (
    UNSAFE_QUOTED_VALUE.test(value) ||
    value.includes("&&") ||
    value.includes("||")
  ) {
    return false;
  }
  for (let i = 0; i < value.length; i++) {
    if (value.charCodeAt(i) < 32) {
      return false;
    }
  }
  return true;
}

function positiveNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value > 0
    ? value
    : null;
}

function cleanText(
  value: unknown,
  maxLength: number = MAX_TEXT_LENGTH,
): string {
  return cleanAnswerText(value, maxLength);
}

// The logins of an org id, each once, in the order of the org list
async function listDevOrgLogins(
  orgId: string,
  runners: DevOrgConnectionRunners,
  useCache: boolean,
): Promise<DevOrgLogin[]> {
  let orgs: any[];
  try {
    orgs = (await runners.listOrgs({ useCache })) || [];
  } catch {
    return [];
  }
  const logins: DevOrgLogin[] = [];
  for (const org of orgs) {
    const username = typeof org?.username === "string" ? org.username : "";
    if (
      isSafeUsername(username) &&
      isSameOrgId(org?.orgId, orgId) &&
      !logins.some((login) => login.username === username)
    ) {
      logins.push({
        username,
        scratch: org?.orgType === "scratch" || org?.isScratch === true,
        status: typeof org?.status === "string" ? org.status : "",
      });
    }
  }
  return logins;
}

/**
 * A login works when sf org display connects with it (the rule of isOrgConnected). A scratch org is
 * not probed, like sf org display does not: its Dev Hub status decides, and a scratch org whose Dev
 * Hub could not be asked keeps its login, so a working login is never offered to Connect.
 */
async function isWorkingLogin(
  login: DevOrgLogin,
  runners: DevOrgConnectionRunners,
): Promise<boolean> {
  if (login.scratch) {
    return login.status === "" || isOrgConnected({ status: login.status });
  }
  let org: any;
  try {
    org = await runners.displayOrg(login.username);
  } catch {
    return false;
  }
  if (org?.devHubId && !org?.status) {
    // A scratch org the org list did not tell apart, whose Dev Hub could not be asked
    return true;
  }
  return isOrgConnected(org);
}
