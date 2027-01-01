import * as assert from "assert";
import {
  AZURE_CLI,
  acceptsAzureCliTokens,
} from "../../utils/gitProviders/utils/azureCli";
import { GITHUB_CLI } from "../../utils/gitProviders/utils/githubCli";
import { GITLAB_CLI } from "../../utils/gitProviders/utils/gitlabCli";
import {
  forgetProviderCliToken,
  getProviderCliToken,
  parseProviderCliOutput,
  ProviderCliTokenResult,
} from "../../utils/gitProviders/utils/providerCliToken";
import { GitProviderGitHub } from "../../utils/gitProviders/gitProviderGitHub";

const MINUTE_MS = 60 * 1000;
const answer = (stdout: string) => ({ succeeded: true, stdout, stderr: "" });
const failure = (stderr: string) => ({ succeeded: false, stdout: "", stderr });
const jwt = (expiresAt: number) =>
  `e30.${Buffer.from(JSON.stringify({ exp: expiresAt / 1000 })).toString("base64url")}.sig`;

suite("Provider CLI token: output of gh, glab and az", () => {
  test("returns the token gh prints", () => {
    assert.deepStrictEqual(
      parseProviderCliOutput(GITHUB_CLI, answer("gho_abc123\n")),
      { token: "gho_abc123", expiresAt: null, reason: null },
    );
  });

  test("tells when gh has no login for the host", () => {
    for (const message of [
      "no oauth token found for acme.ghe.com\nTo get started with GitHub CLI, please run:  gh auth login",
      "no oauth token found for unknown-host.example.com",
    ]) {
      assert.strictEqual(
        parseProviderCliOutput(GITHUB_CLI, failure(message)).reason,
        "notLoggedIn",
      );
    }
  });

  test("never takes a message for a token", () => {
    for (const cli of [GITHUB_CLI, GITLAB_CLI, AZURE_CLI]) {
      assert.deepStrictEqual(
        parseProviderCliOutput(cli, answer("something went wrong")),
        { token: null, reason: "failed" },
      );
    }
  });

  test("returns the token of a browser login of glab with its expiry", () => {
    assert.deepStrictEqual(
      parseProviderCliOutput(
        GITLAB_CLI,
        answer(
          '{"type":"success","instance_url":"https://gitlab.com","token":{"type":"oauth2","token":"abc","expiry_timestamp":"2027-01-01T12:00:00Z"}}\n',
        ),
      ),
      {
        token: "abc",
        expiresAt: Date.parse("2027-01-01T12:00:00Z"),
        reason: null,
      },
    );
  });

  test("returns the personal access token glab is logged in with", () => {
    assert.deepStrictEqual(
      parseProviderCliOutput(
        GITLAB_CLI,
        answer('{"type":"success","token":{"type":"pat","token":"glpat-x"}}'),
      ),
      { token: "glpat-x", expiresAt: null, reason: null },
    );
  });

  test("tells when glab has no login, or one that cannot be renewed", () => {
    for (const message of [
      "glab is not authenticated. Use glab auth login to authenticate",
      'failed to refresh token for \\"gitlab.com\\": oauth2: \\"invalid_grant\\"',
    ]) {
      assert.strictEqual(
        parseProviderCliOutput(
          GITLAB_CLI,
          answer(`{"type":"error","message":"${message}"}`),
        ).reason,
        "notLoggedIn",
      );
    }
  });

  test("returns the token of az with the expiry it holds", () => {
    const expiresAt = Date.parse("2027-01-01T12:00:00Z");
    const token = jwt(expiresAt);
    assert.deepStrictEqual(
      parseProviderCliOutput(AZURE_CLI, answer(`${token}\r\n`)),
      { token, expiresAt, reason: null },
    );
  });

  test("tells when az is not logged in, and when it only failed", () => {
    assert.strictEqual(
      parseProviderCliOutput(
        AZURE_CLI,
        failure("ERROR: Please run 'az login' to setup account."),
      ).reason,
      "notLoggedIn",
    );
    assert.strictEqual(
      parseProviderCliOutput(
        AZURE_CLI,
        failure("ERROR: HTTPSConnectionPool: Max retries exceeded"),
      ).reason,
      "failed",
    );
  });

  test("knows the organizations that refuse the tokens of az", () => {
    assert.strictEqual(
      acceptsAzureCliTokens("00000000-0000-0000-0000-000000000000"),
      false,
    );
    assert.strictEqual(
      acceptsAzureCliTokens("72f988bf-86f1-41af-91ab-2d7cd011db47"),
      true,
    );
    assert.strictEqual(acceptsAzureCliTokens(null), true);
  });
});

suite("Provider CLI token: cache", () => {
  const target = { host: "cache-test.ghe.com" };
  let calls: number;
  let answers: ProviderCliTokenResult[];
  const read = async (): Promise<ProviderCliTokenResult> => {
    calls++;
    return answers.shift() || { token: null, reason: "failed" };
  };

  setup(() => {
    forgetProviderCliToken(GITHUB_CLI, target);
    calls = 0;
  });

  test("asks gh once, then answers from the cache", async () => {
    answers = [{ token: "gho_first", expiresAt: null, reason: null }];
    assert.strictEqual(
      (await getProviderCliToken(GITHUB_CLI, target, { read })).token,
      "gho_first",
    );
    assert.strictEqual(
      (await getProviderCliToken(GITHUB_CLI, target, { read })).token,
      "gho_first",
    );
    assert.strictEqual(calls, 1);
  });

  test("asks gh again on refresh, and keeps its new token", async () => {
    answers = [
      { token: "gho_first", expiresAt: null, reason: null },
      { token: "gho_second", expiresAt: null, reason: null },
    ];
    await getProviderCliToken(GITHUB_CLI, target, { read });
    const refreshed = await getProviderCliToken(GITHUB_CLI, target, {
      read,
      refresh: true,
    });
    assert.strictEqual(refreshed.token, "gho_second");
    assert.strictEqual(
      (await getProviderCliToken(GITHUB_CLI, target, { read })).token,
      "gho_second",
    );
    assert.strictEqual(calls, 2);
  });

  test("drops the cached token when gh no longer has a login", async () => {
    answers = [
      { token: "gho_first", expiresAt: null, reason: null },
      { token: null, reason: "notLoggedIn" },
    ];
    await getProviderCliToken(GITHUB_CLI, target, { read });
    const refreshed = await getProviderCliToken(GITHUB_CLI, target, {
      read,
      refresh: true,
    });
    assert.strictEqual(refreshed.reason, "notLoggedIn");
    answers = [{ token: "gho_again", expiresAt: null, reason: null }];
    assert.strictEqual(
      (await getProviderCliToken(GITHUB_CLI, target, { read })).token,
      "gho_again",
    );
  });

  test("shares one gh call between concurrent callers", async () => {
    answers = [{ token: "gho_shared", expiresAt: null, reason: null }];
    const results = await Promise.all([
      getProviderCliToken(GITHUB_CLI, target, { read }),
      getProviderCliToken(GITHUB_CLI, target, { read }),
      getProviderCliToken(GITHUB_CLI, target, { read }),
    ]);
    assert.deepStrictEqual(
      results.map((result) => result.token),
      ["gho_shared", "gho_shared", "gho_shared"],
    );
    assert.strictEqual(calls, 1);
  });

  test("forgets the token of a host on disconnection", async () => {
    answers = [
      { token: "gho_first", expiresAt: null, reason: null },
      { token: "gho_second", expiresAt: null, reason: null },
    ];
    await getProviderCliToken(GITHUB_CLI, target, { read });
    forgetProviderCliToken(GITHUB_CLI, target);
    assert.strictEqual(
      (await getProviderCliToken(GITHUB_CLI, target, { read })).token,
      "gho_second",
    );
  });

  test("asks again shortly before the token expires, not earlier", async () => {
    const now = Date.now();
    answers = [
      { token: "gho_hour", expiresAt: now + 60 * MINUTE_MS, reason: null },
    ];
    await getProviderCliToken(GITHUB_CLI, target, { read });
    await getProviderCliToken(GITHUB_CLI, target, { read });
    assert.strictEqual(calls, 1);

    answers = [
      { token: "gho_ending", expiresAt: now + 3 * MINUTE_MS, reason: null },
      { token: "gho_new", expiresAt: now + 60 * MINUTE_MS, reason: null },
    ];
    await getProviderCliToken(GITHUB_CLI, target, { read, refresh: true });
    assert.strictEqual(
      (await getProviderCliToken(GITHUB_CLI, target, { read })).token,
      "gho_new",
    );
  });

  test("keeps the tokens of two tools and two tenants apart", async () => {
    answers = [
      { token: "one", expiresAt: null, reason: null },
      { token: "two", expiresAt: null, reason: null },
    ];
    const first = { ...target, tenant: "72f988bf-86f1-41af-91ab-2d7cd011db47" };
    const second = {
      ...target,
      tenant: "72f988bf-86f1-41af-91ab-2d7cd011db48",
    };
    await getProviderCliToken(AZURE_CLI, first, { read });
    await getProviderCliToken(AZURE_CLI, second, { read });
    assert.strictEqual(
      (await getProviderCliToken(AZURE_CLI, first, { read })).token,
      "one",
    );
    assert.strictEqual(calls, 2);
  });
});

suite("GitHub CLI token: client of the GitHub provider", () => {
  const host = "acme.ghe.com";
  let originalFetch: typeof globalThis.fetch;
  let sentTokens: string[];
  let urls: string[];

  // GitHub accepts only gho_valid: any other token gets 401
  setup(() => {
    originalFetch = globalThis.fetch;
    sentTokens = [];
    urls = [];
    globalThis.fetch = (async (url: any, init: any) => {
      const headers = new Headers(init?.headers);
      const token = String(headers.get("authorization") || "").replace(
        "token ",
        "",
      );
      sentTokens.push(token);
      urls.push(String(url));
      const ok = token === "gho_valid";
      return new Response(
        JSON.stringify(
          ok ? { login: "someone" } : { message: "Bad credentials" },
        ),
        {
          status: ok ? 200 : 401,
          headers: { "content-type": "application/json" },
        },
      );
    }) as typeof globalThis.fetch;
  });

  teardown(() => {
    globalThis.fetch = originalFetch;
  });

  function cliClient(answers: ProviderCliTokenResult[], refreshes: boolean[]) {
    const getToken = async (
      _cli: unknown,
      _target: unknown,
      options: { refresh?: boolean } = {},
    ): Promise<ProviderCliTokenResult> => {
      refreshes.push(options.refresh === true);
      return answers.shift() || { token: null, reason: "failed" };
    };
    const provider: any = Object.create(GitProviderGitHub.prototype);
    return provider.createCliClient(host, getToken);
  }

  test("calls the API of the host with the cached token", async () => {
    const refreshes: boolean[] = [];
    const client = cliClient(
      [{ token: "gho_valid", expiresAt: null, reason: null }],
      refreshes,
    );
    await client.request("GET /user");
    assert.deepStrictEqual(sentTokens, ["gho_valid"]);
    assert.ok(urls[0].startsWith("https://api.acme.ghe.com/user"));
    assert.deepStrictEqual(refreshes, [false]);
  });

  test("asks gh again when GitHub refuses the cached token, and sends the request again", async () => {
    const refreshes: boolean[] = [];
    const client = cliClient(
      [
        { token: "gho_revoked", expiresAt: null, reason: null },
        { token: "gho_valid", expiresAt: null, reason: null },
      ],
      refreshes,
    );
    const response = await client.request("GET /user");
    assert.strictEqual(response.data.login, "someone");
    assert.deepStrictEqual(sentTokens, ["gho_revoked", "gho_valid"]);
    assert.deepStrictEqual(refreshes, [false, true]);
  });

  test("gives up when gh has nothing better than the refused token", async () => {
    const refreshes: boolean[] = [];
    const client = cliClient(
      [
        { token: "gho_revoked", expiresAt: null, reason: null },
        { token: "gho_revoked", expiresAt: null, reason: null },
      ],
      refreshes,
    );
    await assert.rejects(
      client.request("GET /user"),
      (e: any) => e.status === 401,
    );
    assert.deepStrictEqual(sentTokens, ["gho_revoked"]);
  });
});
