import * as assert from "assert";
import * as fs from "fs";
import * as path from "path";
import { SfdxHardisConfigHelper } from "../../utils/pipeline/sfdxHardisConfigHelper";

// The Danger Zone tab of the Pipeline Settings: the settings that move away from DevOps best
// practices, with a link to the page that says why and when to use each of them
suite("Pipeline Settings Danger Zone", () => {
  const dangerZone = () =>
    SfdxHardisConfigHelper.SECTIONS.find(
      (entry) => entry.label === "dangerZone",
    ) as any;

  test("links to the Danger Zone settings page, with a translated text and link label", () => {
    const section = dangerZone();
    assert.ok(section, "a Danger Zone section must exist");
    assert.strictEqual(
      section.docUrl,
      "https://sfdx-hardis.cloudity.com/salesforce-devops-config-danger-zone/",
    );
    assert.strictEqual(section.descriptionKey, "dangerZoneDescription");
    assert.strictEqual(section.docLabelKey, "dangerZoneDocLink");
    const en = JSON.parse(
      fs.readFileSync(
        path.resolve(__dirname, "../../../src/i18n/en.json"),
        "utf8",
      ),
    );
    assert.ok(en.dangerZoneDescription);
    assert.ok(en.dangerZoneDocLink);
  });

  for (const [key, scopes] of [
    ["disableDeploymentActions", ["global", "branch"]],
    ["disablePullRequestComments", ["global", "branch"]],
    ["enableSplitDeploymentJobs", ["global"]],
  ] as Array<[string, string[]]>) {
    test(`${key} is a Danger Zone setting, scopes ${scopes.join(" and ")}`, () => {
      const field = SfdxHardisConfigHelper.CONFIGURABLE_FIELDS.find(
        (entry) => entry.name === key,
      );
      assert.ok(field, `${key} must be a configurable field`);
      assert.deepStrictEqual(field!.scopes, scopes);
      assert.ok(
        (dangerZone().keys as string[]).includes(key),
        `the Danger Zone must hold ${key}`,
      );
      const schema = JSON.parse(
        fs.readFileSync(
          path.resolve(
            __dirname,
            "../../../resources/sfdx-hardis.jsonschema.json",
          ),
          "utf8",
        ),
      );
      assert.strictEqual(schema.properties[key]?.type, "boolean");
    });
  }
});
