import * as assert from "assert";
import {
  assertKeysTranslated,
  extractMember,
  readModuleFile,
} from "./lwcSourceUtils";

const RETRIEVER = readModuleFile("metadataRetriever", "metadataRetriever.js");

const MEMBERS = [
  "getRowActions(row, doneCallback)",
  "get hiddenUserChips()",
  "handleClearFilters()",
  "applyFilters()",
  "handleHideUser(user)",
  "handleShowUser(event)",
  "updateHiddenUsers(users)",
  "sortData(fieldName, direction)",
]
  .map((signature) => extractMember(RETRIEVER, signature))
  .join("\n");

function row(name: string, user: string) {
  return {
    uniqueKey: `PermissionSet::${name}`,
    MemberType: "PermissionSet",
    MemberName: name,
    LastModifiedByName: user,
  };
}

/** The members of the component that filter the results, on a table of four rows. */
function buildRetriever(): any {
  const retrieverClass = new Function(`return class { ${MEMBERS} }`)();
  const metadata = [
    row("A", "Automated Process"),
    row("B", "Jane Doe"),
    row("C", "Jane Doe Junior"),
    row("D", ""),
  ];
  return Object.assign(new retrieverClass(), {
    metadata,
    filteredMetadata: metadata,
    hiddenUsers: [],
    selectedRows: [],
    selectedRowKeys: [],
    metadataType: "All",
    packageFilter: "All",
    t: (key: string, params?: any) => (params ? `${key}:${params.user}` : key),
    checkRetrieveButtonVisibility: () => undefined,
  });
}

function shownNames(retriever: any): string[] {
  return retriever.filteredMetadata.map((item: any) => item.MemberName);
}

suite("Metadata Retriever hidden users", () => {
  test("hides the changes of a user, matched on the whole name", () => {
    const retriever = buildRetriever();
    retriever.handleHideUser("Jane Doe");
    assert.deepStrictEqual(shownNames(retriever), ["A", "C", "D"]);
    retriever.handleHideUser("Automated Process");
    assert.deepStrictEqual(shownNames(retriever), ["C", "D"]);
  });

  test("shows the changes again from the chip, or with Clear Filters", () => {
    const retriever = buildRetriever();
    retriever.handleHideUser("Jane Doe");
    retriever.handleHideUser("Automated Process");
    const [chip] = retriever.hiddenUserChips;
    retriever.handleShowUser({
      currentTarget: { dataset: { user: chip.name } },
    });
    assert.deepStrictEqual(shownNames(retriever), ["B", "C", "D"]);
    retriever.handleClearFilters();
    assert.deepStrictEqual(shownNames(retriever), ["A", "B", "C", "D"]);
  });

  test("unticks the hidden rows and keeps the other ones ticked", () => {
    const retriever = buildRetriever();
    retriever.selectedRows = retriever.metadata.slice(0, 2);
    retriever.selectedRowKeys = retriever.selectedRows.map(
      (item: any) => item.uniqueKey,
    );
    retriever.handleHideUser("Automated Process");
    assert.deepStrictEqual(retriever.selectedRowKeys, ["PermissionSet::B"]);
    assert.strictEqual(retriever.selectedRows.length, 1);
  });

  test("keeps the sort of the table", () => {
    const retriever = buildRetriever();
    retriever.sortBy = "MemberName";
    retriever.sortDirection = "desc";
    retriever.handleHideUser("Automated Process");
    assert.deepStrictEqual(shownNames(retriever), ["D", "C", "B"]);
  });

  test("works with the Last Updated By filter", () => {
    const retriever = buildRetriever();
    retriever.lastUpdatedBy = "jane";
    retriever.handleHideUser("Jane Doe");
    assert.deepStrictEqual(shownNames(retriever), ["C"]);
  });

  test("offers the action only on a row whose user is known", () => {
    const retriever = buildRetriever();
    const labelsOf = (item: any): string[] => {
      let labels: string[] = [];
      retriever.getRowActions(item, (actions: any[]) => {
        labels = actions.map((action) => action.label);
      });
      return labels;
    };
    assert.ok(
      labelsOf(retriever.metadata[0]).includes(
        "hideChangesByUser:Automated Process",
      ),
    );
    assert.strictEqual(labelsOf(retriever.metadata[3]).length, 3);
  });

  test("the labels are translated in every locale", () => {
    assertKeysTranslated([
      "hiddenUsersLabel",
      "hideChangesByUser",
      "showChangesByUser",
    ]);
  });
});
