import * as fs from "fs";
import * as path from "path";
import yaml from "js-yaml";
import { dumpRepositoryYaml } from "../yamlUtils";
import { getJson } from "../httpUtils";
import { t } from "../../i18n/i18n";
import * as vscode from "vscode";
import type { CustomFunctionDefinition } from "../customFunctionsUtils";

// Async existence check (fs has no promise-based equivalent to fs.existsSync)
async function pathExists(targetPath: string): Promise<boolean> {
  try {
    await fs.promises.access(targetPath);
    return true;
  } catch {
    return false;
  }
}

/**
 * Applies the values edited in the panel on top of an existing config object.
 * A key whose value was cleared (null/undefined, or an object editor that
 * reset itself, ex: `anonymization`) is REMOVED from the YAML instead of being
 * written as `key: null`, which the sfdx-hardis CLI would read as a value.
 */
function applyEditedValues(
  existingConfig: SfdxHardisConfig,
  editedValues: SfdxHardisConfig,
): void {
  for (const [key, value] of Object.entries(editedValues)) {
    const isEmptyObject =
      value !== null &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      Object.keys(value).length === 0;
    if (value === null || value === undefined || isEmptyObject) {
      delete existingConfig[key];
    } else {
      existingConfig[key] = value;
    }
  }
}

// Same config value, objects and arrays compared by content
function isSameConfigValue(a: any, b: any): boolean {
  if (a === b) {
    return true;
  }
  if (a === null || b === null || a === undefined || b === undefined) {
    return false;
  }
  if (typeof a !== "object" || typeof b !== "object") {
    return false;
  }
  return JSON.stringify(a) === JSON.stringify(b);
}

export interface SfdxHardisConfig {
  [key: string]: any;
}

export interface SfdxHardisConfigSchemaEntry {
  type: "text" | "enum" | "array";
  itemType?: "text" | "enum";
  options?: any[];
  default?: any;
  description?: string;
  branchAllowed?: boolean;
  globalAllowed?: boolean;
}

export interface SfdxHardisConfigSchema {
  [key: string]: SfdxHardisConfigSchemaEntry;
}

export interface SfdxHardisConfigEditorInput {
  config: SfdxHardisConfig;
  branchConfig: SfdxHardisConfig | null;
  globalConfig: SfdxHardisConfig;
  isBranch: boolean;
  branchName: string;
  configSchema: SfdxHardisConfigSchema;
  sections: Array<{
    label: string;
    description: string;
    keys: string[];
    iconName?: string;
  }>;
  availableBranches?: string[];
  availableApexTestClasses?: string[];
  // Lists proposed by the deployment action editor
  projectApexScripts?: Array<{ label: string; value: string }>;
  projectSfdmuWorkspaces?: Array<{ label: string; value: string }>;
  // Custom functions of the project: deployment action types backed by a project script
  customFunctions?: CustomFunctionDefinition[];
  // True while the catalog is read in the background: the Functions tab shows a spinner
  customFunctionsLoading?: boolean;
}

export interface SfdxHardisConfigEditorSaveData {
  config: SfdxHardisConfig;
  isBranch: boolean;
  branchName: string;
}

export class SfdxHardisConfigHelper {
  private workspaceRoot: string;
  private static _instance: SfdxHardisConfigHelper | null = null;
  static allConfigFields: Array<{
    key: string;
    schema: SfdxHardisConfigSchemaEntry;
  }> = [];
  static schemaLoaded = false;
  static readonly CONFIGURABLE_FIELDS = [
    { name: "instanceUrl", scopes: ["branch"] },
    { name: "targetUsername", scopes: ["branch"] },
    { name: "mergeTargets", scopes: ["branch"] },
    { name: "devHubAlias", scopes: ["global"] },
    { name: "devHubInstanceUrl", scopes: ["global"] },
    { name: "devHubUsername", scopes: ["global"] },
    { name: "useScratchOrgSnapshot", scopes: ["branch"] },
    { name: "scratchOrgSnapshotKeep", scopes: ["branch"] },
    { name: "dataPackages", scopes: ["global"] },
    { name: "packageNoOverwritePath", scopes: ["branch"] },
    { name: "useDeltaDeployment", scopes: ["global"] },
    { name: "useDeltaDeploymentWithDependencies", scopes: ["global"] },
    { name: "useSmartDeploymentTests", scopes: ["global"] },
    { name: "manualActionsFileUrl", scopes: ["global"] },
    { name: "manualActionsMode", scopes: ["global"] },
    { name: "orgAuthenticationMode", scopes: ["global"] },
    { name: "developmentBranch", scopes: ["global"] },
    { name: "allowedOrgTypes", scopes: ["global"] },
    { name: "availableProjects", scopes: ["global"] },
    { name: "availableTargetBranches", scopes: ["global"] },
    { name: "availableTargetBranchesLabels", scopes: ["global"] },
    { name: "sharedDevSandboxes", scopes: ["global"] },
    { name: "enableDevOrgsRegistry", scopes: ["global"] },
    { name: "devOrgsStaleDays", scopes: ["global"] },
    { name: "newTaskNameRegex", scopes: ["global"] },
    { name: "newTaskNameRegexExample", scopes: ["global"] },
    { name: "installPackagesDuringCheckDeploy", scopes: ["global"] },
    { name: "autoCleanTypes", scopes: ["global"] },
    { name: "autoRetrieveWhenPull", scopes: ["global"] },
    { name: "autoRemoveUserPermissions", scopes: ["global"] },
    { name: "apexTestsMinCoverageOrgWide", scopes: ["global"] },
    { name: "extends", scopes: ["global"] },
    { name: "installedPackages", scopes: ["global"] },
    { name: "commandsPreDeploy", scopes: ["global", "branch"] },
    { name: "commandsPostDeploy", scopes: ["global", "branch"] },
    { name: "ticketingProvider", scopes: ["global"] },
    { name: "jiraHost", scopes: ["global"] },
    { name: "jiraTicketRegex", scopes: ["global"] },
    { name: "genericTicketingProviderRegex", scopes: ["global"] },
    { name: "genericTicketingProviderUrlBuilder", scopes: ["global"] },
    { name: "genericTicketingProviderDetailsUrlBuilder", scopes: ["global"] },
    { name: "serviceNowTicketRegex", scopes: ["global"] },
    { name: "serviceNowTablePrefixes", scopes: ["global"] },
    { name: "serviceNowCommentField", scopes: ["global"] },
    { name: "serviceNowAddDeploymentTag", scopes: ["global"] },
    { name: "serviceNowPostDeploymentComments", scopes: ["global"] },
    { name: "ahaHost", scopes: ["global"] },
    { name: "ahaTicketRegex", scopes: ["global"] },
    { name: "codingAgentAutoFix", scopes: ["global", "branch"] },
    { name: "codingAgent", scopes: ["global", "branch"] },
    { name: "codingAgentModel", scopes: ["global", "branch"] },
    { name: "codingAgentMaxTurns", scopes: ["global", "branch"] },
    { name: "enablePromotionBranches", scopes: ["global"] },
    { name: "enableMajorBranchDeploymentCheck", scopes: ["global"] },
    { name: "majorBranchDeploymentCheckValidityHours", scopes: ["global"] },
    { name: "releaseVersioning", scopes: ["branch"] },
    { name: "releaseVersioningInitialVersion", scopes: ["global"] },
    { name: "releaseVersioningMinimumVersion", scopes: ["global"] },
    { name: "releaseVersioningTagFormat", scopes: ["global", "branch"] },
    { name: "releaseVersioningMinimumVariables", scopes: ["global", "branch"] },
    { name: "releaseVersioningTicketVersions", scopes: ["global"] },
    { name: "detectManualCherryPicks", scopes: ["global"] },
    { name: "allowedPromotionSteps", scopes: ["global"] },
    { name: "promotionConflictMarkersIgnoredFiles", scopes: ["global"] },
    { name: "enableDeltaDeploymentBetweenMajorBranches", scopes: ["global"] },
    { name: "enableDeploymentApexTestClasses", scopes: ["global"] },
    { name: "deploymentApexTestClasses", scopes: ["global", "branch"] },
    { name: "enableDeprecatedDeploymentPlan", scopes: ["global"] },
    { name: "testLevel", scopes: ["branch"] },
    { name: "externalTestProviders", scopes: ["global"] },
    { name: "externalTestsPreDeploy", scopes: ["global", "branch"] },
    { name: "externalTestsPostDeploy", scopes: ["global", "branch"] },
    { name: "externalTestUsername", scopes: ["global", "branch"] },
    { name: "externalTestEnvironment", scopes: ["branch"] },
    { name: "testCoverageNotBlocking", scopes: ["branch"] },
    { name: "skipCodeCoverage", scopes: ["branch"] },
    { name: "notifTranslateDeploymentMessages", scopes: ["global"] },
    { name: "flowDeleteMaxAttempts", scopes: ["global"] },
    { name: "flowDeleteRetryDelayMs", scopes: ["global"] },
    { name: "flowDeleteInterviews", scopes: ["global"] },
    { name: "anonymization", scopes: ["global"] },
    { name: "monitoringRepository", scopes: ["global"] },
  ];
  static readonly SECTIONS = [
    {
      label: "salesforceOrg",
      description: "",
      iconName: "utility:user",
      keys: ["instanceUrl", "targetUsername"],
    },
    {
      label: "deployment",
      description: "",
      iconName: "utility:upload",
      keys: [
        "useDeltaDeployment",
        "useDeltaDeploymentWithDependencies",
        "useSmartDeploymentTests",
        "installPackagesDuringCheckDeploy",
        "apexTestsMinCoverageOrgWide",
        "manualActionsFileUrl",
        "manualActionsMode",
        "orgAuthenticationMode",
        "packageNoOverwritePath",
        "mergeTargets",
        "enableMajorBranchDeploymentCheck",
        "majorBranchDeploymentCheckValidityHours",
        "flowDeleteMaxAttempts",
        "flowDeleteRetryDelayMs",
      ],
    },
    {
      label: "versioning",
      description: "",
      iconName: "utility:ribbon",
      keys: [
        "releaseVersioning",
        "releaseVersioningInitialVersion",
        "releaseVersioningMinimumVersion",
        "releaseVersioningTagFormat",
        "releaseVersioningMinimumVariables",
        "releaseVersioningTicketVersions",
      ],
    },
    {
      label: "prePostDeployCommands",
      description: "",
      iconName: "utility:task",
      keys: ["commandsPreDeploy", "commandsPostDeploy"],
    },
    {
      label: "externalTestsSection",
      description: "",
      iconName: "utility:check",
      keys: [
        "externalTestProviders",
        "externalTestsPreDeploy",
        "externalTestsPostDeploy",
        "externalTestUsername",
        "externalTestEnvironment",
      ],
    },
    {
      label: "userStories",
      description: "",
      iconName: "utility:trail",
      keys: [
        "developmentBranch",
        "availableTargetBranches",
        "availableTargetBranchesLabels",
        "availableProjects",
        "allowedOrgTypes",
        "sharedDevSandboxes",
        "enableDevOrgsRegistry",
        "devOrgsStaleDays",
        "newTaskNameRegex",
        "newTaskNameRegexExample",
      ],
    },
    {
      label: "salesforceProject",
      description: "",
      iconName: "utility:package",
      keys: [
        "autoCleanTypes",
        "autoRetrieveWhenPull",
        "autoRemoveUserPermissions",
        "monitoringRepository",
      ],
    },
    {
      label: "ticketing",
      description: "",
      iconName: "utility:link",
      keys: [
        "ticketingProvider",
        "jiraHost",
        "jiraTicketRegex",
        "genericTicketingProviderRegex",
        "genericTicketingProviderUrlBuilder",
        "genericTicketingProviderDetailsUrlBuilder",
        "serviceNowTicketRegex",
        "serviceNowTablePrefixes",
        "serviceNowCommentField",
        "serviceNowAddDeploymentTag",
        "serviceNowPostDeploymentComments",
        "ahaHost",
        "ahaTicketRegex",
      ],
    },
    {
      label: "agent",
      description: "",
      iconName: "utility:task",
      keys: [
        "codingAgentAutoFix",
        "codingAgent",
        "codingAgentModel",
        "codingAgentMaxTurns",
      ],
    },
    {
      label: "devHub",
      description: "",
      iconName: "utility:connected_apps",
      keys: [
        "devHubAlias",
        "devHubInstanceUrl",
        "devHubUsername",
        "useScratchOrgSnapshot",
        "scratchOrgSnapshotKeep",
      ],
    },
    {
      label: "securityPrivacy",
      description: "",
      iconName: "utility:privately_shared",
      keys: ["anonymization"],
    },
    {
      label: "dangerZone",
      description:
        "Use these settings with caution, be sure to understand their impact as they drift from DevOps best practices.",
      iconName: "utility:warning",
      keys: [
        "enablePromotionBranches",
        "detectManualCherryPicks",
        "allowedPromotionSteps",
        "promotionConflictMarkersIgnoredFiles",
        "enableDeltaDeploymentBetweenMajorBranches",
        "enableDeploymentApexTestClasses",
        "deploymentApexTestClasses",
        "testLevel",
        "testCoverageNotBlocking",
        "skipCodeCoverage",
        "enableDeprecatedDeploymentPlan",
        "flowDeleteInterviews",
      ],
    },
    {
      label: "other",
      description: "",
      iconName: "utility:settings",
      keys: ["extends", "notifTranslateDeploymentMessages"],
    },
  ];
  static readonly REMOTE_SCHEMA_URL =
    "https://raw.githubusercontent.com/hardisgroupcom/sfdx-hardis/main/config/sfdx-hardis.jsonschema.json";
  // Always resolve to the resources directory. __dirname differs per build:
  // webpack bundle -> out/ ; tsc build (tests, F5 dev host) -> out/utils/pipeline ;
  // so several relative candidates are probed. Without this, the tsc layouts
  // found no local schema and the panel silently depended on the remote fetch
  // (blank Pipeline Settings when offline or in the UI-test harness).
  static readonly LOCAL_SCHEMA_PATH = (() => {
    const candidates = [
      // webpack bundle: out/extension.js -> out/resources/
      path.resolve(__dirname, "./resources/sfdx-hardis.jsonschema.json"),
      // tsc build: out/utils/pipeline -> out/resources/ (webpack asset copy)
      path.resolve(__dirname, "../../resources/sfdx-hardis.jsonschema.json"),
      // tsc build without a prior webpack run: repo root resources/
      path.resolve(__dirname, "../../../resources/sfdx-hardis.jsonschema.json"),
    ];
    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    }
    // Fallback: try require.resolve (may work in some node/webpack setups)
    try {
      // @ts-ignore
      return require.resolve("resources/sfdx-hardis.jsonschema.json");
    } catch {
      // Not found
      return null;
    }
  })();

  /**
   * Returns the singleton instance of SfdxHardisConfigHelper for the current workspaceRoot
   */
  static getInstance(workspaceRoot: string): SfdxHardisConfigHelper {
    if (!this._instance) {
      this._instance = new SfdxHardisConfigHelper(workspaceRoot);
    } else if (this._instance.workspaceRoot !== workspaceRoot) {
      // If called with a different workspaceRoot, replace the instance
      this._instance = new SfdxHardisConfigHelper(workspaceRoot);
    }
    return this._instance;
  }

  constructor(workspaceRoot: string) {
    this.workspaceRoot = workspaceRoot;
  }

  /**
   * Loads the config schema from remote or local cache, and populates allConfigFields
   */
  static async loadSchema(): Promise<void> {
    if (this.schemaLoaded) {
      return;
    }
    let schema: any = null;
    // Try remote first
    try {
      const res = await getJson<any>(this.REMOTE_SCHEMA_URL, {
        timeoutMs: 5000,
      });
      if (res) {
        schema = res;
      }
    } catch (e) {
      console.warn("Failed to load remote schema, falling back to local", e);
    }
    // The bundled copy is always read: it completes the remote schema with the properties this
    // version of the extension knows and sfdx-hardis main does not publish yet, and it is the
    // whole schema when offline. The remote definition wins for a property both hold.
    let localSchema: any = null;
    if (this.LOCAL_SCHEMA_PATH) {
      try {
        if (await pathExists(this.LOCAL_SCHEMA_PATH)) {
          localSchema = JSON.parse(
            await fs.promises.readFile(this.LOCAL_SCHEMA_PATH, "utf8"),
          );
        }
      } catch (e) {
        console.warn("Failed to load local schema", e);
      }
    }
    if (schema && localSchema?.properties) {
      schema = {
        ...schema,
        properties: { ...localSchema.properties, ...(schema.properties || {}) },
      };
    } else if (!schema) {
      schema = localSchema;
    }
    if (schema && schema.properties) {
      this.allConfigFields = Object.entries(schema.properties)
        .filter(([key, _value]) => {
          // Filter out fields that are not in the configurable fields list
          return this.CONFIGURABLE_FIELDS.some((field) => field.name === key);
        })
        .map(([key, value]: [string, any]) => ({
          key,
          schema: {
            type: value.type,
            title: value.title,
            items: value.items,
            properties: value.properties,
            default: value.default,
            description: value.description,
            examples: value.examples || [],
            docUrl: value.docUrl || null,
            enum: value.enum || null,
            enumNames: value.enumNames || null,
            // Settings that only apply to one choice of another setting, ex: the
            // serviceNow* ones belong to ticketingProvider=SERVICENOW. Renamed to
            // camelCase because the LWC templates cannot read a dashed property.
            visibleConditions: value["visible-conditions"] || null,
            globalAllowed:
              this.CONFIGURABLE_FIELDS.find(
                (field) => field.name === key,
              )?.scopes?.includes("global") || false,
            branchAllowed:
              this.CONFIGURABLE_FIELDS.find(
                (field) => field.name === key,
              )?.scopes?.includes("branch") || false,
          },
        }));
      this.schemaLoaded = true;
    }
  }

  /**
   * Schema of one item of a setting holding a list of objects (ex: an external test of
   * externalTestsPreDeploy), for an editor outside the Pipeline Settings panel. Null when unknown.
   */
  static async getArrayItemSchema(key: string): Promise<any | null> {
    await this.loadSchema();
    const field: any = this.allConfigFields.find((entry) => entry.key === key);
    return field?.schema?.items || null;
  }

  /**
   * Loads and merges global and branch config, returns data for LWC
   */
  async getEditorInput(
    branchName: string | null,
  ): Promise<SfdxHardisConfigEditorInput> {
    await SfdxHardisConfigHelper.loadSchema();
    await this.checkDuplicateConfigFiles();
    const rootConfigPath = path.join(this.workspaceRoot, ".sfdx-hardis.yml");
    const globalPath = path.join(this.workspaceRoot, "config/.sfdx-hardis.yml");
    const branchPath = branchName
      ? path.join(
          this.workspaceRoot,
          `config/branches/.sfdx-hardis.${branchName}.yml`,
        )
      : null;
    let baseGlobalConfig: SfdxHardisConfig = {};
    let rootConfig: SfdxHardisConfig = {};
    let globalConfig: SfdxHardisConfig;
    let branchConfig: SfdxHardisConfig = {};
    let config: SfdxHardisConfig;
    if (await pathExists(globalPath)) {
      baseGlobalConfig =
        (yaml.load(
          await fs.promises.readFile(globalPath, "utf8"),
        ) as SfdxHardisConfig) || {};
    }
    // Root .sfdx-hardis.yml has priority over config/.sfdx-hardis.yml (except config/user)
    if (await pathExists(rootConfigPath)) {
      rootConfig =
        (yaml.load(
          await fs.promises.readFile(rootConfigPath, "utf8"),
        ) as SfdxHardisConfig) || {};
    }
    globalConfig = { ...baseGlobalConfig, ...rootConfig };
    if (branchPath && (await pathExists(branchPath))) {
      branchConfig =
        (yaml.load(
          await fs.promises.readFile(branchPath, "utf8"),
        ) as SfdxHardisConfig) || {};
    }
    // Only include allowed fields for the current scope
    const isBranch = !!branchName;
    const allowedFields = SfdxHardisConfigHelper.allConfigFields
      .filter((f) =>
        isBranch ? f.schema.branchAllowed : f.schema.globalAllowed,
      )
      .map((f) => f.key);
    config = {};
    /* jscpd:ignore-start */
    for (const key of allowedFields) {
      if (isBranch) {
        if (branchConfig[key] !== undefined) {
          config[key] = branchConfig[key];
        } else if (globalConfig[key] !== undefined) {
          config[key] = globalConfig[key];
        } else {
          // Use schema default if present
          const schemaEntry = SfdxHardisConfigHelper.allConfigFields.find(
            (f) => f.key === key,
          )?.schema;
          if (schemaEntry && schemaEntry.default !== undefined) {
            config[key] = schemaEntry.default;
          }
        }
      } else {
        if (globalConfig[key] !== undefined) {
          config[key] = globalConfig[key];
        } else {
          // Use schema default if present
          const schemaEntry = SfdxHardisConfigHelper.allConfigFields.find(
            (f) => f.key === key,
          )?.schema;
          if (schemaEntry && schemaEntry.default !== undefined) {
            config[key] = schemaEntry.default;
          }
        }
      }
    }
    /* jscpd:ignore-end */
    // Build configSchema from allowed fields
    const configSchema: SfdxHardisConfigSchema = {};
    for (const field of SfdxHardisConfigHelper.allConfigFields) {
      if (
        (isBranch && field.schema.branchAllowed) ||
        (!isBranch && field.schema.globalAllowed)
      ) {
        configSchema[field.key] = field.schema;
      }
    }
    return {
      config,
      branchConfig: Object.keys(branchConfig).length ? branchConfig : null,
      globalConfig,
      isBranch,
      branchName: branchName || "",
      configSchema,
      sections: SfdxHardisConfigHelper.SECTIONS.map((s) => ({
        ...s,
        label: t(s.label),
      })),
    };
  }

  /**
   * Saves config data from LWC (global or branch)
   */
  async saveConfigFromEditor(
    data: SfdxHardisConfigEditorSaveData,
  ): Promise<void> {
    // Convert string booleans to actual booleans based on schema
    await SfdxHardisConfigHelper.loadSchema();
    await this.checkDuplicateConfigFiles();
    const configWithProperTypes = this.convertConfigTypes(data.config);

    const rootConfigPath = path.join(this.workspaceRoot, ".sfdx-hardis.yml");
    const globalPath = path.join(this.workspaceRoot, "config/.sfdx-hardis.yml");
    // If root .sfdx-hardis.yml exists it has priority; write global config there
    const rootConfigExists = await pathExists(rootConfigPath);
    if (data.isBranch && data.branchName) {
      const branchPath = path.join(
        this.workspaceRoot,
        `config/branches/.sfdx-hardis.${data.branchName}.yml`,
      );
      // Save only branch-allowed keys (diff from merged global config)
      let baseGlobalConfig: SfdxHardisConfig = (await pathExists(globalPath))
        ? (yaml.load(
            await fs.promises.readFile(globalPath, "utf8"),
          ) as SfdxHardisConfig) || {}
        : {};
      let rootConfig: SfdxHardisConfig = rootConfigExists
        ? (yaml.load(
            await fs.promises.readFile(rootConfigPath, "utf8"),
          ) as SfdxHardisConfig) || {}
        : {};
      const globalConfig: SfdxHardisConfig = {
        ...baseGlobalConfig,
        ...rootConfig,
      };
      const branchFileExists = await pathExists(branchPath);
      const existingBranchConfig: SfdxHardisConfig = branchFileExists
        ? (yaml.load(
            await fs.promises.readFile(branchPath, "utf8"),
          ) as SfdxHardisConfig) || {}
        : {};
      const branchOnly: SfdxHardisConfig = {};
      const branchAllowedFields = SfdxHardisConfigHelper.allConfigFields.filter(
        (f) => f.schema.branchAllowed,
      );
      for (const key of Object.keys(configWithProperTypes)) {
        const field = branchAllowedFields.find((f) => f.key === key);
        if (!field) {
          continue;
        }
        // The panel shows a branch the value it inherits (the project value, else the schema
        // default): a value left as inherited is not copied into the branch file, where it would
        // hide a later change of the project value. Objects and arrays are compared by content
        const inherited =
          globalConfig[key] !== undefined
            ? globalConfig[key]
            : field.schema.default;
        if (
          existingBranchConfig[key] !== undefined ||
          !isSameConfigValue(inherited, configWithProperTypes[key])
        ) {
          branchOnly[key] = configWithProperTypes[key];
        }
      }
      await fs.promises.mkdir(path.dirname(branchPath), { recursive: true });
      // Merge with existing branch config
      if (branchFileExists) {
        applyEditedValues(existingBranchConfig, branchOnly);
        await fs.promises.writeFile(
          branchPath,
          dumpRepositoryYaml(existingBranchConfig),
          "utf8",
        );
      } else {
        const newBranchConfig: SfdxHardisConfig = {};
        applyEditedValues(newBranchConfig, branchOnly);
        await fs.promises.writeFile(
          branchPath,
          dumpRepositoryYaml(newBranchConfig),
          "utf8",
        );
      }
    } else {
      // Save only global-allowed keys
      const globalAllowedKeys = SfdxHardisConfigHelper.allConfigFields
        .filter((f) => f.schema.globalAllowed)
        .map((f) => f.key);
      const globalOnly: SfdxHardisConfig = {};
      for (const key of Object.keys(configWithProperTypes)) {
        if (globalAllowedKeys.includes(key)) {
          globalOnly[key] = configWithProperTypes[key];
        }
      }
      await this.writeGlobalConfigFile(globalOnly);
    }
  }

  /**
   * Write some keys of the project config file as they are, without the type conversion of the
   * settings editor: for values the editor does not handle (lists of objects such as
   * orgInitSteps). A null or undefined value removes the key.
   */
  async writeGlobalConfigValues(values: SfdxHardisConfig): Promise<void> {
    await this.checkDuplicateConfigFiles();
    await this.writeGlobalConfigFile(values);
  }

  /**
   * Write some keys of the config file of a branch (config/branches/.sfdx-hardis.<branch>.yml), as
   * they are. A null or undefined value removes the key. The file name follows the CLI: the first
   * "/" of the branch name becomes "__".
   */
  async writeBranchConfigValues(
    branchName: string,
    values: SfdxHardisConfig,
  ): Promise<void> {
    // The CLI reads .yml and .yaml: write the file that exists, .yml for a new one
    const branchFileBase = path.join(
      this.workspaceRoot,
      "config",
      "branches",
      `.sfdx-hardis.${branchName.replace("/", "__")}`,
    );
    const branchPath = (await pathExists(`${branchFileBase}.yaml`))
      ? `${branchFileBase}.yaml`
      : `${branchFileBase}.yml`;
    const existingBranchConfig: SfdxHardisConfig = (await pathExists(
      branchPath,
    ))
      ? (yaml.load(
          await fs.promises.readFile(branchPath, "utf8"),
        ) as SfdxHardisConfig) || {}
      : {};
    applyEditedValues(existingBranchConfig, values);
    await fs.promises.mkdir(path.dirname(branchPath), { recursive: true });
    await fs.promises.writeFile(
      branchPath,
      dumpRepositoryYaml(existingBranchConfig),
      "utf8",
    );
  }

  /**
   * Removes keys from every branch and user config file (config/branches, config/user) that holds
   * them: the CLI merges these files over the project config, so a key left there still counts.
   */
  async removeKeysFromBranchAndUserConfigs(keys: string[]): Promise<void> {
    if (keys.length === 0) {
      return;
    }
    for (const folder of ["branches", "user"]) {
      const dir = path.join(this.workspaceRoot, "config", folder);
      if (!(await pathExists(dir))) {
        continue;
      }
      const files = (await fs.promises.readdir(dir)).filter(
        (file) =>
          file.startsWith(".sfdx-hardis.") &&
          (file.endsWith(".yml") || file.endsWith(".yaml")),
      );
      for (const file of files) {
        const filePath = path.join(dir, file);
        const content =
          (yaml.load(
            await fs.promises.readFile(filePath, "utf8"),
          ) as SfdxHardisConfig) || {};
        const present = keys.filter((key) => key in content);
        if (present.length === 0) {
          continue;
        }
        for (const key of present) {
          delete content[key];
        }
        await fs.promises.writeFile(
          filePath,
          dumpRepositoryYaml(content),
          "utf8",
        );
      }
    }
  }

  /**
   * Checks if both .sfdx-hardis.yml (root) and config/.sfdx-hardis.yml exist.
   * If so, prompts the user to merge config/ into root and delete config/.sfdx-hardis.yml.
   */
  async checkDuplicateConfigFiles(): Promise<void> {
    const rootConfigPath = path.join(this.workspaceRoot, ".sfdx-hardis.yml");
    const globalPath = path.join(this.workspaceRoot, "config/.sfdx-hardis.yml");
    const rootExists = await pathExists(rootConfigPath);
    const configExists = await pathExists(globalPath);
    if (!rootExists || !configExists) {
      return;
    }
    const mergeLabel = t("duplicateConfigFilesMergeAndDelete");
    const skipLabel = t("duplicateConfigFilesSkip");
    const selection = await vscode.window.showWarningMessage(
      t("duplicateConfigFilesDetected"),
      { modal: true },
      mergeLabel,
      skipLabel,
    );
    if (selection !== mergeLabel) {
      return;
    }
    // Merge config/.sfdx-hardis.yml into root .sfdx-hardis.yml (root takes priority)
    const rootConfig: SfdxHardisConfig =
      (yaml.load(
        await fs.promises.readFile(rootConfigPath, "utf8"),
      ) as SfdxHardisConfig) || {};
    const configFileConfig: SfdxHardisConfig =
      (yaml.load(
        await fs.promises.readFile(globalPath, "utf8"),
      ) as SfdxHardisConfig) || {};
    const merged: SfdxHardisConfig = { ...configFileConfig, ...rootConfig };
    await fs.promises.writeFile(
      rootConfigPath,
      dumpRepositoryYaml(merged),
      "utf8",
    );
    await fs.promises.rm(globalPath, { recursive: true, force: true });
    vscode.window.showInformationMessage(t("duplicateConfigFilesMergeSuccess"));
  }

  private convertConfigTypes(config: SfdxHardisConfig): SfdxHardisConfig {
    const converted: SfdxHardisConfig = { ...config };
    // Convert types based on already-loaded schema in allConfigFields
    for (const [key, value] of Object.entries(converted)) {
      const field = SfdxHardisConfigHelper.allConfigFields.find(
        (f) => f.key === key,
      );
      if (!field) {
        continue;
      }

      const schemaEntry = field.schema as any; // Cast to access full schema properties

      // Handle arrays of objects (like commandsPreDeploy, commandsPostDeploy)
      if (
        schemaEntry.type === "array" &&
        schemaEntry.items?.type === "object" &&
        Array.isArray(value)
      ) {
        converted[key] = value.map((item: any) => {
          const convertedItem: any = { ...item };

          // Convert boolean fields in array items
          if (schemaEntry.items?.properties) {
            for (const [propKey, propValue] of Object.entries(convertedItem)) {
              const propSchema = schemaEntry.items.properties[propKey];
              if (propSchema?.type === "boolean") {
                // Convert string 'true'/'false' or any truthy/falsy value to actual boolean
                if (typeof propValue === "string") {
                  convertedItem[propKey] = propValue === "true";
                } else {
                  convertedItem[propKey] = Boolean(propValue);
                }
              }
            }
          }

          return convertedItem;
        });
      }
      // Handle top-level boolean fields
      else if (schemaEntry.type === "boolean") {
        if (typeof value === "string") {
          converted[key] = value === "true";
        } else {
          converted[key] = Boolean(value);
        }
      }
      // Handle number fields
      else if (
        (schemaEntry.type === "number" || schemaEntry.type === "integer") &&
        typeof value === "string"
      ) {
        const num = parseFloat(value);
        converted[key] = isNaN(num) ? null : num;
      }
    }

    return converted;
  }

  // Writes the values into the project config file (root .sfdx-hardis.yml when it exists)
  private async writeGlobalConfigFile(values: SfdxHardisConfig): Promise<void> {
    const rootConfigPath = path.join(this.workspaceRoot, ".sfdx-hardis.yml");
    const globalPath = path.join(this.workspaceRoot, "config/.sfdx-hardis.yml");
    // If root .sfdx-hardis.yml exists it has priority; write global config there
    const effectiveGlobalPath = (await pathExists(rootConfigPath))
      ? rootConfigPath
      : globalPath;
    await fs.promises.mkdir(path.dirname(effectiveGlobalPath), {
      recursive: true,
    });
    // Merge with existing global config (root file if present, otherwise config/)
    const existingGlobalConfig: SfdxHardisConfig = (await pathExists(
      effectiveGlobalPath,
    ))
      ? (yaml.load(
          await fs.promises.readFile(effectiveGlobalPath, "utf8"),
        ) as SfdxHardisConfig) || {}
      : {};
    applyEditedValues(existingGlobalConfig, values);
    await fs.promises.writeFile(
      effectiveGlobalPath,
      dumpRepositoryYaml(existingGlobalConfig),
      "utf8",
    );
  }
}
