import * as assert from "assert";
import { CacheManager } from "../../utils/cache-manager";
import {
  forgetLastKnownPipeline,
  readLastKnownPipeline,
  saveLastKnownPipeline,
  withLastKnownState,
} from "../../utils/pipeline/lastKnownPipeline";

// The panel shows the last known state while the git provider is asked again: it must never mix
// two repositories, bring a removed branch back, or stay after a disconnection.
suite("Last known state of the DevOps Pipeline", () => {
  const ROOT = "/last-known-pipeline-test";
  const org = (branchName: string, numbers: number[] = []): any => ({
    branchName,
    orgType: "uat",
    mergeTargets: ["main"],
    level: 1,
    instanceUrl: "https://acme.my.salesforce.com",
    warnings: [],
    jobs: [{ name: "deploy", status: "success", raw: { huge: "payload" } }],
    jobsStatus: "success",
    pullRequestsInBranchSinceLastMerge: numbers.map((number) => ({
      number,
      title: `Story ${number}`,
    })),
  });
  const emptyOrg = (branchName: string): any => ({
    ...org(branchName),
    jobs: [],
    jobsStatus: "unknown",
    pullRequestsInBranchSinceLastMerge: undefined,
  });

  const savedStore = (CacheManager as any).store;

  setup(() => {
    // In memory, in place of the store of the extension
    const values = new Map<string, unknown>();
    (CacheManager as any).store = {
      get: (key: string) => values.get(key),
      update: async (key: string, value: unknown) => values.set(key, value),
      keys: () => [...values.keys()],
    };
  });

  teardown(() => {
    (CacheManager as any).store = savedStore;
  });

  test("gives back the Pull Requests and the jobs, without the raw provider answers", async () => {
    const openPullRequests: any[] = [{ number: 12, title: "Open one" }];
    await saveLastKnownPipeline(ROOT, [org("uat", [1, 2])], openPullRequests);
    const state = readLastKnownPipeline(ROOT)!;
    assert.ok(!isNaN(Date.parse(state.savedAt)));
    assert.deepStrictEqual(state.openPullRequests, openPullRequests);
    const [uat] = withLastKnownState([emptyOrg("uat")], state);
    assert.deepStrictEqual(
      uat.pullRequestsInBranchSinceLastMerge?.map((pr) => pr.number),
      [1, 2],
    );
    assert.strictEqual(uat.jobsStatus, "success");
    assert.deepStrictEqual(uat.jobs as any[], [
      { name: "deploy", status: "success" },
    ]);
  });

  test("follows the current configuration: branches, targets and orgs", async () => {
    await saveLastKnownPipeline(ROOT, [org("uat", [1]), org("old", [2])], []);
    const state = readLastKnownPipeline(ROOT);
    const current = withLastKnownState(
      [
        { ...emptyOrg("uat"), mergeTargets: ["preprod"], level: 7 },
        emptyOrg("new"),
      ],
      state,
    );
    assert.deepStrictEqual(
      current.map((o) => o.branchName),
      ["uat", "new"],
    );
    assert.deepStrictEqual(current[0].mergeTargets, ["preprod"]);
    assert.strictEqual(current[0].level, 7);
    assert.strictEqual(
      current[1].pullRequestsInBranchSinceLastMerge,
      undefined,
    );
  });

  test("is a copy: what is drawn from it does not change what is kept", async () => {
    await saveLastKnownPipeline(ROOT, [org("uat", [1])], []);
    readLastKnownPipeline(
      ROOT,
    )!.branches.uat.pullRequestsInBranchSinceLastMerge!.pop();
    assert.strictEqual(
      readLastKnownPipeline(ROOT)!.branches.uat
        .pullRequestsInBranchSinceLastMerge!.length,
      1,
    );
  });

  test("belongs to one workspace, and is gone once forgotten", async () => {
    await saveLastKnownPipeline(ROOT, [org("uat", [1])], []);
    assert.strictEqual(readLastKnownPipeline("/another-workspace"), null);
    await forgetLastKnownPipeline(ROOT);
    assert.strictEqual(readLastKnownPipeline(ROOT), null);
  });

  test("a damaged entry is ignored", async () => {
    await CacheManager.set(
      "project",
      `last-known-pipeline:${ROOT}`,
      { savedAt: "yesterday", branches: {} },
      60000,
    );
    assert.strictEqual(readLastKnownPipeline(ROOT), null);
  });
});
