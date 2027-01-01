import * as assert from "assert";
import * as vscode from "vscode";
import { BearerCredentialHandler } from "azure-devops-node-api/handlers/bearertoken";
import { CacheManager } from "../../utils/cache-manager";
import { GitProviderGitlab } from "../../utils/gitProviders/gitProviderGitlab";
import { AZURE_CLI } from "../../utils/gitProviders/utils/azureCli";
import { GITLAB_CLI } from "../../utils/gitProviders/utils/gitlabCli";
import {
  forgetProviderCliToken,
  getProviderCliToken,
} from "../../utils/gitProviders/utils/providerCliToken";
import { SecretsManager } from "../../utils/secretsManager";
import { newAzureProviderStub } from "./azureProviderStub";

suite("Git providers connected with a CLI login", () => {
  const originals = {
    getSecret: SecretsManager.getSecret,
    resolveSecret: SecretsManager.resolveSecret,
    cacheGet: CacheManager.get,
    cacheSet: CacheManager.set,
    fetch: globalThis.fetch,
  };
  let secrets: Record<string, string>;

  setup(() => {
    secrets = {};
    (SecretsManager as any).getSecret = async (key: string) => secrets[key];
    (SecretsManager as any).resolveSecret = async (key: string) =>
      secrets[key] ? { value: secrets[key], source: "storage" } : undefined;
    (CacheManager as any).get = () => undefined;
    (CacheManager as any).set = async () => {};
  });

  teardown(() => {
    (SecretsManager as any).getSecret = originals.getSecret;
    (SecretsManager as any).resolveSecret = originals.resolveSecret;
    (CacheManager as any).get = originals.cacheGet;
    (CacheManager as any).set = originals.cacheSet;
    globalThis.fetch = originals.fetch;
  });

  suite("GitLab", () => {
    const target = { host: "gitlab.acme.com" };
    let sentHeaders: Headers[];

    const newProvider = (): any => {
      const provider: any = new (GitProviderGitlab as any)();
      provider.repoInfo = {
        providerName: "gitlab",
        host: target.host,
        owner: "group",
        repo: "project",
        remoteUrl: "https://gitlab.acme.com/group/project.git",
        webUrl: "https://gitlab.acme.com/group/project",
      };
      provider.hostKey = "GITLAB_ACME_COM";
      provider.logApiCall = async () => {};
      return provider;
    };

    setup(() => {
      sentHeaders = [];
      globalThis.fetch = (async (request: Request) => {
        sentHeaders.push(request.headers);
        return new Response(JSON.stringify({ id: 1 }), {
          headers: { "content-type": "application/json" },
        });
      }) as typeof globalThis.fetch;
    });

    teardown(() => forgetProviderCliToken(GITLAB_CLI, target));

    test("sends the glab token as a Bearer token and gives it to the commands", async () => {
      secrets.GITLAB_ACME_COM_GITLAB_CLI_AUTH = "true";
      await getProviderCliToken(GITLAB_CLI, target, {
        read: async () => ({
          token: "oauth-token",
          expiresAt: null,
          reason: null,
        }),
      });
      const provider = newProvider();
      await provider.initialize();

      assert.strictEqual(provider.isActive, true);
      assert.ok(sentHeaders.length > 0);
      for (const headers of sentHeaders) {
        assert.strictEqual(headers.get("authorization"), "Bearer oauth-token");
        assert.strictEqual(headers.get("private-token"), null);
      }
      assert.strictEqual(await provider.getNativeSessionToken(), "oauth-token");
    });

    test("asks glab again when GitLab refuses its token, and sends the request again", async () => {
      secrets.GITLAB_ACME_COM_GITLAB_CLI_AUTH = "true";
      const keep = (token: string, delayMs = 0) =>
        getProviderCliToken(GITLAB_CLI, target, {
          refresh: true,
          read: async () => {
            await new Promise((resolve) => setTimeout(resolve, delayMs));
            return { token, expiresAt: null, reason: null };
          },
        });
      await keep("revoked");
      const provider = newProvider();
      await provider.initialize();
      sentHeaders = [];
      globalThis.fetch = (async (request: Request) => {
        sentHeaders.push(request.headers);
        const ok = request.headers.get("authorization") === "Bearer renewed";
        if (!ok) {
          // A call to glab in progress is shared: the client gets this answer
          void keep("renewed", 200);
        }
        return new Response(JSON.stringify(ok ? { id: 1 } : {}), {
          status: ok ? 200 : 401,
          headers: { "content-type": "application/json" },
        });
      }) as typeof globalThis.fetch;

      const user = await provider.gitlabClient.Users.showCurrentUser();

      assert.strictEqual(user.id, 1);
      assert.deepStrictEqual(
        sentHeaders.map((headers) => headers.get("authorization")),
        ["Bearer revoked", "Bearer renewed"],
      );
    });

    test("still connects with a pasted token, never asking glab", async () => {
      secrets.GITLAB_ACME_COM_TOKEN = "glpat-pasted";
      const provider = newProvider();
      await provider.initialize();

      assert.strictEqual(provider.isActive, true);
      for (const headers of sentHeaders) {
        assert.strictEqual(headers.get("private-token"), "glpat-pasted");
      }
      assert.strictEqual(await provider.getNativeSessionToken(), null);
    });
  });

  suite("Azure DevOps", () => {
    const target = {
      host: "dev.azure.com",
      tenant: "72f988bf-86f1-41af-91ab-2d7cd011db47",
    };
    const keepToken = (token: string) =>
      getProviderCliToken(AZURE_CLI, target, {
        refresh: true,
        read: async () => ({ token, expiresAt: null, reason: null }),
      });

    teardown(() => forgetProviderCliToken(AZURE_CLI, target));

    test("renews the az token in the handler the API clients share, and gives it to the commands", async () => {
      await keepToken("az-renewed");
      const provider = newAzureProviderStub();
      provider.hostKey = "DEV_AZURE_COM";
      provider.credentialsCheckedAt = 0;
      provider.credentialsCheck = null;
      provider.usesPersonalAccessToken = false;
      provider.resetPullRequestBuildIndex = () => {};
      provider.cliTarget = target;
      provider.isActive = true;
      provider.oauthHandler = new BearerCredentialHandler("az-expired");

      await provider.refreshCredentials();

      assert.strictEqual(provider.oauthHandler.token, "az-renewed");
      assert.strictEqual(await provider.getNativeSessionToken(), "az-renewed");
    });

    test("uses the tenant of the organization of the repository, not the one of another organization of the host", async () => {
      const provider = newAzureProviderStub();
      provider.hostKey = "DEV_AZURE_COM";
      const serverTenant = (tenant: string | null) => {
        globalThis.fetch = (async () =>
          new Response(null, {
            headers: tenant ? { "X-VSS-ResourceTenant": tenant } : {},
          })) as typeof globalThis.fetch;
      };
      assert.strictEqual(await provider.readCliTarget(), null);

      secrets.DEV_AZURE_COM_AZURE_CLI_AUTH =
        "11111111-1111-1111-1111-111111111111";
      serverTenant(target.tenant);
      assert.deepStrictEqual(await provider.readCliTarget(), target);

      // The server does not tell it: the stored tenant
      serverTenant(null);
      assert.strictEqual(
        (await provider.readCliTarget()).tenant,
        secrets.DEV_AZURE_COM_AZURE_CLI_AUTH,
      );

      // An organization that refuses az is connected another way
      serverTenant("00000000-0000-0000-0000-000000000000");
      assert.strictEqual(await provider.readCliTarget(), null);
    });

    test("keeps the PAT of an organization that refuses az next to the az choice of another one", async () => {
      const originalSet = SecretsManager.setSecret;
      const originalDelete = SecretsManager.deleteSecret;
      (SecretsManager as any).setSecret = async (key: string, value: string) =>
        void (secrets[key] = value);
      (SecretsManager as any).deleteSecret = async (key: string) =>
        void delete secrets[key];
      const originalInput = vscode.window.showInputBox;
      const originalMessage = vscode.window.showInformationMessage;
      try {
        const provider = newAzureProviderStub();
        provider.hostKey = "DEV_AZURE_COM";
        provider.initialize = async () => {};
        secrets.DEV_AZURE_COM_TOKEN = "pat-of-another-organization";
        await provider.authenticateWithCli(target);
        assert.deepStrictEqual(secrets, {
          DEV_AZURE_COM_TOKEN: "pat-of-another-organization",
          DEV_AZURE_COM_AZURE_CLI_AUTH: target.tenant,
        });

        (vscode.window as any).showInputBox = async () => "new-pat";
        (vscode.window as any).showInformationMessage = async (
          ...args: unknown[]
        ) => args[2];
        const pasteIn = async (tenant: string) => {
          globalThis.fetch = (async () =>
            new Response(null, {
              headers: { "X-VSS-ResourceTenant": tenant },
            })) as typeof globalThis.fetch;
          await provider.authenticateWithPAT();
        };
        await pasteIn("00000000-0000-0000-0000-000000000000");
        assert.deepStrictEqual(secrets, {
          DEV_AZURE_COM_TOKEN: "new-pat",
          DEV_AZURE_COM_AZURE_CLI_AUTH: target.tenant,
        });

        // In an organization that accepts az, the PAT replaces it
        await pasteIn(target.tenant);
        assert.deepStrictEqual(secrets, { DEV_AZURE_COM_TOKEN: "new-pat" });
      } finally {
        (SecretsManager as any).setSecret = originalSet;
        (SecretsManager as any).deleteSecret = originalDelete;
        (vscode.window as any).showInputBox = originalInput;
        (vscode.window as any).showInformationMessage = originalMessage;
      }
    });

    test("does not ask az again and again when its login was refused", async () => {
      const provider = newAzureProviderStub();
      provider.hostKey = "DEV_AZURE_COM";
      provider.credentialsCheckedAt = 0;
      provider.credentialsCheck = null;
      provider.usesPersonalAccessToken = false;
      provider.cliTarget = target;
      provider.isActive = false;
      let initialized = false;
      provider.initialize = async () => {
        initialized = true;
      };

      await provider.refreshCredentials();

      assert.strictEqual(initialized, false);
    });
  });
});
