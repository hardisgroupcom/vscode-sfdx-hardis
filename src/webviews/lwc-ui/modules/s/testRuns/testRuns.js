/* eslint-disable */
// LWC: ignore parsing errors for import/export, handled by LWC compiler
// @ts-nocheck
// eslint-env es6
import { LightningElement, api, track } from "lwc";
import { SharedMixin } from "s/sharedMixin";
import {
  buildTestRunFailedTestRows,
  buildTestRunGateRows,
  listedGates,
} from "s/testRunUtils";

/**
 * Test runs tab of the Pull Request view (s/pipeline): the test run gates that apply to the Pull
 * Request (sf hardis:project:test-run:list) and their latest results in the test tools
 * (sf hardis:project:test-run:check). The parent reads them and passes them down.
 *
 * Events: `check` (read the results again), `rungate` ({ id }), `savegate` ({ gate, when,
 * original }), `deletegate` ({ id, when }).
 */
export default class TestRuns extends SharedMixin(LightningElement) {
  // Answer of test-run:list: { preDeploy, postDeploy }
  @api gates = null;
  // Answer of test-run:check, null until it arrives
  @api check = null;
  // When that answer was read (ms), 0 when it is not there
  @api checkedAt = 0;
  // test-run:check is running
  @api checking = false;
  // Schema of a gate of each phase, for the editor: { preDeploy, postDeploy }
  @api schemas = null;
  // The gates of the Pull Request can be changed from here (its actions file is checked out)
  @api canEdit = false;
  // Gates started in the command runner and not ended yet
  @api runningGateIds = [];

  @track editorGate = null;
  @track editorWhen = "pre-deploy";
  @track showEditor = false;
  @track saving = false;
  @track saveError = "";
  // Why the last delete of a gate failed
  @track deleteError = "";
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
      this.saveError = outcome.error || this.i18n.testRunGateSaveFailed;
    } else {
      // A delete has no editor open: the tab says why the gate is still there
      this.deleteError = outcome.error || this.i18n.testRunGateSaveFailed;
    }
  }

  get rows() {
    const translate = (key, vars) => this.t(key, vars);
    return buildTestRunGateRows(this.gates, this.check, translate, {
      checking: this.checking,
      canEdit: this.canEdit,
      runningGateIds: this.runningGateIds,
    });
  }

  get failedTestRows() {
    return buildTestRunFailedTestRows(this.check, (key, vars) =>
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
    return this.t("testRunBlockingNote", { count: this.blockingCount });
  }

  get checkFailed() {
    return !this.checking && !this.check && this.checkedAt === -1;
  }

  get checkedAtLabel() {
    if (!(this.checkedAt > 0)) {
      return "";
    }
    const date = new Date(this.checkedAt);
    return this.t("testRunCheckedAt", {
      time: date.toLocaleTimeString(this.locale || undefined, {
        hour: "2-digit",
        minute: "2-digit",
      }),
    });
  }

  get checkLabel() {
    return this.checking ? this.i18n.testRunChecking : this.i18n.testRunCheck;
  }

  get gateColumns() {
    const columns = [
      {
        label: this.i18n.testRunColumnGate,
        fieldName: "label",
        type: "text",
        wrapText: true,
        initialWidth: 220,
      },
      {
        label: this.i18n.testRunColumnWhen,
        fieldName: "whenLabel",
        type: "text",
        initialWidth: 150,
      },
      {
        label: this.i18n.testRunColumnTool,
        fieldName: "providerLabel",
        type: "text",
        initialWidth: 130,
      },
      {
        label: this.i18n.testRunColumnEnvironment,
        fieldName: "environment",
        type: "text",
        initialWidth: 130,
      },
      {
        label: this.i18n.testRunColumnStatus,
        fieldName: "statusLabel",
        type: "statusPill",
        initialWidth: 130,
        typeAttributes: {
          label: { fieldName: "statusLabel" },
          pillClass: { fieldName: "statusPillClass" },
          url: { fieldName: "runUrl" },
        },
      },
      {
        label: this.i18n.testRunColumnBlocking,
        fieldName: "blockingLabel",
        type: "statusPill",
        initialWidth: 110,
        typeAttributes: {
          label: { fieldName: "blockingLabel" },
          pillClass: { fieldName: "blockingPillClass" },
        },
      },
      {
        label: this.i18n.testRunColumnResult,
        fieldName: "summary",
        type: "text",
        wrapText: true,
      },
      {
        label: this.i18n.testRunColumnRun,
        fieldName: "runUrl",
        type: "url",
        initialWidth: 120,
        typeAttributes: {
          label: { fieldName: "runLinkLabel" },
          target: "_blank",
        },
      },
      {
        label: this.i18n.testRunColumnDeclaredIn,
        fieldName: "originLabel",
        type: "text",
        initialWidth: 150,
      },
      {
        label: "",
        type: "button",
        initialWidth: 120,
        typeAttributes: {
          label: { fieldName: "runLabel" },
          name: "run",
          variant: "neutral",
          disabled: { fieldName: "runDisabled" },
          title: this.i18n.testRunRunTitle,
        },
      },
    ];
    if (this.canEdit) {
      columns.push({
        type: "action",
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
                      label: this.i18n.testRunNotEditableHere,
                      name: "none",
                      disabled: true,
                    },
                  ],
            );
          },
        },
      });
    }
    return columns;
  }

  get failedTestColumns() {
    return [
      {
        label: this.i18n.testRunColumnGate,
        fieldName: "gateLabel",
        type: "text",
        wrapText: true,
        initialWidth: 200,
      },
      {
        label: this.i18n.testRunColumnTest,
        fieldName: "name",
        type: "text",
        wrapText: true,
      },
      {
        label: this.i18n.testRunColumnTicket,
        fieldName: "ticket",
        type: "text",
        initialWidth: 130,
      },
      {
        label: this.i18n.testRunColumnStatus,
        fieldName: "statusLabel",
        type: "statusPill",
        initialWidth: 130,
        typeAttributes: {
          label: { fieldName: "statusLabel" },
          pillClass: { fieldName: "statusPillClass" },
          url: { fieldName: "url" },
        },
      },
      {
        label: this.i18n.testRunColumnMessage,
        fieldName: "message",
        type: "text",
        wrapText: true,
      },
    ];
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
