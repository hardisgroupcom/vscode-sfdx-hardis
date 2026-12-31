import {
  PromotionBranchConfig,
  userStoryPullRequests,
  visiblePullRequests,
} from "./promotionBranchUtils";
import { prettifyFieldName } from "../stringUtils";
import { isMajorBranch, isProduction } from "../orgConfigUtils";
import { PullRequest, JobStatus } from "../gitProviders/types";
import { hasMergeConflicts } from "../gitProviders/utils/mergeStatus";
import { GitProvider } from "../gitProviders/gitProvider";
import {
  isBackpromoteBranchName,
  parsePromotionBranchName,
} from "./promotionBranchUtils";
import { t } from "../../i18n/i18n";
import { MajorBranchCheckView } from "./majorBranchCheckUtils";
import {
  findNextVersionFrom,
  formatReleaseVersionDate,
  isSameBranch,
  ReleaseVersionEntry,
  ReleaseVersionNext,
  ReleaseVersionView,
  toGitBranchName,
} from "./releaseVersionUtils";
import { DevOrgView } from "./devOrgsUtils";
import { computeDiagramLayout, DiagramLayout } from "./diagramLayoutUtils";

/**
 * The feature branches that target one branch, drawn as one list left of the diagram: a single node
 * whose size is reserved by the diagram and whose rows are drawn by the webview (_drawDiagramLists
 * in pipeline.js).
 */
export interface FeatureBranchGroup {
  nodeName: string;
  targetBranch: string;
  // Rows of the list, the other Pull Requests being in the window its last row opens
  visibleCount: number;
  hasPendingJob: boolean;
  // All the open Pull Requests targeting this branch, newest first
  pullRequests: PullRequest[];
}

/** The development orgs that target one branch, drawn as one list the same way */
export interface DevOrgGroup {
  nodeName: string;
  targetBranch: string;
  // DevOrgView.nodeName of each org, in the order of the rows
  devOrgNodeNames: string[];
}

// A list of the left column: its node, the branch it is linked to and the size of its box
interface DiagramListNode {
  nodeName: string;
  targetNodeName: string;
  rows: number;
  linkType: "gitFeatureMerge" | "sfPushPull";
  jobsStatus?: JobStatus;
}

// Default number of feature branches listed per target branch: the other ones are behind the last
// row of the list
export const DEFAULT_FEATURE_BRANCH_GROUP_THRESHOLD = 5;

// Size of a list, in diagram units: the webview gives its rows an equal share of the box, whose
// border and colors are in resources/global-theme.css
const LIST_WIDTH = 280;
const LIST_ROW_HEIGHT = 28;
// What mermaid adds around the label of a node, on both sides
const NODE_PADDING = 30;

// Inline SVG icons used inside mermaid HTML labels. Attributes are
// single-quoted because labels are emitted inside double-quoted mermaid
// strings; fill='currentColor' makes the icons follow each node's text color
// in both light and dark themes (replacing OS-dependent emoji glyphs).
const BRANCH_ICON_SVG =
  "<svg class='hardis-node-icon' viewBox='0 0 16 16' width='12' height='12' fill='currentColor' aria-hidden='true'><path d='M9.5 3.25a2.25 2.25 0 1 1 3 2.122V6A2.5 2.5 0 0 1 10 8.5H6a1 1 0 0 0-1 1v1.128a2.251 2.251 0 1 1-1.5 0V5.372a2.25 2.25 0 1 1 1.5 0v1.836A2.493 2.493 0 0 1 6 7h4a1 1 0 0 0 1-1v-.628A2.25 2.25 0 0 1 9.5 3.25Zm-6 0a.75.75 0 1 0 1.5 0 .75.75 0 0 0-1.5 0Zm8.25-.75a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5ZM4.25 12a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5Z'/></svg>";
const CLOUD_ICON_SVG =
  "<svg class='hardis-node-icon' viewBox='0 0 24 24' width='14' height='14' fill='currentColor' aria-hidden='true'><path d='M19.35 10.04A7.49 7.49 0 0 0 12 4C9.11 4 6.6 5.64 5.35 8.04A5.994 5.994 0 0 0 0 14c0 3.31 2.69 6 6 6h13c2.76 0 5-2.24 5-5 0-2.64-2.05-4.78-4.65-4.96z'/></svg>";

export class BranchStrategyMermaidBuilder {
  private isAuthenticated: boolean = false;
  private gitProvider: GitProvider | null = null;
  private branchesAndOrgs: any[];
  private openPullRequests: PullRequest[] = [];
  private gitBranches: any[] = [];
  private salesforceOrgs: any[] = [];
  // Lists drawn left of the branches: feature branches or development orgs, one per target branch
  private listNodes: DiagramListNode[] = [];
  private devOrgGroups: DevOrgGroup[] = [];
  private gitLinks: any[] = [];
  private deployLinks: any[] = [];
  private retrofitLinks: any[] = [];
  private mermaidLines: string[] = [];
  private colorTheme: string = "light";
  private featureBranchGroupThreshold: number =
    DEFAULT_FEATURE_BRANCH_GROUP_THRESHOLD;
  private featureBranchGroups: FeatureBranchGroup[] = [];
  // Promotion branches switch: without it the node counters would leave the vehicles out for every
  // project, including those that never enabled the feature
  private promotionBranchConfig: PromotionBranchConfig = {
    enabled: false,
    allowedSteps: [],
  };
  // Last major branch deployment check of each major branch, by branch name: empty unless the
  // project enables enableMajorBranchDeploymentCheck (see majorBranchCheckUtils.ts)
  private majorBranchChecks: Record<string, MajorBranchCheckView | null> = {};
  // Release version of each versioned major branch, by branch name: empty unless a branch declares
  // releaseVersioning and the CLI listed the versions (see releaseVersionUtils.ts)
  private releaseVersions: Record<string, ReleaseVersionView> = {};
  // Development orgs registered by sfdx-hardis (sf hardis:project:dev-org:list), all of them: the
  // display mode of each build picks the ones drawn
  private devOrgs: DevOrgView[] = [];

  constructor(
    branchesAndOrgs: any[],
    isAuthenticated: boolean,
    openPullRequests: PullRequest[] = [],
    gitProvider: GitProvider | null = null,
    colorTheme: string = "light",
    featureBranchGroupThreshold: number = DEFAULT_FEATURE_BRANCH_GROUP_THRESHOLD,
    promotionBranchConfig: PromotionBranchConfig = {
      enabled: false,
      allowedSteps: [],
    },
    majorBranchChecks: Record<string, MajorBranchCheckView | null> = {},
    devOrgs: DevOrgView[] = [],
    releaseVersions: Record<string, ReleaseVersionView> = {},
  ) {
    this.promotionBranchConfig = promotionBranchConfig;
    this.devOrgs = Array.isArray(devOrgs) ? devOrgs : [];
    this.majorBranchChecks = majorBranchChecks || {};
    this.releaseVersions = releaseVersions || {};
    this.branchesAndOrgs = branchesAndOrgs;
    this.openPullRequests = openPullRequests;
    this.isAuthenticated = isAuthenticated;
    this.gitProvider = gitProvider;
    this.colorTheme = colorTheme;
    this.featureBranchGroupThreshold =
      typeof featureBranchGroupThreshold === "number" &&
      featureBranchGroupThreshold >= 0
        ? featureBranchGroupThreshold
        : DEFAULT_FEATURE_BRANCH_GROUP_THRESHOLD;
  }

  /**
   * The lists of feature branches of the last build. Only meaningful for the full diagram (feature
   * branches shown).
   */
  public getFeatureBranchGroups(): FeatureBranchGroup[] {
    return this.featureBranchGroups;
  }

  /** The lists of development orgs of the last build */
  public getDevOrgGroups(): DevOrgGroup[] {
    return this.devOrgGroups;
  }

  /**
   * Build the mermaid diagram.
   * @param options.format 'list' or 'string'
   * @param options.withMermaidTag wrap in code block
   * @param options.onlyMajorBranches if true, only major branches (prod, preprod, uat, uatrun, integration) and their links are included, no feature branch
   * @param options.devOrgs true draws every development org next to the branch it targets (with onlyMajorBranches, the "Dev orgs" view of the pipeline)
   * @param options.devOrgAddBranches with devOrgs, the target branches that get a list even when no development org targets them, to register one
   */
  public build(options: {
    format: "list" | "string";
    withMermaidTag: boolean;
    onlyMajorBranches?: boolean;
    devOrgs?: boolean;
    devOrgAddBranches?: string[];
  }): string | string[] {
    // Reset all arrays for each build
    this.gitBranches = [];
    this.salesforceOrgs = [];
    this.listNodes = [];
    this.devOrgGroups = [];
    this.gitLinks = [];
    this.deployLinks = [];
    this.retrofitLinks = [];
    this.mermaidLines = [];
    this.featureBranchGroups = [];

    this.listGitBranchesAndLinks();
    if (!options.onlyMajorBranches) {
      this.listFeatureBranches();
    }
    this.dropLinksToUnknownBranches();
    this.listSalesforceOrgsAndLinks();
    if (options.devOrgs) {
      this.listDevOrgs(options.devOrgAddBranches || []);
    }

    this.generateMermaidLines();

    if (options.withMermaidTag) {
      this.mermaidLines.unshift("```mermaid");
      this.mermaidLines.push("```");
    }

    return options.format === "list"
      ? this.mermaidLines
      : this.mermaidLines.join("\n");
  }

  private listGitBranchesAndLinks(): void {
    this.gitBranches = this.branchesAndOrgs.map((branchAndOrg) => {
      const nodeName =
        this.sanitizeNodeName(branchAndOrg.branchName) + "Branch";
      for (const mergeTarget of branchAndOrg.mergeTargets || []) {
        // Find PRs that match BOTH source and target branches. A promotion Pull Request is the
        // promotion of this very step, so it belongs on this edge rather than on a feature node of
        // its own: sfdx-hardis keeps a single one open between two branches.
        const openPullRequestsForThisLink = this.openPullRequests.filter(
          (pr) =>
            (pr.sourceBranch === branchAndOrg.branchName &&
              pr.targetBranch === mergeTarget) ||
            this.isPromotionOfStep(pr, branchAndOrg.branchName, mergeTarget),
        );
        // Select only the first PR if multiple exist
        const activePR =
          openPullRequestsForThisLink.length > 0
            ? openPullRequestsForThisLink[0]
            : null;

        // Determine if source is a major branch
        const isSourceMajorBranch = isMajorBranch(
          branchAndOrg.branchName,
          this.branchesAndOrgs,
        );
        // Also check if target is a major branch
        const isTargetMajorBranch = isMajorBranch(
          mergeTarget,
          this.branchesAndOrgs,
        );
        // Use gitMerge (thick blue) if either source OR target is a major branch
        const isMajorLink = isSourceMajorBranch || isTargetMajorBranch;

        // Determine link label based on PR status
        let linkLabel: string;
        if (activePR) {
          linkLabel = this.buildPrChip(activePR);
        } else if (this.isAuthenticated && this.gitProvider) {
          // Generate "Create PR" link when authenticated and no PR exists
          const createPrUrl = this.gitProvider.getCreatePullRequestUrl(
            branchAndOrg.branchName,
            mergeTarget,
          );
          if (createPrUrl) {
            linkLabel = `<a href='${createPrUrl}' target='_blank' class='hardis-pill hardis-chip hardis-chip-create' title='${t("createPr")}'>+ PR</a>`;
          } else {
            linkLabel = t("noPr");
          }
        } else {
          linkLabel = this.isAuthenticated ? t("noPr") : t("mergeLabel");
        }
        // The version this promotion would create in the target branch, under its Pull Request
        // mergeTargets hold git names (release/uat), the views the config file ones (release__uat)
        const nextVersion = findNextVersionFrom(
          this.releaseVersionOf(mergeTarget),
          branchAndOrg.branchName,
        );
        if (nextVersion) {
          linkLabel +=
            "<br/>" +
            this.buildNextVersionChip(
              nextVersion,
              branchAndOrg.branchName,
              mergeTarget,
            );
        }

        this.gitLinks.push({
          source: nodeName,
          target: this.sanitizeNodeName(mergeTarget) + "Branch",
          type: isMajorLink ? "gitMerge" : "gitFeatureMerge",
          label: linkLabel,
          activePR: activePR,
        });
      }
      const branchPrs = branchAndOrg?.pullRequestsInBranchSinceLastMerge || [];
      // The counter says how many User Stories the branch holds: a Pull Request a promotion took
      // out of this branch belongs to the branch it reached (counting it here too would show the
      // same number twice), and promotion or major-to-major Pull Requests are vehicles, not
      // stories
      const prCount = userStoryPullRequests(
        visiblePullRequests(branchPrs),
        this.branchesAndOrgs.map((entry) => entry.branchName),
        this.promotionBranchConfig,
      ).length;
      // The PR count is embedded as a hidden marker: the webview draws it as
      // a notification-style bubble on the node's top-right corner (see
      // _decorateMermaidNodes in pipeline.js). It cannot be rendered inside
      // the label because foreignObject clips HTML label overflow.
      // The last deployment check of the branch against its org: its status is a dot in the label
      // (it does not rely on the node color alone) and the node class
      const check = this.majorBranchCheckOf(branchAndOrg.branchName);
      const checkDot = check
        ? `<span class='hardis-pill-dot hardis-node-dot hardis-node-check-dot hardis-status-${check.status}'></span> `
        : "";
      // The latest version deployed on a versioned branch, drawn under the node
      const currentVersion =
        this.releaseVersions[branchAndOrg.branchName]?.current || null;
      const versionChip = currentVersion
        ? this.buildVersionChip(currentVersion, branchAndOrg.branchName)
        : "";
      const branchLabel =
        checkDot +
        BRANCH_ICON_SVG +
        " " +
        this.escapeHtmlLabel(branchAndOrg.branchName) +
        versionChip +
        (prCount > 0
          ? `<span class='hardis-node-count' data-count='${prCount}' style='display:none;'></span>`
          : "");
      const defaultClass = isProduction(branchAndOrg.branchName)
        ? "gitMain"
        : "gitMajor";
      return {
        name: branchAndOrg.branchName,
        nodeName: nodeName,
        label: branchLabel,
        class: check ? this.majorBranchCheckClass(check) : defaultClass,
        isMajorNode: true,
        majorBranchCheck: check,
        level: branchAndOrg.level,
        instanceUrl: branchAndOrg.instanceUrl,
      };
    });
  }

  /**
   * One list of feature branches per target branch: the open Pull Requests whose source branch is
   * not a major branch.
   */
  private listFeatureBranches(): void {
    const featurePullRequests = this.openPullRequests.filter(
      (pullRequest) =>
        !this.branchesAndOrgs.find(
          (b) => b.branchName === pullRequest.sourceBranch,
        ) &&
        // A promotion already drawn on the edge between its two branches must not also get a
        // feature node: the same Pull Request number would appear twice in the diagram
        !this.isPromotionDrawnOnAnEdge(pullRequest) &&
        // A backpromote branch never carries work of its own: nothing to draw
        !isBackpromoteBranchName(pullRequest.sourceBranch),
    );
    const featurePrsByTarget = new Map<string, PullRequest[]>();
    for (const pullRequest of featurePullRequests) {
      const target = pullRequest.targetBranch;
      if (!target) {
        continue;
      }
      if (!featurePrsByTarget.has(target)) {
        featurePrsByTarget.set(target, []);
      }
      featurePrsByTarget.get(target)!.push(pullRequest);
    }
    for (const [targetBranch, prs] of featurePrsByTarget) {
      const pullRequests = [...prs].sort((a, b) =>
        (b.createdAt || "").localeCompare(a.createdAt || ""),
      );
      // A single Pull Request too many takes the place of the row that would open the others
      const threshold = this.featureBranchGroupThreshold;
      const visibleCount =
        pullRequests.length <= threshold + 1 ? pullRequests.length : threshold;
      const jobsStatus = this.activeJobsStatus(pullRequests);
      const nodeName = this.sanitizeNodeName(targetBranch) + "PrList";
      const targetNodeName = this.sanitizeNodeName(targetBranch) + "Branch";
      this.listNodes.push({
        nodeName,
        targetNodeName,
        rows: visibleCount + (visibleCount < pullRequests.length ? 1 : 0),
        linkType: "gitFeatureMerge",
        jobsStatus,
      });
      this.featureBranchGroups.push({
        nodeName,
        targetBranch,
        visibleCount,
        hasPendingJob: jobsStatus !== "unknown",
        pullRequests,
      });
      // A Pull Request into a branch the pipeline configuration of this checkout does not declare
      // (a stale local branch, a typo in a target, the branch of another Pull Request): without a
      // node of its own, mermaid draws the raw node id ("preprodBranch") outside of the Git
      // Branches box
      if (!this.gitBranches.find((b) => b.nodeName === targetNodeName)) {
        this.gitBranches.push({
          name: targetBranch,
          nodeName: targetNodeName,
          label: BRANCH_ICON_SVG + " " + this.escapeHtmlLabel(targetBranch),
          class: "gitFeature",
          level: 0,
        });
        // The branch of another Pull Request (stacked Pull Requests) keeps its link to its own target
        for (const pullRequest of featurePullRequests) {
          if (
            pullRequest.sourceBranch === targetBranch &&
            pullRequest.targetBranch
          ) {
            this.gitLinks.push({
              source: targetNodeName,
              target:
                this.sanitizeNodeName(pullRequest.targetBranch) + "Branch",
              type: "gitFeatureMerge",
              label: this.buildPrChip(pullRequest),
              activePR: pullRequest,
            });
          }
        }
      }
    }
  }

  /**
   * A merge target without a configuration file has no node, unless a Pull Request targets it:
   * mermaid would draw its raw node id outside of the Git Branches box.
   */
  private dropLinksToUnknownBranches(): void {
    const known = new Set(this.gitBranches.map((branch) => branch.nodeName));
    this.gitLinks = this.gitLinks.filter((link) => known.has(link.target));
  }

  /**
   * True when this open Pull Request is the promotion of the given pipeline step: its branch is
   * named promotion/<source>/<target>/... for exactly these two branches, and it really targets
   * that branch (a promotion retargeted by hand belongs to no step). Only when the project enabled
   * promotion branches: otherwise such a branch is an ordinary feature branch, which is also how
   * the deployment jobs treat it.
   */
  private isPromotionOfStep(
    pullRequest: PullRequest,
    sourceBranch: string,
    targetBranch: string,
  ): boolean {
    if (!this.promotionBranchConfig.enabled) {
      return false;
    }
    const parts = parsePromotionBranchName(pullRequest.sourceBranch || "");
    return (
      parts !== null &&
      parts.sourceBranch.toLowerCase() === (sourceBranch || "").toLowerCase() &&
      parts.targetBranch.toLowerCase() === (targetBranch || "").toLowerCase() &&
      (pullRequest.targetBranch || "").toLowerCase() ===
        (targetBranch || "").toLowerCase()
    );
  }

  /** True when a merge edge of the diagram already carries this promotion Pull Request. */
  private isPromotionDrawnOnAnEdge(pullRequest: PullRequest): boolean {
    if (!this.promotionBranchConfig.enabled) {
      return false;
    }
    return this.branchesAndOrgs.some((branchAndOrg) =>
      (branchAndOrg.mergeTargets || []).some((mergeTarget: string) =>
        this.isPromotionOfStep(
          pullRequest,
          branchAndOrg.branchName,
          mergeTarget,
        ),
      ),
    );
  }

  /**
   * The most active job status of a set of Pull Requests: running, then pending. Unknown when no job
   * is in progress, whatever the results are: the list tells them, not its link.
   */
  private activeJobsStatus(prs: PullRequest[]): JobStatus {
    return (
      (["running", "pending"] as JobStatus[]).find((status) =>
        prs.some((pr) => pr.jobsStatus === status),
      ) || "unknown"
    );
  }

  private listSalesforceOrgsAndLinks(): any {
    for (const gitBranch of this.gitBranches) {
      const branchAndOrg = this.branchesAndOrgs.find(
        (branchAndOrg) => branchAndOrg.branchName === gitBranch.name,
      );
      if (branchAndOrg) {
        const nodeName = this.sanitizeNodeName(branchAndOrg.branchName) + "Org";
        let orgLabel =
          branchAndOrg.alias ||
          (isProduction(branchAndOrg.branchName)
            ? "Production Org"
            : prettifyFieldName(branchAndOrg.branchName));
        if (
          branchAndOrg.instanceUrl &&
          !branchAndOrg.instanceUrl.includes("login.salesforce.com") &&
          !branchAndOrg.instanceUrl.includes("test.salesforce.com")
        ) {
          // Remove the http, sandbox and salesforce part from instance url
          orgLabel = branchAndOrg.instanceUrl;
          orgLabel = orgLabel
            .replace(
              /https?:\/\/|\.sandbox\.my\.salesforce\.com|\.my\.salesforce\.com/g,
              "",
            )
            .replace(/\/$/, ""); // Remove http(s) and trailing slash
          orgLabel = orgLabel.replace(/\.sandbox$/, ""); // Remove .sandbox if present
          orgLabel = orgLabel.replace(/\.my$/, ""); // Remove .my if present
          orgLabel = orgLabel.replace(/\.salesforce$/, ""); // Remove .salesforce if present
        }
        const orgClass =
          branchAndOrg.orgType === "prod"
            ? "salesforceProd"
            : "salesforceMajor";
        // The version deployed in the org of a versioned branch: the last one its branch deployed
        const deployedVersion =
          this.releaseVersions[branchAndOrg.branchName]?.current || null;

        this.salesforceOrgs.push({
          name: branchAndOrg.branchName,
          nodeName: nodeName,
          label: orgLabel,
          versionLabel: deployedVersion
            ? this.buildVersionChip(
                deployedVersion,
                branchAndOrg.branchName,
                true,
              )
            : "",
          class: orgClass,
          level: branchAndOrg.level,
          group: branchAndOrg.branchName, // Keep group for dev orgs
          instanceUrl: branchAndOrg.instanceUrl,
        });

        // Get job status info for this org
        const jobsStatus = branchAndOrg.jobsStatus || "unknown";
        const hasJobs = branchAndOrg.jobs && branchAndOrg.jobs.length > 0;
        const jobUrl = hasJobs ? branchAndOrg.jobs[0].webUrl : null;

        // The label is built in addLinks(): a compact status chip when job
        // info exists, the plain "Deployment" label otherwise.
        this.deployLinks.push({
          source: gitBranch.nodeName,
          target: nodeName,
          type: "sfDeploy",
          label: t("deployment"),
          level: branchAndOrg.level,
          hasJobs: hasJobs,
          jobUrl: jobUrl,
          jobsStatus: jobsStatus,
        });
      }
    }
  }

  /**
   * One list of development orgs per target branch: mine first, then the default one, the inactive
   * ones last. An org whose target branch is not a branch of the diagram is not drawn. The branches
   * of addBranches get a list even without org: its header registers one.
   */
  private listDevOrgs(addBranches: string[]): void {
    const rank = (devOrg: DevOrgView) =>
      devOrg.stale ? 3 : devOrg.isMine ? 0 : devOrg.isDefault ? 1 : 2;
    const targetBranches = new Set([
      ...this.devOrgs.map((devOrg) => devOrg.targetBranch),
      ...addBranches,
    ]);
    for (const targetBranch of targetBranches) {
      const targetNodeName = this.sanitizeNodeName(targetBranch) + "Branch";
      if (
        !targetBranch ||
        !this.gitBranches.some((branch) => branch.nodeName === targetNodeName)
      ) {
        continue;
      }
      const devOrgs = this.devOrgs
        .filter((devOrg) => devOrg.targetBranch === targetBranch)
        .sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
      const nodeName = this.sanitizeNodeName(targetBranch) + "DevOrgList";
      this.listNodes.push({
        nodeName,
        targetNodeName,
        rows: devOrgs.length,
        linkType: "sfPushPull",
      });
      this.devOrgGroups.push({
        nodeName,
        targetBranch,
        devOrgNodeNames: devOrgs.map((devOrg) => devOrg.nodeName),
      });
    }
  }

  /**
   * Orders the branches, their links, their orgs and the lists the way the diagram shows them, top
   * to bottom.
   */
  private applyLayout(): DiagramLayout {
    // As many branches behind them: the closest to production first, then by name
    this.gitBranches.sort(
      (a, b) =>
        (b.level ?? 0) - (a.level ?? 0) ||
        String(a.name).localeCompare(String(b.name)),
    );
    const layout = computeDiagramLayout(
      this.gitBranches.map((branch) => branch.nodeName),
      this.gitLinks,
    );
    const position = (nodeName: string) => layout.order.indexOf(nodeName);
    this.gitBranches.sort(
      (a, b) => position(a.nodeName) - position(b.nodeName),
    );
    this.gitLinks.sort((a, b) => position(a.source) - position(b.source));
    this.deployLinks.sort((a, b) => position(a.source) - position(b.source));
    const orgPosition = (org: any) =>
      position(this.sanitizeNodeName(org.name) + "Branch");
    this.salesforceOrgs.sort((a, b) => orgPosition(a) - orgPosition(b));
    this.listNodes.sort(
      (a, b) => position(a.targetNodeName) - position(b.targetNodeName),
    );
    return layout;
  }

  private generateMermaidLines() {
    const layout = this.applyLayout();
    // A first branch without a list gets an invisible one, or the diagram would draw the branches
    // upside down
    const placeholders =
      this.listNodes.length > 0
        ? layout.starts.filter(
            (branch) =>
              !this.listNodes.some((list) => list.targetNodeName === branch),
          )
        : [];
    /* jscpd:ignore-start */
    this.mermaidLines.push("%%{init: {");
    this.mermaidLines.push('  "flowchart": {');
    // Mermaid cuts a label at this width (200 by default), unless its measure is exactly that width,
    // which depends on the zoom level: the lists would be narrower at some zoom levels
    this.mermaidLines.push(
      `    "wrappingWidth": ${LIST_WIDTH - NODE_PADDING},`,
    );
    this.mermaidLines.push('    "curve": "monotoneX"');
    this.mermaidLines.push("  }");
    this.mermaidLines.push("}}%%");
    this.mermaidLines.push("flowchart LR");
    this.mermaidLines.push("");

    // Git branches
    const gitBranchesLabel = t("gitBranches");
    this.mermaidLines.push(
      this.indent(`subgraph GitBranches [${gitBranchesLabel}]`, 1),
    );
    // No "direction" here on purpose: the branch promotion chain must flow left to
    // right like the parent "flowchart LR". Declaring "direction TB" turned the chain
    // vertical from mermaid 11.16 on, which started honoring it (11.15 ignored it).
    for (const gitBranch of this.gitBranches) {
      // Rounded rectangle: SVG rects ignore border-radius from classDef, so
      // rounding must come from the node shape itself.
      this.mermaidLines.push(
        this.indent(
          `${gitBranch.nodeName}("${gitBranch.label}"):::${gitBranch.class}`,
          2,
        ),
      );
    }
    this.mermaidLines.push(this.indent("end", 1));
    this.mermaidLines.push("");

    // Salesforce orgs (only if there are any major orgs)
    const majorOrgs = this.salesforceOrgs.filter((salesforceOrg) =>
      ["salesforceProd", "salesforceMajor"].includes(salesforceOrg.class),
    );
    if (majorOrgs.length > 0) {
      const salesforceOrgsLabel = t("salesforceOrgs");
      this.mermaidLines.push(
        this.indent(`subgraph SalesforceOrgs [${salesforceOrgsLabel}]`, 1),
      );
      this.mermaidLines.push(this.indent("direction TB", 2));
      for (const salesforceOrg of majorOrgs) {
        // Node click is handled in the pipeline webview to run sf org open with proper targeting.
        const nodeLine = `${salesforceOrg.nodeName}(["${CLOUD_ICON_SVG} ${this.escapeHtmlLabel(salesforceOrg.label)}${salesforceOrg.versionLabel || ""}"]):::${salesforceOrg.class}`;
        this.mermaidLines.push(this.indent(nodeLine, 2));
      }
      this.mermaidLines.push(this.indent("end", 1));
      this.mermaidLines.push("");
    }

    // Lists: each one alone in a subgraph without frame, which keeps it level with its branch
    for (const list of this.listNodes) {
      this.addBoxedNode(
        list.nodeName,
        `<span style='display:block;width:${LIST_WIDTH - NODE_PADDING}px;height:${Math.max((list.rows + 1) * LIST_ROW_HEIGHT - NODE_PADDING, 0)}px;'></span>`,
        "diagramList",
      );
    }
    for (const branch of placeholders) {
      this.addBoxedNode(`${branch}Space`, " ", "diagramSpace");
    }

    // Links. The ones of the lists come first: the order of the branches depends on it. Their
    // length puts every list in the first column, however far its branch is.
    const listLinks = this.listNodes.map((list) => ({
      source: list.nodeName,
      target: list.targetNodeName,
      type: list.linkType,
      renderType: this.statusRenderType(
        list.linkType,
        list.jobsStatus || "unknown",
      ),
      columns: layout.columns.get(list.targetNodeName) || 0,
    }));
    for (const link of listLinks) {
      const line = `-${".".repeat(link.columns + 1)}-`;
      this.mermaidLines.push(
        this.indent(`${link.source} ${line} ${link.target}`, 1),
      );
    }
    const placeholderLinks = placeholders.map((branch) => ({
      source: `${branch}Space`,
      target: branch,
      type: "space",
      renderType: "space",
      columns: layout.columns.get(branch) || 0,
    }));
    for (const link of placeholderLinks) {
      this.mermaidLines.push(
        this.indent(
          `${link.source} ${"~".repeat(link.columns + 3)} ${link.target}`,
          1,
        ),
      );
    }
    this.addLinks(this.gitLinks);
    this.addLinks(this.deployLinks);
    this.addLinks(this.retrofitLinks);

    // Classes and styles (only include those that are actually used)
    const usedClasses = new Set<string>();
    const usedStyles = new Set<string>();
    for (const line of this.mermaidLines) {
      // Find class usage: ...:::className]
      const classMatch = line.match(/:::([a-zA-Z0-9_-]+)/);
      if (classMatch) {
        usedClasses.add(classMatch[1]);
      }
      // Find style usage: style SubgraphName ...
      const styleMatch = line.match(/^\s*style\s+([a-zA-Z0-9_-]+)/);
      if (styleMatch) {
        usedStyles.add(styleMatch[1]);
      }
    }

    for (const nodeName of [
      ...this.listNodes.map((list) => list.nodeName),
      ...placeholders.map((branch) => `${branch}Space`),
    ]) {
      this.mermaidLines.push(`style ${nodeName}Box fill:none,stroke:none;`);
    }

    // Filter classDef/style lines to only those that are used
    const allClassAndStyleLines = this.listClassesAndStyles();
    for (const line of allClassAndStyleLines) {
      const classDefMatch = line.match(/classDef\s+([a-zA-Z0-9_-]+)/);
      if (classDefMatch && usedClasses.has(classDefMatch[1])) {
        this.mermaidLines.push(line);
      }
      const styleMatch = line.match(/style\s+([a-zA-Z0-9_-]+)/);
      if (styleMatch && usedStyles.has(styleMatch[1])) {
        this.mermaidLines.push(line);
      }
    }
    /* jscpd:ignore-end */

    const allLinks: any[] = [
      ...listLinks,
      ...placeholderLinks,
      ...this.gitLinks,
      ...this.deployLinks,
      ...this.retrofitLinks,
    ];
    let pos = 0;
    const positions: any = {};
    for (const link of allLinks) {
      // renderType carries the status-specific variant (running/pending/failed)
      // computed in addLinks(); fall back to the base type.
      const styleType = link.renderType || link.type;
      if (!positions[styleType]) {
        positions[styleType] = [];
      }
      positions[styleType].push(pos);
      pos++;
    }

    const linksDef = this.listLinksDef();
    for (const key of Object.keys(positions)) {
      const styleDef = linksDef[key];
      if (!styleDef) {
        continue;
      }
      this.mermaidLines.push(
        `linkStyle ${positions[key].join(",")} ${styleDef}`,
      );
    }

    // Add click callbacks for all branches (must be at the end)
    for (const gitBranch of this.gitBranches) {
      const tooltip = gitBranch.majorBranchCheck
        ? this.majorBranchCheckTooltip(
            gitBranch.name,
            gitBranch.majorBranchCheck,
          )
        : `Show ${gitBranch.name}`;
      this.mermaidLines.push(
        `click ${gitBranch.nodeName} call handleMermaidClick() "${tooltip}"`,
      );
    }
  }

  // A node alone in a subgraph that is not drawn
  private addBoxedNode(nodeName: string, label: string, className: string) {
    this.mermaidLines.push(
      this.indent(`subgraph ${nodeName}Box [" "]`, 1),
      this.indent(`${nodeName}("${label}"):::${className}`, 2),
      this.indent("end", 1),
      "",
    );
  }

  /**
   * The check of a major branch the diagram shows: only a status it can draw. Unknown (a check
   * that never ran its job) leaves the node as it is without the feature.
   */
  private majorBranchCheckOf(branchName: string): MajorBranchCheckView | null {
    const check = this.majorBranchChecks[branchName];
    return check &&
      ["success", "failed", "running", "pending"].includes(check.status)
      ? check
      : null;
  }

  /**
   * Node class of a major branch with a deployment check: green when the branch deploys, red when
   * it does not, a lighter dashed version of both when the result is stale, and the usual blue
   * while a check runs or waits for a runner (the webview makes it pulse).
   */
  private majorBranchCheckClass(check: MajorBranchCheckView): string {
    if (check.status === "running" || check.status === "pending") {
      return "gitBranchCheckRunning";
    }
    const base =
      check.status === "success"
        ? "gitBranchCheckSuccess"
        : "gitBranchCheckFailed";
    return check.stale ? `${base}Stale` : base;
  }

  // Tooltip of the node of a major branch with a deployment check. Mermaid ends it at a double quote
  private majorBranchCheckTooltip(
    branchName: string,
    check: MajorBranchCheckView,
  ): string {
    const statusLabels: Record<string, string> = {
      success: t("jobStatusSuccess"),
      failed: t("jobStatusFailed"),
      running: t("jobStatusRunning"),
      pending: t("jobStatusPending"),
    };
    const params = {
      branch: branchName,
      status: statusLabels[check.status] || t("jobStatusUnknown"),
    };
    const tooltip = check.stale
      ? t("majorBranchCheckStaleTooltip", params)
      : t("majorBranchCheckTooltip", params);
    return String(tooltip).replace(/"/g, "'");
  }

  private addLinks(links: any[]) {
    for (const link of links) {
      if (link.type === "gitMerge" || link.type === "gitFeatureMerge") {
        const label = link.label;
        // PR job status drives the semantic edge variant: blue animated for
        // running, amber for pending, red for failed (see listLinksDef).
        const jobStatus = this.normalizeJobStatus(
          link.activePR ? link.activePR.jobsStatus : link.jobsStatus,
        );
        link.renderType = this.statusRenderType(link.type, jobStatus);
        const arrow = link.type === "gitMerge" ? "==>" : "-->";
        this.mermaidLines.push(
          this.indent(`${link.source} ${arrow}|"${label}"| ${link.target}`, 1),
        );
      } else if (link.type === "sfDeploy") {
        // Compact status chip, clickable to the CI job when a URL exists
        let label = link.label;
        if (link.hasJobs) {
          const status = this.normalizeJobStatus(link.jobsStatus);
          label = this.buildStatusChip(
            status,
            link.jobUrl,
            `${t("deployment")} - ${status}`,
          );
          link.renderType = this.statusRenderType("sfDeploy", status);
        }
        this.mermaidLines.push(
          this.indent(`${link.source} -.->|"${label}"| ${link.target}`, 1),
        );
      }
    }
    this.mermaidLines.push("");
  }

  /**
   * Build the clickable chip shown on a PR merge edge: the PR number in a
   * pill whose colored dot carries the job status (replaces emoji + inline
   * styled underlined links; styling lives in pipeline.css, theme-aware).
   */
  private buildPrChip(pullRequest: PullRequest): string {
    const status = this.normalizeJobStatus(pullRequest.jobsStatus);
    const text = `#${pullRequest.number || pullRequest.id}`;
    // The colored dot already carries the CI job status, so a merge conflict is shown on a
    // second axis: a warning glyph and an outline, keeping both readable on the same chip
    const conflict = hasMergeConflicts(pullRequest);
    const conflictClass = conflict ? " hardis-chip-conflict" : "";
    const label = conflict ? `${this.conflictGlyph()}${text}` : text;
    const title = this.escapeHtmlLabel(
      conflict
        ? `${pullRequest.title || text} - ${t("mergeConflictsTooltip")}`
        : pullRequest.title || text,
    );
    if (pullRequest.webUrl) {
      return `<a href='${pullRequest.webUrl}' target='_blank' class='hardis-pill hardis-chip hardis-status-${status}${conflictClass}' title='${title}'>${label}</a>`;
    }
    return `<span class='hardis-pill hardis-chip hardis-status-${status}${conflictClass}' title='${title}'>${label}</span>`;
  }

  /**
   * Version chip of a versioned branch, or of its org when `deployed`: a plain version is drawn
   * filled, a release candidate outlined (classes in global-theme.css). Its tooltip tells the
   * branch and the deployment date. The chip travels in the node label inside a hidden
   * ".hardis-node-version" marker: the webview draws it under the node (_drawNodeVersionChip in
   * pipeline.js), where the label, which clips what overflows it, cannot.
   */
  private buildVersionChip(
    entry: ReleaseVersionEntry,
    branchName: string,
    deployed: boolean = false,
  ): string {
    const kindClass = entry.prerelease
      ? "hardis-version-rc"
      : "hardis-version-released";
    const deployedClass = deployed ? " hardis-version-deployed" : "";
    const date = formatReleaseVersionDate(entry.deployedAt);
    const params = {
      version: entry.tag,
      branch: toGitBranchName(entry.branchName || branchName),
      date,
    };
    const title = date
      ? t("releaseVersionChipTooltip", params)
      : t("releaseVersionChipTooltipNoDate", params);
    const text = deployed
      ? t("releaseVersionDeployed", { version: entry.tag })
      : entry.tag;
    return `<span class='hardis-node-version' style='display:none;'><span class='hardis-pill hardis-chip hardis-version-chip ${kindClass}${deployedClass}' title='${this.escapeTitle(String(title))}'>${this.escapeHtmlLabel(String(text))}</span></span>`;
  }

  /** The release version view of a branch, whether it is named in its git or config file form. */
  private releaseVersionOf(branchName: string): ReleaseVersionView | undefined {
    if (this.releaseVersions[branchName]) {
      return this.releaseVersions[branchName];
    }
    const key = Object.keys(this.releaseVersions).find((candidate) =>
      isSameBranch(candidate, branchName),
    );
    return key ? this.releaseVersions[key] : undefined;
  }

  /** Dashed chip on a promotion edge: the version merging this branch into the next one creates. */
  private buildNextVersionChip(
    next: ReleaseVersionNext,
    sourceBranch: string,
    targetBranch: string,
  ): string {
    const title = t("releaseVersionNextTooltip", {
      version: next.tag,
      source: toGitBranchName(sourceBranch),
      target: toGitBranchName(targetBranch),
    });
    const text = t("releaseVersionNext", { version: next.tag });
    return `<span class='hardis-pill hardis-chip hardis-version-chip hardis-version-next' title='${this.escapeTitle(String(title))}'>${this.escapeHtmlLabel(String(text))}</span>`;
  }

  /**
   * Text of a title attribute inside a mermaid label. Apostrophes and quotes become their
   * typographic forms rather than entities: mermaid rewrites `#NNN;` itself, so `&#39;` would show
   * a stray ampersand (see conflictGlyph), and a translated tooltip often holds an apostrophe.
   */
  private escapeTitle(text: string): string {
    return (text || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/'/g, "’")
      .replace(/"/g, "”");
  }

  /**
   * Warning glyph prefixed to a chip whose Pull Request(s) no longer merge cleanly.
   *
   * The entity is written the MERMAID way, `#9888;` with no ampersand, because mermaid decodes
   * `#NNN;` in a node label itself before the label ever reaches the browser. Writing the HTML
   * form `&#9888;` here printed a stray `&` in front of the glyph, since mermaid consumed
   * `#9888;` and left the ampersand behind as ordinary text.
   *
   * The legend in pipeline.html is plain HTML, not a mermaid label, so it keeps `&#9888;`.
   */
  private conflictGlyph(): string {
    return "<span class='hardis-conflict-glyph'>#9888;</span> ";
  }

  /**
   * Build a compact status chip (glyph) for the deploy links, clickable when a job URL is
   * available.
   */
  private buildStatusChip(
    status: JobStatus,
    url: string | null = null,
    title: string = "",
  ): string {
    const normalized = this.normalizeJobStatus(status);
    const glyphMap: Record<JobStatus, string> = {
      running: "⟳",
      pending: "…",
      success: "✓",
      failed: "✕",
      unknown: "?",
    };
    const glyph = glyphMap[normalized];
    const titleAttr = title ? ` title='${this.escapeHtmlLabel(title)}'` : "";
    if (url) {
      return `<a href='${url}' target='_blank' class='hardis-pill hardis-chip hardis-status-${normalized}'${titleAttr}>${glyph}</a>`;
    }
    return `<span class='hardis-pill hardis-chip hardis-status-${normalized}'${titleAttr}>${glyph}</span>`;
  }

  private normalizeJobStatus(status: any): JobStatus {
    return ["running", "pending", "success", "failed"].includes(status)
      ? status
      : "unknown";
  }

  /**
   * Map a base link type + job status to the linkStyle variant name emitted by
   * listLinksDef (e.g. gitFeatureMerge + running -> gitFeatureMergeRunning).
   * Success and unknown keep the base style.
   */
  private statusRenderType(baseType: string, status: JobStatus): string {
    if (["running", "pending", "failed"].includes(status)) {
      return baseType + status.charAt(0).toUpperCase() + status.slice(1);
    }
    return baseType;
  }

  /** Minimal HTML escaping for text injected into mermaid HTML labels. */
  private escapeHtmlLabel(text: string): string {
    return (text || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  listClassesAndStyles(): string[] {
    // SLDS palette pairs (light / dark): branches in the blue family (navy for
    // prod, cloud blue for majors, quiet cards for features), orgs as tinted
    // pills (blue for sandboxes, green for production), subgraphs as hairline
    // frames that step back behind the content.
    // Only use properties supported by Mermaid classDef/style syntax; node
    // rounding comes from the node shapes, not classDef (SVG ignores
    // border-radius).
    const isDark = this.colorTheme === "dark";

    const classesAndStyles = isDark
      ? `
  classDef salesforceMajor fill:#152b3f,stroke:#3c7cb8,stroke-width:1.5px,color:#a9cff7,font-weight:500;
  classDef salesforceProd fill:#12301d,stroke:#3e9b58,stroke-width:2px,color:#a5e2b6,font-weight:600;
  classDef diagramList fill:none,stroke:none;
  classDef diagramSpace fill:none,stroke:none;
  classDef gitMajor fill:#0b5cab,stroke:#3489db,stroke-width:1.5px,color:#eaf3ff,font-weight:600;
  classDef gitMain fill:#1b96ff,stroke:#57a3fd,stroke-width:1.5px,color:#032d60,font-weight:700;
  classDef gitFeature fill:#1b232d,stroke:#33414e,stroke-width:1.25px,color:#c4d2de,font-weight:400;
  classDef gitBranchCheckSuccess fill:#3e9b58,stroke:#a5e2b6,stroke-width:1.5px,color:#071f0f,font-weight:600;
  classDef gitBranchCheckFailed fill:#f27065,stroke:#fcc0b9,stroke-width:1.5px,color:#3e0105,font-weight:600;
  classDef gitBranchCheckRunning fill:#0b5cab,stroke:#3489db,stroke-width:1.5px,color:#eaf3ff,font-weight:600;
  classDef gitBranchCheckSuccessStale fill:#12301d,stroke:#3e9b58,stroke-width:1.5px,stroke-dasharray:4 3,color:#a5e2b6,font-weight:600;
  classDef gitBranchCheckFailedStale fill:#3e1215,stroke:#f27065,stroke-width:1.5px,stroke-dasharray:4 3,color:#fcc0b9,font-weight:600;
  style GitBranches fill:#161d25,color:#7a8b9c,stroke:#2b3642,stroke-width:1px;
  style SalesforceOrgs fill:#161d25,color:#7a8b9c,stroke:#2b3642,stroke-width:1px;
  `
      : `
  classDef salesforceMajor fill:#eaf5fe,stroke:#67afe4,stroke-width:1.5px,color:#014486,font-weight:500;
  classDef salesforceProd fill:#ebf7ee,stroke:#2e844a,stroke-width:2px,color:#1e5e37,font-weight:600;
  classDef diagramList fill:none,stroke:none;
  classDef diagramSpace fill:none,stroke:none;
  classDef gitMajor fill:#0176d3,stroke:#0b5cab,stroke-width:1.5px,color:#ffffff,font-weight:600;
  classDef gitMain fill:#032d60,stroke:#032d60,stroke-width:1.5px,color:#ffffff,font-weight:700;
  classDef gitFeature fill:#ffffff,stroke:#d5dfe9,stroke-width:1.25px,color:#24435f,font-weight:400;
  classDef gitBranchCheckSuccess fill:#2e844a,stroke:#1e5e37,stroke-width:1.5px,color:#ffffff,font-weight:600;
  classDef gitBranchCheckFailed fill:#ba0517,stroke:#8e030f,stroke-width:1.5px,color:#ffffff,font-weight:600;
  classDef gitBranchCheckRunning fill:#0176d3,stroke:#0b5cab,stroke-width:1.5px,color:#ffffff,font-weight:600;
  classDef gitBranchCheckSuccessStale fill:#ebf7ee,stroke:#2e844a,stroke-width:1.5px,stroke-dasharray:4 3,color:#1e5e37,font-weight:600;
  classDef gitBranchCheckFailedStale fill:#fef1ee,stroke:#ba0517,stroke-width:1.5px,stroke-dasharray:4 3,color:#8e030f,font-weight:600;
  style GitBranches fill:#f8fbfd,color:#5b6c7e,stroke:#dce5ee,stroke-width:1px;
  style SalesforceOrgs fill:#f8fbfd,color:#5b6c7e,stroke:#dce5ee,stroke-width:1px;
  `;
    return classesAndStyles.split("\n");
  }

  private listLinksDef(): any {
    // Edge styles per link kind, plus semantic status variants generated for
    // active CI jobs: blue = running (animated by pipeline.css), amber =
    // pending, red = failed. Green stays reserved for successful deployments.
    const isDark = this.colorTheme === "dark";

    const baseDefs: Record<string, string> = isDark
      ? {
          gitMerge:
            "stroke:#57a3fd,stroke-width:2.5px,color:#a9cff7,opacity:1;",
          gitFeatureMerge:
            "stroke:#4a5a6b,stroke-width:1.25px,stroke-dasharray:6 4,color:#8fa1b3,opacity:1;",
          sfDeploy:
            "stroke:#3e9b58,stroke-width:1.5px,color:#52c36e,opacity:1;",
          sfPushPull:
            "stroke:#57a3fd,stroke-width:1.5px,color:#8fa1b3,stroke-dasharray:2 3,opacity:1;",
        }
      : {
          gitMerge:
            "stroke:#0176d3,stroke-width:2.5px,color:#032d60,opacity:1;",
          gitFeatureMerge:
            "stroke:#aebfce,stroke-width:1.25px,stroke-dasharray:6 4,color:#66788a,opacity:1;",
          sfDeploy:
            "stroke:#2e844a,stroke-width:1.5px,color:#2e844a,opacity:1;",
          sfPushPull:
            "stroke:#0176d3,stroke-width:1.5px,color:#66788a,stroke-dasharray:2 3,opacity:1;",
        };

    const statusColors: Record<string, string> = isDark
      ? { Running: "#1b96ff", Pending: "#e2a336", Failed: "#f27065" }
      : { Running: "#1b96ff", Pending: "#dd7a01", Failed: "#ba0517" };
    const statusWidths: Record<string, string> = {
      gitMerge: "2.5px",
      gitFeatureMerge: "2px",
      sfDeploy: "2px",
    };

    const defs: Record<string, string> = { ...baseDefs };
    for (const baseType of Object.keys(statusWidths)) {
      const dash =
        baseType === "gitFeatureMerge" ? ",stroke-dasharray:6 4" : "";
      for (const [statusSuffix, color] of Object.entries(statusColors)) {
        defs[`${baseType}${statusSuffix}`] =
          `stroke:${color},stroke-width:${statusWidths[baseType]}${dash},color:${color},opacity:1;`;
      }
    }
    return defs;
  }

  private indent(str: string, number: number): string {
    return " ".repeat(number) + str;
  }

  /**
   * Sanitize branch names for use as Mermaid node names.
   * Removes or replaces characters that can cause Mermaid parsing issues.
   */
  private sanitizeNodeName(branchName: string | undefined): string {
    if (!branchName) {
      return "unknown";
    }
    return branchName
      .replace(/[^a-zA-Z0-9_-]/g, "_") // Replace special chars with underscore
      .replace(/_{2,}/g, "_") // Replace multiple underscores with single
      .replace(/^_+|_+$/g, "") // Remove leading/trailing underscores
      .replace(/-+/g, "-"); // Replace multiple hyphens with single
  }
}
