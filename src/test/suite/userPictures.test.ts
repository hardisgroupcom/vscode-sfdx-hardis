import * as assert from "assert";
import * as fs from "fs";
import * as http from "http";
import * as os from "os";
import * as path from "path";
import { CacheManager } from "../../utils/cache-manager";
import { GitProviderGitHub } from "../../utils/gitProviders/gitProviderGitHub";
import { GitProviderGitlab } from "../../utils/gitProviders/gitProviderGitlab";
import { GitProviderBitbucket } from "../../utils/gitProviders/gitProviderBitbucket";
import { JiraProvider } from "../../utils/ticketProviders/ticketProviderJira";
import {
  initUserPictures,
  resolveUserPictures,
  toPictureDownloadUrl,
  UserPictureContext,
  UserPictures,
} from "../../utils/userPictures";
import { newAzureProviderStub } from "./azureProviderStub";
import { readModuleFile } from "./lwcSourceUtils";

const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
const PNG_URI = `data:image/png;base64,${PNG.toString("base64")}`;

suite("Pictures of the users", function () {
  // First fetch of the extension host: see httpUtils.test.ts
  this.timeout(30000);

  let server: http.Server;
  let baseUrl: string;
  let storageDir: string;
  let hits: string[] = [];
  let lastHeaders: http.IncomingHttpHeaders = {};
  const HOST = "git.example.com";

  let savedStore: unknown;

  suiteSetup(async () => {
    // In memory, in place of the store of the extension
    const values = new Map<string, unknown>();
    savedStore = (CacheManager as any).store;
    (CacheManager as any).store = {
      get: (key: string) => values.get(key),
      update: async (key: string, value: unknown) => values.set(key, value),
    };
    server = http.createServer((request, response) => {
      hits.push(request.url || "");
      lastHeaders = request.headers;
      const answer = (status: number, type: string, body: Buffer | string) => {
        response.writeHead(status, { "Content-Type": type });
        response.end(body);
      };
      switch (request.url) {
        case "/ok.png":
        case "/signed?jwt=one":
        case "/late?token=new":
          return answer(200, "image/png; api-version=7.1", PNG);
        case "/signin":
          return answer(200, "text/html", "<html>Sign in</html>");
        case "/empty":
          return answer(200, "image/png", "");
        case "/big":
          return answer(200, "image/png", Buffer.alloc(2 * 1024 * 1024));
        case "/refused":
          return answer(401, "text/plain", "no");
        case "/broken":
          return answer(500, "text/plain", "no");
        case "/cut":
          return request.socket.destroy();
        default:
          return answer(404, "text/plain", "no");
      }
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", () => resolve()),
    );
    baseUrl = `http://127.0.0.1:${(server.address() as any).port}`;
  });

  suiteTeardown(async () => {
    initUserPictures(null);
    (CacheManager as any).store = savedStore;
    await new Promise((resolve) => server.close(resolve));
  });

  setup(() => {
    storageDir = fs.mkdtempSync(path.join(os.tmpdir(), "sfh-pictures-"));
    initUserPictures(storageDir);
    hits = [];
  });

  teardown(() => {
    // A picture may still be on its way to the disk
    fs.rmSync(storageDir, { recursive: true, force: true, maxRetries: 10 });
  });

  const ask = async (
    people: any,
    context: Partial<UserPictureContext> = {},
  ): Promise<UserPictures> => {
    const all: UserPictures = {};
    await resolveUserPictures(
      people,
      { host: HOST, providers: {}, ...context },
      (pictures) => Object.assign(all, pictures),
    );
    return all;
  };
  const person = (name: string, route: string, source = "git") => ({
    key: `key-${name}`,
    name,
    url: route ? `${baseUrl}${route}` : "",
    source,
  });

  test("a picture is downloaded once, then read from the disk by the next session", async () => {
    const people = [person("Ann", "/ok.png")];
    assert.deepStrictEqual(await ask(people), { "key-Ann": PNG_URI });
    assert.deepStrictEqual(await ask(people), { "key-Ann": PNG_URI });
    initUserPictures(storageDir); // Another session: nothing in memory
    assert.deepStrictEqual(await ask(people), { "key-Ann": PNG_URI });
    assert.deepStrictEqual(hits, ["/ok.png"]);
  });

  test("an old picture is shown at once, and downloaded again for the next time", async () => {
    const people = [person("Ann", "/ok.png")];
    await ask(people);
    const [file] = fs.readdirSync(path.join(storageDir, "user-pictures"));
    const target = path.join(storageDir, "user-pictures", file);
    fs.writeFileSync(
      target,
      JSON.stringify({ at: 1000, picture: "data:image/png;base64,b2xk" }),
    );
    initUserPictures(storageDir);
    const sent: UserPictures[] = [];
    await resolveUserPictures(people, { host: HOST, providers: {} }, (p) =>
      sent.push(p),
    );
    assert.deepStrictEqual(sent, [
      { "key-Ann": "data:image/png;base64,b2xk" },
      { "key-Ann": PNG_URI },
    ]);
  });

  test("no picture, a sign-in page, an error or a huge file leave the initials", async () => {
    const routes = [
      "/missing",
      "/signin",
      "/empty",
      "/big",
      "/refused",
      "/broken",
      "/cut",
    ];
    const people = routes.map((route) => person(route, route));
    const good = person("Ann", "/ok.png");
    // The one that works is not lost among the others
    assert.deepStrictEqual(await ask([...people, good]), {
      "key-Ann": PNG_URI,
    });
    const asked = hits.length;
    assert.deepStrictEqual(await ask(people), {});
    assert.strictEqual(hits.length, asked, "none is asked again right away");
  });

  test("a damaged file of the cache is downloaded again", async () => {
    const people = [person("Ann", "/ok.png")];
    await ask(people);
    const folder = path.join(storageDir, "user-pictures");
    fs.writeFileSync(path.join(folder, fs.readdirSync(folder)[0]), '{"at": 1');
    initUserPictures(storageDir);
    assert.deepStrictEqual(await ask(people), { "key-Ann": PNG_URI });
  });

  test("a folder that can not be written keeps the pictures in memory", async () => {
    const file = path.join(storageDir, "not-a-folder");
    fs.writeFileSync(file, "");
    initUserPictures(file);
    const people = [person("Ann", "/ok.png")];
    assert.deepStrictEqual(await ask(people), { "key-Ann": PNG_URI });
    assert.deepStrictEqual(await ask(people), { "key-Ann": PNG_URI });
    assert.deepStrictEqual(hits, ["/ok.png"]);
  });

  test("anything can be asked, nothing throws", async () => {
    for (const people of [
      null,
      undefined,
      "x",
      [null, 3, {}, { key: "a" }],
      [{ key: "a", name: "Ann", source: "other", url: `${baseUrl}/ok.png` }],
      [{ key: "a", name: "Ann", source: "ticket", url: "not a url" }],
      [{ key: "a", name: "Ann", source: "ticket", url: "file:///etc/passwd" }],
      [{ key: "a", name: "constructor", source: "git" }],
    ]) {
      assert.deepStrictEqual(await ask(people), {}, JSON.stringify(people));
    }
    assert.deepStrictEqual(hits, []);
  });

  test("without the cache of the extension, the pictures still come", async () => {
    const store = (CacheManager as any).store;
    (CacheManager as any).store = undefined;
    try {
      assert.deepStrictEqual(await ask([person("Zed", "/ok.png")]), {
        "key-Zed": PNG_URI,
      });
    } finally {
      (CacheManager as any).store = store;
    }
  });

  test("a failing provider leaves the initials", async () => {
    const git = {
      getPictureHeaders: async () => {
        throw new Error("not connected");
      },
    };
    assert.deepStrictEqual(
      await ask([person("Ann", "/ok.png")], { providers: { git } }),
      {},
    );
  });

  test("a name is enough once its picture was seen, for the git users only", async () => {
    await ask([person("Bob", "/ok.png"), person("Tim", "/ok.png", "ticket")]);
    const byName = (name: string, source: string) =>
      ask([person(name, "", source)]);
    assert.deepStrictEqual(await byName("Bob", "git"), { "key-Bob": PNG_URI });
    assert.deepStrictEqual(await byName("Bob", "ticket"), {});
    assert.deepStrictEqual(await byName("Tim", "git"), {});
    assert.deepStrictEqual(
      await ask([person("Bob", "")], { host: "other.example.com" }),
      {},
    );
  });

  test("the display name is enough too, when the picture was seen with the username", async () => {
    await ask([
      { ...person("bob.martin", "/ok.png"), otherName: "Bob Martin" },
    ]);
    assert.deepStrictEqual(await ask([person("Bob Martin", "")]), {
      "key-Bob Martin": PNG_URI,
    });
  });

  test("a new signature in the address is not a new picture", async () => {
    await ask([person("Ann", "/signed?jwt=one")]);
    assert.deepStrictEqual(await ask([person("Ann", "/signed?jwt=two")]), {
      "key-Ann": PNG_URI,
    });
    assert.deepStrictEqual(await ask([person("Ann", "/signed?token=two")]), {
      "key-Ann": PNG_URI,
    });
    assert.deepStrictEqual(hits, ["/signed?jwt=one"]);
  });

  test("an address whose signature expired does not mean there is no picture", async () => {
    assert.deepStrictEqual(await ask([person("Bob", "/late?token=old")]), {});
    assert.deepStrictEqual(await ask([person("Bob", "/late?token=new")]), {
      "key-Bob": PNG_URI,
    });
  });

  test("addresses: small pictures, and none for the generated initials", () => {
    const cases: [string, string | null][] = [
      [
        "https://avatars.githubusercontent.com/u/1?v=4",
        "https://avatars.githubusercontent.com/u/1?v=4&s=64",
      ],
      [
        "https://gitlab.com/uploads/-/system/user/avatar/1/avatar.png?v=2",
        "https://gitlab.com/uploads/-/system/user/avatar/1/avatar.png?v=2&width=64",
      ],
      [
        "https://secure.gravatar.com/avatar/abc?s=80&d=identicon",
        "https://secure.gravatar.com/avatar/abc?s=64&d=404",
      ],
      [
        "https://avatar-management--avatars.us-west-2.prod.public.atl-paas.net/initials/YG-3.png",
        null,
      ],
      ["https://jira.example.com/secure/useravatar?avatarId=10122", null],
      [
        "https://jira.example.com/secure/useravatar?ownerId=me&avatarId=1",
        "https://jira.example.com/secure/useravatar?ownerId=me&avatarId=1",
      ],
      ["javascript:alert(1)", null],
      ["", null],
    ];
    for (const [url, expected] of cases) {
      assert.strictEqual(toPictureDownloadUrl(url), expected, url);
    }
  });

  test("every git provider gives the address of the picture", () => {
    const url = "https://pictures.example.com/ann.png";
    const convert = (provider: any, pullRequest: any) =>
      provider.convertToPullRequest(pullRequest, "").authorPictureUrl;
    const github = Object.create(GitProviderGitHub.prototype);
    const gitlab = Object.create(GitProviderGitlab.prototype);
    const bitbucket = Object.create(GitProviderBitbucket.prototype);
    const azure = newAzureProviderStub();
    const refs = { head: { ref: "a" }, base: { ref: "b" } };
    assert.strictEqual(
      convert(github, { ...refs, user: { login: "ann", avatar_url: url } }),
      url,
    );
    assert.strictEqual(convert(gitlab, { author: { avatar_url: url } }), url);
    assert.strictEqual(
      convert(bitbucket, { author: { links: { avatar: { href: url } } } }),
      url,
    );
    assert.strictEqual(
      convert(azure, { createdBy: { displayName: "Ann", imageUrl: url } }),
      url,
    );
    // An account that was deleted, or a server that gives no picture
    assert.strictEqual(convert(github, { ...refs, user: null }), undefined);
    assert.strictEqual(convert(gitlab, {}), undefined);
    assert.strictEqual(convert(bitbucket, { author: null }), undefined);
    assert.strictEqual(convert(azure, {}), undefined);
  });

  test("credentials only go to the server they are for", async () => {
    const azure = newAzureProviderStub();
    azure.connection = {
      serverUrl: "https://dev.azure.com/acme",
      authHandler: {
        prepareRequest: (options: any) => {
          options.headers.Authorization = "Basic secret";
        },
      },
    };
    const jira: any = Object.create(JiraProvider.prototype);
    Object.assign(jira, {
      isAuthenticated: true,
      authorization: "Bearer secret",
      jiraHost: "https://jira.example.com/",
    });
    const headers = async (provider: any, url: string) =>
      Object.keys(await provider.getPictureHeaders(url));
    for (const [provider, own] of [
      [azure, "https://dev.azure.com/acme/_apis/GraphProfile/MemberAvatars/x"],
      [jira, "https://jira.example.com/secure/useravatar?ownerId=x"],
    ] as [any, string][]) {
      assert.deepStrictEqual(await headers(provider, own), ["Authorization"]);
      for (const other of [
        "https://secure.gravatar.com/avatar/x",
        own.replace("https:", "http:"),
        own.replace(".com", ".com.evil.example"),
        "nonsense",
      ]) {
        assert.deepStrictEqual(await headers(provider, other), [], other);
      }
    }
    azure.connection = null;
    assert.deepStrictEqual(
      await headers(azure, "https://dev.azure.com/acme/x"),
      [],
    );
    // And the headers reach the server
    const git = { getPictureHeaders: async () => ({ Authorization: "me" }) };
    await ask([person("Ann", "/ok.png")], { providers: { git } });
    assert.strictEqual(lastHeaders.authorization, "me");
  });
});

suite("Avatars of the panels", () => {
  const loadAvatarUtils = () => {
    const sent: any[] = [];
    const source = readModuleFile("avatarUtils", "avatarUtils.js").replace(
      /^export function/gm,
      "function",
    );
    const module = new Function(
      "window",
      `${source}\nreturn { getAvatarClass, getUserAvatarClass };`,
    )({ sendMessageToVSCode: (message: any) => sent.push(message) });
    return { ...module, sent };
  };
  const nextTick = () => new Promise((resolve) => setTimeout(resolve, 5));

  test("the people of a rendering are asked in one message, each one once", async () => {
    const { getUserAvatarClass, getAvatarClass, sent } = loadAvatarUtils();
    const first = getUserAvatarClass("Ann", "https://x/ann.png");
    assert.strictEqual(getUserAvatarClass("Ann"), first, "same class by name");
    getUserAvatarClass("Bob");
    getUserAvatarClass("Ann", "https://x/ann.png", "ticket");
    getAvatarClass("user@mycompany.com");
    await nextTick();
    assert.strictEqual(sent.length, 1);
    assert.strictEqual(sent[0].type, "requestUserPictures");
    assert.deepStrictEqual(
      sent[0].data.people.map((p: any) => `${p.source} ${p.name} ${p.url}`),
      ["git Ann https://x/ann.png", "git Bob ", "ticket Ann https://x/ann.png"],
    );
    // The address of Bob shows up later
    getUserAvatarClass("Bob", "https://x/bob.png");
    getUserAvatarClass("Ann", "https://x/ann.png");
    await nextTick();
    assert.deepStrictEqual(
      sent[1].data.people.map((p: any) => p.name),
      ["Bob"],
    );
  });

  test("two people with the same name have their own picture", async () => {
    const { getUserAvatarClass, sent } = loadAvatarUtils();
    const first = getUserAvatarClass("John Smith", "https://x/1.png");
    const second = getUserAvatarClass("John Smith", "https://x/2.png");
    assert.notStrictEqual(first, second);
    assert.match(second.split(" ").pop()!, /^hardis-user-git-[a-z0-9-]+$/);
    assert.strictEqual(
      getUserAvatarClass("John Smith", "https://x/1.png"),
      first,
    );
    await nextTick();
    assert.deepStrictEqual(
      sent[0].data.people.map((p: any) => p.url),
      ["https://x/1.png", "https://x/2.png"],
    );
  });

  test("the class keeps the color of the initials, and is safe in a style rule", () => {
    const { getUserAvatarClass, getAvatarClass } = loadAvatarUtils();
    for (const name of ["Ann", "Zoé O'Neil", "x{}</style>", "山田 太郎"]) {
      const classes = getUserAvatarClass(name);
      assert.ok(classes.startsWith(`${getAvatarClass(name)} `));
      assert.match(classes.split(" ").pop()!, /^hardis-user-git-[a-z0-9-]+$/);
    }
    for (const name of ["", undefined, "unknown"]) {
      assert.doesNotMatch(getUserAvatarClass(name), /hardis-user/);
    }
  });

  test("no template writes the initials in the text of the page", () => {
    for (const [module, file] of [
      ["hardisDatatable", "avatarText.html"],
      ["pullRequestHeader", "pullRequestHeader.html"],
      ["pullRequestList", "pullRequestList.html"],
      ["ticketList", "ticketList.html"],
      ["pipeline", "pipeline.html"],
    ]) {
      const html = readModuleFile(module, file);
      assert.match(html, /data-initials=\{[\w.]*initials\}/i, file);
      assert.doesNotMatch(html, />\{[\w.]*initials\}</i, file);
    }
  });
});
