import * as assert from "assert";
import { EventEmitter } from "events";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { createWorker, waitForWorkerOnline } from "../../utils/workerStartup";

suite("workerStartup Test Suite", () => {
  let tempDir: string;

  setup(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "sfdx-hardis-worker-"));
  });

  teardown(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  function writeWorker(content: string): string {
    const scriptPath = path.join(tempDir, "worker.js");
    fs.writeFileSync(scriptPath, content);
    return scriptPath;
  }

  test("a worker does not inherit the node flags of the extension host", async () => {
    const worker = createWorker(
      writeWorker(
        'require("worker_threads").parentPort.postMessage(process.execArgv);',
      ),
    );
    const execArgv = await new Promise((resolve, reject) => {
      worker.once("message", resolve);
      worker.once("error", reject);
    });
    assert.deepStrictEqual(execArgv, []);
    await worker.terminate();
  });

  test("a worker that runs is online", async () => {
    const worker = createWorker(writeWorker("setInterval(() => {}, 1000);"));
    assert.strictEqual(await waitForWorkerOnline(worker), true);
    await worker.terminate();
  });

  test("a worker that never starts is given up on, without leaving listeners", async () => {
    const worker = new EventEmitter();
    assert.strictEqual(await waitForWorkerOnline(worker as any, 5), false);
    assert.deepStrictEqual(worker.eventNames(), []);
  });

  test("a worker that stops before running is not online", async () => {
    for (const eventName of ["exit", "error"]) {
      const worker = new EventEmitter();
      const online = waitForWorkerOnline(worker as any);
      worker.emit(eventName, new Error("stopped"));
      assert.strictEqual(await online, false);
    }
  });

  test("a freeze of the extension host does not discard a healthy worker", async () => {
    const worker = new EventEmitter();
    const online = waitForWorkerOnline(worker as any, 20);
    // Longer than all the checks together: the late timer runs first
    const frozenUntil = Date.now() + 400;
    while (Date.now() < frozenUntil) {
      // Block the event loop
    }
    setTimeout(() => worker.emit("online"), 30);
    assert.strictEqual(await online, true);
  });
});
