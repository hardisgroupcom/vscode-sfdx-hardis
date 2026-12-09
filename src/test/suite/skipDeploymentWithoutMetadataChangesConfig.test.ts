import * as assert from "assert";
import * as fs from "fs";
import * as path from "path";
import { SfdxHardisConfigHelper } from "../../utils/pipeline/sfdxHardisConfigHelper";

// The Deployment tab of the Pipeline Settings: the switch that skips the metadata deployment of a
// Pull Request that changes no metadata, on by default like in sfdx-hardis
suite("Pipeline Settings skipDeploymentWithoutMetadataChanges", () => {
  const key = "skipDeploymentWithoutMetadataChanges";

  test("is a project and branch setting of the Deployment tab", () => {
    const field = SfdxHardisConfigHelper.CONFIGURABLE_FIELDS.find(
      (entry) => entry.name === key,
    );
    assert.ok(field, `${key} must be a configurable field`);
    assert.deepStrictEqual(field!.scopes, ["global", "branch"]);
    const deployment = SfdxHardisConfigHelper.SECTIONS.find(
      (entry) => entry.label === "deployment",
    );
    assert.ok(
      (deployment?.keys as string[]).includes(key),
      `the Deployment tab must hold ${key}`,
    );
  });

  test("is a boolean on by default in the bundled schema", () => {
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
    assert.strictEqual(schema.properties[key]?.default, true);
  });
});
