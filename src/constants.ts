const showBanner = false;
// Pinned when the published `latest` @salesforce/cli is broken. 2.150.6 ships a
// broken `sf plugins` command, which makes the extension unable to detect the
// installed plugins: pin the version published as `latest-rc` at the time until
// `latest` catches up. The pin is a FLOOR, not an exact target (see
// resolveRecommendedSfCliVersion): as soon as npm `latest` is >= this version,
// npm `latest` wins again and this constant can be reset to null.
export const RECOMMENDED_SFDX_CLI_VERSION: string | null = "2.151.6";
export const NODE_JS_MINIMUM_VERSION = 24.0;
// Pre-release identifiers are ignored when comparing, so 8.0.0-beta.x satisfies it
// 8.28.0: the release that reads the aiLlm* settings written by the Documentation Workbench, and
// that sends a Microsoft session token as a Bearer token for Azure Boards attachments too
// 8.32.0: the default org and the tags of the development orgs (hardis:project:dev-org:register)
// 8.34.0: accepts the token of a browser login of the GitLab CLI
export const RECOMMENDED_MINIMAL_SFDX_HARDIS_VERSION: string = "8.34.0";
export const BANNER_IMAGE_URL = showBanner
  ? "https://raw.githubusercontent.com/hardisgroupcom/sfdx-hardis/refs/heads/main/docs/assets/images/cloudity-banner.png"
  : false;
export const DOCSITE_URL = "https://sfdx-hardis.cloudity.com";
export const EXTENSION_REPOSITORY_URL =
  "https://github.com/hardisgroupcom/vscode-sfdx-hardis";
export const EXTENSION_CHANGELOG_URL =
  EXTENSION_REPOSITORY_URL + "/blob/main/CHANGELOG.md";
// "What's new" page presenting the current major version to end users
export const WHATS_NEW_URL = DOCSITE_URL + "/sfdx-hardis-v8/";
// User guide of each panel on the documentation site, opened by the panel's
// Documentation button (LWC message "openPanelDoc", keyed by the panel lwcId)
export const PANEL_DOC_URLS: Record<string, string> = {
  "s-welcome": DOCSITE_URL + "/vscode-extension-welcome/",
  "s-pipeline": DOCSITE_URL + "/vscode-extension-devops-pipeline/",
  "s-org-monitoring": DOCSITE_URL + "/vscode-extension-org-monitoring/",
  "s-org-manager": DOCSITE_URL + "/vscode-extension-orgs-manager/",
  "s-metadata-retriever": DOCSITE_URL + "/vscode-extension-metadata-retriever/",
  "s-metadata-dependencies":
    DOCSITE_URL + "/vscode-extension-metadata-dependencies/",
  "s-data-workbench": DOCSITE_URL + "/vscode-extension-data-workbench/",
  "s-files-workbench": DOCSITE_URL + "/vscode-extension-files-workbench/",
  "s-dora-metrics": DOCSITE_URL + "/hardis/doc/salesforce-devops-dora-report/",
  "s-scratch-org-pool":
    DOCSITE_URL + "/salesforce-devops-setup-scratch-org-pool/",
  "s-org-init": DOCSITE_URL + "/salesforce-devops-org-initialization/",
  "s-replacement-rules":
    DOCSITE_URL + "/salesforce-devops-config-replacement-rules/",
};
export const SFDX_HARDIS_REPOSITORY_URL =
  "https://github.com/hardisgroupcom/sfdx-hardis";
export const EXTENSION_MARKETPLACE_URL =
  "https://marketplace.visualstudio.com/items?itemName=NicolasVuillamy.vscode-sfdx-hardis&ssr=false#review-details";
// Marketplace page of the extension, without the anchor sending to the reviews
export const EXTENSION_MARKETPLACE_ITEM_URL =
  "https://marketplace.visualstudio.com/items?itemName=NicolasVuillamy.vscode-sfdx-hardis";
export const EXTENSION_OPENVSX_URL =
  "https://open-vsx.org/extension/NicolasVuillamy/vscode-sfdx-hardis/reviews";
// The free sfdx-hardis training course, linked from the Welcome page
export const TRAINING_URL = "https://sfdx-hardis-training.cloudity.com/";
export const WEBSITE_URL = "https://www.cloudity.com?ref=sfdxhardis";
export const WEBSITE_CONTACT_URL =
  "https://cloudity.com/contact-us/?ref=sfdxhardis";
export const WEBSITE_CONTACT_FORM_URL = "https://cloudity.com/contact-us/";
