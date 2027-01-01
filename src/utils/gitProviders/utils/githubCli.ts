import { parseSingleToken, ProviderCli } from "./providerCliCommands";

// gh does not create a token: it hands out the OAuth token it already holds, with the scopes of
// that login (repo, read:org...)
export const GITHUB_CLI: ProviderCli = {
  executable: "gh",
  name: "GitHub CLI",
  company: "GitHub",
  downloadUrl: "https://cli.github.com/",
  wingetId: "GitHub.cli",
  brewFormula: "gh",
  windowsPath: "GitHub CLI\\gh.exe",
  asksOneTimeCode: true,
  loginArguments: ({ host }) =>
    `auth login --hostname ${host} --web --git-protocol https`,
  tokenArguments: ({ host }) => ["auth", "token", "--hostname", host],
  ignoredEnvVars: [
    "GH_TOKEN",
    "GITHUB_TOKEN",
    "GH_ENTERPRISE_TOKEN",
    "GITHUB_ENTERPRISE_TOKEN",
    "GH_HOST",
  ],
  env: { GH_PROMPT_DISABLED: "1" },
  parseToken: parseSingleToken,
  notLoggedInPattern: /not logged|no oauth token|gh auth login/i,
};
