import * as assert from "assert";
import { waitAtMost } from "../../utils/boundedWait";

suite("boundedWait Test Suite", () => {
  test("a promise that ends in time gives its value, whatever it is", async () => {
    for (const value of [true, false, null, undefined]) {
      assert.deepStrictEqual(await waitAtMost(Promise.resolve(value), 1000), {
        done: true,
        value,
      });
    }
  });

  test("a promise that never ends does not block", async () => {
    const never = new Promise(() => {});
    assert.deepStrictEqual(await waitAtMost(never, 20), { done: false });
  });

  test("a promise that ends late can still be used", async () => {
    const late = new Promise((resolve) => setTimeout(() => resolve("ok"), 60));
    assert.deepStrictEqual(await waitAtMost(late, 10), { done: false });
    assert.strictEqual(await late, "ok");
  });

  test("a failure in time reaches the caller", async () => {
    await assert.rejects(
      waitAtMost(Promise.reject(new Error("refused")), 1000),
      /refused/,
    );
  });

  test("a late failure is not an unhandled rejection", async () => {
    const tooLate = new Error("too late");
    const unhandled: unknown[] = [];
    const listener = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", listener);
    try {
      const late = new Promise((_resolve, reject) =>
        setTimeout(() => reject(tooLate), 20),
      );
      assert.deepStrictEqual(await waitAtMost(late, 5), { done: false });
      await new Promise((resolve) => setTimeout(resolve, 60));
      // The other suites share this process: only this error matters
      assert.ok(!unhandled.includes(tooLate));
    } finally {
      process.off("unhandledRejection", listener);
    }
  });
});
