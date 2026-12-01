/* eslint-disable */
// LWC: ignore parsing errors for import/export, handled by LWC compiler
// @ts-nocheck
// eslint-env es6
import { LightningElement, api, track } from "lwc";
import { SharedMixin } from "s/sharedMixin";
import {
  buildGateFormFields,
  buildTailoredGateSections,
  externalTestToolId,
  externalTestToolKind,
  gateFormValues,
  gateFromFormValues,
  gateFromTailoredFormValues,
  gateIdFromLabel,
  tailoredGateFormValues,
  withDeclaredExternalTestProviders,
} from "s/externalTestUtils";

/**
 * Editor of one external test (externalTestsPreDeploy / externalTestsPostDeploy), in a modal. Used by
 * the External tests tab of a Pull Request (s/pipeline) and by Pipeline Settings (s/pipelineConfig).
 *
 * When sfdx-hardis describes the declared test tools (providerForms: their gateFields), the form is
 * tailored to the chosen tool: the tool is picked first, then only its fields show, in the order and
 * groups sfdx-hardis gives (what matters first, the rarely changed settings folded at the end), with
 * the settings of the tool (parameters) as their own fields. Otherwise the form lists every property
 * of the schema of a gate.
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
  // The declared test tools as sfdx-hardis describes them: [{ provider, label, gateFields:
  // { preDeploy, postDeploy } }]. Null or without gateFields: the form of the schema
  @api providerForms = null;
  // The note shown when no test tool is declared has a link to where they are declared
  @api showDeclareLink = false;

  @track values = {};
  @track currentWhen = "pre-deploy";
  @track errors = [];
  @track showAdvanced = false;
  _original = null;
  // The id follows the label of a new gate until the user types one
  _idTyped = false;

  connectedCallback() {
    super.connectedCallback();
    this.currentWhen =
      this.when === "post-deploy" ? "post-deploy" : "pre-deploy";
    this._original = this.gate?.id
      ? { id: this.gate.id, when: this.currentWhen }
      : null;
    this._idTyped = !!this.gate?.id;
    if (this.isTailored) {
      // A single tool usable here is chosen for the user
      const provider =
        this.gate?.provider ||
        (this.usableForms.length === 1 ? this.usableForms[0].provider : "");
      this.values = {
        ...tailoredGateFormValues(
          this.schemaItem,
          this._gateFieldsOf(provider),
          this.gate,
        ),
        provider,
      };
      // A gate that already uses an advanced setting opens with them shown
      this.showAdvanced = this.advancedFields.some((field) =>
        field.isBoolean
          ? field.value === true
          : String(field.value ?? "") !== "",
      );
    } else {
      this.values = gateFormValues(this.schemaItem, this.gate);
    }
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

  // ---- Form tailored to the test tool ----

  get isTailored() {
    return (
      Array.isArray(this.providerForms) &&
      this.providerForms.some((form) => form && form.gateFields)
    );
  }

  // The declared tools, each one by its id (what the provider of an external test names) with its
  // kind (its logo): sfdx-hardis gives them as declarations (id, provider) or connections
  // (provider, providerType)
  get toolForms() {
    return (this.providerForms || [])
      .filter((form) => form && typeof form === "object")
      .map((form) => ({
        ...form,
        provider: externalTestToolId(form),
        providerType: externalTestToolKind(form),
      }));
  }

  // The tools that can hold a gate of this phase (a tool that only stores results has none after a
  // deployment), and the tool of the gate even when it is not declared anymore
  get usableForms() {
    const phase =
      this.currentWhen === "post-deploy" ? "postDeploy" : "preDeploy";
    return this.toolForms.filter(
      (form) =>
        form &&
        (Array.isArray(form.gateFields?.[phase]) ||
          form.provider === this.gate?.provider),
    );
  }

  get providerCards() {
    const current = this.values.provider;
    return this.usableForms.map((form) => {
      const logoUrl = this.getImageUrl(form.providerType);
      return {
        key: form.provider,
        provider: form.provider,
        label: form.label || form.provider,
        logoUrl,
        hasLogo: !!logoUrl,
        selected: form.provider === current,
        cardClass:
          form.provider === current
            ? "hardis-card clickable gate-provider-card selected"
            : "hardis-card clickable gate-provider-card",
      };
    });
  }

  get hasProviderCards() {
    return this.providerCards.length > 0;
  }

  get hasProvider() {
    return !!this.values.provider && this.currentGateFields !== null;
  }

  get currentGateFields() {
    return this._gateFieldsOf(this.values.provider);
  }

  get sections() {
    return buildTailoredGateSections(
      this.currentGateFields,
      this.schemaItem,
      this.values,
    );
  }

  get essentialFields() {
    return this._decorate(this.sections.essential);
  }

  get testFields() {
    return this._decorate(this.sections.tests);
  }

  get hasTestFields() {
    return this.testFields.length > 0;
  }

  get advancedFields() {
    return this._decorate(this.sections.advanced);
  }

  get hasAdvancedFields() {
    return this.advancedFields.length > 0;
  }

  // One list for the template: the essential fields, the title of the tests and their fields, the
  // switch of the advanced settings and, when open, their fields
  get tailoredRows() {
    const rows = this.essentialFields.map((field) => ({
      ...field,
      isField: true,
    }));
    if (this.hasTestFields) {
      rows.push({
        key: "__tests",
        isTitle: true,
        title: this.i18n.externalTestGateWhichTests,
      });
      rows.push(
        ...this.testFields.map((field) => ({ ...field, isField: true })),
      );
    }
    if (this.hasAdvancedFields) {
      rows.push({ key: "__advanced", isAdvancedToggle: true });
      if (this.showAdvanced) {
        rows.push(
          ...this.advancedFields.map((field) => ({ ...field, isField: true })),
        );
      }
    }
    return rows;
  }

  get advancedToggleLabel() {
    const set = this.advancedFields.filter((field) =>
      field.isBoolean ? field.value === true : String(field.value ?? "") !== "",
    ).length;
    return set > 0
      ? this.t("externalTestGateAdvancedSet", { count: set })
      : this.i18n.externalTestGateAdvanced;
  }

  get advancedToggleIcon() {
    return this.showAdvanced ? "utility:chevrondown" : "utility:chevronright";
  }

  handleProviderPick(event) {
    const provider = event.currentTarget.dataset.provider;
    if (!provider || provider === this.values.provider) {
      return;
    }
    // What was typed for every tool is kept (label, id, suites...), the settings of the previous
    // tool are dropped
    const kept = { ...this.values };
    for (const key of Object.keys(kept)) {
      if (key.startsWith("parameters.")) {
        delete kept[key];
      }
    }
    const fresh = tailoredGateFormValues(
      this.schemaItem,
      this._gateFieldsOf(provider),
      null,
    );
    const parameterDefaults = Object.fromEntries(
      Object.entries(fresh).filter(([key]) => key.startsWith("parameters.")),
    );
    this.values = { ...kept, ...parameterDefaults, provider };
    this.errors = this.errors.filter((error) => error.key !== "provider");
  }

  handleToggleAdvanced() {
    this.showAdvanced = !this.showAdvanced;
  }

  // ---- Form of the schema (sfdx-hardis did not describe the tools) ----

  get fields() {
    return this._decorate(
      withDeclaredExternalTestProviders(
        buildGateFormFields(this.schemaItem, this.values),
        this.declaredProviders,
        (key, vars) => this.t(key, vars),
      ),
    );
  }

  // ---- Both ----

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

  get saveDisabled() {
    return this.saving || (this.isTailored && !this.hasProvider);
  }

  handleWhenChange(event) {
    const nextWhen =
      event.detail.value === "post-deploy" ? "post-deploy" : "pre-deploy";
    if (this.isTailored) {
      const provider = this.values.provider;
      this.currentWhen = nextWhen;
      // A tool that cannot hold a gate of the new phase is unselected
      const usable = this.usableForms.some(
        (form) => form.provider === provider,
      );
      const fields = this._gateFieldsOf(usable ? provider : "");
      this.values = {
        ...this.values,
        ...Object.fromEntries(
          Object.entries(
            tailoredGateFormValues(this.schemaItem, fields, null),
          ).filter(([key]) => this.values[key] === undefined),
        ),
        provider: usable ? provider : "",
      };
      return;
    }
    const gate = gateFromFormValues(this.schemaItem, this.values, []).gate;
    this.currentWhen = nextWhen;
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
    const values = { ...this.values, [key]: value };
    if (key === "id") {
      this._idTyped = String(value || "").trim() !== "";
    }
    // The id of a new gate is made from its label, until one is typed
    if (key === "label" && !this._idTyped && !this._original) {
      values.id = gateIdFromLabel(value);
    }
    this.values = values;
    if (this.errors.some((error) => error.key === key)) {
      this.errors = this.errors.filter((error) => error.key !== key);
    }
  }

  handleSave() {
    const existingIds = (this.existingIds || []).filter(
      (id) => id !== this._original?.id,
    );
    const { gate, errors } = this.isTailored
      ? gateFromTailoredFormValues(
          this.schemaItem,
          this.currentGateFields,
          this.values,
          {
            existingIds,
            originalParameters: this.gate?.parameters || null,
            keepParameters:
              !!this.gate && this.gate.provider === this.values.provider,
          },
        )
      : gateFromFormValues(this.schemaItem, this.values, existingIds);
    this.errors = errors;
    // An error on a folded field: the advanced settings open to show it
    if (
      this.isTailored &&
      errors.some((error) =>
        this.advancedFields.some((field) => field.key === error.key),
      )
    ) {
      this.showAdvanced = true;
    }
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

  _gateFieldsOf(provider) {
    const form = this.toolForms.find(
      (candidate) => candidate && candidate.provider === provider,
    );
    const phase =
      this.currentWhen === "post-deploy" ? "postDeploy" : "preDeploy";
    return form && Array.isArray(form.gateFields?.[phase])
      ? form.gateFields[phase]
      : null;
  }

  // The error of each field and its CSS class
  _decorate(fields) {
    const errorKeys = new Map(this.errors.map((error) => [error.key, error]));
    return fields.map((field) => {
      const error = errorKeys.get(field.key);
      return {
        ...field,
        errorMessage: error
          ? this.t(error.i18nKey, { id: this.values.id })
          : "",
        elementClass: error
          ? "slds-form-element slds-has-error gate-field"
          : "slds-form-element gate-field",
      };
    });
  }
}
