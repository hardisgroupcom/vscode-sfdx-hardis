import {
  ProviderCli,
  ProviderCliOutput,
  ProviderCliToken,
} from "./providerCliCommands";

export const GITLAB_CLI: ProviderCli = {
  executable: "glab",
  name: "GitLab CLI",
  company: "GitLab",
  downloadUrl: "https://gitlab.com/gitlab-org/cli#installation",
  wingetId: "GLab.GLab",
  brewFormula: "glab",
  windowsPath: "glab\\glab.exe",
  asksOneTimeCode: false,
  // Before GitLab 19.7, a server other than gitlab.com has no login application for glab: without
  // --web, glab lets the user choose between the browser and a token
  loginArguments: ({ host }) =>
    `auth login --hostname ${host} ` +
    (host === "gitlab.com"
      ? '--web --git-protocol https --container-registry-domains "gitlab.com,gitlab.com:443,registry.gitlab.com"'
      : "--git-protocol https"),
  // The command glab has for other tools: it renews the token of a browser login (2 hours) first,
  // while glab auth status prints the one it had before. Only the host of the URL is used.
  tokenArguments: ({ host }) => [
    "auth",
    "credential-helper",
    "--repo",
    `https://${host}/owner/repo`,
  ],
  ignoredEnvVars: [
    "GITLAB_TOKEN",
    "GITLAB_ACCESS_TOKEN",
    "OAUTH_TOKEN",
    "GITLAB_HOST",
    "GL_HOST",
  ],
  env: { GLAB_NO_PROMPT: "1" },
  parseToken: parseGlabCredential,
  // A login that cannot be renewed any more (invalid_grant) has to be done again too
  notLoggedInPattern: /not authenticated|invalid_grant/i,
};

/** The token in the JSON answer of glab auth credential-helper, null for its errors */
export function parseGlabCredential(
  output: ProviderCliOutput,
): ProviderCliToken | null {
  try {
    const answer = JSON.parse(output.stdout);
    if (answer?.type !== "success" || !answer.token?.token) {
      return null;
    }
    // A personal access token has no expiry here
    const expiresAt = Date.parse(answer.token.expiry_timestamp || "");
    return {
      token: answer.token.token,
      expiresAt: Number.isNaN(expiresAt) ? null : expiresAt,
    };
  } catch {
    return null;
  }
}
