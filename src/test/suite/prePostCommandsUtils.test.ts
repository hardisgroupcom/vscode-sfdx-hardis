import * as assert from "assert";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import * as yaml from "js-yaml";
import {
  deleteExternalTestGate,
  listPrePostCommandsForPullRequest,
  listExternalTestGateIdsOfPullRequestFile,
  normalizeExternalTestGateToSave,
  savePrePostCommand,
  saveExternalTestGate,
  ExternalTestGateSaveError,
} from "../../utils/prePostCommandsUtils";
import { PullRequest } from "../../utils/gitProviders/types";

// Minimal PullRequest-shaped object: only `number` is read by the functions
// under test.
function pr(number: number): PullRequest {
  return { id: String(number), title: "Test PR", number } as PullRequest;
}

function actionsFilePath(workspaceRoot: string, prNumber: number): string {
  const fileName =
    prNumber === -1 ? ".sfdx-hardis.draft.yml" : `.sfdx-hardis.${prNumber}.yml`;
  return path.join(workspaceRoot, "scripts", "actions", fileName);
}

function writeActionsFile(
  workspaceRoot: string,
  prNumber: number,
  content: Record<string, unknown>,
): void {
  const filePath = actionsFilePath(workspaceRoot, prNumber);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, yaml.dump(content), "utf8");
}

function readActionsFile(workspaceRoot: string, prNumber: number): any {
  const filePath = actionsFilePath(workspaceRoot, prNumber);
  return yaml.load(fs.readFileSync(filePath, "utf8"));
}

suite("prePostCommandsUtils Test Suite", () => {
  let workspaceRoot: string;

  setup(() => {
    workspaceRoot = fs.mkdtempSync(
      path.join(os.tmpdir(), "sfdx-hardis-preposttest-"),
    );
  });

  teardown(() => {
    fs.rmSync(workspaceRoot, { recursive: true, force: true });
  });

  suite("runOnlyOnceByOrg default (BUG 1)", () => {
    test("defaults a missing value to true when listing, matching the CLI default", async () => {
      writeActionsFile(workspaceRoot, 42, {
        commandsPreDeploy: [
          {
            id: "a1",
            label: "No explicit value",
            type: "command",
            command: "echo hi",
          },
        ],
      });

      const commands = await listPrePostCommandsForPullRequest(
        pr(42),
        workspaceRoot,
      );

      assert.strictEqual(commands.length, 1);
      assert.strictEqual(commands[0].runOnlyOnceByOrg, true);
    });

    test("preserves an explicit false value when listing", async () => {
      writeActionsFile(workspaceRoot, 42, {
        commandsPreDeploy: [
          {
            id: "a1",
            label: "Explicit false",
            type: "command",
            command: "echo hi",
            runOnlyOnceByOrg: false,
          },
        ],
      });

      const commands = await listPrePostCommandsForPullRequest(
        pr(42),
        workspaceRoot,
      );

      assert.strictEqual(commands[0].runOnlyOnceByOrg, false);
    });

    test("writes the value explicitly (not dropped) when saving true or false", async () => {
      await savePrePostCommand(
        -1,
        {
          id: "keep-true",
          label: "Keep true",
          type: "command",
          command: "echo true",
          when: "pre-deploy",
          context: "all",
          runOnlyOnceByOrg: true,
        } as any,
        null,
        workspaceRoot,
      );
      await savePrePostCommand(
        -1,
        {
          id: "keep-false",
          label: "Keep false",
          type: "command",
          command: "echo false",
          when: "pre-deploy",
          context: "all",
          runOnlyOnceByOrg: false,
        } as any,
        null,
        workspaceRoot,
      );

      const saved = readActionsFile(workspaceRoot, -1);
      const byId = (id: string) =>
        saved.commandsPreDeploy.find((cmd: any) => cmd.id === id);

      assert.strictEqual(byId("keep-true").runOnlyOnceByOrg, true);
      assert.strictEqual(byId("keep-false").runOnlyOnceByOrg, false);
    });
  });

  suite("editing an id-less (hand-written) action (BUG 2)", () => {
    test("updates the matching entry instead of duplicating it when renamed", async () => {
      writeActionsFile(workspaceRoot, -1, {
        commandsPreDeploy: [
          {
            label: "Old label",
            type: "command",
            command: "echo old",
            context: "all",
          },
        ],
      });

      // Simulate the editor: it generates a fresh id since the hand-written
      // entry has none, and the fields have already been edited by the user.
      await savePrePostCommand(
        -1,
        {
          id: "freshly-generated-id",
          label: "New label",
          type: "command",
          command: "echo new",
          when: "pre-deploy",
          context: "all",
        } as any,
        // Snapshot of the action BEFORE the edit
        {
          id: "",
          label: "Old label",
          type: "command",
          command: "echo old",
          when: "pre-deploy",
        },
        workspaceRoot,
      );

      const saved = readActionsFile(workspaceRoot, -1);
      assert.strictEqual(saved.commandsPreDeploy.length, 1);
      assert.strictEqual(saved.commandsPreDeploy[0].label, "New label");
      assert.strictEqual(saved.commandsPreDeploy[0].command, "echo new");
      assert.strictEqual(saved.commandsPreDeploy[0].id, "freshly-generated-id");
    });

    test("still appends a genuinely new action when no snapshot is provided", async () => {
      writeActionsFile(workspaceRoot, -1, {
        commandsPreDeploy: [
          {
            label: "Existing",
            type: "command",
            command: "echo existing",
            context: "all",
          },
        ],
      });

      await savePrePostCommand(
        -1,
        {
          id: "new-action-id",
          label: "Brand new",
          type: "command",
          command: "echo brand new",
          when: "pre-deploy",
          context: "all",
        } as any,
        null,
        workspaceRoot,
      );

      const saved = readActionsFile(workspaceRoot, -1);
      assert.strictEqual(saved.commandsPreDeploy.length, 2);
    });

    test("updates in place when a second edit renames the entry again", async () => {
      writeActionsFile(workspaceRoot, -1, {
        commandsPreDeploy: [
          {
            label: "Original",
            type: "command",
            command: "echo v1",
            context: "all",
          },
        ],
      });

      // First edit: label and command change, an id is assigned
      await savePrePostCommand(
        -1,
        {
          id: "id-1",
          label: "Renamed once",
          type: "command",
          command: "echo v2",
          when: "pre-deploy",
          context: "all",
        } as any,
        {
          id: "",
          label: "Original",
          type: "command",
          command: "echo v1",
          when: "pre-deploy",
        },
        workspaceRoot,
      );

      // Second edit: now matched by id, content can change freely
      await savePrePostCommand(
        -1,
        {
          id: "id-1",
          label: "Renamed twice",
          type: "command",
          command: "echo v3",
          when: "pre-deploy",
          context: "all",
        } as any,
        {
          id: "id-1",
          label: "Renamed once",
          type: "command",
          command: "echo v2",
          when: "pre-deploy",
        },
        workspaceRoot,
      );

      const saved = readActionsFile(workspaceRoot, -1);
      assert.strictEqual(saved.commandsPreDeploy.length, 1);
      assert.strictEqual(saved.commandsPreDeploy[0].label, "Renamed twice");
    });
  });

  suite("switching when between pre-deploy and post-deploy (BUG 3)", () => {
    test("moves the action instead of copying it", async () => {
      writeActionsFile(workspaceRoot, 7, {
        commandsPreDeploy: [
          {
            id: "move-me",
            label: "Runs before",
            type: "command",
            command: "echo before",
            context: "all",
          },
        ],
        commandsPostDeploy: [],
      });

      await savePrePostCommand(
        7,
        {
          id: "move-me",
          label: "Runs before",
          type: "command",
          command: "echo before",
          when: "post-deploy",
          context: "all",
        } as any,
        {
          id: "move-me",
          label: "Runs before",
          type: "command",
          command: "echo before",
          when: "pre-deploy",
        },
        workspaceRoot,
      );

      const saved = readActionsFile(workspaceRoot, 7);
      assert.strictEqual(saved.commandsPreDeploy.length, 0);
      assert.strictEqual(saved.commandsPostDeploy.length, 1);
      assert.strictEqual(saved.commandsPostDeploy[0].id, "move-me");
    });

    test("moves a hand-written (id-less) action matched by content", async () => {
      writeActionsFile(workspaceRoot, 7, {
        commandsPreDeploy: [
          {
            label: "Hand written",
            type: "command",
            command: "echo hand written",
            context: "all",
          },
        ],
        commandsPostDeploy: [],
      });

      await savePrePostCommand(
        7,
        {
          id: "generated-id",
          label: "Hand written",
          type: "command",
          command: "echo hand written",
          when: "post-deploy",
          context: "all",
        } as any,
        {
          id: "",
          label: "Hand written",
          type: "command",
          command: "echo hand written",
          when: "pre-deploy",
        },
        workspaceRoot,
      );

      const saved = readActionsFile(workspaceRoot, 7);
      assert.strictEqual(saved.commandsPreDeploy.length, 0);
      assert.strictEqual(saved.commandsPostDeploy.length, 1);
    });

    test("leaves both lists untouched when when is not changed", async () => {
      writeActionsFile(workspaceRoot, 7, {
        commandsPreDeploy: [
          {
            id: "stay-here",
            label: "Stays",
            type: "command",
            command: "echo stays",
            context: "all",
          },
        ],
        commandsPostDeploy: [],
      });

      await savePrePostCommand(
        7,
        {
          id: "stay-here",
          label: "Stays edited",
          type: "command",
          command: "echo stays",
          when: "pre-deploy",
          context: "all",
        } as any,
        {
          id: "stay-here",
          label: "Stays",
          type: "command",
          command: "echo stays",
          when: "pre-deploy",
        },
        workspaceRoot,
      );

      const saved = readActionsFile(workspaceRoot, 7);
      assert.strictEqual(saved.commandsPreDeploy.length, 1);
      assert.strictEqual(saved.commandsPostDeploy.length, 0);
      assert.strictEqual(saved.commandsPreDeploy[0].label, "Stays edited");
    });
  });
  suite("file written the way Prettier writes it", () => {
    test("quotes an empty command with double quotes, so MegaLinter has nothing to fix", async () => {
      await savePrePostCommand(
        5,
        {
          id: "backfill-crew-size",
          label: "Backfill Crew Size on existing installations",
          type: "apex",
          command: "",
          parameters: { apexScript: "scripts/apex/backfill-crew-size.apex" },
          when: "post-deploy",
          context: "process-deployment-only",
          runOnlyOnceByOrg: true,
        } as any,
        null,
        workspaceRoot,
      );

      const raw = fs.readFileSync(actionsFilePath(workspaceRoot, 5), "utf8");
      assert.ok(raw.includes('command: ""'), raw);
      assert.ok(!/: ''/.test(raw), raw);
    });
  });

  // External tests of a Pull Request: written in the same file as its deployment actions
  suite("external tests", () => {
    const deploymentAction = {
      id: "a1",
      label: "Keep me",
      type: "command",
      command: "echo hi",
    };

    test("adds a gate and keeps every other key of the file", async () => {
      writeActionsFile(workspaceRoot, 12, {
        commandsPreDeploy: [deploymentAction],
        deploymentApexTestClasses: ["MyTest"],
      });
      await saveExternalTestGate(
        12,
        "pre-deploy",
        { id: "e2e", provider: "testzeus", scope: "suites", suites: ["s1"] },
        null,
        workspaceRoot,
      );
      const saved = readActionsFile(workspaceRoot, 12);
      assert.deepStrictEqual(saved.commandsPreDeploy, [deploymentAction]);
      assert.deepStrictEqual(saved.deploymentApexTestClasses, ["MyTest"]);
      assert.deepStrictEqual(saved.externalTestsPreDeploy, [
        { id: "e2e", provider: "testzeus", scope: "suites", suites: ["s1"] },
      ]);
    });

    test("creates the file of a Pull Request that has none", async () => {
      await saveExternalTestGate(
        13,
        "post-deploy",
        { id: "after", provider: "generic" },
        null,
        workspaceRoot,
      );
      assert.deepStrictEqual(readActionsFile(workspaceRoot, 13), {
        externalTestsPostDeploy: [{ id: "after", provider: "generic" }],
      });
    });

    test("refuses an id used by another gate of the file, in either phase, and writes nothing", async () => {
      writeActionsFile(workspaceRoot, 14, {
        externalTestsPostDeploy: [{ id: "taken", provider: "testzeus" }],
      });
      await assert.rejects(
        saveExternalTestGate(
          14,
          "pre-deploy",
          { id: "taken", provider: "xray" },
          null,
          workspaceRoot,
        ),
        (error: any) =>
          error instanceof ExternalTestGateSaveError &&
          error.i18nKey === "externalTestGateDuplicateId" &&
          error.gateId === "taken",
      );
      assert.deepStrictEqual(readActionsFile(workspaceRoot, 14), {
        externalTestsPostDeploy: [{ id: "taken", provider: "testzeus" }],
      });
    });

    test("changes a gate where it is, even when its id changes", async () => {
      writeActionsFile(workspaceRoot, 15, {
        externalTestsPreDeploy: [
          { id: "first", provider: "testzeus" },
          { id: "second", provider: "xray" },
        ],
      });
      await saveExternalTestGate(
        15,
        "pre-deploy",
        { id: "renamed", provider: "xray", maxAgeDays: "7" },
        { id: "second", when: "pre-deploy" },
        workspaceRoot,
      );
      assert.deepStrictEqual(
        readActionsFile(workspaceRoot, 15).externalTestsPreDeploy,
        [
          { id: "first", provider: "testzeus" },
          { id: "renamed", provider: "xray", maxAgeDays: 7 },
        ],
      );
    });

    test("moves a gate to the other phase, and removes the list it left when empty", async () => {
      writeActionsFile(workspaceRoot, 16, {
        externalTestsPreDeploy: [
          { id: "move-me", provider: "testzeus", mode: "run" },
        ],
      });
      await saveExternalTestGate(
        16,
        "post-deploy",
        {
          id: "move-me",
          provider: "testzeus",
          mode: "run",
          maxAgeDays: 7,
          timeoutMinutes: 30,
          allowFailure: true,
          stopImmediatelyIfFailure: true,
          requireTestsPerTicket: true,
        },
        { id: "move-me", when: "pre-deploy" },
        workspaceRoot,
      );
      assert.deepStrictEqual(readActionsFile(workspaceRoot, 16), {
        // A post-deployment gate always starts its tests and never blocks: none of the properties
        // of a gate that waits or blocks, which its schema refuses
        externalTestsPostDeploy: [{ id: "move-me", provider: "testzeus" }],
      });
    });

    test("deletes a gate and leaves the rest of the file", async () => {
      writeActionsFile(workspaceRoot, 17, {
        commandsPostDeploy: [deploymentAction],
        externalTestsPreDeploy: [{ id: "gone", provider: "generic" }],
      });
      const file = await deleteExternalTestGate(
        17,
        "pre-deploy",
        "gone",
        workspaceRoot,
      );
      assert.ok(file);
      assert.deepStrictEqual(readActionsFile(workspaceRoot, 17), {
        commandsPostDeploy: [deploymentAction],
      });
      assert.strictEqual(
        await deleteExternalTestGate(17, "pre-deploy", "gone", workspaceRoot),
        null,
      );
    });

    test("writes only the properties of a gate, in the schema order, without empty values", () => {
      assert.deepStrictEqual(
        normalizeExternalTestGateToSave(
          {
            parameters: { needsOrg: false },
            provider: "generic",
            id: " apex-local ",
            label: "",
            when: "pre-deploy",
            origin: "pull-request",
            pullRequestId: 12,
            tickets: [" PROJ-1 ", ""],
            suites: [],
            allowFailure: false,
            stopImmediatelyIfFailure: true,
            timeoutMinutes: 0,
          },
          "pre-deploy",
        ),
        {
          id: "apex-local",
          provider: "generic",
          tickets: ["PROJ-1"],
          stopImmediatelyIfFailure: true,
          parameters: { needsOrg: false },
        },
      );
    });

    test("lists the ids of the gates written in the file, the only ones the window can change", async () => {
      writeActionsFile(workspaceRoot, 20, {
        externalTestsPreDeploy: [{ id: "pre", provider: "xray" }],
        externalTestsPostDeploy: [{ id: "post", provider: "testzeus" }],
      });
      assert.deepStrictEqual(
        await listExternalTestGateIdsOfPullRequestFile(20, workspaceRoot),
        ["pre", "post"],
      );
      assert.deepStrictEqual(
        await listExternalTestGateIdsOfPullRequestFile(21, workspaceRoot),
        [],
      );
    });

    test("tells when the file of a Pull Request declares gates", async () => {
      writeActionsFile(workspaceRoot, 18, {
        commandsPreDeploy: [deploymentAction],
        externalTestsPostDeploy: [{ id: "after", provider: "testzeus" }],
      });
      const withGates = pr(18);
      await listPrePostCommandsForPullRequest(withGates, workspaceRoot);
      assert.strictEqual(withGates.declaresExternalTestGates, true);
      writeActionsFile(workspaceRoot, 19, {
        commandsPreDeploy: [deploymentAction],
      });
      const withoutGates = pr(19);
      await listPrePostCommandsForPullRequest(withoutGates, workspaceRoot);
      assert.strictEqual(withoutGates.declaresExternalTestGates, false);
    });
  });
});
