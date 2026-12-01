/* eslint-disable */
// LWC: ignore parsing errors for import/export, handled by LWC compiler
// @ts-nocheck
// eslint-env es6
import { LightningElement, api, track } from "lwc";
import { SharedMixin } from "s/sharedMixin";
import {
  buildGateFormFields,
  gateFormValues,
  gateFromFormValues,
  withDeclaredExternalTestProviders,
} from "s/externalTestUtils";

/**
 * Editor of one external test (externalTestsPreDeploy / externalTestsPostDeploy), in a modal. Its form is
 * built from the schema of a gate that sfdx-hardis publishes, so a property added there shows up
 * here. Used by the External tests tab of a Pull Request (s/pipeline) and by Pipeline Settings
 * (s/pipelineConfig).
 *
 * The provider choice only offers the test tools the project declares (externalTestProviders).
 *
 * Events: `save` ({ gate, when, original }), `close`, `declareproviders` (the link of the note
 * shown when no test tool is declared).
 */
export default class ExternalTestGateEditor extends SharedMixin(
  LightningElement,
) {
  // The gate to change, as written in its config file. Null for a new gate
  @api gate = null;
  // "pre-deploy" or "post-deploy"
  @api when = "pre-deploy";
  // Schema of one gate of each phase: { preDeploy, postDeploy }
  @api schemas = null;
  // The phase can be chosen (Pull Request window): it moves the gate to the other list
  @api allowWhenChange = false;
  // Ids of the other gates: an id must be unique across the project, branch and Pull Request
  @api existingIds = [];
  // The save is being written by the extension
  @api saving = false;
  // What the extension answered when the save failed
  @api saveError = "";
  // Keys of the test tools the project declares, null when not known: every tool is then offered
  @api declaredProviders = null;
  // The note shown when no test tool is declared has a link to where they are declared
  @api showDeclareLink = false;

  @track values = {};
  @track currentWhen = "pre-deploy";
  @track errors = [];
  _original = null;

  connectedCallback() {
    super.connectedCallback();
    this.currentWhen =
      this.when === "post-deploy" ? "post-deploy" : "pre-deploy";
    this._original = this.gate?.id
      ? { id: this.gate.id, when: this.currentWhen }
      : null;
    this.values = gateFormValues(this.schemaItem, this.gate);
  }

  get schemaItem() {
    const schemas = this.schemas || {};
    return this.currentWhen === "post-deploy"
      ? schemas.postDeploy
      : schemas.preDeploy;
  }

  get modalTitle() {
    return this.gate?.id
      ? this.t("externalTestGateEditTitle", { id: this.gate.id })
      : this.i18n.externalTestGateAddTitle;
  }

  get whenOptions() {
    return [
      { label: this.i18n.externalTestWhenPreDeploy, value: "pre-deploy" },
      { label: this.i18n.externalTestWhenPostDeploy, value: "post-deploy" },
    ];
  }

  get hasSchema() {
    return !!this.schemaItem?.properties;
  }

  get fields() {
    const errorKeys = new Map(this.errors.map((error) => [error.key, error]));
    return withDeclaredExternalTestProviders(
      buildGateFormFields(this.schemaItem, this.values),
      this.declaredProviders,
      (key, vars) => this.t(key, vars),
    ).map((field) => {
      const error = errorKeys.get(field.key);
      return {
        ...field,
        errorMessage: error
          ? this.t(error.i18nKey, { id: this.values.id })
          : "",
        elementClass: error
          ? "slds-form-element slds-has-error slds-m-bottom_small"
          : "slds-form-element slds-m-bottom_small",
      };
    });
  }

  get hasErrors() {
    return this.errors.length > 0 || !!this.saveError;
  }

  get errorText() {
    if (this.saveError) {
      return this.saveError;
    }
    return this.i18n.externalTestGateFixErrors;
  }

  get saveLabel() {
    return this.saving ? this.i18n.externalTestGateSaving : this.i18n.save;
  }

  handleWhenChange(event) {
    const gate = gateFromFormValues(this.schemaItem, this.values, []).gate;
    this.currentWhen =
      event.detail.value === "post-deploy" ? "post-deploy" : "pre-deploy";
    // What was typed is kept, the properties the other phase does not have are dropped
    this.values = gateFormValues(this.schemaItem, gate);
  }

  handleFieldChange(event) {
    const key = event.target.dataset.key;
    const kind = event.target.dataset.kind;
    const value =
      kind === "boolean"
        ? event.target.checked
        : (event.detail?.value ?? event.target.value);
    this.values = { ...this.values, [key]: value };
    if (this.errors.some((error) => error.key === key)) {
      this.errors = this.errors.filter((error) => error.key !== key);
    }
  }

  handleSave() {
    const { gate, errors } = gateFromFormValues(
      this.schemaItem,
      this.values,
      (this.existingIds || []).filter((id) => id !== this._original?.id),
    );
    this.errors = errors;
    if (errors.length > 0) {
      return;
    }
    this.dispatchEvent(
      new CustomEvent("save", {
        detail: {
          gate,
          when: this.currentWhen,
          original: this._original,
        },
      }),
    );
  }

  handleClose() {
    this.dispatchEvent(new CustomEvent("close"));
  }

  handleDeclareProviders() {
    this.dispatchEvent(new CustomEvent("declareproviders"));
  }
}
