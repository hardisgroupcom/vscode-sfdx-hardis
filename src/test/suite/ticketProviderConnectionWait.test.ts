import * as assert from "assert";
import { waitForPassiveConnection } from "../../utils/ticketProviders/ticketProvider";

suite("Wait for the connection of a ticketing provider", () => {
  test("a connection that ends in time is waited for, whatever its result", async () => {
    for (const result of [true, false, null]) {
      assert.strictEqual(
        await waitForPassiveConnection("Jira", Promise.resolve(result)),
        true,
      );
    }
  });

  test("a connection that never answers does not block", async () => {
    const never = new Promise(() => {});
    assert.strictEqual(
      await waitForPassiveConnection("Jira", never, 20),
      false,
    );
  });

  test("a connection that ends late still ends", async () => {
    let isAuthenticated = false;
    const late = new Promise<void>((resolve) => setTimeout(resolve, 60)).then(
      () => {
        isAuthenticated = true;
      },
    );
    assert.strictEqual(await waitForPassiveConnection("Jira", late, 10), false);
    assert.strictEqual(isAuthenticated, false);
    await late;
    assert.strictEqual(isAuthenticated, true);
  });

  test("an error in time reaches the caller", async () => {
    await assert.rejects(
      waitForPassiveConnection("Jira", Promise.reject(new Error("refused"))),
      /refused/,
    );
  });
});
