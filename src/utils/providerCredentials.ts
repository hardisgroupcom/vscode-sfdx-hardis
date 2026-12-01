import * as vscode from "vscode";
import { GitProvider } from "./gitProviders/gitProvider";
import { CreateTokenOption } from "./gitProviders/types";
import { TicketProvider } from "./ticketProviders/ticketProvider";
import type { AhaProvider } from "./ticketProviders/ticketProviderAha";
import { SecretsManager, SecretSource } from "./secretsManager";
import { onEnvFileChanged, PROVIDER_ENV_VAR_NAMES } from "./envFileCredentials";
import { getConfig, isPipelineConfigured } from "./pipeline/sfdxHardisConfig";
import { poolEncryptionKeySecretName } from "./scratchOrgPoolUtils";
import {
  externalTestSecretListName,
  externalTestSecretName,
  isExternalTestSecretVariable,
} from "./pipeline/externalTestUtils";
import { execSfdxJson, getWorkspaceRoot } from "../utils";
import { Logger } from "../logger";
import { t } from "../i18n/i18n";

/**
 * Prompts the user for a git provider access token.
 *
 * First shows a MODAL choice (so users actually notice it) asking whether they already
 * have a token or want help creating one. When the provider exposes one or more token
 * creation pages (`createTokenOptions`), each is offered as a button that opens the page
 * in the browser, then returns to the choice so the user can paste the freshly created
 * token. The actual token entry uses a password InputBox.
 *
 * @returns the entered token, or null if the user cancelled at any step.
 */
export async function promptForToken(options: {
  providerLabel: string; // brand name, e.g. "GitLab" (not translated)
  inputPrompt: string; // translated InputBox prompt
  createTokenOptions: CreateTokenOption[];
  password?: boolean; // default true
}): Promise<string | null> {
  const { providerLabel, inputPrompt, createTokenOptions } = options;
  const password = options.password !== false;

  // When the provider knows where tokens are created, drive a modal choice that can
  // route the user to the right creation page before they paste the token.
  if (createTokenOptions.length > 0) {
    const alreadyHaveLabel = t("iAlreadyHaveToken");
    // Show any token-creation guidance (e.g. which repositories to grant access to,
    // or which token type/scopes to pick) and which scopes/permissions to select.
    const creationHints = createTokenOptions
      .map((option) => option.creationHint)
      .filter((hint): hint is string => !!hint);
    const scopeHints = createTokenOptions
      .map((option) => option.scopesHint)
      .filter((hint): hint is string => !!hint);
    const detailParts: string[] = [];
    if (creationHints.length > 0) {
      detailParts.push(creationHints.join("\n"));
    }
    if (scopeHints.length > 0) {
      detailParts.push(t("tokenScopesHint", { scopes: scopeHints.join("; ") }));
    }
    const detail =
      detailParts.length > 0 ? detailParts.join("\n\n") : undefined;
    // Loop so that after opening a creation page the user comes back to the choice.
    for (;;) {
      const buttons = [
        alreadyHaveLabel,
        ...createTokenOptions.map((option) => option.label),
      ];
      const choice = await vscode.window.showInformationMessage(
        t("gitTokenIntro", { provider: providerLabel }),
        { modal: true, detail },
        ...buttons,
      );
      if (!choice) {
        // Modal dismissed / cancelled
        return null;
      }
      if (choice === alreadyHaveLabel) {
        break;
      }
      const selectedOption = createTokenOptions.find(
        (option) => option.label === choice,
      );
      if (selectedOption) {
        await vscode.env.openExternal(vscode.Uri.parse(selectedOption.url));
        // Loop back to the modal so the user can paste the token once created
      }
    }
  }

  const token = await vscode.window.showInputBox({
    prompt: inputPrompt,
    ignoreFocusOut: true,
    password,
  });
  return token ?? null;
}

/**
 * Shows a non-blocking VS Code information message when provider authentication fails.
 *
 * When a `retry` callback is provided (git providers), the message offers a "Sign in
 * again" button that re-runs the exact same authentication flow as clicking the git
 * provider icon (token-type choice, token creation page with the right scopes, token
 * entry) — unifying the failure path with the proactive one. Otherwise (e.g. ticketing
 * providers) it falls back to a "Create Token" button opening `createTokenUrl`.
 *
 * `onlyIfPipelineConfigured` keeps the message for the projects that can actually use
 * the provider: git provider authentication only powers pipeline features (DevOps
 * Pipeline, pull requests, CI jobs), so in a project without branch configuration the
 * failure is only traced in the logs, never shown.
 *
 * `credentialSource` says where the refused credentials came from. Credentials the
 * user never entered in the extension (the process environment, the workspace `.env`
 * file) fail silently: a line in the logs, no message, and the provider stays
 * disconnected until the user connects by hand.
 */
export async function showAuthFailureGuidance(options: {
  providerName: string;
  guidance: string;
  createTokenUrl?: string;
  docUrl: string;
  retry?: () => Promise<void> | void;
  onlyIfPipelineConfigured?: boolean;
  credentialSource?: SecretSource;
}): Promise<void> {
  if (
    options.credentialSource === "envFile" ||
    options.credentialSource === "process"
  ) {
    Logger.log(
      `${options.providerName} authentication failed with the credentials read from ${
        options.credentialSource === "envFile"
          ? "the workspace .env file"
          : "the environment"
      }: not prompting to sign in. Connect by hand to use other credentials.`,
    );
    return;
  }
  if (
    options.onlyIfPipelineConfigured === true &&
    !(await isPipelineConfigured())
  ) {
    Logger.log(
      `${options.providerName} authentication failed, but this project does not define an sfdx-hardis pipeline: not prompting to sign in again`,
    );
    return;
  }

  const buttons: string[] = [];
  const urlMap: Record<string, string> = {};

  const retryLabel = t("signInAgain");
  if (options.retry) {
    buttons.push(retryLabel);
  } else if (options.createTokenUrl) {
    const createLabel = t("createToken");
    buttons.push(createLabel);
    urlMap[createLabel] = options.createTokenUrl;
  }

  const docLabel = t("viewDocumentation");
  buttons.push(docLabel);
  urlMap[docLabel] = options.docUrl;

  const message =
    t("authenticationFailed", { provider: options.providerName }) +
    " " +
    options.guidance;

  vscode.window.showInformationMessage(message, ...buttons).then((action) => {
    if (action === retryLabel && options.retry) {
      options.retry();
    } else if (action && urlMap[action]) {
      vscode.env.openExternal(vscode.Uri.parse(urlMap[action]));
    }
  });
}

/**
 * Environment variable keys that contain secrets and must NEVER be displayed
 * in terminal commands, logs, or UI elements.
 */
export const SECRET_ENV_KEYS = new Set([
  "GITHUB_TOKEN",
  "CI_SFDX_HARDIS_GITHUB_TOKEN",
  "CI_SFDX_HARDIS_GITLAB_TOKEN",
  "CI_SFDX_HARDIS_AZURE_TOKEN",
  "SYSTEM_ACCESSTOKEN",
  "CI_SFDX_HARDIS_BITBUCKET_TOKEN",
  "CI_SFDX_HARDIS_BITBUCKET_EMAIL",
  "JIRA_PAT",
  "JIRA_EMAIL",
  "JIRA_TOKEN",
  "SERVICENOW_USERNAME",
  "SERVICENOW_PASSWORD",
  "AHA_API_KEY",
  ...PROVIDER_ENV_VAR_NAMES.poolEncryptionKey,
]);

// In-memory cache of collected credentials: they are re-read from secret
// storage (and provider singletons re-validated) at most once per TTL instead
// of on every single command click.
let credentialEnvCache: {
  value: Record<string, string>;
  expiresAt: number;
  // Set when value holds the token of a native VS Code session (see CollectedCredentials)
  sessionToken: SessionTokenSource | null;
} | null = null;
const CREDENTIAL_ENV_CACHE_TTL_MS = 120000;
// VS Code renews a Microsoft session token only a few minutes before it expires: below this
// lifetime, a long command may lose access to the provider before it ends
const SESSION_TOKEN_SHORT_LIFETIME_MS = 15 * 60 * 1000;
// Hard bound on the time credential collection may add to a command launch:
// provider initialization can perform network validation with OS-level
// timeouts (dozens of seconds on unreachable hosts).
const CREDENTIAL_COLLECT_TIMEOUT_MS = 5000;

// Bumped on every invalidation so a refresh started before a secret change
// never writes the pre-change credentials back into the cache
let cacheGeneration = 0;

/** Clears the cached credentials (call after connect/disconnect/token change) */
export function invalidateProviderCredentialEnvCache(): void {
  credentialEnvCache = null;
  cacheGeneration++;
}

/**
 * Fills (or refreshes) the credential cache without blocking anyone. Called at
 * activation so the first command click finds the credentials ready, and by
 * collectProviderCredentialEnvVars() when the cache is stale.
 */
export function refreshProviderCredentialEnvCache(): Promise<void> {
  return startCredentialCollection().then(
    () => {},
    (e) => {
      Logger.log(
        `Could not refresh provider credentials: ${e instanceof Error ? e.message : String(e)}`,
      );
    },
  );
}

// Any stored/deleted secret (provider connect, disconnect, token update)
// invalidates the cached credential env vars, and so does a change of the
// workspace .env file
SecretsManager.onSecretChanged(invalidateProviderCredentialEnvCache);
onEnvFileChanged(invalidateProviderCredentialEnvCache);
// A sign-in, a sign-out or an account switch of a native session: the token itself is read again
// at each launch (see serveCachedCredentials), but a session that just appeared is only found by a
// new collection. The cache keeps being served meanwhile, so the next launch does not wait.
vscode.authentication.onDidChangeSessions((e) => {
  if (
    (e.provider.id === "microsoft" || e.provider.id === "github") &&
    credentialEnvCache
  ) {
    // A collection started before the change is not reused, nor stored
    cacheGeneration++;
    credentialEnvCache.expiresAt = 0;
    void refreshProviderCredentialEnvCache();
  }
});

let shortLivedSessionTokenWarned = false;

/**
 * Tells the user, once per window, that the session token given to a command they launched
 * expires soon: a long command would lose access to the git provider before it ends, which a
 * stored Personal Access Token avoids. VS Code gives no way to renew the token earlier.
 */
export function warnIfSessionTokenExpiresSoon(
  sessionTokenExpiresAt: number | null,
): void {
  if (sessionTokenExpiresAt === null) {
    return;
  }
  const remainingMs = sessionTokenExpiresAt - Date.now();
  if (remainingMs >= SESSION_TOKEN_SHORT_LIFETIME_MS) {
    return;
  }
  const minutes = Math.max(0, Math.floor(remainingMs / 60000));
  Logger.log(
    `The Microsoft session token given to the command expires in ${minutes} minutes`,
  );
  if (shortLivedSessionTokenWarned) {
    return;
  }
  shortLivedSessionTokenWarned = true;
  void vscode.window.showWarningMessage(
    t("sessionTokenExpiresSoon", { minutes }),
  );
}

/**
 * Expiry time (ms since epoch) of a JWT access token, from its `exp` claim. Null when the token is
 * not a JWT or has no expiry: a Personal Access Token, for instance.
 */
export function getAccessTokenExpiresAt(token: string): number | null {
  const payload = token.split(".")[1];
  if (!payload) {
    return null;
  }
  try {
    const claims = JSON.parse(
      Buffer.from(payload, "base64url").toString("utf8"),
    );
    return typeof claims?.exp === "number" ? claims.exp * 1000 : null;
  } catch {
    return null;
  }
}

function storeCredentialEnvCache(
  collected: CollectedCredentials,
  generation: number,
): void {
  if (generation !== cacheGeneration) {
    return;
  }
  credentialEnvCache = {
    value: collected.env,
    expiresAt: Date.now() + CREDENTIAL_ENV_CACHE_TTL_MS,
    sessionToken: collected.sessionToken,
  };
}

// One collection at a time: the background refresh and the launches that find no cache share it,
// unless the cache was invalidated since it started (its result would not be stored)
let credentialCollectionInProgress: {
  promise: Promise<CollectedCredentials>;
  generation: number;
} | null = null;

function startCredentialCollection(): Promise<CollectedCredentials> {
  if (
    credentialCollectionInProgress &&
    credentialCollectionInProgress.generation === cacheGeneration
  ) {
    return credentialCollectionInProgress.promise;
  }
  const generation = cacheGeneration;
  const promise = collectProviderCredentialEnvVarsNow();
  const collection = { promise, generation };
  credentialCollectionInProgress = collection;
  promise
    .then((collected) => storeCredentialEnvCache(collected, generation))
    .catch(() => {
      // Logged by the callers
    })
    .finally(() => {
      if (credentialCollectionInProgress === collection) {
        credentialCollectionInProgress = null;
      }
    });
  return promise;
}

/**
 * Runs an sfdx-hardis command with --json in the background, its git provider connection passed
 * in the environment (agent mode never prompts for it), and returns its `result`. Null when the
 * command failed: the reason is logged under `purpose`, and given to `onError`.
 */
export async function execSfdxJsonWithProviderCredentials(
  command: string,
  purpose: string,
  onError?: (message: string) => void,
): Promise<any | null> {
  let env: Record<string, string> = {};
  try {
    env = await collectProviderCredentialEnvVars();
  } catch (e: any) {
    Logger.log(
      `[vscode-sfdx-hardis] ${purpose}: provider credentials not collected: ${e?.message || e}`,
    );
  }
  try {
    const result = await execSfdxJson(command, {
      fail: false,
      output: false,
      debug: false,
      reuseRecentResult: false,
      env,
    });
    if (result?.status === 0 && result?.result) {
      return result.result;
    }
    const message = String(
      result?.errorMessage || result?.message || "unknown error",
    );
    onError?.(message);
    Logger.log(`[vscode-sfdx-hardis] ${purpose} not available: ${message}`);
  } catch (e: any) {
    onError?.(String(e?.message || e));
    Logger.log(
      `[vscode-sfdx-hardis] ${purpose} not available: ${e?.message || e}`,
    );
  }
  return null;
}

/**
 * Collects available provider credentials (git + ticketing) and returns them
 * as a Record mapping sfdx-hardis environment variable names to their values.
 *
 * These are intended to be passed as environment variables to `sf hardis:*`
 * CLI commands so that the CLI can authenticate with the same providers
 * the extension is connected to.
 *
 * Results are cached for a couple of minutes, and collection is bounded by a
 * timeout so a slow git/ticketing host can never stall a command launch.
 *
 * SECURITY: The returned values are secrets. They must:
 *   - Be passed via spawnOptions.env (background mode) — never on the command line
 *   - Never be logged, displayed in the terminal, or stored outside secure storage
 */
export async function collectProviderCredentialEnvVars(): Promise<
  Record<string, string>
> {
  return (await collectProviderCredentialEnvVarsWithStatus()).env;
}

/**
 * Same as collectProviderCredentialEnvVars, telling whether the collection timed out. A caller
 * that would take an answer without credentials for a real state (not connected, key missing)
 * uses it to tell "no credentials" from "credentials not read in time".
 */
export async function collectProviderCredentialEnvVarsWithStatus(): Promise<{
  env: Record<string, string>;
  timedOut: boolean;
  // Expiry time of the native session token in env (ms since epoch), null when there is none
  sessionTokenExpiresAt: number | null;
}> {
  if (credentialEnvCache) {
    if (Date.now() >= credentialEnvCache.expiresAt) {
      // Stale: serve it right away (stored tokens rarely change, and any secret
      // change already wipes the cache) and refresh it in the background so
      // the command launch never waits on git/ticketing providers
      void refreshProviderCredentialEnvCache();
    }
    return await serveCachedCredentials(credentialEnvCache);
  }
  // The collection primes the cache for the next launch, even when it ends after the timeout
  const collectPromise = startCredentialCollection();
  const collected = await Promise.race([
    collectPromise,
    new Promise<null>((resolve) =>
      setTimeout(() => resolve(null), CREDENTIAL_COLLECT_TIMEOUT_MS),
    ),
  ]);
  if (collected === null) {
    Logger.log(
      "Provider credential collection timed out: running command without provider credentials",
    );
    return { env: {}, timedOut: true, sessionTokenExpiresAt: null };
  }
  const env = { ...collected.env };
  return {
    env,
    timedOut: false,
    sessionTokenExpiresAt: getSessionTokenExpiresAt(
      env,
      collected.sessionToken,
    ),
  };
}

/**
 * Stores the encryption key of the scratch org pool of this repository in the VS Code secret
 * storage. Every sf hardis command launched afterwards receives it.
 *
 * SECURITY: the key is a secret, it is never logged nor sent to a webview.
 */
export async function storePoolEncryptionKey(value: string): Promise<void> {
  await SecretsManager.setSecret(await getPoolEncryptionKeySecretName(), value);
}

/**
 * Stores the secrets of a test tool of externalTestProviders (TESTZEUS_TOKEN...) in the VS Code
 * secret storage, for this repository. Every sf hardis command launched afterwards receives them
 * as variables, the way a CI/CD job does.
 *
 * SECURITY: the values are secrets, they are never logged nor sent to a webview.
 */
export async function storeExternalTestSecrets(
  values: Record<string, string>,
): Promise<void> {
  const repository = await getRepositoryIdentity();
  const listed = await readExternalTestSecretList(repository);
  for (const [variable, value] of Object.entries(values)) {
    if (!isExternalTestSecretVariable(variable) || !value) {
      continue;
    }
    await SecretsManager.setSecret(
      externalTestSecretName(repository, variable),
      value,
    );
    listed.add(variable);
  }
  await SecretsManager.setSecret(
    externalTestSecretListName(repository),
    JSON.stringify([...listed]),
  );
}

/** Removes the secrets of a test tool kept for this repository (Disconnect) */
export async function deleteExternalTestSecrets(
  variables: string[],
): Promise<void> {
  const repository = await getRepositoryIdentity();
  const listed = await readExternalTestSecretList(repository);
  for (const variable of variables) {
    if (!isExternalTestSecretVariable(variable)) {
      continue;
    }
    await SecretsManager.deleteSecret(
      externalTestSecretName(repository, variable),
    );
    listed.delete(variable);
  }
  await SecretsManager.setSecret(
    externalTestSecretListName(repository),
    JSON.stringify([...listed]),
  );
}

/** Whether one of these secrets of a test tool is kept for this repository */
export async function hasExternalTestSecrets(
  variables: string[],
): Promise<boolean> {
  const repository = await getRepositoryIdentity();
  const listed = await readExternalTestSecretList(repository);
  return variables.some((variable) => listed.has(variable));
}

// A token of a native VS Code session that expires on its own (Microsoft: about an hour), unlike
// a stored token: the provider it is read from, and the env vars that hold it
interface SessionTokenSource {
  provider: GitProvider;
  envKeys: string[];
}

interface CollectedCredentials {
  env: Record<string, string>;
  // Set when env holds a session token: it is read again each time the cache is served
  sessionToken: SessionTokenSource | null;
}

/**
 * A copy of the cached credentials, with the session token they may hold read again from VS Code,
 * which renews it silently: a cached copy could be one Azure DevOps already rejects, and would not
 * follow a sign-out or an account switch. The read is local and quick, and bounded by the
 * collection timeout. When no token comes back, the command gets none rather than a stale one.
 */
async function serveCachedCredentials(cache: {
  value: Record<string, string>;
  sessionToken: SessionTokenSource | null;
}): Promise<{
  env: Record<string, string>;
  timedOut: boolean;
  sessionTokenExpiresAt: number | null;
}> {
  const env = { ...cache.value };
  const source = cache.sessionToken;
  if (!source) {
    return { env, timedOut: false, sessionTokenExpiresAt: null };
  }
  let token: string | null = null;
  try {
    token = await Promise.race([
      source.provider.getNativeSessionToken(),
      new Promise<null>((resolve) =>
        setTimeout(() => resolve(null), CREDENTIAL_COLLECT_TIMEOUT_MS),
      ),
    ]);
  } catch (e) {
    Logger.log(
      `Could not read the session token again: ${e instanceof Error ? e.message : String(e)}`,
    );
  }
  for (const key of source.envKeys) {
    if (token) {
      env[key] = token;
    } else {
      delete env[key];
    }
  }
  return {
    env,
    timedOut: false,
    sessionTokenExpiresAt: getSessionTokenExpiresAt(env, source),
  };
}

function getSessionTokenExpiresAt(
  env: Record<string, string>,
  source: SessionTokenSource | null,
): number | null {
  const token = source ? env[source.envKeys[0]] : undefined;
  return token ? getAccessTokenExpiresAt(token) : null;
}

async function collectProviderCredentialEnvVarsNow(): Promise<CollectedCredentials> {
  const env: Record<string, string> = {};
  let sessionToken: SessionTokenSource | null = null;

  // --- Git provider credentials ---
  try {
    const gitProvider = await GitProvider.getInstance();
    if (gitProvider?.isActive && gitProvider.repoInfo) {
      const providerName = gitProvider.repoInfo.providerName;
      const hostKey = gitProvider.hostKey;

      switch (providerName) {
        case "github": {
          // Prefer a stored personal access token; otherwise use the native session
          const storedToken = await SecretsManager.getSecret(
            hostKey + "_TOKEN",
            PROVIDER_ENV_VAR_NAMES.githubToken,
          );
          if (storedToken) {
            env.GITHUB_TOKEN = storedToken;
          } else {
            const session = await vscode.authentication.getSession(
              "github",
              ["repo"],
              { createIfNone: false, silent: true },
            );
            if (session?.accessToken) {
              env.GITHUB_TOKEN = session.accessToken;
            }
          }
          break;
        }
        case "gitlab": {
          const token = await SecretsManager.getSecret(
            hostKey + "_TOKEN",
            PROVIDER_ENV_VAR_NAMES.gitlabToken,
          );
          if (token) {
            env.CI_SFDX_HARDIS_GITLAB_TOKEN = token;
          }
          break;
        }
        case "azure": {
          // Prefer a stored personal access token; otherwise use the Microsoft session the
          // extension is connected with
          const storedToken = await SecretsManager.getSecret(
            hostKey + "_TOKEN",
            PROVIDER_ENV_VAR_NAMES.azureToken,
          );
          const nativeSessionToken = storedToken
            ? null
            : await gitProvider.getNativeSessionToken();
          const token = storedToken || nativeSessionToken;
          if (token) {
            env.CI_SFDX_HARDIS_AZURE_TOKEN = token;
            env.SYSTEM_ACCESSTOKEN = token;
          }
          if (nativeSessionToken) {
            sessionToken = {
              provider: gitProvider,
              envKeys: ["CI_SFDX_HARDIS_AZURE_TOKEN", "SYSTEM_ACCESSTOKEN"],
            };
          }
          break;
        }
        case "bitbucket": {
          const token = await SecretsManager.getSecret(
            hostKey + "_BITBUCKET_TOKEN",
            PROVIDER_ENV_VAR_NAMES.bitbucketToken,
          );
          if (token) {
            env.CI_SFDX_HARDIS_BITBUCKET_TOKEN = token;
          }
          // Two connection methods are supported (see GitProviderBitbucket):
          //  - Repository/Workspace Access Token → used as a Bearer token (token only)
          //  - Atlassian account API token → used as Basic auth (email + token)
          // When an email was stored, the token is an Atlassian API token that
          // only works with Basic auth, so pass the email too. The CLI uses it as
          // the Basic-auth username; without it the CLI would (wrongly) try the
          // token as a Bearer token and get "Unauthorized".
          const email = await SecretsManager.getSecret(
            hostKey + "_BITBUCKET_EMAIL",
            PROVIDER_ENV_VAR_NAMES.bitbucketEmail,
          );
          if (email) {
            env.CI_SFDX_HARDIS_BITBUCKET_EMAIL = email;
          }
          // Note: BITBUCKET_WORKSPACE / BITBUCKET_REPO_SLUG are intentionally not
          // set here — the CLI auto-detects them from the git remote URL.
          break;
        }
      }
    }
  } catch (e) {
    Logger.log(
      `Could not collect git provider credentials: ${e instanceof Error ? e.message : String(e)}`,
    );
  }

  // --- Encryption key of the scratch org pool ---
  try {
    const poolEncryptionKey = await SecretsManager.getSecret(
      await getPoolEncryptionKeySecretName(),
      PROVIDER_ENV_VAR_NAMES.poolEncryptionKey,
    );
    if (poolEncryptionKey) {
      env[PROVIDER_ENV_VAR_NAMES.poolEncryptionKey[0]] = poolEncryptionKey;
    }
  } catch (e) {
    Logger.log(
      `Could not collect the scratch org pool encryption key: ${e instanceof Error ? e.message : String(e)}`,
    );
  }

  // --- Ticketing provider credentials (JIRA, ServiceNow, Aha!) ---
  try {
    const ticketProvider = await TicketProvider.getInstance({
      reset: false,
      authenticate: false,
    });
    if (
      ticketProvider?.isAuthenticated &&
      ticketProvider.providerName === "SERVICENOW"
    ) {
      // Stored under the names of the CI/CD variables the CLI connector reads,
      // so they can be forwarded as they are
      for (const key of [
        "SERVICENOW_URL",
        "SERVICENOW_USERNAME",
        "SERVICENOW_PASSWORD",
      ]) {
        const value = await SecretsManager.getSecret(key);
        if (value) {
          env[key] = value;
        }
      }
    }
    if (
      ticketProvider?.isAuthenticated &&
      ticketProvider.providerName === "AHA"
    ) {
      // The host is read by the CLI from ahaHost, like the extension does
      const apiKey = await (
        ticketProvider as AhaProvider
      ).getApiKeyForCommands();
      if (apiKey) {
        env.AHA_API_KEY = apiKey;
      }
    }
    if (
      ticketProvider?.isAuthenticated &&
      ticketProvider.providerName === "JIRA"
    ) {
      const config = await getConfig("project");
      // JIRA_HOST first, then jiraHost, like the CLI
      const hostFromEnvironment = (
        (await SecretsManager.getSecret(
          "JIRA_HOST",
          PROVIDER_ENV_VAR_NAMES.jiraHost,
        )) || ""
      ).trim();
      let jiraHost = hostFromEnvironment || (config.jiraHost || "").trim();
      if (
        jiraHost &&
        !jiraHost.startsWith("http://") &&
        !jiraHost.startsWith("https://")
      ) {
        jiraHost = "https://" + jiraHost;
      }
      if (jiraHost) {
        if (hostFromEnvironment) {
          // A host read from the .env file must reach the command too: the CLI
          // does not read that file itself
          env.JIRA_HOST = jiraHost;
        }
        const hostKey = jiraHost.replace(/\./g, "_").toUpperCase();
        const pat = await SecretsManager.getSecret(
          hostKey + "_JIRA_PAT",
          PROVIDER_ENV_VAR_NAMES.jiraPat,
        );
        if (pat) {
          env.JIRA_PAT = pat;
        }
        const email = await SecretsManager.getSecret(
          hostKey + "_JIRA_EMAIL",
          PROVIDER_ENV_VAR_NAMES.jiraEmail,
        );
        if (email) {
          env.JIRA_EMAIL = email;
        }
        const token = await SecretsManager.getSecret(
          hostKey + "_JIRA_TOKEN",
          PROVIDER_ENV_VAR_NAMES.jiraToken,
        );
        if (token) {
          env.JIRA_TOKEN = token;
        }
      }
    }
  } catch (e) {
    Logger.log(
      `Could not collect ticketing provider credentials: ${e instanceof Error ? e.message : String(e)}`,
    );
  }

  // --- Secrets of the test tools (external tests) ---
  try {
    const repository = await getRepositoryIdentity();
    for (const variable of await readExternalTestSecretList(repository)) {
      const value = await SecretsManager.getSecret(
        externalTestSecretName(repository, variable),
      );
      if (value) {
        env[variable] = value;
        // Never written in a terminal command line
        SECRET_ENV_KEYS.add(variable);
      }
    }
  } catch (e) {
    Logger.log(
      `Could not collect the secrets of the test tools: ${e instanceof Error ? e.message : String(e)}`,
    );
  }

  return { env, sessionToken };
}

// Variables of the test tool secrets kept for the repository
async function readExternalTestSecretList(
  repository: string,
): Promise<Set<string>> {
  try {
    const parsed = JSON.parse(
      (await SecretsManager.getSecret(
        externalTestSecretListName(repository),
      )) || "[]",
    );
    return new Set(
      (Array.isArray(parsed) ? parsed : []).filter(
        isExternalTestSecretVariable,
      ),
    );
  } catch {
    return new Set();
  }
}

// One key per repository
async function getPoolEncryptionKeySecretName(): Promise<string> {
  return poolEncryptionKeySecretName(await getRepositoryIdentity());
}

// What a secret kept per repository is named after: its git remote, or its folder when it has none
async function getRepositoryIdentity(): Promise<string> {
  const repoInfo = await GitProvider.detectRepoInfo();
  return repoInfo
    ? `${repoInfo.host}/${repoInfo.owner}/${repoInfo.repo}`
    : getWorkspaceRoot();
}
