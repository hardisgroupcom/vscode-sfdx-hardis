import * as assert from "assert";
import * as utils from "../../utils";
import { listAllOrgs } from "../../utils/orgUtils";

/** What a caller of the org list gets when `sf org list` fails (src/utils/orgUtils.ts). */
suite("Org list that failed", () => {
  const original = utils.execSfdxJson;

  const answerWith = (answer: any) => {
    (utils as any).execSfdxJson = async () => answer;
  };

  teardown(() => {
    (utils as any).execSfdxJson = original;
  });

  test("a failed list is an empty one by default", async () => {
    answerWith({ status: 1, message: "The auth file is broken" });
    assert.deepStrictEqual(await listAllOrgs(false, false, true), []);
  });

  test("a caller can ask for the failure", async () => {
    answerWith({ status: 1, message: "The auth file is broken" });
    await assert.rejects(
      listAllOrgs(false, false, true, true),
      /The auth file is broken/,
    );
  });

  test("no org connected yet is not a failure", async () => {
    answerWith({ status: 1, name: "noOrgsFound", message: "No orgs found" });
    assert.deepStrictEqual(await listAllOrgs(false, false, true, true), []);
  });

  test("the orgs of a list that worked are given", async () => {
    answerWith({ status: 0, result: { other: [{ username: "me@mine.com" }] } });
    const orgs = await listAllOrgs(false, false, true, true);
    assert.deepStrictEqual(
      orgs.map((org) => org.username),
      ["me@mine.com"],
    );
  });
});
