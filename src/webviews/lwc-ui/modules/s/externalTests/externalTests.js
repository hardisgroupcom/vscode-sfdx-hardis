/* eslint-disable */
// LWC: ignore parsing errors for import/export, handled by LWC compiler
// @ts-nocheck
// eslint-env es6
import { LightningElement, api, track } from "lwc";
import { SharedMixin } from "s/sharedMixin";
import {
  buildExternalTestFailedTestRows,
  buildExternalTestGateRows,
  buildExternalTestRecordedRows,
  buildExternalTestRecordedTestRows,
  declaredExternalTestProviderKeys,
  listedGates,
  externalTestProviderNotes,
} from "s/externalTestUtils";

/**
 * External tests tab of the Pull Request view (s/pipeline): the external tests that apply to the Pull
 * Request (sf hardis:project:external-test:list) and their latest results in the test tools
 * (sf hardis:project:external-test:check). The parent reads them and passes them down.
 *
 * Events: `check` (read the results again), `rungate` ({ id }), `savegate` ({ gate, when,
 * original }), `deletegate` ({ id, when }), `declareproviders` (open the Pipeline Settings where
 * the test tools are declared).
 */
export default class ExternalTests extends SharedMixin(LightningElement) {
  // Answer of external-test:list: { preDeploy, postDeploy }
  @api gates = null;
  // Answer of external-test:check, null until it arrives
  @api check = null;
  // When that answer was read (ms), 0 when it is not there
  @api checkedAt = 0;
  // external-test:check is running
  @api checking = false;
  // Schema of a gate of each phase, for the editor: { preDeploy, postDeploy }
  @api schemas = null;
  // The gates of the Pull Request can be changed from here (its actions file is checked out)
  @api canEdit = false;
  // Gates started in the command runner and not ended yet
  @api runningGateIds = [];
  // The test tools the project declares (providers of external-test:list), null when not known
  @api providers = null;
  // The results of a major branch: nothing is edited nor blocks there, and only the gates whose
  // tests run on its sources can run (canRun of external-test:check --branch)
  @api readOnly = false;

  @track editorGate = null;
  @track editorWhen = "pre-deploy";
  @track showEditor = false;
  @track saving = false;
  @track saveError = "";
  // Why the last delete of a gate failed
  @track deleteError = "";
  // The kept result whose tests are listed under the table (its row key)
  @track selectedRecordedKey = "";
  _saveOutcome = null;
  _saveOutcomeToken = 0;

  // What the extension answered to the last save or delete: the editor closes, or shows why not
  @api
  get saveOutcome() {
    return this._saveOutcome;
  }
  set saveOutcome(outcome) {
    this._saveOutcome = outcome;
    if (!outcome || outcome.token === this._saveOutcomeToken) {
      return;
    }
    this._saveOutcomeToken = outcome.token;
    this.saving = false;
    this.deleteError = "";
    if (outcome.ok) {
      this.showEditor = false;
      this.saveError = "";
    } else if (this.showEditor) {
      this.saveError = outcome.error || this.i18n.externalTestGateSaveFailed;
    } else {
      // A delete has no editor open: the tab says why the gate is still there
      this.deleteError = outcome.error || this.i18n.externalTestGateSaveFailed;
    }
  }

  get rows() {
    const translate = (key, vars) => this.t(key, vars);
    return buildExternalTestGateRows(this.gates, this.check, translate, {
      checking: this.checking,
      canEdit: this.canEdit,
      runningGateIds: this.runningGateIds,
    });
  }

  get failedTestRows() {
    return buildExternalTestFailedTestRows(this.check, (key, vars) =>
      this.t(key, vars),
    );
  }

  get hasFailedTests() {
    return this.failedTestRows.length > 0;
  }

  get blockingCount() {
    return this.rows.filter((row) => row.blocking).length;
  }

  get hasBlocking() {
    return this.blockingCount > 0;
  }

  get blockingNote() {
    return this.t("externalTestBlockingNote", { count: this.blockingCount });
  }

  // One line per test tool whose gates came back in error because of it: not connected (what to
  // set, said by sfdx-hardis), or not declared in the project
  get providerNotes() {
    return externalTestProviderNotes(this.check, (key, vars) =>
      this.t(key, vars),
    );
  }

  // Keys of the test tools the gate editor offers: null offers them all (sfdx-hardis did not say)
  get declaredProviderKeys() {
    return Array.isArray(this.providers)
      ? declaredExternalTestProviderKeys(this.providers)
      : null;
  }

  get checkFailed() {
    return !this.checking && !this.check && this.checkedAt === -1;
  }

  get checkedAtLabel() {
    if (!(this.checkedAt > 0)) {
      return "";
    }
    const date = new Date(this.checkedAt);
    return this.t("externalTestCheckedAt", {
      time: date.toLocaleTimeString(this.locale || undefined, {
        hour: "2-digit",
        minute: "2-digit",
      }),
    });
  }

  get checkLabel() {
    return this.checking
      ? this.i18n.externalTestChecking
      : this.i18n.externalTestCheck;
  }

  get gateColumns() {
    const columns = [
      {
        label: this.i18n.externalTestColumnGate,
        fieldName: "label",
        type: "text",
        wrapText: true,
        initialWidth: 170,
      },
      {
        label: this.i18n.externalTestColumnWhen,
        fieldName: "whenLabel",
        type: "text",
        wrapText: true,
        initialWidth: 95,
      },
      {
        label: this.i18n.externalTestColumnTool,
        fieldName: "providerLabel",
        type: "text",
        wrapText: true,
        initialWidth: 90,
      },
      {
        label: this.i18n.externalTestColumnEnvironment,
        fieldName: "environment",
        type: "text",
        wrapText: true,
        initialWidth: 170,
      },
      {
        label: this.i18n.externalTestColumnStatus,
        fieldName: "statusLabel",
        type: "statusPill",
        initialWidth: 92,
        typeAttributes: {
          label: { fieldName: "statusLabel" },
          pillClass: { fieldName: "statusPillClass" },
          url: { fieldName: "runUrl" },
        },
      },
      {
        label: this.i18n.externalTestColumnBlocking,
        fieldName: "blockingLabel",
        type: "statusPill",
        initialWidth: 92,
        typeAttributes: {
          label: { fieldName: "blockingLabel" },
          pillClass: { fieldName: "blockingPillClass" },
        },
      },
      // The widest column: the reason of a skip or the tests that failed take a sentence. The
      // run is opened from the status pill, which links to it
      {
        label: this.i18n.externalTestColumnResult,
        fieldName: "summary",
        type: "text",
        wrapText: true,
        initialWidth: 320,
      },
      {
        label: this.i18n.externalTestColumnDeclaredIn,
        fieldName: "originLabel",
        type: "text",
        wrapText: true,
        initialWidth: 95,
      },
      {
        label: "",
        type: "button",
        initialWidth: 85,
        typeAttributes: {
          label: { fieldName: "runLabel" },
          name: "run",
          variant: "neutral",
          disabled: { fieldName: "runDisabled" },
          title: this.i18n.externalTestRunTitle,
        },
      },
    ];
    // The Validation column only when a gate blocks: most of the time, none does. A branch has no
    // validation to block
    const anyBlocking =
      !this.readOnly && this.rows.some((row) => row.blockingLabel);
    // A branch only runs the pre-deployment tests that need its sources: no Run column without one
    const anyRunnable =
      !this.readOnly || this.rows.some((row) => !row.runDisabled);
    const shown = columns.filter(
      (column) =>
        (anyBlocking || column.fieldName !== "blockingLabel") &&
        (anyRunnable || column.typeAttributes?.name !== "run"),
    );
    if (this.canEdit) {
      shown.push({
        type: "action",
        initialWidth: 50,
        typeAttributes: {
          rowActions: (row, doneCallback) => {
            doneCallback(
              row.canEdit
                ? [
                    {
                      label: this.i18n.edit,
                      name: "edit",
                      iconName: "utility:edit",
                    },
                    {
                      label: this.i18n.deleteLabel,
                      name: "delete",
                      iconName: "utility:delete",
                    },
                  ]
                : [
                    {
                      label: this.i18n.externalTestNotEditableHere,
                      name: "none",
                      disabled: true,
                    },
                  ],
            );
          },
        },
      });
    }
    return withoutHeaderActions(shown);
  }

  get failedTestColumns() {
    return withoutHeaderActions([
      {
        label: this.i18n.externalTestColumnGate,
        fieldName: "gateLabel",
        type: "text",
        wrapText: true,
        initialWidth: 170,
      },
      {
        label: this.i18n.externalTestColumnTest,
        fieldName: "name",
        type: "text",
        wrapText: true,
      },
      {
        label: this.i18n.externalTestColumnTicket,
        fieldName: "ticket",
        type: "text",
        wrapText: true,
        initialWidth: 140,
      },
      {
        label: this.i18n.externalTestColumnStatus,
        fieldName: "statusLabel",
        type: "statusPill",
        initialWidth: 100,
        typeAttributes: {
          label: { fieldName: "statusLabel" },
          pillClass: { fieldName: "statusPillClass" },
          url: { fieldName: "url" },
        },
      },
      {
        label: this.i18n.externalTestColumnMessage,
        fieldName: "message",
        type: "text",
        wrapText: true,
      },
    ]);
  }

  // Results kept on the Pull Request (its External tests comment): only on a Pull Request, and only
  // when sfdx-hardis says what it keeps (recorded is missing with an older sfdx-hardis)
  get showRecorded() {
    return !this.readOnly && Array.isArray(this.check?.recorded);
  }

  get recordedRows() {
    return buildExternalTestRecordedRows(this.check, (key, vars) =>
      this.t(key, vars),
    );
  }

  get hasRecorded() {
    return this.recordedRows.length > 0;
  }

  get recordedColumns() {
    return withoutHeaderActions([
      {
        label: this.i18n.externalTestColumnGate,
        fieldName: "label",
        type: "text",
        wrapText: true,
        initialWidth: 170,
      },
      {
        label: this.i18n.externalTestColumnWhen,
        fieldName: "whenLabel",
        type: "text",
        wrapText: true,
        initialWidth: 95,
      },
      {
        label: this.i18n.externalTestColumnOrg,
        fieldName: "orgBranch",
        type: "text",
        wrapText: true,
        initialWidth: 120,
      },
      {
        label: this.i18n.externalTestColumnStatus,
        fieldName: "statusLabel",
        type: "statusPill",
        initialWidth: 92,
        typeAttributes: {
          label: { fieldName: "statusLabel" },
          pillClass: { fieldName: "statusPillClass" },
          url: { fieldName: "runUrl" },
        },
      },
      {
        label: this.i18n.externalTestColumnResult,
        fieldName: "summary",
        type: "text",
        wrapText: true,
      },
      {
        label: this.i18n.externalTestColumnDate,
        fieldName: "dateLabel",
        type: "text",
        initialWidth: 100,
      },
      {
        label: "",
        type: "button",
        initialWidth: 100,
        typeAttributes: {
          label: { fieldName: "testsLabel" },
          name: "tests",
          variant: "neutral",
          disabled: { fieldName: "testsDisabled" },
          title: this.i18n.externalTestShowTestsTitle,
        },
      },
    ]);
  }

  get selectedRecorded() {
    return (
      this.recordedRows.find((row) => row.key === this.selectedRecordedKey) ||
      null
    );
  }

  get recordedTestRows() {
    return this.selectedRecorded
      ? buildExternalTestRecordedTestRows(
          this.selectedRecorded.entry,
          (key, vars) => this.t(key, vars),
        )
      : [];
  }

  get recordedTestsTitle() {
    const row = this.selectedRecorded;
    return row
      ? this.t("externalTestRecordedTestsTitle", {
          label: row.label,
          org: row.orgBranch,
        })
      : "";
  }

  get recordedTestsLeftOut() {
    const leftOut = this.selectedRecorded?.entry?.testsLeftOut || 0;
    return leftOut > 0
      ? this.t("externalTestRecordedLeftOut", { count: leftOut })
      : "";
  }

  get recordedTestColumns() {
    return withoutHeaderActions([
      {
        label: this.i18n.externalTestColumnStatus,
        fieldName: "statusLabel",
        type: "statusPill",
        initialWidth: 100,
        typeAttributes: {
          label: { fieldName: "statusLabel" },
          pillClass: { fieldName: "statusPillClass" },
          url: { fieldName: "url" },
        },
      },
      {
        label: this.i18n.externalTestColumnTest,
        fieldName: "name",
        type: "text",
        wrapText: true,
      },
      {
        label: this.i18n.externalTestColumnTicket,
        fieldName: "ticket",
        type: "text",
        wrapText: true,
        initialWidth: 140,
      },
      {
        label: this.i18n.externalTestColumnDuration,
        fieldName: "duration",
        type: "text",
        initialWidth: 90,
      },
      {
        label: this.i18n.externalTestColumnFinished,
        fieldName: "finished",
        type: "text",
        initialWidth: 130,
      },
      {
        label: this.i18n.externalTestColumnMessage,
        fieldName: "message",
        type: "text",
        wrapText: true,
      },
    ]);
  }

  // Ids of every gate of the Pull Request, whatever its level: an id is unique across all of them
  get existingIds() {
    return listedGates(this.gates).map((gate) => gate.id);
  }

  handleCheck() {
    this.dispatchEvent(new CustomEvent("check"));
  }

  handleAddGate() {
    this.editorGate = null;
    this.editorWhen = "pre-deploy";
    this._openEditor();
  }

  // Tests (n) of a kept result: list them under the table, a second click folds them
  handleRecordedRowAction(event) {
    const row = event.detail?.row;
    if (event.detail?.action?.name !== "tests" || !row) {
      return;
    }
    this.selectedRecordedKey =
      this.selectedRecordedKey === row.key ? "" : row.key;
  }

  handleRowAction(event) {
    const action = event.detail?.action?.name;
    const row = event.detail?.row;
    if (!row) {
      return;
    }
    if (action === "run") {
      this.dispatchEvent(
        new CustomEvent("rungate", { detail: { id: row.id } }),
      );
    } else if (action === "edit" && row.canEdit) {
      this.editorGate = row.gate;
      this.editorWhen = row.when;
      this._openEditor();
    } else if (action === "delete" && row.canEdit) {
      this.deleteError = "";
      this.dispatchEvent(
        new CustomEvent("deletegate", {
          detail: { id: row.id, when: row.when },
        }),
      );
    }
  }

  handleEditorSave(event) {
    this.saving = true;
    this.saveError = "";
    this.dispatchEvent(new CustomEvent("savegate", { detail: event.detail }));
  }

  handleDeclareProviders() {
    this.dispatchEvent(new CustomEvent("declareproviders"));
  }

  handleEditorClose() {
    this.showEditor = false;
    this.saving = false;
    this.saveError = "";
  }

  _openEditor() {
    this.saving = false;
    this.saveError = "";
    this.showEditor = true;
  }
}

// The tables of the tab use column-widths-mode="fixed": the columns without a width (the result
// of a gate, the test and the message of a failed test) share what the others leave. The menus of
// the headers (wrap or clip the text) are left out: they took the room of the labels
function withoutHeaderActions(columns) {
  return columns.map((column) =>
    column.type === "action" || column.type === "button"
      ? column
      : { ...column, hideDefaultActions: true },
  );
}
