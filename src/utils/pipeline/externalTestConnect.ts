/*
Click on the logo of a test tool (sfdx-hardis externalTestProviders) in the DevOps Pipeline header.

The ways to sign in to a tool (TESTZEUS_EMAIL + TESTZEUS_PASSWORD, or TESTZEUS_TOKEN...) and the page
where its secrets are obtained come from sf hardis:project:connection:check: the extension never names
a tool. It asks for them like it asks for a Jira token, keeps them in the VS Code secret storage for the repository, and passes them as
variables to the sfdx-hardis commands it runs, the way a CI/CD job does. A tool without secrets
(generic command) opens the Pipeline Settings.
*/
import * as vscode from "vscode";
import { t } from "../../i18n/i18n";
import { Logger } from "../../logger";
import {
  deleteExternalTestSecrets,
  hasExternalTestSecrets,
  promptForToken,
  storeExternalTestSecrets,
} from "../providerCredentials";
import {
  ExternalTestCredentialMethod,
  externalTestCredentialMethodsOf,
  externalTestCredentialVariables,
  forgetExternalTestProviderStatuses,
  readExternalTestProviderStatus,
} from "./externalTestUtils";

/**
 * Connects, or offers to disconnect, the test tool `provider`. True when its secrets changed: the
 * header must then read the connections again.
 */
export async function connectExternalTestProvider(
  provider: string,
): Promise<boolean> {
  // A click while the previous one is still being handled is ignored: it would open its windows twice
  if (connecting) {
    return false;
  }
  connecting = true;
  try {
    return await connectExternalTestProviderNow(provider);
  } finally {
    connecting = false;
  }
}

let connecting = false;

async function connectExternalTestProviderNow(
  provider: string,
): Promise<boolean> {
  // Reading the connection can start sfdx-hardis: the user sees it is on its way
  const status = await vscode.window.withProgress(
    {
      location: vscode.ProgressLocation.Notification,
      title: t("checkingExternalTestProviderConnection"),
    },
    () => readExternalTestProviderStatus(provider),
  );
  const methods = externalTestCredentialMethodsOf(status);
  if (!status || methods.length === 0) {
    openExternalTestSettings();
    return false;
  }
  const label = String(status.label || provider);
  const credentialsUrl = safeHttpUrl(status.credentialsUrl);
  const variables = externalTestCredentialVariables(methods);
  if (status.connected) {
    return await promptConnectedExternalTestProvider(
      label,
      variables,
      credentialsUrl,
    );
  }
  const method = await pickCredentialMethod(label, methods);
  if (!method) {
    return false;
  }
  const values = await promptCredentialValues(label, method, credentialsUrl);
  if (!values) {
    return false;
  }
  // The secrets of the other way to sign in are forgotten: sfdx-hardis would prefer a token
  const replaced = variables.filter((variable) => !(variable in values));
  if (replaced.length > 0 && (await hasExternalTestSecrets(replaced))) {
    await deleteExternalTestSecrets(replaced);
  }
  await storeExternalTestSecrets(values);
  forgetExternalTestProviderStatuses();
  const checked = await readExternalTestProviderStatus(provider, {
    force: true,
  });
  if (checked?.connected) {
    vscode.window.showInformationMessage(
      t("successfullyConnectedToProvider", { providerName: label }),
    );
  } else {
    Logger.log(
      `[vscode-sfdx-hardis] ${label} did not accept the secrets entered: ${checked?.detail || "no answer"}`,
    );
    const viewLogsLabel = t("viewLogs");
    vscode.window
      .showErrorMessage(
        t("failedConnectToProvider", { providerName: label }),
        viewLogsLabel,
      )
      .then((action) => {
        if (action === viewLogsLabel) {
          Logger.showOutputChannel();
        }
      });
  }
  return true;
}

// The way to sign in, asked only when the tool has several (TestZeus: email and password, or token)
async function pickCredentialMethod(
  label: string,
  methods: ExternalTestCredentialMethod[],
): Promise<ExternalTestCredentialMethod | null> {
  if (methods.length === 1) {
    return methods[0];
  }
  const picked = await vscode.window.showQuickPick(
    methods.map((method) => ({
      label: method.label,
      description: method.credentials
        .map((credential) => credential.variable)
        .join(" + "),
      method,
    })),
    {
      placeHolder: t("externalTestChooseCredentialMethod", { label }),
      ignoreFocusOut: true,
    },
  );
  return picked?.method || null;
}

// Each value of the way to sign in, null when the user cancels. A single secret (a token) is asked
// like a Jira token, with the page of the tool to get it
async function promptCredentialValues(
  label: string,
  method: ExternalTestCredentialMethod,
  credentialsUrl: string | null,
): Promise<Record<string, string> | null> {
  const values: Record<string, string> = {};
  for (const credential of method.credentials) {
    const inputPrompt = t("enterExternalTestSecret", {
      secret: credential.label,
    });
    const value =
      method.credentials.length === 1 && credential.secret
        ? await promptForToken({
            providerLabel: label,
            inputPrompt,
            createTokenOptions: credentialsUrl
              ? [
                  {
                    id: "externalTestCredentials",
                    label: t("openProviderButton", { providerName: label }),
                    url: credentialsUrl,
                  },
                ]
              : [],
          })
        : await vscode.window.showInputBox({
            prompt: inputPrompt,
            password: credential.secret,
            ignoreFocusOut: true,
          });
    if (!value?.trim()) {
      return null;
    }
    // A password is kept as typed, spaces included
    values[credential.variable] =
      credential.secret && method.credentials.length > 1 ? value : value.trim();
  }
  return values;
}

// Open the tool, its settings, or forget the secrets VS Code keeps for it
async function promptConnectedExternalTestProvider(
  label: string,
  variables: string[],
  credentialsUrl: string | null,
): Promise<boolean> {
  const openLabel = t("openProviderButton", { providerName: label });
  const settingsLabel = t("pipelineConfig");
  const disconnectLabel = t("disconnect");
  const buttons = [
    ...(credentialsUrl ? [openLabel] : []),
    settingsLabel,
    // Only what VS Code keeps can be forgotten: not a variable of the environment
    ...((await hasExternalTestSecrets(variables)) ? [disconnectLabel] : []),
  ];
  const choice = await vscode.window.showInformationMessage(
    t("connectedToProviderAction", { providerName: label }),
    { modal: true },
    ...buttons,
  );
  if (choice === openLabel && credentialsUrl) {
    vscode.env.openExternal(vscode.Uri.parse(credentialsUrl));
  } else if (choice === settingsLabel) {
    openExternalTestSettings();
  } else if (choice === disconnectLabel) {
    await deleteExternalTestSecrets(variables);
    forgetExternalTestProviderStatuses();
    vscode.window.showInformationMessage(
      t("disconnectedFrom", { providerName: label }),
    );
    return true;
  }
  return false;
}

function openExternalTestSettings(): void {
  vscode.commands.executeCommand(
    "vscode-sfdx-hardis.showPipelineConfig",
    null,
    t("externalTestsSection"),
  );
}

// Only a web page is opened
function safeHttpUrl(url: unknown): string | null {
  try {
    const parsed = new URL(String(url || ""));
    return parsed.protocol === "https:" || parsed.protocol === "http:"
      ? parsed.toString()
      : null;
  } catch {
    return null;
  }
}
