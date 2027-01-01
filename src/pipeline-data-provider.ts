import * as vscode from "vscode";
import {
  BranchStrategyMermaidBuilder,
  DEFAULT_FEATURE_BRANCH_GROUP_THRESHOLD,
  DevOrgGroup,
  FeatureBranchGroup,
} from "./utils/pipeline/branchStrategyMermaidBuilder";
import {
  getPipelinePromotionBranchConfig,
  listMajorOrgs,
  MajorOrg,
} from "./utils/orgConfigUtils";
import { PromotionBranchConfig } from "./utils/pipeline/promotionBranchUtils";
import {
  buildMajorBranchCheckView,
  getMajorBranchCheckValidityHours,
  isMajorBranchCheckEnabled,
  MajorBranchCheckView,
} from "./utils/pipeline/majorBranchCheckUtils";
import {
  buildReleaseVersionViews,
  isReleaseVersioningDeclared,
  ReleaseVersionEntry,
  ReleaseVersionList,
  ReleaseVersionNext,
  ReleaseVersionRepo,
  ReleaseVersionView,
  withReleaseVersionLinks,
} from "./utils/pipeline/releaseVersionUtils";
import { getConfig } from "./utils/pipeline/sfdxHardisConfig";
import { isScratchOrgPoolConfigured } from "./utils/scratchOrgPoolUtils";
import {
  DevOrgsReadStatus,
  devOrgsReadStatus,
  DevOrgsView,
  DevOrgView,
  devOrgsAllowedTags,
  devOrgTargetBranches,
  isDevOrgsRegistryEnabled,
} from "./utils/pipeline/devOrgsUtils";
import { PullRequest } from "./utils/gitProviders/types";
import { GitProvider } from "./utils/gitProviders/gitProvider";
import { t } from "./i18n/i18n";
import { Logger } from "./logger";

export interface OrgNode {
  name: string;
  type: string; // e.g., "prod", "preprod", "uat", "integration", "other"
  alias?: string;
  instanceUrl?: string;
  nodeName?: string;
  level: number;
  // True when the branch has no merge target of its own (top branch, e.g.
  // main/prod). Such branches show go-lives instead of pending-promotion PRs.
  isTopBranch?: boolean;
  // Branches this one is promoted to, first one first (the "Next promotion" of the
  // Deployment Actions tab)
  mergeTargets?: string[];
  // Last major branch deployment check of the branch, only when the project enables
  // enableMajorBranchDeploymentCheck: null when none was found (see majorBranchCheckUtils.ts)
  majorBranchCheck?: MajorBranchCheckView | null;
  // The branch config declares release versioning. Once the CLI answered (see
  // releaseVersionUtils.ts), the branch also holds the latest version deployed on it and its org
  // (null when none yet), and the versions a promotion into this branch would create, by source
  // branch
  releaseVersioning?: boolean;
  releaseVersion?: ReleaseVersionEntry | null;
  nextOnPromotion?: ReleaseVersionNext[];
}

export interface OrgLink {
  source: string;
  target: string;
  type: string; // e.g., "gitMerge", "sfDeploy", "sfPushPull"
  label?: string;
}

export interface PipelineData {
  orgs: OrgNode[];
  links: OrgLink[];
  mermaidDiagram: string;
  mermaidDiagramMajor: string;
  warnings: string[];
  // Lists of feature branches of the full diagram, one per target branch: the webview draws
  // their rows
  featureBranchGroups: FeatureBranchGroup[];
  // Promotion branches switch of the project (sfdx-hardis enablePromotionBranches)
  promotionBranches?: PromotionBranchConfig;
  // The project has a scratch org pool (poolConfig.storageService): the menu shows its panel
  scratchOrgPoolEnabled?: boolean;
  // Major branch deployment check of the project (enableMajorBranchDeploymentCheck), and the
  // age in hours after which a check is stale (majorBranchDeploymentCheckValidityHours)
  majorBranchDeploymentCheckEnabled?: boolean;
  majorBranchDeploymentCheckValidityHours?: number;
  // A branch config declares releaseVersioning: the panel offers the versions, loaded on demand
  releaseVersioningDeclared?: boolean;
  // The CLI listed the versions. The history holds every version tag, newest first
  releaseVersioningEnabled?: boolean;
  releaseVersionHistory?: ReleaseVersionEntry[];
  // Development orgs registry of the project (enableDevOrgsRegistry, on unless set to false)
  devOrgsEnabled?: boolean;
  // The list of development orgs was read for this payload (from sfdx-hardis or its last result)
  devOrgsLoaded?: boolean;
  // Whether that list is still being read, and why its last read failed
  devOrgsReadStatus?: DevOrgsReadStatus;
  devOrgsReadError?: string | null;
  // Every registered development org, whatever the display mode: the webview filters and opens them
  devOrgs?: DevOrgView[];
  devOrgsDashboardUrl?: string | null;
  devOrgsStaleDays?: number;
  // Tags the project allows (devOrgsTags). Empty when any tag is accepted
  devOrgsAllowedTags?: string[];
  // The "Dev orgs" view: the major branches and every development org, without the feature
  // branches
  mermaidDiagramDevOrgs?: string;
  // Its lists of development orgs, one per target branch: the webview draws their rows
  devOrgGroups?: DevOrgGroup[];
  // developmentBranch and availableTargetBranches that are major branches of the pipeline
  devOrgTargetBranches?: string[];
}

// What the diagrams of a PipelineData were built from, so that versions arriving later draw them
// again without reading the branches or calling the git provider
type PipelineDiagramInputs = {
  majorOrgs: MajorOrg[];
  isAuthenticated: boolean;
  openPullRequests: PullRequest[];
  gitProvider: GitProvider | null;
  colorTheme: string;
  featureBranchGroupThreshold: number;
  promotionBranchConfig: PromotionBranchConfig;
  majorBranchCheckEnabled: boolean;
  majorBranchChecks: Record<string, MajorBranchCheckView | null>;
  devOrgsList: DevOrgView[];
  devOrgAddBranches: string[];
  releaseVersions: ReleaseVersionList | null;
  repo: ReleaseVersionRepo | null;
};

const pipelineDiagramInputs = new WeakMap<
  PipelineData,
  PipelineDiagramInputs
>();

export class PipelineDataProvider {
  constructor() {}

  warnings: string[] = [];

  public async getPipelineData(
    isAuthenticated: boolean,
    options: {
      browseGitProvider?: boolean;
      // The major branches, when the caller already started to read them
      majorOrgs?: Promise<MajorOrg[]>;
      openPullRequests?: PullRequest[];
      colorTheme?: string;
      featureBranchGroupThreshold?: number;
      // The versions already listed by the CLI in this panel session: this load never asks for them
      releaseVersions?: ReleaseVersionList | null;
      // The list of development orgs to draw, null when it was not read
      devOrgs?: DevOrgsView | null;
      // Why the last read of that list failed, null when it did not
      devOrgsReadError?: string | null;
    } = {},
  ): Promise<PipelineData> {
    try {
      const majorOrgs: MajorOrg[] = await (options.majorOrgs ??
        listMajorOrgs({
          browseGitProvider: options.browseGitProvider || false,
        }));
      // Get the git provider instance to pass to mermaid builder for create PR URLs.
      // Skip it entirely when not browsing the git provider (step 2 / no-PR
      // render) so the cold provider init (~10s) does not block the first paint.
      const gitProvider = options.browseGitProvider
        ? await GitProvider.getInstance()
        : null;
      // majorOrgs = await completeOrgsWithPullRequests(majorOrgs);
      const projectConfig = await getConfig("project");
      const promotionBranchConfig = getPipelinePromotionBranchConfig(
        projectConfig,
        majorOrgs,
      );
      const majorBranchCheckEnabled = isMajorBranchCheckEnabled(projectConfig);
      const devOrgsEnabled = isDevOrgsRegistryEnabled(projectConfig);
      const devOrgsList: DevOrgView[] =
        devOrgsEnabled && options.devOrgs?.enabled !== false
          ? options.devOrgs?.orgs || []
          : [];
      const majorBranchCheckValidityHours =
        getMajorBranchCheckValidityHours(projectConfig);
      // Computed once, so the diagram and the branch modal tell the same thing
      const now = new Date();
      const majorBranchChecks: Record<string, MajorBranchCheckView | null> = {};
      if (majorBranchCheckEnabled) {
        for (const org of majorOrgs) {
          majorBranchChecks[org.branchName] = buildMajorBranchCheckView(
            org.majorBranchCheck,
            (org.jobs || [])[0],
            majorBranchCheckValidityHours,
            now,
          );
        }
      }
      const diagramInputs: PipelineDiagramInputs = {
        majorOrgs,
        isAuthenticated,
        openPullRequests: options.openPullRequests || [],
        gitProvider,
        colorTheme: options.colorTheme || "light",
        featureBranchGroupThreshold:
          options.featureBranchGroupThreshold ??
          DEFAULT_FEATURE_BRANCH_GROUP_THRESHOLD,
        promotionBranchConfig,
        majorBranchCheckEnabled,
        majorBranchChecks,
        devOrgsList,
        // Only once the list was read: a + node tells that no org targets the branch
        devOrgAddBranches:
          devOrgsEnabled && options.devOrgs
            ? devOrgTargetBranches(projectConfig)
            : [],
        releaseVersions: options.releaseVersions ?? null,
        // The tag and Release links come from the repository URL the git provider of the
        // extension knows (only in the git provider pass): the CLI is not asked to build them
        repo: gitProvider?.repoInfo || null,
      };
      const versionedFields = this.buildVersionedFields(diagramInputs);
      // The branches an org can target, among the major branches of the pipeline
      const majorBranchNames = majorOrgs.map((org) => org.branchName);
      const devOrgTargetBranchList = devOrgTargetBranches(projectConfig).filter(
        (branch) => majorBranchNames.includes(branch),
      );
      const links: OrgLink[] = [];
      for (const org of majorOrgs) {
        for (const target of org.mergeTargets) {
          links.push({
            source: org.branchName,
            target,
            type: "gitMerge",
            label: t("mergeLabel"),
          });
        }
      }

      this.warnings = majorOrgs.flatMap((org) => org.warnings || []);

      // Additional warnings
      this.checkDevelopmentBranchExists(projectConfig, majorOrgs);
      this.checkAvailableTargetBranchesExist(projectConfig, majorOrgs);

      const pipelineData: PipelineData = {
        ...versionedFields,
        links,
        warnings: this.warnings,
        promotionBranches: promotionBranchConfig,
        scratchOrgPoolEnabled: isScratchOrgPoolConfigured(projectConfig),
        majorBranchDeploymentCheckEnabled: majorBranchCheckEnabled,
        majorBranchDeploymentCheckValidityHours: majorBranchCheckValidityHours,
        releaseVersioningDeclared: isReleaseVersioningDeclared(majorOrgs),
        devOrgsEnabled,
        devOrgsLoaded: !!options.devOrgs,
        devOrgsReadStatus: devOrgsReadStatus(
          devOrgsEnabled,
          !!options.devOrgs,
          !!options.devOrgsReadError,
        ),
        devOrgsReadError: options.devOrgsReadError || null,
        devOrgs: devOrgsList,
        devOrgsDashboardUrl: options.devOrgs?.dashboardUrl || null,
        devOrgsStaleDays: options.devOrgs?.staleDays || 0,
        devOrgsAllowedTags: devOrgsAllowedTags(projectConfig),
        devOrgTargetBranches: devOrgTargetBranchList,
      };
      pipelineDiagramInputs.set(pipelineData, diagramInputs);
      return pipelineData;
    } catch (error: any) {
      vscode.window.showErrorMessage(
        `Failed to get pipeline data: ${error.message}`,
      );
      return {
        orgs: [],
        links: [],
        mermaidDiagram: "Error generating pipeline diagram.",
        mermaidDiagramMajor: "Error generating pipeline diagram.",
        warnings: [error.message],
        featureBranchGroups: [],
      };
    }
  }

  /**
   * The same pipeline with these versions: its orgs and diagrams are built again from what they
   * were built from, without reading the branches or calling the git provider. Returns the data
   * untouched when it already holds this answer.
   */
  public applyReleaseVersions(
    pipelineData: PipelineData,
    releaseVersions: ReleaseVersionList | null,
    repo: ReleaseVersionRepo | null,
  ): PipelineData {
    const inputs = pipelineDiagramInputs.get(pipelineData);
    if (
      !inputs ||
      (inputs.releaseVersions === releaseVersions && inputs.repo === repo)
    ) {
      return pipelineData;
    }
    try {
      const newInputs = { ...inputs, releaseVersions, repo };
      const updated: PipelineData = {
        ...pipelineData,
        ...this.buildVersionedFields(newInputs),
      };
      pipelineDiagramInputs.set(updated, newInputs);
      return updated;
    } catch (error: any) {
      Logger.log(
        `[vscode-sfdx-hardis] Release versions not drawn: ${error?.message || error}`,
      );
      return pipelineData;
    }
  }

  /**
   * The same pipeline with this list of development orgs: its diagrams are built again from what
   * they were built from, without calling the git provider. Returns the data untouched when it
   * already holds this list, or when the project has none.
   */
  public applyDevOrgs(
    pipelineData: PipelineData,
    devOrgs: DevOrgsView | null,
  ): PipelineData {
    const inputs = pipelineDiagramInputs.get(pipelineData);
    if (
      !inputs ||
      !devOrgs?.enabled ||
      !pipelineData.devOrgsEnabled ||
      !pipelineData.devOrgsLoaded ||
      JSON.stringify(inputs.devOrgsList) === JSON.stringify(devOrgs.orgs)
    ) {
      return pipelineData;
    }
    try {
      const newInputs = { ...inputs, devOrgsList: devOrgs.orgs };
      const updated: PipelineData = {
        ...pipelineData,
        ...this.buildVersionedFields(newInputs),
        devOrgs: devOrgs.orgs,
      };
      pipelineDiagramInputs.set(updated, newInputs);
      return updated;
    } catch (error: any) {
      Logger.log(
        `[vscode-sfdx-hardis] Development orgs not drawn: ${error?.message || error}`,
      );
      return pipelineData;
    }
  }

  checkDevelopmentBranchExists(projectConfig: any, orgs: MajorOrg[]): void {
    if (projectConfig.developmentBranch) {
      const devBranchExists = orgs.some(
        (org) => org.branchName === projectConfig.developmentBranch,
      );
      if (!devBranchExists) {
        this.warnings.push(
          `The configured development branch '${projectConfig.developmentBranch}' does not exist in the list of major branches. Either create it or update the configuration "developmentBranch".`,
        );
      }
    }
  }

  checkAvailableTargetBranchesExist(
    projectConfig: any,
    orgs: MajorOrg[],
  ): void {
    if (
      projectConfig.availableTargetBranches &&
      Array.isArray(projectConfig.availableTargetBranches)
    ) {
      const orgBranchNames = orgs.map((org) => org.branchName);
      const availableTargetBranchesWithoutLabels =
        projectConfig.availableTargetBranches.map((branch: string) =>
          branch.includes(",") ? branch.split(",")[0] : branch,
        );
      const invalidBranches = availableTargetBranchesWithoutLabels.filter(
        (branch: string) => !orgBranchNames.includes(branch),
      );
      if (invalidBranches.length > 0) {
        this.warnings.push(
          `The following branches listed in availableTargetBranches do not exist in the list of major branches: ${invalidBranches.join(", ")}. Either create them or update the configuration "availableTargetBranches".`,
        );
      }
    }
  }

  // Everything that shows a version: the orgs of the UI, the three diagrams and the history
  private buildVersionedFields(inputs: PipelineDiagramInputs) {
    const { majorOrgs, majorBranchCheckEnabled, majorBranchChecks } = inputs;
    // Nothing at all unless a branch config declares the feature and the CLI answered
    const releaseVersionList = isReleaseVersioningDeclared(majorOrgs)
      ? withReleaseVersionLinks(inputs.releaseVersions, inputs.repo)
      : null;
    const releaseVersioningEnabled = releaseVersionList?.enabled === true;
    const releaseVersionViews: Record<string, ReleaseVersionView> =
      releaseVersioningEnabled
        ? buildReleaseVersionViews(
            releaseVersionList,
            majorOrgs.map((org) => org.branchName),
          )
        : {};
    const mermaidBuilder = new BranchStrategyMermaidBuilder(
      majorOrgs,
      inputs.isAuthenticated,
      inputs.openPullRequests,
      inputs.gitProvider,
      inputs.colorTheme,
      inputs.featureBranchGroupThreshold,
      inputs.promotionBranchConfig,
      majorBranchChecks,
      inputs.devOrgsList,
      releaseVersionViews,
    );
    const mermaidDiagram = mermaidBuilder.build({
      format: "string",
      withMermaidTag: true,
    }) as string;
    // Capture groups from the full build (feature branches shown) before the
    // major-only build recomputes state without them.
    const featureBranchGroups = mermaidBuilder.getFeatureBranchGroups();
    const mermaidDiagramMajor = mermaidBuilder.build({
      format: "string",
      withMermaidTag: true,
      onlyMajorBranches: true,
    }) as string;
    // The "Dev orgs" view: the major branches and every development org, no feature branch,
    // and an empty list for each target branch no org targets yet (when the list is on)
    const mermaidDiagramDevOrgs = mermaidBuilder.build({
      format: "string",
      withMermaidTag: true,
      onlyMajorBranches: true,
      devOrgs: true,
      devOrgAddBranches: inputs.devOrgAddBranches,
    }) as string;
    const devOrgGroups = mermaidBuilder.getDevOrgGroups();
    // Build orgs for UI (not just for diagram)
    const orgs: OrgNode[] = majorOrgs.map((org) => ({
      name: org.branchName,
      type: org.orgType,
      alias: org.alias,
      instanceUrl: org.instanceUrl,
      nodeName: `${this.sanitizeNodeName(org.branchName)}Org`,
      level: org.level,
      isTopBranch: (org.mergeTargets || []).length === 0,
      mergeTargets: org.mergeTargets || [],
      pullRequestsInBranchSinceLastMerge:
        org.pullRequestsInBranchSinceLastMerge || [],
      ...(majorBranchCheckEnabled
        ? { majorBranchCheck: majorBranchChecks[org.branchName] ?? null }
        : {}),
      ...(org.releaseVersioning === true ? { releaseVersioning: true } : {}),
      ...(releaseVersionViews[org.branchName]
        ? {
            releaseVersion: releaseVersionViews[org.branchName].current,
            nextOnPromotion:
              releaseVersionViews[org.branchName].nextOnPromotion,
          }
        : {}),
    }));
    return {
      orgs,
      mermaidDiagram,
      mermaidDiagramMajor,
      mermaidDiagramDevOrgs,
      featureBranchGroups,
      devOrgGroups,
      releaseVersioningEnabled,
      releaseVersionHistory: releaseVersioningEnabled
        ? releaseVersionList?.history || []
        : [],
    };
  }

  private sanitizeNodeName(branchName: string | undefined): string {
    if (!branchName) {
      return "unknown";
    }
    return branchName
      .replace(/[^a-zA-Z0-9_-]/g, "_")
      .replace(/_{2,}/g, "_")
      .replace(/^_+|_+$/g, "")
      .replace(/-+/g, "-");
  }
}
