import * as assert from "assert";
import {
  forgetGitHubCliToken,
  getGitHubCliToken,
  GitHubCliTokenResult,
  parseGitHubCliTokenOutput,
} from "../../utils/gitProviders/utils/githubCliToken";
import { GitProviderGitHub } from "../../utils/gitProviders/gitProviderGitHub";

suite("GitHub CLI token: output of gh auth token", () => {
  test("returns the token gh prints", () => {
    assert.deepStrictEqual(
      parseGitHubCliTokenOutput(null, "gho_abc123\n", ""),
      { token: "gho_abc123", reason: null },
    );
  });

  test("tells when gh is not installed", () => {
    const error = Object.assign(new Error("spawn gh ENOENT"), {
      code: "ENOENT",
    });
    assert.deepStrictEqual(parseGitHubCliTokenOutput(error, "", ""), {
      token: null,
      reason: "notInstalled",
    });
  });

  test("tells when gh is not logged in to the host", () => {
    const error = Object.assign(new Error("Command failed"), { code: 1 });
    assert.deepStrictEqual(
      parseGitHubCliTokenOutput(
        error,
        "",
        "no oauth token found for acme.ghe.com\nTo get started with GitHub CLI, please run:  gh auth login",
      ),
      { token: null, reason: "notLoggedIn" },
    );
  });

  test("tells when gh has no token for the host", () => {
    const error = Object.assign(new Error("Command failed"), { code: 1 });
    assert.deepStrictEqual(
      parseGitHubCliTokenOutput(
        error,
        "",
        "no oauth token found for unknown-host.example.com",
      ),
      { token: null, reason: "notLoggedIn" },
    );
  });

  test("never takes a message for a token", () => {
    assert.deepStrictEqual(
      parseGitHubCliTokenOutput(null, "something went wrong", ""),
      { token: null, reason: "failed" },
    );
  });
});

suite("GitHub CLI token: cache", () => {
  const host = "cache-test.ghe.com";
  let calls: number;
  let answers: GitHubCliTokenResult[];
  const read = async (): Promise<GitHubCliTokenResult> => {
    calls++;
    return answers.shift() || { token: null, reason: "failed" };
  };

  setup(() => {
    forgetGitHubCliToken(host);
    calls = 0;
  });

  test("asks gh once, then answers from the cache", async () => {
    answers = [{ token: "gho_first", reason: null }];
    assert.strictEqual(
      (await getGitHubCliToken(host, { read })).token,
      "gho_first",
    );
    assert.strictEqual(
      (await getGitHubCliToken(host, { read })).token,
      "gho_first",
    );
    assert.strictEqual(calls, 1);
  });

  test("asks gh again on refresh, and keeps its new token", async () => {
    answers = [
      { token: "gho_first", reason: null },
      { token: "gho_second", reason: null },
    ];
    await getGitHubCliToken(host, { read });
    const refreshed = await getGitHubCliToken(host, { read, refresh: true });
    assert.strictEqual(refreshed.token, "gho_second");
    assert.strictEqual(
      (await getGitHubCliToken(host, { read })).token,
      "gho_second",
    );
    assert.strictEqual(calls, 2);
  });

  test("drops the cached token when gh no longer has a login", async () => {
    answers = [
      { token: "gho_first", reason: null },
      { token: null, reason: "notLoggedIn" },
    ];
    await getGitHubCliToken(host, { read });
    const refreshed = await getGitHubCliToken(host, { read, refresh: true });
    assert.strictEqual(refreshed.reason, "notLoggedIn");
    answers = [{ token: "gho_again", reason: null }];
    assert.strictEqual(
      (await getGitHubCliToken(host, { read })).token,
      "gho_again",
    );
  });

  test("shares one gh call between concurrent callers", async () => {
    answers = [{ token: "gho_shared", reason: null }];
    const results = await Promise.all([
      getGitHubCliToken(host, { read }),
      getGitHubCliToken(host, { read }),
      getGitHubCliToken(host, { read }),
    ]);
    assert.deepStrictEqual(
      results.map((result) => result.token),
      ["gho_shared", "gho_shared", "gho_shared"],
    );
    assert.strictEqual(calls, 1);
  });

  test("forgets the token of a host on disconnection", async () => {
    answers = [
      { token: "gho_first", reason: null },
      { token: "gho_second", reason: null },
    ];
    await getGitHubCliToken(host, { read });
    forgetGitHubCliToken(host);
    assert.strictEqual(
      (await getGitHubCliToken(host, { read })).token,
      "gho_second",
    );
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

  function cliClient(answers: GitHubCliTokenResult[], refreshes: boolean[]) {
    const getToken = async (
      _host: string,
      options: { refresh?: boolean } = {},
    ): Promise<GitHubCliTokenResult> => {
      refreshes.push(options.refresh === true);
      return answers.shift() || { token: null, reason: "failed" };
    };
    const provider: any = Object.create(GitProviderGitHub.prototype);
    return provider.createCliClient(host, getToken);
  }

  test("calls the API of the host with the cached token", async () => {
    const refreshes: boolean[] = [];
    const client = cliClient([{ token: "gho_valid", reason: null }], refreshes);
    await client.request("GET /user");
    assert.deepStrictEqual(sentTokens, ["gho_valid"]);
    assert.ok(urls[0].startsWith("https://api.acme.ghe.com/user"));
    assert.deepStrictEqual(refreshes, [false]);
  });

  test("asks gh again when GitHub refuses the cached token, and sends the request again", async () => {
    const refreshes: boolean[] = [];
    const client = cliClient(
      [
        { token: "gho_revoked", reason: null },
        { token: "gho_valid", reason: null },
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
        { token: "gho_revoked", reason: null },
        { token: "gho_revoked", reason: null },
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
