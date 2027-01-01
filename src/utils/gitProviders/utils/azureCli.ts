import { parseSingleToken, ProviderCli } from "./providerCliCommands";

// The Azure DevOps resource of Microsoft Entra ID
const AZURE_DEVOPS_RESOURCE_ID = "499b84ac-1321-427f-aa17-267ca6975798";
const TENANT_TIMEOUT_MS = 3000;

export const AZURE_CLI: ProviderCli = {
  executable: "az",
  name: "Azure CLI",
  company: "Microsoft",
  downloadUrl: "https://learn.microsoft.com/cli/azure/install-azure-cli",
  wingetId: "Microsoft.AzureCLI",
  brewFormula: "azure-cli",
  windowsPath: "Microsoft SDKs\\Azure\\CLI2\\wbin\\az.cmd",
  asksOneTimeCode: false,
  // Many users of Azure DevOps have no Azure subscription: the login would fail without the flag
  loginArguments: ({ tenant }) =>
    `login --allow-no-subscriptions${tenant ? ` --tenant ${tenant}` : ""}`,
  tokenArguments: ({ tenant }) => [
    "account",
    "get-access-token",
    "--resource",
    AZURE_DEVOPS_RESOURCE_ID,
    ...(tenant ? ["--tenant", tenant] : []),
    "--query",
    "accessToken",
    "--output",
    "tsv",
  ],
  ignoredEnvVars: [],
  env: { AZURE_CORE_ONLY_SHOW_ERRORS: "true", AZURE_CORE_NO_COLOR: "true" },
  parseToken: parseSingleToken,
  notLoggedInPattern: /az login/i,
};

/**
 * The Microsoft Entra tenant an Azure DevOps organization belongs to, which the server tells to
 * anybody, or null when it does not (unknown organization, server on premise, no network).
 */
export async function readAzureOrganizationTenant(
  organizationUrl: string,
): Promise<string | null> {
  try {
    const response = await fetch(organizationUrl, {
      redirect: "manual",
      signal: AbortSignal.timeout(TENANT_TIMEOUT_MS),
    });
    return response.headers.get("X-VSS-ResourceTenant");
  } catch {
    return null;
  }
}

/** An organization backed by Microsoft accounts (tenant all zeros) refuses every token of az */
export function acceptsAzureCliTokens(tenant: string | null): boolean {
  return !tenant || /[^0-]/.test(tenant);
}
