import type { ProviderName } from "../types";

const CONFIGURABLE_PROVIDERS: ProviderName[] = [
  "gitlab",
  "github",
  "azure",
  "bitbucket",
  "gitea",
];

/**
 * The provider forced by the gitProvider property of .sfdx-hardis.yml, or null when the host of
 * the remote must decide: "autodetect" (the default), no value, or a value no provider has.
 */
export function parseForcedGitProvider(value: unknown): ProviderName | null {
  const configured = String(value ?? "")
    .trim()
    .toLowerCase();
  return (
    CONFIGURABLE_PROVIDERS.find((provider) => provider === configured) || null
  );
}

/**
 * The provider a remote host names (handles on-premise domains like gitlab.company.com), or null
 * for a host that does not name its product.
 */
export function providerNameFromHost(host: string): ProviderName | null {
  const hostLower = (host || "").toLowerCase();
  if (hostLower.includes("gitlab")) {
    return "gitlab";
  }
  // Gitea is self-hosted and mimics the GitHub API: only obvious "gitea" hosts are recognized,
  // the others must be declared with the gitProvider property
  if (hostLower.includes("gitea")) {
    return "gitea";
  }
  if (hostLower.includes("github") || isGheComHost(hostLower)) {
    return "github";
  }
  if (
    hostLower.includes("dev.azure") ||
    hostLower.includes("visualstudio") ||
    hostLower.includes("azure")
  ) {
    return "azure";
  }
  if (hostLower.includes("bitbucket")) {
    return "bitbucket";
  }
  return null;
}

/** Whether a host is a GitHub Enterprise Cloud instance with data residency (<subdomain>.ghe.com) */
export function isGheComHost(host: string): boolean {
  return /^[a-z0-9-]+\.ghe\.com$/i.test((host || "").trim());
}

/**
 * REST root of the GitHub instance of a host, for Octokit (which derives the GraphQL root from it):
 * - github.com: undefined, the Octokit default (api.github.com)
 * - GitHub Enterprise Cloud with data residency (<subdomain>.ghe.com): api.<subdomain>.ghe.com
 * - GitHub Enterprise Server: <host>/api/v3
 */
export function githubApiBaseUrl(host: string): string | undefined {
  const hostLower = (host || "").trim().toLowerCase();
  if (hostLower === "github.com" || hostLower === "www.github.com") {
    return undefined;
  }
  if (isGheComHost(hostLower)) {
    return `https://api.${hostLower}`;
  }
  return `https://${host.trim()}/api/v3`;
}
