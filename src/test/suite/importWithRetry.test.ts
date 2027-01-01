import * as assert from "assert";
import { readSourceFile } from "./lwcSourceUtils";

/** The script of a panel that did not arrive whole is asked again (src/webviews/lwc-ui). */
suite("Script of a panel loaded again", () => {
  // A page module, without any import: its source is run as it is
  const importWithRetry = new Function(
    "console",
    `${readSourceFile("webviews/lwc-ui/importWithRetry.js").replace("export ", "")}
    return importWithRetry;`,
  )({ warn: () => undefined });

  const failing = (times: number) => {
    const load = async () => {
      load.calls++;
      if (load.calls <= times) {
        throw new Error(`cut short ${load.calls}`);
      }
      return { default: "component" };
    };
    load.calls = 0;
    load.renewals = 0;
    load.renew = () => void load.renewals++;
    return load;
  };

  test("a script that loads is asked once", async () => {
    const load = failing(0);
    assert.deepStrictEqual(await importWithRetry(load, load.renew, [1, 1]), {
      default: "component",
    });
    assert.strictEqual(load.calls, 1);
    assert.strictEqual(load.renewals, 0);
  });

  test("a script cut short is asked again", async () => {
    const load = failing(2);
    assert.deepStrictEqual(await importWithRetry(load, load.renew, [1, 1]), {
      default: "component",
    });
    assert.strictEqual(load.calls, 3);
    assert.strictEqual(load.renewals, 2);
  });

  test("the last failure is thrown, for the panel to show it", async () => {
    const load = failing(9);
    await assert.rejects(
      importWithRetry(load, load.renew, [1, 1]),
      /cut short 3/,
    );
    assert.strictEqual(load.calls, 3);
  });
});
