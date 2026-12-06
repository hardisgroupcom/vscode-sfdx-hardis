import { LightningElement, api, track } from "lwc";
import { SharedMixin } from "s/sharedMixin";
import {
  getActionTypeLabel,
  getActionTypeIconName,
  getActionContextLabel,
  getEffectiveActionContext,
  getActionTypePillClass,
  getActionContextPillClass,
} from "s/deploymentActionUtils";
import {
  configChipClass,
  configValueClass,
  formatConfigDefault,
  formatConfigValue,
  isBranchNameKey,
  isEmptyConfigValue,
  isUrlConfigValue,
} from "s/configValueUtils";
import {
  receiveBrowserforceCatalog,
  receiveBrowserforceValidation,
  requestBrowserforceCatalog,
  requestBrowserforceValidation,
} from "s/browserforceHostUtils";
import {
  buildExternalTestProviderRows,
  cleanExternalTestProviderEntry,
  declaredExternalTestProviderKeys,
  externalTestProviderDisplayName,
  describeGateTests,
  externalTestProviderSettingApplies,
} from "s/externalTestUtils";

// A section made only of these keys gets the compact "Salesforce Org" card
// layout in read-only mode instead of a list of field rows.
const SALESFORCE_ORG_KEYS = ["instanceUrl", "targetUsername"];
// The test tools of the project (sfdx-hardis externalTestProviders): shown with their connection
const EXTERNAL_TEST_PROVIDERS_KEY = "externalTestProviders";
// Lists whose add / edit window names their items, by i18n keys
const ARRAY_OBJECT_ITEM_TITLES = {
  [EXTERNAL_TEST_PROVIDERS_KEY]: { add: "addProvider", edit: "editProvider" },
};

/**
 * LWC to display and edit .sfdx-hardis.yml configuration (global or branch-scoped)
 * Props:
 *   config: the loaded config object (merged if branch + global)
 *   branchConfig: the branch config object (if any)
 *   globalConfig: the global config object (if any)
 *   isBranch: true if branch config is loaded
 *   branchName: name of the branch (if any)
 *   mode: 'view' | 'edit'
 *   availableBranches: array of available branch names for selection
 */
export default class PipelineConfig extends SharedMixin(LightningElement) {
  @api config = {};
  @api branchConfig = null;
  @api globalConfig = null;
  @api isBranch = false;
  @api branchName = "";
  @api availableBranches = [];
  @api availableApexTestClasses = [];
  @track mode = "view";
  @track editedConfig = {};
  @track sections = [];
  @track selectedConfigScope = "global";
  @track arrayObjectEditorState = {}; // { key: { showForm: bool, editIndex: number, formData: {} } }
  @track activeTabValue;
  @track initialActiveTableValue;
  @track apexTestsFieldMode = "view"; // 'view' | 'edit' (field-level toggle)
  // Deployment actions are edited with the same modal as the DevOps Pipeline panel,
  // instead of the generic form built from the schema, so that both places offer
  // the action types, their parameters and the target orgs restriction
  @track showDeploymentActionModal = false;
  @track showCustomFunctionModal = false;
  @track currentCustomFunction = null;
  @track customFunctionModalIsCreate = false;
  @track currentDeploymentAction = null;
  // The modal opens read-only when the settings panel itself is in view mode
  @track deploymentActionModalEditMode = false;
  @track projectApexScripts = [];
  // Custom functions of the project, used as deployment action types
  @track customFunctions = [];
  // True while the extension reads the catalog in the background
  @track customFunctionsLoading = false;
  @track projectSfdmuWorkspaces = [];
  @track projectSchedulableClasses = [];
  @track projectOnlySchedulableClasses = [];
  @track schedulableClassesLoading = false;
  @track projectBatchableClasses = [];
  @track projectOnlyBatchableClasses = [];
  @track batchableClassesLoading = false;
  @track projectCommunities = [];
  @track communitiesLoading = false;
  @track projectUserAccessPolicies = [];
  @track userAccessPoliciesLoading = false;
  // Agents of the project sources, for the agent deployment action types
  @track projectAgents = { values: [], authoringBundles: [] };
  @track agentsLoading = false;
  // Editor of a "browser" deployment action: the Browserforce catalog and the check of a value
  @track browserforceCatalog = null;
  @track browserforceCatalogLoading = false;
  @track browserforceValidation = null;
  _browserforceCatalogRequestId = null;
  _browserforceValidationRequestId = null;
  _deploymentActionKey = null; // commandsPreDeploy | commandsPostDeploy
  _deploymentActionEditIndex = -1;
  // External tests (externalTestsPreDeploy / externalTestsPostDeploy): edited with the s-external-test-gate-editor modal
  @track showExternalTestGateModal = false;
  @track currentExternalTestGate = null;
  _externalTestGateKey = null;
  _externalTestGateEditIndex = -1;
  // Connection of each declared test tool (providers of sf hardis:project:connection:check
  // --type external-tests), read when the External tests tab opens on the project scope. Null until then
  @track externalTestProviderStatuses = null;
  @track externalTestProviderStatusesChecking = false;
  _externalTestProviderStatusesRequested = false;
  // Label of the tab shown, to read the connections when it is the External tests one
  _activeSectionLabel = null;
  _schedulableClassesRequestId = null;
  _batchableClassesRequestId = null;
  _communitiesRequestId = null;
  _userAccessPoliciesRequestId = null;
  _agentsRequestId = null;
  _apexTestsFieldOriginal = [];
  initData = {};

  // Config keys holding deployment actions, and the "when" each one implies
  get deploymentActionKeys() {
    return {
      commandsPreDeploy: "pre-deploy",
      commandsPostDeploy: "post-deploy",
    };
  }

  // Config keys holding external tests, and the phase each one implies
  get externalTestGateKeys() {
    return {
      externalTestsPreDeploy: "pre-deploy",
      externalTestsPostDeploy: "post-deploy",
    };
  }

  get currentExternalTestGateWhen() {
    return this.externalTestGateKeys[this._externalTestGateKey] || "pre-deploy";
  }

  // Schema of a gate of each phase, from the schema sfdx-hardis publishes
  get externalTestGateSchemas() {
    const schema = this.configSchema || {};
    return {
      preDeploy: schema.externalTestsPreDeploy?.items || null,
      postDeploy: schema.externalTestsPostDeploy?.items || null,
    };
  }

  // The test tools a gate may use: the ones of the project config, being edited or saved
  // The declared test tools as sfdx-hardis describes them (fields of the editor of an external test),
  // from the connection check of the tab. Null until it answers: the editor then lists every field
  get externalTestGateProviderForms() {
    const declared = this.externalTestGateDeclaredProviders;
    const forms = (this.externalTestProviderStatuses || []).filter(
      (status) => status?.gateFields && declared.includes(status.provider),
    );
    return forms.length > 0 ? forms : null;
  }

  get externalTestGateDeclaredProviders() {
    return declaredExternalTestProviderKeys(
      this._externalTestDeclaredEntries(),
    );
  }

  // The externalTestProviders list of the project config, being edited or saved
  _externalTestDeclaredEntries() {
    let declared = this.config?.[EXTERNAL_TEST_PROVIDERS_KEY];
    if (this.isBranch) {
      declared = (this.globalConfig || this.config || {})[
        EXTERNAL_TEST_PROVIDERS_KEY
      ];
    } else if (
      this.isEditMode &&
      this.editedConfig?.[EXTERNAL_TEST_PROVIDERS_KEY] !== undefined
    ) {
      declared = this.editedConfig[EXTERNAL_TEST_PROVIDERS_KEY];
    }
    return declared;
  }

  // Ids of the other gates of this config: an id must be unique
  get externalTestGateExistingIds() {
    const ids = [];
    for (const key of Object.keys(this.externalTestGateKeys)) {
      const list = this.editedConfig?.[key] || this.config?.[key] || [];
      (Array.isArray(list) ? list : []).forEach((gate, index) => {
        const isEdited =
          key === this._externalTestGateKey &&
          index === this._externalTestGateEditIndex;
        if (gate?.id && !isEdited) {
          ids.push(gate.id);
        }
      });
    }
    return ids;
  }

  get isEditMode() {
    return this.mode === "edit";
  }

  get isViewMode() {
    return this.mode !== "edit";
  }

  get isApexTestsFieldEditMode() {
    return this.apexTestsFieldMode === "edit";
  }

  get isApexTestsFieldViewMode() {
    return this.apexTestsFieldMode === "view";
  }

  resetApexTestsFieldToggle() {
    this.apexTestsFieldMode = "view";
    this._apexTestsFieldOriginal = [];
  }

  get configScopeOptions() {
    const options = [{ label: this.t("globalSettings"), value: "global" }];

    // Add branch options
    if (this.availableBranches && Array.isArray(this.availableBranches)) {
      this.availableBranches.forEach((branch) => {
        options.push({
          label: this.t("branchLabel", { branch }),
          value: `branch:${branch}`,
        });
      });
    }

    return options;
  }

  @track configSchema = {};

  /**
   * Effective value of a setting, as the panel currently shows it.
   *
   * Reads the pending edits first so a dependent setting appears (or goes away)
   * as soon as the user picks another value, without waiting for a save.
   */
  configValueOf(key) {
    if (
      this.isEditMode &&
      this.editedConfig &&
      Object.prototype.hasOwnProperty.call(this.editedConfig, key)
    ) {
      return this.editedConfig[key];
    }
    return this.config ? this.config[key] : undefined;
  }

  /**
   * True when every `visible-conditions` entry of the JSON schema is satisfied.
   *
   * A setting without conditions is always visible. An unknown operator makes
   * the condition pass: a schema that grows a new operator must not silently
   * hide settings from a version of the extension that predates it.
   */
  isVisibilityDriver(key) {
    return Object.values(this.configSchema || {}).some((schema) =>
      (schema?.visibleConditions || []).some(
        (condition) => condition?.property === key,
      ),
    );
  }

  isFieldVisible(schema) {
    const conditions = schema && schema.visibleConditions;
    if (!Array.isArray(conditions) || conditions.length === 0) {
      return true;
    }
    return conditions.every((condition) => {
      if (!condition || !condition.property) {
        return true;
      }
      const actual = this.configValueOf(condition.property);
      const expected = condition.value;
      switch (condition.operator) {
        case "equals":
          return String(actual ?? "") === String(expected ?? "");
        case "notEquals":
          return String(actual ?? "") !== String(expected ?? "");
        case "in":
          return (
            Array.isArray(expected) &&
            expected.some((one) => String(one) === String(actual ?? ""))
          );
        default:
          return true;
      }
    });
  }

  get configSections() {
    // Returns array of { label, description, entries: [...] } for each section, omitting empty ones
    if (!this.config || !this.sections) return [];
    const config = this.config;
    const branchConfig = this.branchConfig;
    const globalConfig = this.globalConfig;
    const isBranch = this.isBranch;
    // configSchema is an object: { [key]: schema }
    const configSchema = this.configSchema || {};
    /* jscpd:ignore-start */
    const allConfigSections = (this.sections || [])
      .map((section) => {
        const entries = [];
        for (const key of section.keys) {
          const schema = configSchema[key];
          if (!schema) continue;
          // A setting that only applies to another setting's value is hidden
          // until that value is chosen: the four serviceNow* settings have no
          // meaning on a Jira project, and the other way round
          if (!this.isFieldVisible(schema)) continue;
          let inherited = false;
          let branchValue = undefined;
          let globalValue = undefined;
          if (isBranch && branchConfig && globalConfig) {
            branchValue = branchConfig[key];
            globalValue = globalConfig[key];
            inherited = branchValue === undefined && globalValue !== undefined;
          }
          let isEnum = false,
            isArrayEnum = false,
            isArrayText = false,
            isArrayObject = false,
            isText = false,
            isBoolean = false,
            isNumber = false,
            isObject = false;
          let options = [];
          let label = schema.title || key;
          let description = schema.description || "";
          const docUrl = schema.docUrl || null;
          const hasDocUrl = docUrl !== null;
          let optionsLwc = [];
          // Detect type
          let enumNames = null;
          if (schema.enum) {
            isEnum = true;
            options = schema.enum;
            enumNames = Array.isArray(schema.enumNames)
              ? schema.enumNames
              : null;
            optionsLwc = schema.enum.map((opt, idx) => ({
              label:
                enumNames && enumNames[idx]
                  ? String(enumNames[idx])
                  : String(opt),
              value: String(opt),
            }));
          } else if (
            schema.type === "array" &&
            schema.items &&
            schema.items.enum
          ) {
            isArrayEnum = true;
            options = schema.items.enum;
            enumNames = Array.isArray(schema.items.enumNames)
              ? schema.items.enumNames
              : null;
            optionsLwc = schema.items.enum.map((opt, idx) => ({
              label:
                enumNames && enumNames[idx]
                  ? String(enumNames[idx])
                  : String(opt),
              value: String(opt),
            }));
          } else if (
            schema.type === "array" &&
            schema.items &&
            schema.items.type === "string"
          ) {
            isArrayText = true;
          } else if (
            schema.type === "array" &&
            schema.items &&
            schema.items.type === "object"
          ) {
            isArrayObject = true;
          } else if (schema.type === "string") {
            isText = true;
          } else if (schema.type === "boolean") {
            isBoolean = true;
          } else if (schema.type === "number" || schema.type === "integer") {
            isNumber = true;
          } else if (schema.type === "object") {
            // Nested object properties have no generic form: each one is
            // rendered by its own editor component (ex: anonymization)
            isObject = true;
          }
          let valueEdit = this.editedConfig
            ? this.editedConfig[key]
            : undefined;
          const value = config[key];
          // Always initialize valueEdit for edit mode for enums, array enums, array text, array object, number
          if (this.isEditMode) {
            if (isEnum) {
              if (valueEdit === undefined)
                valueEdit = value !== undefined ? value : "";
            } else if (isArrayEnum) {
              if (!Array.isArray(valueEdit))
                valueEdit = Array.isArray(value) ? value : [];
            } else if (isArrayText) {
              if (!Array.isArray(valueEdit))
                valueEdit = Array.isArray(value) ? value : [];
            } else if (isArrayObject) {
              if (!Array.isArray(valueEdit))
                valueEdit = Array.isArray(value) ? value : [];
            } else if (isText) {
              if (valueEdit === undefined)
                valueEdit = value !== undefined ? value : "";
            } else if (isBoolean) {
              if (valueEdit === undefined)
                valueEdit = value !== undefined ? value : false;
            } else if (isNumber) {
              if (valueEdit === undefined)
                valueEdit = value !== undefined ? value : null;
            } else if (isObject) {
              if (valueEdit === undefined)
                valueEdit = value !== undefined ? value : null;
            }
          }
          let valueEditText = "";
          let valueDisplay = "";
          if (isArrayEnum) {
            // Map enum values to labels for display
            if (Array.isArray(value)) {
              valueDisplay = enumNames
                ? value.map((v) => {
                    const idx = options.indexOf(v);
                    return idx !== -1 && enumNames[idx] ? enumNames[idx] : v;
                  })
                : value;
            } else if (typeof value === "string") {
              const arr = value
                .split(",")
                .map((v) => v.trim())
                .filter(Boolean);
              valueDisplay = enumNames
                ? arr.map((v) => {
                    const idx = options.indexOf(v);
                    return idx !== -1 && enumNames[idx] ? enumNames[idx] : v;
                  })
                : arr;
            } else {
              valueDisplay = [];
            }
          } else if (isArrayText) {
            if (Array.isArray(value)) {
              valueDisplay = value;
            } else if (typeof value === "string") {
              valueDisplay = value
                .split(",")
                .map((v) => v.trim())
                .filter(Boolean);
            } else {
              valueDisplay = [];
            }
          } else if (isArrayObject) {
            // For array of objects, display as formatted JSON or structured list
            if (Array.isArray(value)) {
              // Convert objects to array of key-value pairs for easier display
              valueDisplay = value.map((obj, idx) => {
                const kvPairs = Object.keys(obj).map((k) => ({
                  key: k,
                  value:
                    typeof obj[k] === "object"
                      ? JSON.stringify(obj[k])
                      : String(obj[k]),
                }));
                return {
                  properties: kvPairs,
                  canMoveUp: idx > 0,
                  canMoveDown: idx < value.length - 1,
                  index: idx,
                };
              });
            } else {
              valueDisplay = [];
            }
          } else if (isEnum) {
            // Map enum value to label for display
            if (enumNames && options && options.length > 0) {
              const idx = options.indexOf(value);
              valueDisplay =
                idx !== -1 && enumNames[idx] ? enumNames[idx] : value;
            } else {
              valueDisplay = value;
            }
          } else {
            valueDisplay = value;
          }
          if ((isArrayText || isArrayEnum) && Array.isArray(valueEdit)) {
            valueEditText = valueEdit.join("\n");
          } else if (isArrayText || isArrayEnum) {
            valueEditText = "";
          } else if (isArrayObject && Array.isArray(valueEdit)) {
            // For array of objects, format as JSON for editing
            valueEditText = JSON.stringify(valueEdit, null, 2);
          } else if (isArrayObject) {
            valueEditText = "[]";
          }
          // Compute hasValue for text and number fields
          const hasValue = (isText || isNumber) && !isEmptyConfigValue(value);

          const isApexTestsSelect =
            key === "deploymentApexTestClasses" && isArrayText === true;
          const hasApexTestsSelected =
            isApexTestsSelect &&
            Array.isArray(valueEdit) &&
            valueEdit.length > 0;
          const isDeploymentActions =
            isArrayObject && this.deploymentActionKeys[key] !== undefined;
          const isExternalTestGates =
            isArrayObject && this.externalTestGateKeys[key] !== undefined;
          // The field row always shows a one-line help text; the info bubble
          // is only kept for descriptions that are genuinely long/multi-line,
          // so it can still surface the full text.
          const isMultilineHelp = description.includes("\n");
          const helpFirstLine = description.split(/\r?\n/)[0] || "";
          // Read-only rendering helpers: booleans become a status pill (never
          // a disabled toggle), git-branch arrays get monospace branch chips,
          // http(s) text values become a truncated clickable link.
          const booleanPillClass = value
            ? "hardis-pill hardis-status-success"
            : "hardis-pill hardis-status-unknown";
          const booleanPillLabel = value
            ? this.i18n.enabledLabel
            : this.i18n.disabledLabel;
          const isUrlValue = isText && isUrlConfigValue(value);
          // A scalar branch name reuses the monospace branch chip of the
          // branch arrays, so the same kind of value looks the same everywhere
          const isBranchTextValue =
            isText && !isUrlValue && isBranchNameKey(key);
          const entryChipClass = configChipClass(key);
          // Doc links move inline in the field label; array-of-object fields
          // never carried one (they use their own datatable/modal editor).
          // Nested-object editors carry their own doc link inside the component
          // A map of names to values (schema with only additionalProperties)
          // has a generic editor, which carries no doc link of its own
          const isKeyValueObject =
            isObject &&
            !schema.properties &&
            !!schema.additionalProperties &&
            typeof schema.additionalProperties === "object" &&
            schema.additionalProperties.type !== "object";
          const showDocLink =
            hasDocUrl && !isArrayObject && (!isObject || isKeyValueObject);
          // Arrays/objects need the full row width (chips, dual-listbox,
          // datatable) instead of the compact right-aligned control column.
          // Except when empty in view mode: a lone "Not defined" fits the
          // right column like any scalar, keeping one value placement.
          const hasArrayItems =
            Array.isArray(valueDisplay) && valueDisplay.length > 0;
          // Nested-object editors (ex: anonymization) always need the full
          // row width, in view mode as much as in edit mode
          const isWideControl =
            isObject ||
            ((isArrayEnum || isArrayText || isArrayObject) &&
              (this.isEditMode || hasArrayItems));
          const fieldRowClass = isWideControl
            ? "hardis-field-row stacked"
            : "hardis-field-row";
          // Nested objects are edited by a dedicated component, one flag per
          // supported property so the template can pick the right one
          const isAnonymization = isObject && key === "anonymization";
          // Read-only value: printed with the strong .hardis-field-value class
          // (monospace when technical) instead of the muted help-text color,
          // and always carrying the full value in its tooltip so a wrapped or
          // truncated one stays reachable.
          const valueText = isEnum
            ? formatConfigValue(valueDisplay)
            : formatConfigValue(value);
          const valueClass = configValueClass(value);
          // Enums show their human label: the tooltip recalls the raw value
          // actually written in .sfdx-hardis.yml
          const rawValueText = formatConfigValue(value);
          const valueTitle =
            isEnum && rawValueText && rawValueText !== valueText
              ? `${valueText} (${rawValueText})`
              : valueText;
          // One single "Not defined" placeholder for every field type. The
          // nested-object editors render themselves, empty or not.
          let hasReadOnlyValue = false;
          if (isAnonymization) {
            hasReadOnlyValue = true;
          } else if (isArrayEnum || isArrayText || isArrayObject) {
            hasReadOnlyValue = hasArrayItems;
          } else {
            hasReadOnlyValue = !isEmptyConfigValue(value);
          }
          // A value nobody wrote: the panel receives the schema default in
          // place of the missing value, so the row says where it comes from
          // instead of passing a default off as a deliberate choice.
          // Booleans are excluded: "Disabled" already reads as "nothing set".
          const configuredValue =
            branchConfig && branchConfig[key] !== undefined
              ? branchConfig[key]
              : globalConfig
                ? globalConfig[key]
                : undefined;
          const isDefaultValue =
            !isBoolean &&
            hasReadOnlyValue &&
            configuredValue === undefined &&
            formatConfigDefault(schema, enumNames) !== "";
          // Branch settings inheriting from the global config: arrays and
          // objects used to be printed as "[object Object]"
          const globalValueDisplay = formatConfigValue(globalValue);
          entries.push({
            key,
            isAnonymization,
            isKeyValueObject,
            keyValueNamePattern: schema.propertyNames?.pattern || null,
            keyValueValuePattern: schema.additionalProperties?.pattern || null,
            isDeploymentActions,
            isGenericArrayObject:
              isArrayObject && !isDeploymentActions && !isExternalTestGates,
            label,
            description,
            isMultilineHelp,
            helpFirstLine,
            value,
            valueDisplay,
            valueEdit,
            valueEditText,
            inherited,
            branchValue,
            globalValue,
            isEnum,
            isArrayEnum,
            isArrayText,
            isApexTestsSelect,
            hasApexTestsSelected,
            isArrayObject,
            isText,
            isBoolean,
            isNumber,
            isObject,
            options,
            optionsLwc,
            docUrl,
            hasDocUrl,
            showDocLink,
            booleanPillClass,
            booleanPillLabel,
            isUrlValue,
            isBranchTextValue,
            chipClass: entryChipClass,
            valueText,
            valueClass,
            valueTitle,
            hasReadOnlyValue,
            isDefaultValue,
            globalValueDisplay,
            isWideControl,
            fieldRowClass,
            hasArrayObjectValues:
              isArrayObject &&
              Array.isArray(valueDisplay) &&
              valueDisplay.length > 0,
            hasValue,
            schemaItems: schema.items || null,
            arrayObjectEditorOpen:
              this.arrayObjectEditorState[key]?.showForm || false,
            arrayObjectEditorTitle: this.getArrayObjectEditorTitle(key),
            arrayObjectFormData:
              this.arrayObjectEditorState[key]?.formData || {},
            arrayObjectFormFields: this.getArrayObjectFormFields({
              key,
              schemaItems: schema.items,
            }),
            arrayObjectDatatableColumns: isArrayObject
              ? this.getArrayObjectDatatableColumns({
                  key,
                  schemaItems: schema.items,
                  isEditMode: this.isEditMode,
                })
              : [],
            arrayObjectDatatableData: isArrayObject
              ? this.getArrayObjectDatatableData({
                  key,
                  value,
                  schemaItems: schema.items,
                })
              : [],
          });
        }
        // A branch section made only of the Salesforce Org fields (Instance
        // URL + Target Username) gets a single summary card in read-only
        // mode instead of two sparse field rows.
        const isSalesforceOrgSection =
          entries.length > 0 &&
          entries.every((entry) => SALESFORCE_ORG_KEYS.includes(entry.key));
        let salesforceOrgInstanceLabel = "";
        let salesforceOrgInstanceDisplay = "";
        let salesforceOrgUsernameLabel = "";
        let salesforceOrgUsernameDisplay = "";
        if (isSalesforceOrgSection) {
          const instanceEntry = entries.find((e) => e.key === "instanceUrl");
          const usernameEntry = entries.find((e) => e.key === "targetUsername");
          salesforceOrgInstanceLabel = instanceEntry ? instanceEntry.label : "";
          salesforceOrgInstanceDisplay =
            instanceEntry && instanceEntry.hasValue
              ? instanceEntry.value
              : this.i18n.notDefined;
          salesforceOrgUsernameLabel = usernameEntry ? usernameEntry.label : "";
          salesforceOrgUsernameDisplay =
            usernameEntry && usernameEntry.hasValue
              ? usernameEntry.value
              : this.i18n.notDefined;
        }
        return {
          label: section.label,
          iconName: section.iconName || "utility:settings",
          description: section.description,
          entries,
          isSalesforceOrgSectionReadOnly:
            isSalesforceOrgSection && !this.isEditMode,
          salesforceOrgInstanceLabel,
          salesforceOrgInstanceDisplay,
          salesforceOrgUsernameLabel,
          salesforceOrgUsernameDisplay,
        };
      })
      .filter((section) => section.entries.length > 0);
    return allConfigSections;
    /* jscpd:ignore-end */
  }

  @api
  initialize(data) {
    if (data && data.config && data.configSchema) {
      this.initData = Object.assign({}, data);
      this.config = this.initData.config;
      this.configSchema = this.initData.configSchema;
      this.availableApexTestClasses = Array.isArray(
        this.initData.availableApexTestClasses,
      )
        ? this.initData.availableApexTestClasses
        : [];
      this.branchConfig = this.initData.branchConfig || null;
      this.globalConfig = this.initData.globalConfig || null;
      this.isBranch =
        typeof this.initData.isBranch === "boolean"
          ? this.initData.isBranch
          : false;
      this.branchName = this.initData.branchName || "";
      this.sections = this.initData.sections || [];
      this.availableBranches = this.initData.availableBranches || [];
      this.projectApexScripts = Array.isArray(this.initData.projectApexScripts)
        ? this.initData.projectApexScripts
        : [];
      this.customFunctions = Array.isArray(this.initData.customFunctions)
        ? this.initData.customFunctions
        : [];
      this.customFunctionsLoading =
        this.initData.customFunctionsLoading === true;
      this.projectSfdmuWorkspaces = Array.isArray(
        this.initData.projectSfdmuWorkspaces,
      )
        ? this.initData.projectSfdmuWorkspaces
        : [];

      this.resetApexTestsFieldToggle();

      // Set the selected config scope based on current state
      if (this.isBranch && this.branchName) {
        this.selectedConfigScope = `branch:${this.branchName}`;
      } else {
        this.selectedConfigScope = "global";
      }
    }
    if (data && data.initialSectionSelected) {
      this.initialActiveTableValue = data.initialSectionSelected;
    } else if (!this.activeTabValue) {
      // The Custom Functions tab is static markup: it registers before the
      // config sections arrive, and the tabset would open on it. A panel opened
      // with no section starts on the first one.
      const firstSection = (this.configSections || [])[0];
      if (firstSection) {
        this.initialActiveTableValue = firstSection.label;
      }
    }
  }

  renderedCallback() {
    // Set active tab if initialActiveTableValue is set
    if (
      this.initialActiveTableValue &&
      this.activeTabValue !== this.initialActiveTableValue
    ) {
      this.activeTabValue = this.initialActiveTableValue;
      this.initialActiveTableValue = null; // Clear after setting
    }
  }

  // A tab of the settings is shown: the External tests one reads the connection of the test tools
  handleSectionActive(event) {
    this._activeSectionLabel = event.target.value;
    this._requestExternalTestProviderStatuses();
  }

  handleEdit() {
    this.mode = "edit";
    this.editedConfig = JSON.parse(JSON.stringify(this.config));
    this.resetApexTestsFieldToggle();
  }

  handleCancel() {
    this.mode = "view";
    this.editedConfig = {};
    this.resetApexTestsFieldToggle();
    this.handleRefresh();
  }

  handleEditApexTestsField() {
    if (!this.isEditMode) {
      return;
    }
    const key = "deploymentApexTestClasses";
    const current = Array.isArray(this.editedConfig[key])
      ? this.editedConfig[key]
      : [];
    this._apexTestsFieldOriginal = [...current];
    this.apexTestsFieldMode = "edit";
  }

  handleDoneApexTestsField() {
    this.apexTestsFieldMode = "view";
  }

  handleCancelApexTestsField() {
    const key = "deploymentApexTestClasses";
    this.editedConfig[key] = Array.isArray(this._apexTestsFieldOriginal)
      ? [...this._apexTestsFieldOriginal]
      : [];
    this.editedConfig = { ...this.editedConfig };
    this.apexTestsFieldMode = "view";
  }

  handleConfigScopeChange(event) {
    if (this.isEditMode) {
      // Don't allow changing scope while in edit mode
      return;
    }

    const newScope = event.detail.value;
    this.selectedConfigScope = newScope;

    if (newScope === "global") {
      // Request global config
      this.requestConfigData(null);
    } else if (newScope.startsWith("branch:")) {
      // Extract branch name and request branch config
      const branchName = newScope.substring(7); // Remove "branch:" prefix
      this.requestConfigData(branchName);
    }
  }

  requestConfigData(branchName) {
    // Send message to VS Code to reload config for the specified branch
    window.sendMessageToVSCode({
      type: "loadPipelineConfig",
      data: {
        branchName: branchName,
      },
    });
  }

  handleOpenDocUrl(event) {
    const url = event.target.dataset.docUrl;
    window.sendMessageToVSCode({ type: "openExternal", data: url });
  }

  handleInputChange(event) {
    const key = event.target.dataset.key;
    let value = event.target.value;
    // Find schema from configSchema object
    let schema =
      this.configSchema && this.configSchema[key]
        ? this.configSchema[key]
        : { type: "string" };

    // Robustly handle all input types
    if (schema.type === "boolean") {
      // Toggle: checked property
      value = event.target.checked;
      this.editedConfig[key] = value;
    } else if (schema.enum) {
      // Combobox: single value
      value =
        event.detail && event.detail.value !== undefined
          ? event.detail.value
          : value;
      this.editedConfig[key] = value;
    } else if (schema.type === "array" && schema.items && schema.items.enum) {
      // Dual-listbox: array of enums
      value =
        event.detail && Array.isArray(event.detail.value)
          ? event.detail.value
          : [];
      this.editedConfig[key] = value;
    } else if (
      schema.type === "array" &&
      schema.items &&
      schema.items.type === "string"
    ) {
      // Textarea: array of strings, split by line
      if (typeof value === "string") {
        value = value
          .split(/\r?\n/)
          .map((v) => v.trim())
          .filter(Boolean);
      }
      this.editedConfig[key] = value;
    } else if (
      schema.type === "array" &&
      schema.items &&
      schema.items.type === "object"
    ) {
      // Textarea with JSON: array of objects
      if (typeof value === "string") {
        try {
          value = JSON.parse(value);
          if (!Array.isArray(value)) {
            value = [];
          }
        } catch (e) {
          console.error("Invalid JSON for array of objects", e);
          value = [];
        }
      }
      this.editedConfig[key] = value;
    } else if (schema.type === "number" || schema.type === "integer") {
      // Number input
      if (typeof value === "string") {
        value = value.trim() === "" ? null : Number(value);
      }
      this.editedConfig[key] = value;
    } else if (schema.type === "string") {
      // Text input
      this.editedConfig[key] = value;
    } else {
      // Fallback: assign value
      this.editedConfig[key] = value;
    }
    // Choosing a ticketing provider must show its settings straight away, and
    // hide the ones of the provider left behind. Only reassigned for the few
    // settings others depend on, so typing in a text field still re-renders once.
    if (this.isVisibilityDriver(key)) {
      this.editedConfig = { ...this.editedConfig };
    }
  }

  handleApexTestsSelectChange(event) {
    const key = event.target?.dataset?.key;
    const value = event?.detail?.value;
    if (!key) {
      return;
    }

    const normalized = Array.isArray(value)
      ? value.map((v) => String(v || "").trim()).filter(Boolean)
      : [];
    this.editedConfig[key] = normalized;
    this.editedConfig = { ...this.editedConfig };
  }

  // For template: expose input type checks as properties for each entry
  getInputTypeEnum(entry) {
    const schema = this.configSchema[entry.key] || { type: "text" };
    return schema.type === "enum";
  }

  getInputTypeArrayEnum(entry) {
    const schema = this.configSchema[entry.key] || { type: "text" };
    return schema.type === "array" && schema.itemType === "enum";
  }

  getInputTypeArrayText(entry) {
    const schema = this.configSchema[entry.key] || { type: "text" };
    return schema.type === "array" && schema.itemType === "text";
  }

  getInputTypeText(entry) {
    const schema = this.configSchema[entry.key] || { type: "text" };
    return schema.type === "text";
  }

  /**
   * Nested-object property edited by its own component (ex: anonymization).
   * The component emits the whole object, or null when the user reset it to
   * the sfdx-hardis defaults: storing the null is what makes the save remove
   * the property from the YAML instead of writing an empty block.
   */
  handleObjectEditorChange(event) {
    const key = event.target.dataset.key;
    if (!key) {
      return;
    }
    const value = event.detail?.value ?? null;
    // Guard against a `change` bubbling out of a control nested in the editor
    // (lightning-combobox and lightning-input dispatch composed events): only
    // the whole object, or null, may replace the config value
    if (value !== null && typeof value !== "object") {
      return;
    }
    this.editedConfig = {
      ...this.editedConfig,
      [key]: value,
    };
  }

  handleSave() {
    // A key/value editor leaves an invalid pair out of its value: the panel stays
    // in edit mode, with the invalid input pointed out, instead of losing the pair
    const keyValueEditors = [
      ...this.template.querySelectorAll("s-key-value-config"),
    ];
    const invalidEditors = keyValueEditors.filter(
      (editor) => editor.reportValidity() === false,
    );
    if (invalidEditors.length > 0) {
      return;
    }
    // The test tools declared may change: their connection is read again once saved, at once
    // when the External tests tab shows them, else when it opens
    const reloadExternalTestProviders =
      !this.isBranch &&
      this._isExternalTestsSectionActive() &&
      declaredExternalTestProviderKeys(
        this.editedConfig?.[EXTERNAL_TEST_PROVIDERS_KEY],
      ).length > 0;
    if (!this.isBranch) {
      this.externalTestProviderStatuses = null;
      this.externalTestProviderStatusesChecking = reloadExternalTestProviders;
      this._externalTestProviderStatusesRequested = reloadExternalTestProviders;
    }
    // Send updated config to VS Code
    window.sendMessageToVSCode({
      type: "saveSfdxHardisConfig",
      data: {
        config: JSON.parse(JSON.stringify(this.editedConfig)),
        isBranch: this.isBranch,
        branchName: this.branchName,
        reloadExternalTestProviders,
      },
    });
    this.mode = "view";
    this.config = { ...this.editedConfig };
    this.editedConfig = {};
    this.handleRefresh();
  }

  handleRefresh() {
    // Update config in initData and reinitialize
    this.initData.config = Object.assign({}, this.config);
    this.initialize(this.initData);
  }

  // Array Object Form Management
  // --- Deployment actions: edited with the s-deployment-action modal ----------

  _openDeploymentActionModal(key, index) {
    const currentArray = this.editedConfig[key] || this.config[key] || [];
    const action =
      index >= 0
        ? JSON.parse(JSON.stringify(currentArray[index] || {}))
        : { id: "", label: "", type: null, command: "", parameters: {} };
    // Match the sfdx-hardis CLI default so the toggle always shows what will
    // actually happen instead of appearing off for an action that has no
    // explicit value yet (ex: a newly created action, or one written by hand)
    action.runOnlyOnceByOrg = action.runOnlyOnceByOrg ?? true;
    // The array an action is stored in is what defines when it runs
    action.when = this.deploymentActionKeys[key];
    this._deploymentActionKey = key;
    this._deploymentActionEditIndex = index;
    this.currentDeploymentAction = action;
    this.deploymentActionModalEditMode = this.isEditMode;
    this.showDeploymentActionModal = true;
  }

  handleCloseDeploymentActionModal() {
    this.showDeploymentActionModal = false;
    this.currentDeploymentAction = null;
    this._deploymentActionKey = null;
    this._deploymentActionEditIndex = -1;
  }

  handleSaveDeploymentActionItem(event) {
    const action = JSON.parse(JSON.stringify(event.detail.action));
    const sourceKey = this._deploymentActionKey;
    const editIndex = this._deploymentActionEditIndex;
    if (!sourceKey) {
      return;
    }
    // The modal was opened read-only from the view mode, and its Edit button
    // was used: switch the whole panel to edit mode so the change is kept and
    // the Save / Cancel header buttons appear
    if (!this.isEditMode) {
      this.handleEdit();
    }
    // "when" can be changed in the modal, and it is also forced by some action
    // types (ex: schedule-batch is always post-deploy): the action then belongs
    // to the other config key, so move it instead of storing an inconsistent one
    const targetKey =
      Object.keys(this.deploymentActionKeys).find(
        (key) => this.deploymentActionKeys[key] === action.when,
      ) || sourceKey;
    // "when" is implied by the array itself and is not stored in the config file
    delete action.when;
    delete action.pullRequest;

    const sourceArray = [
      ...(this.editedConfig[sourceKey] || this.config[sourceKey] || []),
    ];
    if (targetKey === sourceKey) {
      if (editIndex >= 0) {
        sourceArray[editIndex] = action;
      } else {
        sourceArray.push(action);
      }
      this._applyDeploymentActions({ [sourceKey]: sourceArray });
    } else {
      if (editIndex >= 0) {
        sourceArray.splice(editIndex, 1);
      }
      const targetArray = [
        ...(this.editedConfig[targetKey] || this.config[targetKey] || []),
      ];
      targetArray.push(action);
      this._applyDeploymentActions({
        [sourceKey]: sourceArray,
        [targetKey]: targetArray,
      });
    }
    this.handleCloseDeploymentActionModal();
  }

  _applyDeploymentActions(arraysByKey) {
    for (const [key, array] of Object.entries(arraysByKey)) {
      this.editedConfig[key] = array;
    }
    this.editedConfig = { ...this.editedConfig };
    // Force refresh of config to update the datatable display
    this.config = { ...this.config, ...arraysByKey };
  }

  // --- External tests: edited with the s-external-test-gate-editor modal -------------

  _openExternalTestGateModal(key, index) {
    const currentArray = this.editedConfig[key] || this.config[key] || [];
    this._externalTestGateKey = key;
    this._externalTestGateEditIndex = index;
    this.currentExternalTestGate =
      index >= 0 ? JSON.parse(JSON.stringify(currentArray[index] || {})) : null;
    this.showExternalTestGateModal = true;
  }

  handleCloseExternalTestGateModal() {
    this.showExternalTestGateModal = false;
    this.currentExternalTestGate = null;
    this._externalTestGateKey = null;
    this._externalTestGateEditIndex = -1;
  }

  handleSaveExternalTestGateItem(event) {
    const key = this._externalTestGateKey;
    const index = this._externalTestGateEditIndex;
    if (!key) {
      return;
    }
    const gate = JSON.parse(JSON.stringify(event.detail?.gate || {}));
    const array = [...(this.editedConfig[key] || this.config[key] || [])];
    if (index >= 0) {
      array[index] = gate;
    } else {
      array.push(gate);
    }
    this._applyDeploymentActions({ [key]: array });
    this.handleCloseExternalTestGateModal();
  }

  // --- Test tools (externalTestProviders): their connection, read once the External tests tab opens

  _isExternalTestsSectionActive() {
    const section = (this.sections || []).find((candidate) =>
      (candidate.keys || []).includes(EXTERNAL_TEST_PROVIDERS_KEY),
    );
    return !!section && section.label === this._activeSectionLabel;
  }

  // Project scope only, and only when a test tool is declared: sfdx-hardis tests each one
  _requestExternalTestProviderStatuses() {
    if (
      this.isBranch ||
      this._externalTestProviderStatusesRequested ||
      !this._isExternalTestsSectionActive() ||
      declaredExternalTestProviderKeys(
        this.config?.[EXTERNAL_TEST_PROVIDERS_KEY],
      ).length === 0
    ) {
      return;
    }
    this._externalTestProviderStatusesRequested = true;
    this.externalTestProviderStatusesChecking = true;
    window.sendMessageToVSCode({
      type: "loadExternalTestProviderStatuses",
      data: {},
    });
  }

  // The name of each kind of test tool (TestZeus, Generic command...), by key: enumNames of the
  // provider of externalTestProviders in the schema
  _externalTestToolKindNames() {
    const providerSchema =
      (this.configSchema || {})[EXTERNAL_TEST_PROVIDERS_KEY]?.items?.properties
        ?.provider || {};
    const names = {};
    (providerSchema.enum || []).forEach((key, index) => {
      names[key] = (providerSchema.enumNames || [])[index] || key;
    });
    return names;
  }

  _externalTestProviderRows(declared, schemaItems) {
    const properties = schemaItems?.properties || {};
    const providerSchema = properties.provider || {};
    const labels = {};
    (providerSchema.enum || []).forEach((key, index) => {
      labels[key] = (providerSchema.enumNames || [])[index] || key;
    });
    const settingTitles = {};
    Object.keys(properties).forEach((key) => {
      settingTitles[key] = properties[key]?.title || key;
    });
    return buildExternalTestProviderRows(
      declared,
      this.externalTestProviderStatuses,
      (key, vars) => this.t(key, vars),
      {
        labels,
        settingTitles,
        checking: this.externalTestProviderStatusesChecking,
      },
    );
  }

  handleLoadSchedulableClasses() {
    this.schedulableClassesLoading = true;
    const requestId = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    this._schedulableClassesRequestId = requestId;
    window.sendMessageToVSCode({
      type: "loadSchedulableClasses",
      data: { requestId },
    });
  }

  handleReturnSchedulableClasses(data) {
    if (
      this._schedulableClassesRequestId &&
      data?.requestId &&
      data.requestId !== this._schedulableClassesRequestId
    ) {
      return;
    }
    this.projectSchedulableClasses = Array.isArray(data?.values)
      ? data.values
      : [];
    this.projectOnlySchedulableClasses = Array.isArray(data?.projectOnlyValues)
      ? data.projectOnlyValues
      : [];
    this.schedulableClassesLoading = false;
  }

  handleLoadBatchableClasses() {
    this.batchableClassesLoading = true;
    const requestId = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    this._batchableClassesRequestId = requestId;
    window.sendMessageToVSCode({
      type: "loadBatchableClasses",
      data: { requestId },
    });
  }

  handleReturnBatchableClasses(data) {
    if (
      this._batchableClassesRequestId &&
      data?.requestId &&
      data.requestId !== this._batchableClassesRequestId
    ) {
      return;
    }
    this.projectBatchableClasses = Array.isArray(data?.values)
      ? data.values
      : [];
    this.projectOnlyBatchableClasses = Array.isArray(data?.projectOnlyValues)
      ? data.projectOnlyValues
      : [];
    this.batchableClassesLoading = false;
  }

  handleLoadCommunities() {
    this.communitiesLoading = true;
    const requestId = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    this._communitiesRequestId = requestId;
    window.sendMessageToVSCode({
      type: "loadCommunities",
      data: { requestId },
    });
  }

  handleReturnCommunities(data) {
    if (
      this._communitiesRequestId &&
      data?.requestId &&
      data.requestId !== this._communitiesRequestId
    ) {
      return;
    }
    this.projectCommunities = Array.isArray(data?.values) ? data.values : [];
    this.communitiesLoading = false;
  }

  handleLoadUserAccessPolicies() {
    this.userAccessPoliciesLoading = true;
    const requestId = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    this._userAccessPoliciesRequestId = requestId;
    window.sendMessageToVSCode({
      type: "loadUserAccessPolicies",
      data: { requestId },
    });
  }

  handleReturnUserAccessPolicies(data) {
    if (
      this._userAccessPoliciesRequestId &&
      data?.requestId &&
      data.requestId !== this._userAccessPoliciesRequestId
    ) {
      return;
    }
    this.projectUserAccessPolicies = Array.isArray(data?.values)
      ? data.values
      : [];
    this.userAccessPoliciesLoading = false;
  }

  handleLoadAgents() {
    this.agentsLoading = true;
    const requestId = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    this._agentsRequestId = requestId;
    window.sendMessageToVSCode({
      type: "loadAgents",
      data: { requestId },
    });
  }

  handleReturnAgents(data) {
    if (
      this._agentsRequestId &&
      data?.requestId &&
      data.requestId !== this._agentsRequestId
    ) {
      return;
    }
    this.projectAgents = {
      values: Array.isArray(data?.values) ? data.values : [],
      authoringBundles: Array.isArray(data?.authoringBundles)
        ? data.authoringBundles
        : [],
    };
    this.agentsLoading = false;
  }

  // --- Browserforce (editor of a "browser" deployment action) -----------------

  handleLoadBrowserforceCatalog() {
    requestBrowserforceCatalog(this);
  }

  handleReturnBrowserforceCatalog(data) {
    receiveBrowserforceCatalog(this, data);
  }

  handleValidateBrowserforceConfig(event) {
    requestBrowserforceValidation(this, event);
  }

  handleReturnBrowserforceValidation(data) {
    receiveBrowserforceValidation(this, data);
  }

  handleAddArrayObjectItem(event) {
    const key = event.target.dataset.key;
    if (this.deploymentActionKeys[key] !== undefined) {
      this._openDeploymentActionModal(key, -1);
      return;
    }
    if (this.externalTestGateKeys[key] !== undefined) {
      this._openExternalTestGateModal(key, -1);
      return;
    }
    const schema = this.configSchema[key];
    const formData = {};
    // Initialize form data with defaults from schema
    if (schema && schema.items && schema.items.properties) {
      Object.keys(schema.items.properties).forEach((propKey) => {
        const propSchema = schema.items.properties[propKey];
        if (propSchema.default !== undefined) {
          formData[propKey] = propSchema.default;
        } else if (propSchema.type === "boolean") {
          formData[propKey] = false;
        } else if (propSchema.type === "string") {
          formData[propKey] = "";
        }
      });
    }
    this.arrayObjectEditorState[key] = {
      showForm: true,
      editIndex: -1,
      formData: formData,
    };
    this.arrayObjectEditorState = { ...this.arrayObjectEditorState };
  }

  handleEditArrayObjectItem(event) {
    const key = event.target.dataset.key;
    const index = parseInt(event.target.dataset.index, 10);
    if (this.deploymentActionKeys[key] !== undefined) {
      this._openDeploymentActionModal(key, index);
      return;
    }
    if (this.externalTestGateKeys[key] !== undefined) {
      this._openExternalTestGateModal(key, index);
      return;
    }
    const currentArray = this.editedConfig[key] || this.config[key] || [];
    const itemToEdit = currentArray[index] || {};
    this.arrayObjectEditorState[key] = {
      showForm: true,
      editIndex: index,
      formData: JSON.parse(JSON.stringify(itemToEdit)),
    };
    this.arrayObjectEditorState = { ...this.arrayObjectEditorState };
  }

  handleDeleteArrayObjectItem(event) {
    const key = event.target.dataset.key;
    const index = parseInt(event.target.dataset.index, 10);
    let currentArray = [...(this.editedConfig[key] || this.config[key] || [])];
    currentArray.splice(index, 1);
    this.editedConfig[key] = currentArray;
    this.editedConfig = { ...this.editedConfig };
  }

  handleMoveArrayObjectItemUp(event) {
    const key = event.target.dataset.key;
    const index = parseInt(event.target.dataset.index, 10);
    if (index === 0) return; // Already at top

    let currentArray = [...(this.editedConfig[key] || this.config[key] || [])];
    // Swap with previous item
    const temp = currentArray[index];
    currentArray[index] = currentArray[index - 1];
    currentArray[index - 1] = temp;

    this.editedConfig[key] = currentArray;
    this.editedConfig = { ...this.editedConfig };
  }

  handleMoveArrayObjectItemDown(event) {
    const key = event.target.dataset.key;
    const index = parseInt(event.target.dataset.index, 10);
    let currentArray = [...(this.editedConfig[key] || this.config[key] || [])];

    if (index === currentArray.length - 1) return; // Already at bottom

    // Swap with next item
    const temp = currentArray[index];
    currentArray[index] = currentArray[index + 1];
    currentArray[index + 1] = temp;

    this.editedConfig[key] = currentArray;
    this.editedConfig = { ...this.editedConfig };
  }

  handleArrayObjectRowAction(event) {
    const action = event.detail.action;
    const row = event.detail.row;
    const key = event.currentTarget.dataset.key;
    const index = row._index;

    switch (action.name) {
      case "view_action":
        // Click on the action label: open the full-detail modal (read-only in
        // view mode, editable in edit mode)
        if (this.deploymentActionKeys[key] !== undefined) {
          this._openDeploymentActionModal(key, index);
        }
        break;
      case "move_up":
        if (row._canMoveUp) {
          let currentArray = [
            ...(this.editedConfig[key] || this.config[key] || []),
          ];
          const temp = currentArray[index];
          currentArray[index] = currentArray[index - 1];
          currentArray[index - 1] = temp;
          this.editedConfig[key] = currentArray;
          this.editedConfig = { ...this.editedConfig };
          // Force refresh of config to update datatable display
          this.config = { ...this.config, [key]: currentArray };
        }
        break;
      case "move_down":
        if (row._canMoveDown) {
          let currentArray = [
            ...(this.editedConfig[key] || this.config[key] || []),
          ];
          const temp = currentArray[index];
          currentArray[index] = currentArray[index + 1];
          currentArray[index + 1] = temp;
          this.editedConfig[key] = currentArray;
          this.editedConfig = { ...this.editedConfig };
          // Force refresh of config to update datatable display
          this.config = { ...this.config, [key]: currentArray };
        }
        break;
      case "edit":
        if (this.deploymentActionKeys[key] !== undefined) {
          this._openDeploymentActionModal(key, index);
          break;
        }
        if (this.externalTestGateKeys[key] !== undefined) {
          this._openExternalTestGateModal(key, index);
          break;
        }
        const currentArrayEdit =
          this.editedConfig[key] || this.config[key] || [];
        const itemToEdit = currentArrayEdit[index] || {};
        this.arrayObjectEditorState[key] = {
          showForm: true,
          editIndex: index,
          formData: JSON.parse(JSON.stringify(itemToEdit)),
        };
        this.arrayObjectEditorState = { ...this.arrayObjectEditorState };
        break;
      case "delete":
        let currentArrayDel = [
          ...(this.editedConfig[key] || this.config[key] || []),
        ];
        currentArrayDel.splice(index, 1);
        this.editedConfig[key] = currentArrayDel;
        this.editedConfig = { ...this.editedConfig };
        // Force refresh of config to update datatable display
        this.config = { ...this.config, [key]: currentArrayDel };
        break;
    }
  }

  handleArrayObjectFormFieldChange(event) {
    const key = event.target.dataset.key;
    const fieldName = event.target.dataset.fieldName;
    const fieldType = event.target.dataset.fieldType;
    let value = event.target.value;

    if (fieldType === "boolean") {
      value = event.target.checked;
    } else if (event.detail && event.detail.value !== undefined) {
      value = event.detail.value;
    }

    if (!this.arrayObjectEditorState[key]) {
      this.arrayObjectEditorState[key] = {
        showForm: true,
        editIndex: -1,
        formData: {},
      };
    }
    this.arrayObjectEditorState[key].formData[fieldName] = value;
    this.arrayObjectEditorState = { ...this.arrayObjectEditorState };
  }

  handleSaveArrayObjectItem(event) {
    const key = event.target.dataset.key;
    const state = this.arrayObjectEditorState[key];
    if (!state) return;

    let item = { ...state.formData };
    if (key === EXTERNAL_TEST_PROVIDERS_KEY) {
      // A test tool needs its provider, and only keeps the settings it reads
      if (!String(item.provider || "").trim()) {
        this.template
          .querySelector(
            `lightning-combobox[data-key="${key}"][data-field-name="provider"]`,
          )
          ?.reportValidity();
        return;
      }
      item = cleanExternalTestProviderEntry(item);
    }
    let currentArray = [...(this.editedConfig[key] || this.config[key] || [])];
    if (state.editIndex >= 0) {
      // Update existing item
      currentArray[state.editIndex] = item;
    } else {
      // Add new item
      currentArray.push(item);
    }
    this.editedConfig[key] = currentArray;
    this.editedConfig = { ...this.editedConfig };

    // Close form
    delete this.arrayObjectEditorState[key];
    this.arrayObjectEditorState = { ...this.arrayObjectEditorState };

    // Force refresh of config to update datatable display
    this.config = { ...this.config, [key]: currentArray };
  }

  handleCancelArrayObjectForm(event) {
    const key = event.target.dataset.key;
    delete this.arrayObjectEditorState[key];
    this.arrayObjectEditorState = { ...this.arrayObjectEditorState };
  }

  // Compact columns for the pre/post deployment actions tables: the label
  // opens the full-detail modal, so the other action properties do not need
  // their own column (same pattern as the DevOps Pipeline panel actions tab)
  getDeploymentActionsDatatableColumns() {
    return [
      {
        label: this.t("actionLabelField"),
        fieldName: "_displayLabel",
        type: "button",
        typeAttributes: {
          label: { fieldName: "_displayLabel" },
          name: "view_action",
          variant: "base",
        },
        wrapText: true,
      },
      // Type and execution context as colored pills, exactly like the
      // deployment actions tab of the DevOps Pipeline panel
      {
        label: this.t("typeLabel"),
        fieldName: "_typeLabel",
        type: "typePill",
        typeAttributes: {
          label: { fieldName: "_typeLabel" },
          pillClass: { fieldName: "_typePillClass" },
          iconName: { fieldName: "_typeIconName" },
          tooltip: { fieldName: "_typeLabel" },
        },
        wrapText: false,
        initialWidth: 190,
      },
      {
        label: this.t("executionContextsLabel"),
        fieldName: "_contextLabel",
        type: "typePill",
        typeAttributes: {
          label: { fieldName: "_contextLabel" },
          pillClass: { fieldName: "_contextPillClass" },
          tooltip: { fieldName: "_contextLabel" },
        },
        wrapText: false,
        initialWidth: 230,
      },
    ];
  }

  // Compact columns for the external tests: what a gate is and what it tests. Its other
  // properties are read in the editor
  getExternalTestGatesDatatableColumns(properties) {
    const titleOf = (key) => properties?.[key]?.title || key;
    return [
      // An id is one word: wide enough not to break it, the mode and the tool take what they need
      {
        label: titleOf("id"),
        fieldName: "id",
        type: "text",
        initialWidth: 170,
      },
      {
        label: titleOf("label"),
        fieldName: "label",
        type: "text",
        wrapText: true,
      },
      {
        label: titleOf("provider"),
        fieldName: "_providerDisplay",
        type: "text",
        initialWidth: 170,
      },
      {
        label: titleOf("mode"),
        fieldName: "_modeDisplay",
        type: "text",
        wrapText: true,
        initialWidth: 200,
      },
      {
        label: this.t("externalTestColumnTests"),
        fieldName: "_testsDisplay",
        type: "text",
        wrapText: true,
      },
    ];
  }

  // The test tools of the project: their name, their settings and whether each one is connected
  getExternalTestProvidersDatatableColumns(properties) {
    return [
      {
        label: properties?.provider?.title || "provider",
        fieldName: "_providerLabel",
        type: "text",
        initialWidth: 210,
      },
      {
        label: this.t("externalTestProviderColumnSettings"),
        fieldName: "_settings",
        type: "text",
        wrapText: true,
      },
      {
        label: this.t("externalTestProviderColumnConnection"),
        fieldName: "_statusLabel",
        type: "statusPill",
        initialWidth: 150,
        typeAttributes: {
          label: { fieldName: "_statusLabel" },
          pillClass: { fieldName: "_statusPillClass" },
        },
      },
      {
        label: this.t("detailsLabel"),
        fieldName: "_detail",
        type: "text",
        wrapText: true,
      },
    ];
  }

  // Helper to get datatable columns for array of objects
  getArrayObjectDatatableColumns(entry) {
    if (!entry || !entry.schemaItems || !entry.schemaItems.properties)
      return [];
    const isDeploymentActions =
      this.deploymentActionKeys[entry.key] !== undefined;
    const properties = entry.schemaItems.properties || {};
    const columns = [];

    if (isDeploymentActions) {
      columns.push(...this.getDeploymentActionsDatatableColumns());
    } else if (this.externalTestGateKeys[entry.key] !== undefined) {
      columns.push(...this.getExternalTestGatesDatatableColumns(properties));
    } else if (entry.key === EXTERNAL_TEST_PROVIDERS_KEY) {
      columns.push(
        ...this.getExternalTestProvidersDatatableColumns(properties),
      );
    } else {
      // Add columns for each property - let lightning-datatable handle auto-sizing
      Object.keys(properties).forEach((fieldKey) => {
        const fieldSchema = properties[fieldKey];
        let columnType = "text";

        // Determine column type based on schema
        if (fieldSchema.type === "boolean") {
          columnType = "boolean";
        } else if (
          fieldSchema.type === "number" ||
          fieldSchema.type === "integer"
        ) {
          columnType = "number";
        } else if (fieldSchema.type === "url") {
          columnType = "url";
        }

        columns.push({
          label: fieldSchema.title || fieldKey,
          fieldName: fieldKey,
          type: columnType,
          wrapText: columnType !== "boolean",
        });
      });
    }

    // Add actions column only in edit mode
    if (entry.isEditMode) {
      columns.push({
        type: "action",
        typeAttributes: {
          rowActions: [
            {
              label: this.t("moveUp"),
              name: "move_up",
              iconName: "utility:chevronup",
            },
            {
              label: this.t("moveDown"),
              name: "move_down",
              iconName: "utility:chevrondown",
            },
            { label: this.t("edit"), name: "edit", iconName: "utility:edit" },
            {
              label: this.t("deleteLabel"),
              name: "delete",
              iconName: "utility:delete",
            },
          ],
        },
        initialWidth: 120,
      });
    }

    return columns;
  }

  // Helper to get datatable data for array of objects
  getArrayObjectDatatableData(entry) {
    if (!entry || !entry.value || !Array.isArray(entry.value)) return [];
    const isDeploymentActions =
      this.deploymentActionKeys[entry.key] !== undefined;
    const translate = (labelKey) => this.t(labelKey);
    const providerRows =
      entry.key === EXTERNAL_TEST_PROVIDERS_KEY
        ? this._externalTestProviderRows(entry.value, entry.schemaItems)
        : [];
    return entry.value.map((obj, idx) => {
      // Convert object to include proper boolean values and metadata
      const rowData = { ...obj };

      // Ensure boolean values are actual booleans for datatable display
      if (entry.schemaItems && entry.schemaItems.properties) {
        Object.keys(entry.schemaItems.properties).forEach((propKey) => {
          const propSchema = entry.schemaItems.properties[propKey];
          if (propSchema.type === "boolean" && rowData[propKey] !== undefined) {
            rowData[propKey] = Boolean(rowData[propKey]);
          }
        });
      }

      // Computed display fields for the compact external tests columns
      if (this.externalTestGateKeys[entry.key] !== undefined) {
        // The name of the mode in the schema (enumNames), like the other columns use its titles
        const modeSchema = entry.schemaItems?.properties?.mode || {};
        const mode = obj.mode || modeSchema.default || "check";
        const modeIndex = (modeSchema.enum || []).indexOf(mode);
        rowData._modeDisplay =
          entry.key === "externalTestsPostDeploy"
            ? this.t("externalTestModeTrigger")
            : (modeSchema.enumNames || [])[modeIndex] || mode;
        rowData._testsDisplay = describeGateTests(obj, (labelKey) =>
          this.t(labelKey),
        );
        // The name of the kind of the tool it names (enumNames of externalTestProviders) and the
        // label of its declaration, as the declared tools table shows it
        rowData._providerDisplay = externalTestProviderDisplayName(
          obj.provider,
          this._externalTestToolKindNames(),
          this._externalTestDeclaredEntries(),
        );
      }

      // Name, settings and connection of a test tool
      if (providerRows[idx]) {
        rowData._providerLabel = providerRows[idx].tableLabel;
        rowData._settings = providerRows[idx].settings;
        rowData._statusLabel = providerRows[idx].statusLabel;
        rowData._statusPillClass = providerRows[idx].statusPillClass;
        rowData._detail = providerRows[idx].detail;
      }

      // Computed display fields for the compact deployment actions columns
      if (isDeploymentActions) {
        const typeCode = obj.type || "command";
        rowData._displayLabel =
          obj.label || obj.command || obj.id || this.t("unnamedAction");
        // entry.key is commandsPreDeploy or commandsPostDeploy: the moment of every action of the list
        const contextCode = getEffectiveActionContext(
          obj,
          entry.key === "commandsPreDeploy" ? "pre-deploy" : "post-deploy",
        );
        rowData._typeLabel = getActionTypeLabel(
          typeCode,
          translate,
          this.customFunctions,
        );
        rowData._typeIconName = getActionTypeIconName(typeCode);
        rowData._typePillClass = getActionTypePillClass(typeCode);
        rowData._contextLabel = getActionContextLabel(contextCode, translate);
        rowData._contextPillClass = getActionContextPillClass(contextCode);
      }

      return {
        ...rowData,
        _index: idx,
        _canMoveUp: idx > 0,
        _canMoveDown: idx < entry.value.length - 1,
      };
    });
  }

  // Title of the add / edit window of a list of objects. Index 0 is an edit, -1 an addition
  getArrayObjectEditorTitle(key) {
    const isEdit = (this.arrayObjectEditorState[key]?.editIndex ?? -1) >= 0;
    const named = ARRAY_OBJECT_ITEM_TITLES[key];
    if (named) {
      return this.i18n[isEdit ? named.edit : named.add];
    }
    return isEdit ? this.i18n.editItem : this.i18n.addNewItem;
  }

  // Helper to get form fields for array object items
  getArrayObjectFormFields(entry) {
    if (!entry.schemaItems || !entry.schemaItems.properties) return [];
    const fields = [];
    const properties = entry.schemaItems.properties;
    const required = entry.schemaItems.required || [];

    // Get examples from schema for placeholders
    const schemaExamples = this.configSchema[entry.key]?.examples;
    let exampleItem = null;
    if (
      schemaExamples &&
      Array.isArray(schemaExamples) &&
      schemaExamples.length > 0 &&
      Array.isArray(schemaExamples[0]) &&
      schemaExamples[0].length > 0
    ) {
      exampleItem = schemaExamples[0][0]; // Get first item from first example array
    }

    // Properties written by sfdx-hardis itself, that users must not set by hand
    const cliManagedProps = ["when"];

    Object.keys(properties).forEach((propKey) => {
      const propSchema = properties[propKey];
      // Skip deprecated properties (ex: skipIfError, now ignored by sfdx-hardis)
      // and properties maintained by the CLI
      if (propSchema.deprecated === true || cliManagedProps.includes(propKey)) {
        return;
      }
      const formData = this.arrayObjectEditorState[entry.key]?.formData || {};
      // A setting of a test tool shows once the tool that reads it is chosen
      if (
        entry.key === EXTERNAL_TEST_PROVIDERS_KEY &&
        !externalTestProviderSettingApplies(formData.provider, propKey)
      ) {
        return;
      }
      const value =
        formData[propKey] !== undefined
          ? formData[propKey]
          : propSchema.default || "";

      // Placeholder: the value of the example of the list, else the example of the property itself
      // (a URL used when the field is left empty), never the description, already shown below
      const exampleValue =
        exampleItem && exampleItem[propKey] ? String(exampleItem[propKey]) : "";
      const propertyExample =
        Array.isArray(propSchema.examples) && propSchema.examples.length > 0
          ? String(propSchema.examples[0])
          : "";
      const placeholder = exampleValue
        ? `ex: ${exampleValue}`
        : propertyExample;

      fields.push({
        key: propKey,
        label: propSchema.title || propKey,
        description: propSchema.description || "",
        placeholder: placeholder,
        type: propSchema.type,
        required: required.includes(propKey),
        value: value,
        enum: propSchema.enum || null,
        enumNames: propSchema.enumNames || null,
        options: propSchema.enum
          ? propSchema.enum.map((opt, idx) => ({
              label:
                propSchema.enumNames && propSchema.enumNames[idx]
                  ? propSchema.enumNames[idx]
                  : String(opt),
              value: String(opt),
            }))
          : null,
        isEnum: !!propSchema.enum,
        isBoolean: propSchema.type === "boolean",
        isText: propSchema.type === "string" && !propSchema.enum,
      });
    });

    return fields;
  }

  @api
  handleMessage(type, data) {
    if (type === "initialize") {
      this.initialize(data);
    } else if (type === "returnSchedulableClasses") {
      this.handleReturnSchedulableClasses(data);
    } else if (type === "returnBatchableClasses") {
      this.handleReturnBatchableClasses(data);
    } else if (type === "returnCommunities") {
      this.handleReturnCommunities(data);
    } else if (type === "returnUserAccessPolicies") {
      this.handleReturnUserAccessPolicies(data);
    } else if (type === "returnAgents") {
      this.handleReturnAgents(data);
    } else if (type === "returnBrowserforceCatalog") {
      this.handleReturnBrowserforceCatalog(data);
    } else if (type === "returnBrowserforceValidation") {
      this.handleReturnBrowserforceValidation(data);
    } else if (type === "customFunctionsLoaded") {
      // Read in the background: an open editor stays open
      this.setCustomFunctions(data.customFunctions);
    } else if (type === "customFunctionsRefreshed") {
      this.setCustomFunctions(data.customFunctions);
      this.handleCloseCustomFunctionModal();
    } else if (type === "returnExternalTestProviderStatuses") {
      this.handleReturnExternalTestProviderStatuses(data);
    }
  }

  handleReturnExternalTestProviderStatuses(data) {
    this.externalTestProviderStatusesChecking = data?.checking === true;
    if (Array.isArray(data?.statuses)) {
      this.externalTestProviderStatuses = data.statuses;
    } else if (!this.externalTestProviderStatusesChecking) {
      // sfdx-hardis did not answer: asked again the next time the tab opens
      this.externalTestProviderStatuses = null;
      this._externalTestProviderStatusesRequested = false;
    }
  }

  // Cancel and Save of a section run initialize(this.initData) again: the catalog is stored
  // there too, else they would bring back the spinner and the empty list of the first open
  setCustomFunctions(customFunctions) {
    this.customFunctions = Array.isArray(customFunctions)
      ? customFunctions
      : [];
    this.customFunctionsLoading = false;
    if (this.initData) {
      this.initData = {
        ...this.initData,
        customFunctions: this.customFunctions,
        customFunctionsLoading: false,
      };
    }
  }

  // --- Custom functions tab ---------------------------------------------------

  get hasCustomFunctions() {
    return this.customFunctions.length > 0;
  }

  get showCustomFunctionsEmpty() {
    return !this.customFunctionsLoading && !this.hasCustomFunctions;
  }

  get showCustomFunctionCards() {
    return !this.customFunctionsLoading && this.hasCustomFunctions;
  }

  get customFunctionCards() {
    return this.customFunctions.map((customFunction) => {
      const inputNames = (customFunction.inputs || [])
        .map((input) => input.name)
        .join(", ");
      const outputNames = (customFunction.outputs || [])
        .map((output) => output.name)
        .join(", ");
      const summaryParts = [
        `${customFunction.runtime} - ${customFunction.script}`,
      ];
      if (inputNames) {
        summaryParts.push(
          this.t("customFunctionInputsSummary", { names: inputNames }),
        );
      }
      if (outputNames) {
        summaryParts.push(
          this.t("customFunctionOutputsSummary", { names: outputNames }),
        );
      }
      return {
        id: customFunction.id,
        label: customFunction.label || customFunction.id,
        summary: summaryParts.join(" | "),
        // listCustomFunctions is called with runtime checking, so false really means missing
        runtimeMissing: customFunction.runtimeAvailable === false,
        runtimeMissingLabel: this.t("customFunctionRuntimeMissing", {
          runtime: customFunction.runtime,
        }),
      };
    });
  }

  handleAddCustomFunction() {
    this.currentCustomFunction = {
      id: "",
      label: "",
      runtime: "node",
      script: "",
      inputs: [],
      outputs: [],
    };
    this.customFunctionModalIsCreate = true;
    this.showCustomFunctionModal = true;
  }

  handleEditCustomFunction(event) {
    const functionId = event.target.dataset.functionId;
    const customFunction = this.customFunctions.find(
      (fn) => fn.id === functionId,
    );
    if (!customFunction) {
      return;
    }
    // Edited on a copy, so cancelling leaves the catalog untouched
    this.currentCustomFunction = JSON.parse(JSON.stringify(customFunction));
    this.customFunctionModalIsCreate = false;
    this.showCustomFunctionModal = true;
  }

  handleDeleteCustomFunction(event) {
    const functionId = event.target.dataset.functionId;
    // The CLI refuses to delete a function deployment actions still use, unless forced.
    // It is the one that knows which actions reference it, so it decides, not the panel.
    window.sendMessageToVSCode({
      type: "deleteCustomFunction",
      data: { functionId: functionId, force: false },
    });
  }

  handleRefreshCustomFunctions() {
    this.customFunctionsLoading = true;
    if (this.initData) {
      this.initData = { ...this.initData, customFunctionsLoading: true };
    }
    window.sendMessageToVSCode({ type: "refreshCustomFunctions", data: {} });
  }

  handleCloseCustomFunctionModal() {
    this.showCustomFunctionModal = false;
    this.currentCustomFunction = null;
  }

  handleSaveCustomFunction(event) {
    window.sendMessageToVSCode({
      type: "saveCustomFunction",
      data: {
        customFunction: event.detail,
        mode: this.customFunctionModalIsCreate ? "create" : "update",
      },
    });
  }
}
