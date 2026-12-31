// jscpd:ignore-start
import * as vscode from "vscode";
import { PROVIDER_BATCH_PROFILES } from "../concurrency";
import { TicketProvider } from "./ticketProvider";
import { Ticket, TicketProviderName } from "./types";
import { Logger } from "../../logger";
import { getConfig } from "../pipeline/sfdxHardisConfig";
import { SecretsManager } from "../secretsManager";
import { PROVIDER_ENV_VAR_NAMES } from "../envFileCredentials";
import { getJson, HttpError } from "../httpUtils";
import { t } from "../../i18n/i18n";
import { showAuthFailureGuidance } from "../providerCredentials";
// jscpd:ignore-end

/**
 * Record number prefix -> ServiceNow table, mirroring the mapping of the
 * sfdx-hardis CLI connector. A ServiceNow record number carries its table, so
 * the number alone is enough to know where to read it.
 */
const SERVICENOW_TABLE_BY_PREFIX: Record<string, string> = {
  INC: "incident",
  PRB: "problem",
  CHG: "change_request",
  RITM: "sc_req_item",
  REQ: "sc_request",
  SCTASK: "sc_task",
  TASK: "task",
  DMND: "dmn_demand",
  STRY: "rm_story",
  STORY: "rm_story",
  ENHC: "rm_enhancement",
  KB: "kb_knowledge",
};

/**
 * Prefixes scanned by default in commit messages, branch names and Pull Requests.
 *
 * Deliberately narrower than the mapping above: TASK, REQ, STORY and KB are ordinary words
 * followed by digits, and what is collected here gets a work note written on it by the CLI at
 * the next deployment, so a coincidence must not be enough. A project working in those tables
 * declares them in serviceNowTablePrefixes, which also opts them into scanning.
 */
const SERVICENOW_DEFAULT_SCAN_PREFIXES = [
  "INC",
  "PRB",
  "CHG",
  "RITM",
  "SCTASK",
  "DMND",
  "STRY",
  "ENHC",
];

// Names of the CI/CD variables of the CLI connector, so a developer who already
// exported them in their shell is connected without entering anything. The secret
// storage holds the URL under its name, and the user name and the password under
// one key per instance (see credentialKey). Versions up to 8.26.1 stored these two
// under the bare names: they belong to the instance of the stored URL.
const SERVICENOW_URL_KEY = "SERVICENOW_URL";
const SERVICENOW_USERNAME_KEY = "SERVICENOW_USERNAME";
const SERVICENOW_PASSWORD_KEY = "SERVICENOW_PASSWORD";

const SERVICENOW_DOC_URL =
  "https://sfdx-hardis.cloudity.com/salesforce-devops-setup-integration-servicenow/";

/**
 * Value of a setting the CLI connector reads with `getEnvVar(name) || config?.property`.
 *
 * Keeping that order matters: a developer who exported SERVICENOW_TICKET_REGEX or
 * SERVICENOW_TABLE_PREFIXES for `sf hardis` would otherwise see the extension collect
 * different records than the commands it launches on the same project.
 */
function envOrConfig(envVarName: string, configValue: any): string {
  const fromEnv = (process.env[envVarName] || "").trim();
  return fromEnv || (configValue ? String(configValue) : "");
}

const REQUEST_TIMEOUT_MS = 30000;
// The credential check runs on every pipeline load, so it gives up sooner than
// a record read: an unreachable instance must not hold the panel back
const CHECK_TIMEOUT_MS = 10000;

/**
 * Where the instance URL comes from: the SERVICENOW_URL variable (process or .env
 * file), serviceNowUrl of .sfdx-hardis.yml, the copy stored by an earlier Connect,
 * or the user during this login.
 */
type InstanceUrlSource = "environment" | "config" | "storage" | "typed";

export class ServiceNowProvider extends TicketProvider {
  static readonly providerName: TicketProviderName = "SERVICENOW";
  static readonly providerLabel = "ServiceNow";

  private instanceUrl: string = "";
  private user: string = "";
  private password: string = "";
  // The instance URL came from serviceNowUrl of .sfdx-hardis.yml: it is read again
  // from the configuration, so an edit in Pipeline Settings is seen without a reload
  private instanceUrlFromConfig: boolean = false;
  // The explicit Disconnect flag, read once: a provider whose credentials were
  // refused would otherwise read the OS keychain for every Pull Request
  private explicitlyDisconnected: boolean | null = null;

  constructor() {
    super();
    this.providerName = "SERVICENOW";
  }

  /** SERVICENOW_URL may be a bare instance host or a full URL, with or without a trailing slash */
  static completeInstanceUrl(rawUrl: string): string {
    const raw = (rawUrl || "").trim();
    if (!raw) {
      return "";
    }
    // Same test as the CLI: a host starting with "http" is still a bare host
    const withScheme = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
    return withScheme.replace(/\/+$/, "");
  }

  /**
   * The instance stored credentials belong to: scheme, host and port. Empty for
   * anything but https, where a stored password is never sent.
   */
  static credentialOrigin(instanceUrl: string): string {
    try {
      const url = new URL(instanceUrl);
      return url.protocol === "https:" ? url.origin : "";
    } catch {
      return "";
    }
  }

  /**
   * Link to a record: the form of its table, opened by sys_id when the record
   * has been read, by number otherwise.
   *
   * The plain `<table>.do` form works on the classic UI and on the Next
   * Experience, which wraps it in its own frame. A `nav_to.do?uri=` link does
   * not: the Next Experience rewrites it and encodes the `?` of the inner URL
   * twice, so the frame answers "page not found". The query is encoded once:
   * ServiceNow decodes `number%3D...` itself, and encoding it again would send
   * the same literal `%3D` to the frame.
   */
  static recordUrl(
    instanceUrl: string,
    table: string,
    record: { sysId?: string; number?: string },
  ): string {
    const base = ServiceNowProvider.completeInstanceUrl(instanceUrl);
    if (!base || !table) {
      return "";
    }
    if (record.sysId) {
      return `${base}/${table}.do?sys_id=${encodeURIComponent(record.sysId)}`;
    }
    if (record.number) {
      return `${base}/${table}.do?sysparm_query=${encodeURIComponent(`number=${record.number}`)}`;
    }
    return "";
  }

  /**
   * Record number prefix -> table, with the tables declared by the project merged in.
   *
   * serviceNowTablePrefixes takes the form `PREFIX:table,PREFIX:table`, so the tables
   * of a scoped application (`STRY:x_acme_story`) are reachable without a code change.
   * A prefix declared there overrides the built-in mapping of the same name.
   */
  static prefixTableMap(config: any = {}): Record<string, string> {
    return {
      ...SERVICENOW_TABLE_BY_PREFIX,
      ...ServiceNowProvider.declaredPrefixTables(config),
    };
  }

  /** Only what the project itself declared, which is also what it opts into scanning */
  private static declaredPrefixTables(
    config: any = {},
  ): Record<string, string> {
    const declared: Record<string, string> = {};
    const raw = envOrConfig(
      "SERVICENOW_TABLE_PREFIXES",
      config?.serviceNowTablePrefixes,
    );
    for (const entry of String(raw).split(",")) {
      const [prefix, table] = entry
        .split(":")
        .map((part) => (part || "").trim());
      if (prefix && table) {
        declared[prefix.toUpperCase()] = table;
      }
    }
    return declared;
  }

  /**
   * The prefixes scanned automatically: the safe defaults, plus every prefix the
   * project declared. A prefix is scanned because it was declared, not because it
   * is unknown: `TASK:task` is a project saying it works in that table.
   */
  static scanPrefixes(config: any = {}): string[] {
    return [
      ...new Set([
        ...SERVICENOW_DEFAULT_SCAN_PREFIXES,
        ...Object.keys(ServiceNowProvider.declaredPrefixTables(config)),
      ]),
    ];
  }

  /** A prefix comes from user configuration, so it cannot be dropped into a regex as it is */
  private static escapeRegex(value: string): string {
    return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }

  /**
   * Regex source matching the scanned prefixes. The whole record number is capture
   * group 1, the convention a project writing its own serviceNowTicketRegex has to
   * follow.
   */
  static numberRegexSource(config: any = {}): string {
    // Longest prefix first, so SCTASK is not consumed as the shorter TASK
    const prefixes = ServiceNowProvider.scanPrefixes(config)
      .sort((a, b) => b.length - a.length)
      .map((prefix) => ServiceNowProvider.escapeRegex(prefix));
    return `\\b((?:${prefixes.join("|")})[0-9]{4,})\\b`;
  }

  /**
   * Table a record number belongs to, or null when its prefix is not mapped.
   *
   * The prefix is read from the mapping itself rather than from a character
   * class: `SN2:x_sn_story` and `A.B:x_other` are prefixes a project may declare,
   * and a fixed `[A-Z_]+` would scan their numbers without ever resolving them,
   * making the setting look like it does nothing. Longest prefix first, so SCTASK
   * is not resolved as the shorter TASK.
   */
  static tableOfTicketId(ticketId: string, config: any = {}): string | null {
    const number = (ticketId || "").trim().toUpperCase();
    const map = ServiceNowProvider.prefixTableMap(config);
    const prefix = Object.keys(map)
      .sort((a, b) => b.length - a.length)
      .find(
        (candidate) =>
          number.startsWith(candidate) &&
          /^[0-9]{4,}$/.test(number.slice(candidate.length)),
      );
    return prefix ? map[prefix] : null;
  }

  async getTicketingWebUrl(): Promise<string | null> {
    return (await this.currentInstanceUrl()) || null;
  }

  /**
   * Reads the instance URL and its credentials into the instance.
   *
   * They are only complete together to connect: the CLI connector calls the API on
   * the same three values. The instance URL alone is enough to link the record
   * numbers, see getTicketsFromString().
   */
  private async loadStoredCredentials(): Promise<boolean> {
    const { url, source } = await this.readInstanceUrl();
    const credentials = await this.readCredentials(url);
    // In one go: the credentials must never sit next to the URL of another instance
    Object.assign(this, credentials, {
      instanceUrl: url,
      instanceUrlFromConfig: source === "config",
    });
    return Boolean(this.instanceUrl && this.user && this.password);
  }

  async initializeConnection(): Promise<boolean | null> {
    if (!(await this.loadStoredCredentials())) {
      Logger.log(
        "ServiceNow instance URL, user name or password is missing: not connected",
      );
      return false;
    }
    return (await this.checkCredentials()) === "accepted";
  }

  /**
   * Asks for the user name and the password of the ServiceNow integration user,
   * then validates them. The instance URL is only asked when it is unknown, or when
   * the login fails on a URL whose only source is the copy stored by an earlier
   * Connect: the user has no other place to correct that one.
   *
   * ServiceNow has no token creation page to open, so the guided modal of
   * promptForToken() would have nothing to offer: the values are asked in a row
   * instead, the user name pre-filled with what is already stored.
   */
  async authenticate(): Promise<boolean | null> {
    let { url, source } = await this.readInstanceUrl();
    let urlPrompt = t("enterServiceNowUrl");
    let user = "";
    for (;;) {
      if (source === null) {
        url = ServiceNowProvider.completeInstanceUrl(
          (await vscode.window.showInputBox({
            prompt: urlPrompt,
            placeHolder: t("serviceNowUrlPlaceholder"),
            value: url,
            ignoreFocusOut: true,
          })) || "",
        );
        if (!url) {
          return null;
        }
        source = "typed";
      }
      if (/^http:/i.test(url)) {
        // The password would travel in clear text: it is not even asked
        if (source === "config" || source === "environment") {
          await this.showLoginFailure(url, "insecure", source);
          return false;
        }
        urlPrompt = `${t("serviceNowHttpsRequired")} ${t("enterServiceNowUrl")}`;
        source = null;
        continue;
      }
      // The user must see which instance receives the password: the parsed host, as
      // the text of a URL can name another one before an @
      const host =
        ServiceNowProvider.credentialOrigin(url).replace("https://", "") || url;
      const title = `ServiceNow - ${host}`;
      user =
        (await vscode.window.showInputBox({
          title,
          prompt: t("enterServiceNowUsername"),
          placeHolder: t("usernamePlaceholder"),
          value: user || (await this.readCredentials(url)).user,
          ignoreFocusOut: true,
        })) || "";
      if (!user) {
        return null;
      }
      const password = await vscode.window.showInputBox({
        title,
        prompt: t("enterServiceNowPassword"),
        ignoreFocusOut: true,
        password: true,
      });
      if (!password) {
        return null;
      }
      const previous = {
        instanceUrl: this.instanceUrl,
        instanceUrlFromConfig: this.instanceUrlFromConfig,
        user: this.user,
        password: this.password,
      };
      this.instanceUrl = url;
      this.instanceUrlFromConfig = source === "config";
      this.user = user;
      this.password = password;
      const check = await this.checkCredentials();
      if (check === "accepted") {
        await this.storeCredentials(url, source, user, password);
        return true;
      }
      // Nothing was stored, so the rejected values must not survive in the cached
      // provider either: the "Open ServiceNow" action reads the instance URL
      Object.assign(this, previous);
      if (source !== "storage") {
        await this.showLoginFailure(host, check, source);
        return false;
      }
      urlPrompt = `${t("authenticationFailed", { provider: `ServiceNow (${host})` })} ${t("enterServiceNowUrl")}`;
      source = null;
    }
  }

  /**
   * Variables given to the commands launched by the extension: the URL the provider
   * uses, because sfdx-hardis versions that do not know serviceNowUrl only read it
   * from SERVICENOW_URL, and the credentials of that instance. Nothing when the
   * provider is not connected to it.
   */
  async getCommandEnvVars(): Promise<Record<string, string>> {
    const url = await this.currentInstanceUrl();
    if (!url || !this.isAuthenticated) {
      return {};
    }
    const env: Record<string, string> = { [SERVICENOW_URL_KEY]: url };
    const { user, password } = await this.readCredentials(url);
    if (user) {
      env[SERVICENOW_USERNAME_KEY] = user;
    }
    if (password) {
      env[SERVICENOW_PASSWORD_KEY] = password;
    }
    return env;
  }

  async disconnect(): Promise<void> {
    // The connected instance, and the one of the configuration if it just changed
    const origins = [this.instanceUrl, await this.currentInstanceUrl()]
      .map((url) => ServiceNowProvider.credentialOrigin(url))
      .filter((origin) => origin !== "");
    for (const key of [
      SERVICENOW_URL_KEY,
      SERVICENOW_USERNAME_KEY,
      SERVICENOW_PASSWORD_KEY,
      ...origins.flatMap((origin) => [
        this.credentialKey(origin, SERVICENOW_USERNAME_KEY),
        this.credentialKey(origin, SERVICENOW_PASSWORD_KEY),
      ]),
    ]) {
      try {
        await SecretsManager.deleteSecret(key);
      } catch {
        // Ignore errors for non-existent keys
      }
    }
    await this.markDisconnected();
    this.explicitlyDisconnected = true;
    this.isAuthenticated = false;
    this.instanceUrl = "";
    this.instanceUrlFromConfig = false;
    this.user = "";
    this.password = "";
    Logger.log("Disconnected from ServiceNow");
  }

  /**
   * Stores the credentials an instance just accepted, for that instance only. The
   * URL is only stored when the user typed it: a copy of serviceNowUrl or
   * SERVICENOW_URL would outlive their next edit.
   */
  private async storeCredentials(
    url: string,
    urlSource: InstanceUrlSource,
    user: string,
    password: string,
  ): Promise<void> {
    // Before the stored URL changes: it is what tells whose credentials these are
    await this.migrateUnboundCredentials();
    const origin = ServiceNowProvider.credentialOrigin(url);
    await SecretsManager.setSecret(
      this.credentialKey(origin, SERVICENOW_USERNAME_KEY),
      user,
    );
    await SecretsManager.setSecret(
      this.credentialKey(origin, SERVICENOW_PASSWORD_KEY),
      password,
    );
    if (urlSource === "typed") {
      await SecretsManager.setSecret(SERVICENOW_URL_KEY, url);
    } else if (urlSource === "config" && (await this.readStoredUrl())) {
      // Copy left by an earlier Connect
      await SecretsManager.deleteSecret(SERVICENOW_URL_KEY);
    }
    this.explicitlyDisconnected = false;
  }

  /** Moves the credentials of versions up to 8.26.1 under the key of their instance */
  private async migrateUnboundCredentials(): Promise<void> {
    const origin = ServiceNowProvider.credentialOrigin(
      await this.readStoredUrl(),
    );
    for (const name of [SERVICENOW_USERNAME_KEY, SERVICENOW_PASSWORD_KEY]) {
      const value = await this.readStored(name);
      if (!value) {
        continue;
      }
      if (origin) {
        await SecretsManager.setSecret(this.credentialKey(origin, name), value);
      }
      await SecretsManager.deleteSecret(name);
    }
  }

  /** The only message of a failed login: it says where the URL can be corrected */
  private async showLoginFailure(
    host: string,
    check: "refused" | "unreachable" | "insecure",
    urlSource: InstanceUrlSource,
  ): Promise<void> {
    this.loginFailureShown = true;
    const providerName = `ServiceNow (${host})`;
    let guidance = {
      refused: t("serviceNowAuthInfo"),
      unreachable: t("serviceNowInstanceUnreachable"),
      insecure: t("serviceNowHttpsRequired"),
    }[check];
    if (urlSource === "config") {
      this.openPipelineSettingsOn(
        `${t("authenticationFailed", { provider: providerName })} ${guidance}`,
      );
      return;
    }
    if (urlSource === "environment") {
      guidance += ` ${t("serviceNowUrlFromEnvironment")}`;
    }
    await showAuthFailureGuidance({
      providerName,
      guidance,
      docUrl: SERVICENOW_DOC_URL,
    });
  }

  /** Basic auth header: the ServiceNow Table API takes no bearer token */
  private authHeaders(): Record<string, string> {
    return {
      Authorization:
        "Basic " +
        Buffer.from(`${this.user}:${this.password}`).toString("base64"),
      Accept: "application/json",
    };
  }

  /**
   * Validates the credentials with the cheapest authenticated read there is.
   *
   * An instance where the integration user may not read `sys_user` answers 403,
   * and that still means the sign-in itself succeeded. An error carrying no HTTP
   * status is the instance not answering at all, which says nothing about the
   * credentials: it is told apart, so the user is not sent fixing the wrong thing.
   */
  private async checkCredentials(): Promise<
    "accepted" | "refused" | "unreachable"
  > {
    const url = `${this.instanceUrl}/api/now/table/sys_user?sysparm_limit=1&sysparm_fields=sys_id`;
    try {
      await getJson(url, {
        headers: this.authHeaders(),
        timeoutMs: CHECK_TIMEOUT_MS,
      });
      this.isAuthenticated = true;
      Logger.log(`ServiceNow authentication successful on ${this.instanceUrl}`);
      return "accepted";
    } catch (error: any) {
      const status = error instanceof HttpError ? error.status : 0;
      if (status === 403) {
        this.isAuthenticated = true;
        Logger.log(
          `ServiceNow authentication successful on ${this.instanceUrl} (the user may not read sys_user, which does not prevent reading records)`,
        );
        return "accepted";
      }
      Logger.log(
        status > 0
          ? `ServiceNow refused the credentials (HTTP ${status}): ${error?.message || String(error)}`
          : `ServiceNow instance ${this.instanceUrl} could not be reached: ${error?.message || String(error)}`,
      );
      this.isAuthenticated = false;
      return status > 0 ? "refused" : "unreachable";
    }
  }

  async getTicketIdentifierRegexes(projectConfig?: any): Promise<RegExp[]> {
    const config = projectConfig || (await getConfig("project"));
    const customRegex = envOrConfig(
      "SERVICENOW_TICKET_REGEX",
      config.serviceNowTicketRegex,
    );
    // No URL-based regex: a ServiceNow URL carries the record number itself
    // (`incident.do?sysparm_query=number=INC0012345`), so the number regex below
    // already collects the records mentioned as links.
    try {
      return [
        new RegExp(
          customRegex || ServiceNowProvider.numberRegexSource(config),
          "gim",
        ),
      ];
    } catch (error: any) {
      // A malformed serviceNowTicketRegex (or table prefix) must cost its own
      // tickets, not the whole Pull Request load of the DevOps Pipeline
      Logger.log(
        `Invalid ServiceNow ticket regex "${customRegex}": ${error?.message || String(error)}`,
      );
      return [];
    }
  }

  /**
   * Collects the record numbers of a commit message, a branch name or a Pull
   * Request body.
   *
   * Nothing is returned when the instance URL is unknown (no SERVICENOW_URL, no
   * serviceNowUrl): several ServiceNow prefixes are ordinary words followed by
   * digits (`TASK1234`, `REQ1234`), and a project that has not configured
   * ServiceNow must not see them turn into tickets pointing nowhere.
   */
  async getTicketsFromString(str: string): Promise<Ticket[]> {
    // An explicit Disconnect must stop the detection too, and it cannot delete
    // credentials the developer exported in their own shell. Only a provider that
    // is not authenticated can be a disconnected one, so the flag is not read for
    // every Pull Request of a connected provider, and it is read only once.
    if (this.isAuthenticated === false) {
      if (this.explicitlyDisconnected === null) {
        this.explicitlyDisconnected = await this.isExplicitlyDisconnected();
      }
      if (this.explicitlyDisconnected) {
        return [];
      }
    }
    // Like the CLI and like Jira: the instance URL is enough to link the record
    // numbers, credentials missing or refused. Only reading the records needs them.
    const config = await getConfig("project");
    const instanceUrl = await this.currentInstanceUrl(config);
    if (!instanceUrl) {
      return [];
    }
    const tickets: Ticket[] = [];
    const seenIds = new Set<string>();
    for (const regex of await this.getTicketIdentifierRegexes(config)) {
      const globalRegex = new RegExp(
        regex.source,
        regex.flags.includes("g") ? regex.flags : regex.flags + "g",
      );
      for (const match of str.matchAll(globalRegex)) {
        // The record number is capture group 1 by convention, but a project regex
        // that splits the prefix from the digits (`(INC|CHG)([0-9]{4,})`) leaves it
        // in the whole match: keep whichever of the two is a real record number
        const number = [match[1], match[0]]
          .map((candidate) => (candidate || "").trim().toUpperCase())
          .find((candidate) =>
            ServiceNowProvider.tableOfTicketId(candidate, config),
          );
        if (!number || seenIds.has(number)) {
          continue;
        }
        seenIds.add(number);
        // Built here rather than through buildTicketUrl(): the table and the
        // instance URL are already resolved, where the public method would read
        // the project configuration and the secret store again for every ticket
        const table = ServiceNowProvider.tableOfTicketId(number, config);
        tickets.push({
          provider: "SERVICENOW",
          id: number,
          url: ServiceNowProvider.recordUrl(instanceUrl, table || "", {
            number,
          }),
        });
      }
    }
    return tickets;
  }

  /** Link usable before the record has been read: ServiceNow resolves the form from the number */
  async buildTicketUrl(ticketId: string): Promise<string> {
    const config = await getConfig("project");
    const number = (ticketId || "").trim().toUpperCase();
    const table = ServiceNowProvider.tableOfTicketId(number, config);
    const instanceUrl = await this.getTicketingWebUrl();
    if (!instanceUrl || !table) {
      return "";
    }
    return ServiceNowProvider.recordUrl(instanceUrl, table, { number });
  }

  /**
   * Field values come back as { value, display_value } with sysparm_display_value=all, so reading
   * one is a matter of picking the half that is wanted and falling back to the other.
   */
  private static readField(
    record: any,
    fieldName: string,
    prefer: "display" | "raw",
  ): string {
    const field = record?.[fieldName];
    if (field === undefined || field === null) {
      return "";
    }
    if (typeof field === "object") {
      return prefer === "display"
        ? String(field.display_value ?? field.value ?? "")
        : String(field.value ?? field.display_value ?? "");
    }
    return String(field);
  }

  /** Value of a field as it reads in the ServiceNow UI */
  private static fieldValue(record: any, fieldName: string): string {
    return ServiceNowProvider.readField(record, fieldName, "display");
  }

  /** Raw value of a field, used for the identifiers that carry no display value */
  private static rawFieldValue(record: any, fieldName: string): string {
    return ServiceNowProvider.readField(record, fieldName, "raw");
  }

  get batchSizes(): readonly number[] {
    return PROVIDER_BATCH_PROFILES.serviceNow;
  }

  async completeTicketDetails(ticket: Ticket): Promise<Ticket> {
    if (!this.isAuthenticated) {
      Logger.log(
        "ServiceNow connector not authenticated. Call authenticate() first.",
      );
      return ticket;
    }
    const config = await getConfig("project");
    const number = (ticket.id || "").trim().toUpperCase();
    const table = ServiceNowProvider.tableOfTicketId(number, config);
    if (!table) {
      // A custom serviceNowTicketRegex can match a prefix no table is declared
      // for: say which mapping is missing rather than emit a dead link
      Logger.log(
        `No ServiceNow table declared for the prefix of ${number}: declare it in serviceNowTablePrefixes`,
      );
      ticket.foundOnServer = false;
      return ticket;
    }
    try {
      // sysparm_display_value=all returns both the raw value and the human label
      // of every field, so reference fields read as names rather than sys_ids
      const url =
        `${this.instanceUrl}/api/now/table/${table}` +
        `?sysparm_query=number=${encodeURIComponent(number)}` +
        `&sysparm_limit=1&sysparm_display_value=all`;
      const response = await getJson<any>(url, {
        headers: this.authHeaders(),
        timeoutMs: REQUEST_TIMEOUT_MS,
      });
      const record = (response?.result || [])[0];
      if (!record) {
        // The number matched the shape but no record answers: a typo, or a table
        // the integration user may not read
        Logger.log(`No ${table} record numbered ${number} in ServiceNow`);
        ticket.foundOnServer = false;
        return ticket;
      }
      ticket.subject = ServiceNowProvider.fieldValue(
        record,
        "short_description",
      );
      ticket.status = ServiceNowProvider.rawFieldValue(record, "state");
      ticket.statusLabel = ServiceNowProvider.fieldValue(record, "state");
      ticket.body = ServiceNowProvider.fieldValue(record, "description");
      const assignee = ServiceNowProvider.fieldValue(record, "assigned_to");
      const reporter =
        ServiceNowProvider.fieldValue(record, "opened_by") ||
        ServiceNowProvider.fieldValue(record, "sys_created_by");
      if (assignee) {
        ticket.author = ServiceNowProvider.rawFieldValue(record, "assigned_to");
        ticket.authorLabel = assignee;
      } else if (reporter) {
        ticket.author =
          ServiceNowProvider.rawFieldValue(record, "opened_by") || reporter;
        ticket.authorLabel = reporter;
      }
      const sysId = ServiceNowProvider.rawFieldValue(record, "sys_id");
      if (sysId) {
        ticket.url = ServiceNowProvider.recordUrl(this.instanceUrl, table, {
          sysId,
        });
      }
      ticket.foundOnServer = true;
      Logger.log(`Collected data for ServiceNow record ${number}`);
    } catch (error: any) {
      Logger.log(
        `Error fetching ServiceNow record ${number}: ${error?.message || String(error)}`,
      );
      ticket.foundOnServer = false;
    }
    return ticket;
  }

  /**
   * The instance URL to link the records with. A URL read from serviceNowUrl is read
   * again from the configuration each time, which costs no keychain read; a URL from
   * SERVICENOW_URL or a Connect is kept until a Disconnect or a provider reset.
   *
   * serviceNowUrl comes from a file of the repository: when it names another
   * instance, the credentials of the previous one are dropped with it.
   */
  private async currentInstanceUrl(projectConfig?: any): Promise<string> {
    if (!this.instanceUrl || this.instanceUrlFromConfig) {
      const { url, source } = await this.readInstanceUrl(projectConfig);
      const isOtherInstance =
        ServiceNowProvider.credentialOrigin(url) !==
        ServiceNowProvider.credentialOrigin(this.instanceUrl);
      const credentials =
        isOtherInstance && (this.user || this.password)
          ? await this.readCredentials(url)
          : null;
      this.instanceUrl = url;
      this.instanceUrlFromConfig = source === "config";
      if (credentials) {
        Object.assign(this, credentials);
        if (!this.user || !this.password) {
          this.isAuthenticated = false;
        }
      }
    }
    return this.instanceUrl;
  }

  /**
   * The instance URL: SERVICENOW_URL of the environment or the .env file first, then
   * serviceNowUrl of .sfdx-hardis.yml, like the CLI, then the copy stored by a
   * Connect, which must not hide an edit of the other two. Each one is trimmed on
   * its own: a blank variable must not hide the project configuration.
   */
  private async readInstanceUrl(
    projectConfig?: any,
  ): Promise<{ url: string; source: InstanceUrlSource | null }> {
    // The URL is not a credential: SERVICENOW_URL of the .env file is still read once
    // the stored copy was deleted in this session, by a Disconnect or a login
    const fromEnvironment = ServiceNowProvider.completeInstanceUrl(
      SecretsManager.resolveFromEnvironment(
        SERVICENOW_URL_KEY,
        PROVIDER_ENV_VAR_NAMES.serviceNowUrl,
        { suppressedKeys: new Set() },
      )?.value || "",
    );
    if (fromEnvironment) {
      return { url: fromEnvironment, source: "environment" };
    }
    const config = projectConfig || (await getConfig("project"));
    const fromConfig = ServiceNowProvider.completeInstanceUrl(
      config?.serviceNowUrl || "",
    );
    if (fromConfig) {
      return { url: fromConfig, source: "config" };
    }
    const stored = await this.readStoredUrl();
    return { url: stored, source: stored ? "storage" : null };
  }

  /**
   * The user name and the password to use on an instance: the stored ones when they
   * were accepted by that very instance, then the ones of the environment or the
   * .env file, which the developer sets next to the URL.
   */
  private async readCredentials(
    instanceUrl: string,
  ): Promise<{ user: string; password: string }> {
    const origin = ServiceNowProvider.credentialOrigin(instanceUrl);
    const ownsUnboundCredentials =
      origin !== "" &&
      origin ===
        ServiceNowProvider.credentialOrigin(await this.readStoredUrl());
    const read = async (name: string): Promise<string> =>
      (ownsUnboundCredentials && (await this.readStored(name))) ||
      (origin && (await this.readStored(this.credentialKey(origin, name)))) ||
      SecretsManager.resolveFromEnvironment(name)?.value ||
      "";
    return {
      user: await read(SERVICENOW_USERNAME_KEY),
      password: await read(SERVICENOW_PASSWORD_KEY),
    };
  }

  /** The instance URL stored by an earlier Connect */
  private async readStoredUrl(): Promise<string> {
    return ServiceNowProvider.completeInstanceUrl(
      await this.readStored(SERVICENOW_URL_KEY),
    );
  }

  /** Value of the secret storage only, the environment left out */
  private async readStored(key: string): Promise<string> {
    const resolved = await SecretsManager.resolveSecret(key);
    return resolved?.source === "storage" ? resolved.value : "";
  }

  /**
   * One user name and password per instance, like Jira and Aha!. The origin is kept
   * as it is: replacing its dots would give two hosts the same key.
   */
  private credentialKey(origin: string, name: string): string {
    return `${origin}_${name}`;
  }
}
