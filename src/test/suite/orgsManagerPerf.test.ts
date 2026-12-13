import * as assert from "assert";
import {
  applyAutomaticOrgGroups,
  assignOrgsToGroup,
  decorateOrgsWithGroups,
  emptyOrgGroupsState,
  findProjectOrgGroup,
  normalizeOrgGroupsState,
  setOrgGroupOrder,
} from "../../utils/orgGroupsUtils";
import { orgColorKindOf, projectContextOf } from "../../utils/orgColorUtils";
import { SalesforceOrg } from "../../utils/orgUtils";
import { extractFunction, readModuleFile } from "./lwcSourceUtils";

/**
 * Performance guard of the Orgs Manager: everything the extension and the panel
 * compute per row when the org list arrives or a group changes (automatic
 * groups, the group of each row, the Type pill color, the project group, the
 * default and custom row orders, the selection) must stay far below what a
 * person notices. A consultant has up to about a hundred orgs: the guard runs
 * twice that, and its budgets are 10 to 50 times the time measured on a
 * laptop, so a slow CI runner does not fail them while a quadratic loop does.
 */

const ORG_COUNT = 200;
const CUSTOMERS = 20;

function manyOrgs(): SalesforceOrg[] {
  const orgs: SalesforceOrg[] = [];
  for (let index = 0; index < ORG_COUNT; index++) {
    const customer = `customer${index % CUSTOMERS}`;
    // Every customer gets a production, sandboxes and a scratch org
    const kind = Math.floor(index / CUSTOMERS) % 4;
    orgs.push({
      username: `user${index}@${customer}.com${kind === 0 ? "" : ".sb" + index}`,
      instanceUrl:
        kind === 0
          ? `https://${customer}.my.salesforce.com`
          : kind === 3
            ? `https://${customer}-${index}-dev-ed.scratch.my.salesforce.com`
            : `https://${customer}--sb${index}.sandbox.my.salesforce.com`,
      orgType: kind === 0 ? "production" : kind === 3 ? "scratch" : "sandbox",
    } as SalesforceOrg);
  }
  return orgs;
}

function timeIt(run: () => unknown): number {
  // Best of 3: the guard is about the algorithm, not a garbage collection pause
  let best = Number.MAX_VALUE;
  for (let attempt = 0; attempt < 3; attempt++) {
    const start = process.hrtime.bigint();
    run();
    best = Math.min(best, Number(process.hrtime.bigint() - start) / 1e6);
  }
  return best;
}

function lwcFunction(name: string): any {
  const source = readModuleFile("orgManager", "orgManager.js");
  return new Function(`${extractFunction(source, name)}; return ${name};`)();
}

suite("Orgs Manager performance Test Suite", () => {
  const orgs = manyOrgs();
  const project = projectContextOf([
    { branch: "main", instanceUrl: "https://customer7.my.salesforce.com" },
    {
      branch: "uat",
      instanceUrl: "https://customer7--sb7.sandbox.my.salesforce.com",
    },
  ]);

  test(`groups, decorates and colors ${ORG_COUNT} orgs quickly`, () => {
    let state = emptyOrgGroupsState();
    const groupingMs = timeIt(() => {
      state = applyAutomaticOrgGroups(orgs, emptyOrgGroupsState());
    });
    assert.strictEqual(
      state.groups.length,
      CUSTOMERS,
      "one automatic group per customer",
    );
    const rowsMs = timeIt(() =>
      decorateOrgsWithGroups(orgs, state).map((org) =>
        orgColorKindOf(
          {
            type: org.orgType === "other" || !org.orgType ? "dev" : org.orgType,
            instanceUrl: org.instanceUrl,
          },
          project,
        ),
      ),
    );
    const projectGroupMs = timeIt(() =>
      findProjectOrgGroup(state, orgs, project.projectDomains),
    );
    const normalizeMs = timeIt(() =>
      normalizeOrgGroupsState(JSON.parse(JSON.stringify(state))),
    );
    assert.ok(groupingMs < 100, `automatic grouping took ${groupingMs}ms`);
    assert.ok(rowsMs < 50, `group and color of each row took ${rowsMs}ms`);
    assert.ok(
      projectGroupMs < 50,
      `project group lookup took ${projectGroupMs}ms`,
    );
    assert.ok(normalizeMs < 50, `state normalization took ${normalizeMs}ms`);
  });

  test(`a drag and drop on ${ORG_COUNT} orgs is computed quickly`, () => {
    let state = applyAutomaticOrgGroups(orgs, emptyOrgGroupsState());
    const target = state.groups[0].name;
    const moving = orgs.slice(0, 20).map((org) => org.username as string);
    const moveMs = timeIt(() => {
      state = assignOrgsToGroup(state, moving, target, moving);
      state = setOrgGroupOrder(state, target, [...moving].reverse());
    });
    assert.ok(moveMs < 50, `moving 20 orgs took ${moveMs}ms`);
  });

  test(`the panel orders and reconciles ${ORG_COUNT} rows quickly`, () => {
    const sortOrgsByImportance = lwcFunction("sortOrgsByImportance");
    const applyCustomOrder = lwcFunction("applyCustomOrder");
    const reorderedRowKeys = lwcFunction("reorderedRowKeys");
    const reconcileSelection = lwcFunction("reconcileSelection");
    const rows = orgs.map((org) => ({ ...org, groupName: "" }));
    const keys = rows.map((row) => row.username);
    const order = [...keys]
      .reverse()
      .map((key) => (key as string).toLowerCase());
    const sortMs = timeIt(() => sortOrgsByImportance(rows));
    const customOrderMs = timeIt(() => applyCustomOrder(rows, order));
    const dropMs = timeIt(() =>
      reorderedRowKeys(keys, keys.slice(0, 20), keys[150], true),
    );
    const selectionMs = timeIt(() =>
      reconcileSelection({ "": keys.slice(0, 50) }, rows),
    );
    assert.ok(sortMs < 50, `default order took ${sortMs}ms`);
    assert.ok(customOrderMs < 50, `custom order took ${customOrderMs}ms`);
    assert.ok(dropMs < 50, `drop order took ${dropMs}ms`);
    assert.ok(selectionMs < 50, `selection reconcile took ${selectionMs}ms`);
  });
});
