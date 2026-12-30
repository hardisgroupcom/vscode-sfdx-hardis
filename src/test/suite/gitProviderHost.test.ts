import * as assert from "assert";
import {
  githubApiBaseUrl,
  isGheComHost,
  parseForcedGitProvider,
  providerNameFromHost,
} from "../../utils/gitProviders/utils/gitProviderHost";

suite("Git provider from the remote host", () => {
  test("recognizes GitHub Enterprise Cloud with data residency (*.ghe.com)", () => {
    assert.strictEqual(providerNameFromHost("acme.ghe.com"), "github");
    assert.strictEqual(providerNameFromHost("My-Company.GHE.com"), "github");
  });

  test("keeps recognizing the hosts that name their product", () => {
    assert.strictEqual(providerNameFromHost("github.com"), "github");
    assert.strictEqual(providerNameFromHost("github.acme.com"), "github");
    assert.strictEqual(providerNameFromHost("gitlab.acme.com"), "gitlab");
    assert.strictEqual(providerNameFromHost("gitea.acme.com"), "gitea");
    assert.strictEqual(providerNameFromHost("dev.azure.com"), "azure");
    assert.strictEqual(providerNameFromHost("acme.visualstudio.com"), "azure");
    assert.strictEqual(providerNameFromHost("bitbucket.org"), "bitbucket");
  });

  test("returns null for a host that does not name its product", () => {
    assert.strictEqual(providerNameFromHost("git.acme.com"), null);
    assert.strictEqual(providerNameFromHost("ghe.acme.com"), null);
    assert.strictEqual(providerNameFromHost(""), null);
  });

  test("recognizes only <subdomain>.ghe.com hosts as GitHub Enterprise Cloud", () => {
    assert.strictEqual(isGheComHost("acme.ghe.com"), true);
    assert.strictEqual(isGheComHost("ghe.com"), false);
    assert.strictEqual(isGheComHost("acme.ghe.com.evil.io"), false);
  });
});

suite("Git provider forced in .sfdx-hardis.yml", () => {
  test("forces the provider it names, whatever the case", () => {
    assert.strictEqual(parseForcedGitProvider("github"), "github");
    assert.strictEqual(parseForcedGitProvider(" GitLab "), "gitlab");
    assert.strictEqual(parseForcedGitProvider("gitea"), "gitea");
  });

  test("lets the host decide with autodetect, no value or an unknown value", () => {
    assert.strictEqual(parseForcedGitProvider("autodetect"), null);
    assert.strictEqual(parseForcedGitProvider(undefined), null);
    assert.strictEqual(parseForcedGitProvider(""), null);
    assert.strictEqual(parseForcedGitProvider("svn"), null);
  });
});

suite("GitHub API root of a host", () => {
  test("uses the Octokit default for github.com", () => {
    assert.strictEqual(githubApiBaseUrl("github.com"), undefined);
  });

  test("uses api.<subdomain>.ghe.com for GitHub Enterprise Cloud with data residency", () => {
    assert.strictEqual(
      githubApiBaseUrl("acme.ghe.com"),
      "https://api.acme.ghe.com",
    );
    assert.strictEqual(
      githubApiBaseUrl("ACME.ghe.com"),
      "https://api.acme.ghe.com",
    );
  });

  test("uses <host>/api/v3 for GitHub Enterprise Server", () => {
    assert.strictEqual(
      githubApiBaseUrl("github.acme.com"),
      "https://github.acme.com/api/v3",
    );
  });
});
