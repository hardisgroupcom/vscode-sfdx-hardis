import * as assert from "assert";
import { PullRequest } from "../../utils/gitProviders/types";
import {
  hasMergeConflicts,
  mapAzureMergeStatus,
  mapGitHubMergeable,
  mapGitLabMergeStatus,
} from "../../utils/gitProviders/utils/mergeStatus";
import { extractMember, readModuleFile } from "./lwcSourceUtils";

function pr(overrides: Partial<PullRequest> & { number: number }): PullRequest {
  return {
    id: overrides.number,
    title: `PR ${overrides.number}`,
    description: "",
    sourceBranch: `feature/story-${overrides.number}`,
    targetBranch: "integration",
    authorLabel: "someone",
    state: "open",
    webUrl: `https://git.example.com/pr/${overrides.number}`,
    jobsStatus: "success",
    createdAt: "2026-09-01T10:00:00Z",
    ...overrides,
  };
}

suite("Merge conflicts on the DevOps Pipeline diagram", () => {
  suite("provider payload mapping", () => {
    test("GitHub GraphQL mergeable", () => {
      assert.strictEqual(mapGitHubMergeable("CONFLICTING"), "conflicts");
      assert.strictEqual(mapGitHubMergeable("MERGEABLE"), "mergeable");
      assert.strictEqual(mapGitHubMergeable("UNKNOWN"), "unknown");
      assert.strictEqual(mapGitHubMergeable(undefined), "unknown");
      assert.strictEqual(mapGitHubMergeable(null), "unknown");
    });

    test("Gitea sends mergeable as a boolean", () => {
      assert.strictEqual(mapGitHubMergeable(false), "conflicts");
      assert.strictEqual(mapGitHubMergeable(true), "mergeable");
    });

    test("GitLab reads only the conflict values of detailed_merge_status", () => {
      assert.strictEqual(
        mapGitLabMergeStatus({ detailed_merge_status: "conflict" }),
        "conflicts",
      );
      assert.strictEqual(
        mapGitLabMergeStatus({ detailed_merge_status: "broken_status" }),
        "conflicts",
      );
      assert.strictEqual(
        mapGitLabMergeStatus({ detailed_merge_status: "mergeable" }),
        "mergeable",
      );
      // Blocked for another reason: not a conflict, and not "mergeable" either
      assert.strictEqual(
        mapGitLabMergeStatus({ detailed_merge_status: "not_approved" }),
        "unknown",
      );
      assert.strictEqual(
        mapGitLabMergeStatus({ detailed_merge_status: "checking" }),
        "unknown",
      );
    });

    test("GitLab falls back on merge_status", () => {
      assert.strictEqual(
        mapGitLabMergeStatus({ merge_status: "cannot_be_merged" }),
        "conflicts",
      );
      assert.strictEqual(
        mapGitLabMergeStatus({ merge_status: "can_be_merged" }),
        "mergeable",
      );
      assert.strictEqual(
        mapGitLabMergeStatus({ merge_status: "unchecked" }),
        "unknown",
      );
      assert.strictEqual(mapGitLabMergeStatus({}), "unknown");
    });

    test("Azure DevOps PullRequestAsyncStatus", () => {
      assert.strictEqual(mapAzureMergeStatus({ mergeStatus: 2 }), "conflicts");
      assert.strictEqual(mapAzureMergeStatus({ mergeStatus: 3 }), "mergeable");
      // Queued, rejected by policy and internal failure are not conflicts
      assert.strictEqual(mapAzureMergeStatus({ mergeStatus: 1 }), "unknown");
      assert.strictEqual(mapAzureMergeStatus({ mergeStatus: 4 }), "unknown");
      assert.strictEqual(mapAzureMergeStatus({ mergeStatus: 5 }), "unknown");
      assert.strictEqual(mapAzureMergeStatus({}), "unknown");
    });

    test("only an explicit conflict verdict counts", () => {
      assert.strictEqual(hasMergeConflicts(pr({ number: 1 })), false);
      assert.strictEqual(
        hasMergeConflicts(pr({ number: 1, mergeStatus: "unknown" })),
        false,
      );
      assert.strictEqual(
        hasMergeConflicts(pr({ number: 1, mergeStatus: "conflicts" })),
        true,
      );
      assert.strictEqual(hasMergeConflicts(null), false);
    });
  });

  // The branch window of the DevOps Pipeline lists the Pull Requests in a table. The component
  // cannot be instantiated in the extension test host, so the two members that decide whether
  // the merge conflicts column is there are lifted out of the source and run for real.
  suite("branch window list", () => {
    // The rows of s/pullRequestList, run for real on the rows s/pipeline hands it
    function listRows(pullRequests: any[]): any[] {
      const js = readModuleFile("pullRequestList", "pullRequestList.js");
      const view = new Function(
        "safeWebUrl",
        `return { ${extractMember(js, "get rows()")} };`,
      )((value: string) => value || "");
      return Object.assign(view, {
        filtered: pullRequests,
        selectable: false,
        showStatus: true,
        selectedNumbers: [],
        ["_selectedNumbers"]: [],
        t: (key: string) => key,
      }).rows;
    }

    test("a conflicting Pull Request shows the merge conflicts pill on its row", () => {
      const rows = listRows([
        { number: 1, mergeConflictLabel: "" },
        {
          number: 2,
          mergeConflictLabel: "Merge conflicts",
          mergeConflictPillClass: "hardis-pill hardis-status-failed",
          mergeConflictTooltip: "No longer merges",
        },
      ]);
      assert.strictEqual(rows[0].hasConflicts, false);
      assert.strictEqual(rows[1].hasConflicts, true);
      assert.strictEqual(rows[1].conflictLabel, "Merge conflicts");
      assert.strictEqual(rows[1].conflictTooltip, "No longer merges");
      // Next to the job status, where the reader is already looking for a state
      assert.match(
        readModuleFile("pullRequestList", "pullRequestList.html"),
        /class="hardis-list-status">\s*<template if:true=\{row\.hasConflicts\}>[\s\S]*?<template if:true=\{row\.hasStatus\}>/,
      );
    });

    test("a list where nothing conflicts shows no pill", () => {
      const rows = listRows([
        { number: 1, mergeConflictLabel: "" },
        { number: 2 },
      ]);
      assert.deepStrictEqual(
        rows.map((row: any) => row.hasConflicts),
        [false, false],
      );
    });

    test("the row pill is built from the provider verdict alone", () => {
      const js = readModuleFile("pipeline", "pipeline.js");
      const mapper = js.slice(js.indexOf("_mapPrsWithIcons(prs)"));
      const body = mapper.slice(0, mapper.indexOf("\n  get "));
      // "unknown" is "no answer", never "no conflict": only an explicit conflict is marked
      assert.ok(body.includes('pr.mergeStatus === "conflicts"'));
      assert.ok(body.includes('this.t("legendMergeConflicts")'));
      assert.ok(body.includes('this.t("mergeConflictsTooltip")'));
    });
  });
});
