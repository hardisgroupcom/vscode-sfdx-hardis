/* eslint-disable */
// LWC: ignore parsing errors for import/export, handled by LWC compiler
// @ts-nocheck
// eslint-env es6

import { getInitials, getUserAvatarClass } from "s/avatarUtils";

/**
 * Rows of the lists drawn left of the DevOps Pipeline diagram: the feature branches or the
 * development orgs of one target branch. The diagram only reserves the box of a list
 * (BranchStrategyMermaidBuilder), its content is drawn here as DOM elements, so a title or a name
 * coming from the git provider is never read as HTML.
 *
 * Every element that does something carries data-list-action, and data-list-key when it is about one
 * Pull Request or one org: the click handler of the diagram reads them. Colors are in
 * resources/global-theme.css (.hardis-dlist).
 */

const SVG_NS = "http://www.w3.org/2000/svg";
const JOB_GLYPHS = {
  running: "⟳",
  pending: "…",
  success: "✓",
  failed: "✕",
  unknown: "?",
};

/**
 * Pull Requests of a list, in the order of its rows: the one of the checked out branch, then the
 * ones that need someone (failed job, merge conflicts), then the newest.
 * @param {object} group FeatureBranchGroup, its Pull Requests being newest first
 * @param {number} currentPrNumber Pull Request of the checked out branch
 * @returns {object[]} all the Pull Requests, only the first group.visibleCount have a row
 */
export function sortFeaturePullRequests(group, currentPrNumber) {
  const rank = (pr) => {
    if (currentPrNumber > 0 && pr.number === currentPrNumber) {
      return 0;
    }
    return jobStatusOf(pr) === "failed" || hasConflicts(pr) ? 1 : 2;
  };
  return [...(group.pullRequests || [])].sort((a, b) => rank(a) - rank(b));
}

/**
 * Page of the job the pill of a Pull Request stands for: the one in progress, else the one that
 * failed, else the latest.
 * @param {object} pr Pull Request
 * @returns {string} URL, "" when no job has one
 */
export function getActiveJobUrl(pr) {
  const jobs = (pr.jobs || []).filter((job) => job && job.webUrl);
  for (const status of ["running", "pending", "failed"]) {
    const job = jobs.find((candidate) => candidate.status === status);
    if (job) {
      return job.webUrl;
    }
  }
  return jobs.length > 0 ? jobs[0].webUrl : "";
}

/**
 * Draws the feature branches of a list.
 * @param {Element} node g.node of the diagram
 * @param {object} group FeatureBranchGroup
 * @param {object} options currentPrNumber, prLabel (Pull Requests, or Merge Requests on GitLab),
 *   and t(key, params) for the labels
 */
export function drawFeatureList(node, group, { currentPrNumber, prLabel, t }) {
  const list = createList(node);
  if (!list) {
    return;
  }
  const pullRequests = sortFeaturePullRequests(group, currentPrNumber);
  const total = pullRequests.length;
  const head = element("div", "hardis-dlist-head");
  const title = action("others", group.nodeName, "hardis-dlist-main");
  title.title = t("diagramListPullRequests", {
    prLabel,
    count: total,
    branch: group.targetBranch,
  });
  title.append(
    element("span", "hardis-glyph hardis-glyph-pull-request"),
    element("span", "hardis-dlist-branch", group.targetBranch),
    element("span", "hardis-dlist-count", String(total)),
  );
  head.append(title);
  for (const status of ["running", "failed"]) {
    const count = pullRequests.filter(
      (pr) => jobStatusOf(pr) === status,
    ).length;
    if (count > 0) {
      const sum = element("span", `hardis-dlist-sum hardis-dlist-${status}`);
      sum.title = jobStatusLabel(status, t);
      sum.append(
        element("span", `hardis-pill-dot hardis-status-${status}`),
        String(count),
      );
      head.append(sum);
    }
  }
  const conflicts = pullRequests.filter(hasConflicts).length;
  if (conflicts > 0) {
    const sum = conflictGlyph(t);
    sum.append(String(conflicts));
    head.append(sum);
  }
  list.append(head);

  const visible = pullRequests.slice(0, group.visibleCount);
  for (const pr of visible) {
    const isCurrent = currentPrNumber > 0 && pr.number === currentPrNumber;
    const row = element(
      "div",
      isCurrent ? "hardis-dlist-row current" : "hardis-dlist-row",
    );
    const main = action("pullRequest", String(pr.number), "hardis-dlist-main");
    main.title = [
      `#${pr.number} ${pr.title || ""}`,
      `${pr.sourceBranch || ""} → ${group.targetBranch}`,
      pr.authorLabel || "",
      isCurrent ? t("diagramListCurrentBranch") : "",
    ]
      .filter(Boolean)
      .join("\n");
    main.append(
      element("span", "hardis-dlist-number", `#${pr.number}`),
      element("span", "hardis-dlist-name", pr.title || pr.sourceBranch || ""),
    );
    if (hasConflicts(pr)) {
      main.append(conflictGlyph(t));
    }
    main.append(avatar(pr));
    row.append(jobPill(pr, t), main);
    list.append(row);
  }
  if (visible.length < total) {
    const more = action("others", group.nodeName, "hardis-dlist-more");
    more.textContent = t("diagramListSeeOthers", {
      count: total - visible.length,
    });
    list.append(more);
  }
}

/**
 * Draws the development orgs of a list.
 * @param {Element} node g.node of the diagram
 * @param {object} group DevOrgGroup
 * @param {object[]} devOrgs DevOrgView of the group, in the order of the rows
 * @param {object} options t(key, params) for the labels
 */
export function drawDevOrgList(node, group, devOrgs, { t }) {
  const list = createList(node);
  if (!list) {
    return;
  }
  // The look of the orgs at the right of the diagram
  list.classList.add("orgs");
  const head = element("div", "hardis-dlist-head");
  const title = element("span", "hardis-dlist-main");
  title.append(
    element("span", "hardis-glyph hardis-glyph-cloud"),
    element("span", "hardis-dlist-branch", group.targetBranch),
    element("span", "hardis-dlist-count", String(devOrgs.length)),
  );
  const add = action("addDevOrg", group.nodeName, "hardis-dlist-add");
  add.textContent = "+";
  add.title = t("devOrgAddNodeTitle", { branch: group.targetBranch });
  add.setAttribute("aria-label", add.title);
  head.append(title, add);
  list.append(head);

  for (const devOrg of devOrgs) {
    const row = element(
      "div",
      devOrg.stale ? "hardis-dlist-row stale" : "hardis-dlist-row",
    );
    const main = action("devOrg", devOrg.nodeName, "hardis-dlist-main");
    const tags = devOrg.tags || [];
    const owner = devOrg.owner?.name || devOrg.owner?.email || "";
    const notes = [];
    if (devOrg.orgType === "scratch") {
      notes.push(t("devOrgTypeScratch"));
    }
    if (devOrg.stale) {
      notes.push(t("devOrgStaleBadgeShort"));
    }
    main.title = [
      devOrg.name,
      owner ? `${t("devOrgOwner")}: ${owner}` : "",
      tags.join(", "),
      notes.join(", "),
    ]
      .filter(Boolean)
      .join("\n");
    main.append(
      element("span", cloudClass(devOrg)),
      element(
        "span",
        devOrg.isDefault ? "hardis-dlist-name starred" : "hardis-dlist-name",
        devOrg.name,
      ),
    );
    if (devOrg.isDefault) {
      const star = element("span", "hardis-dlist-star", "★");
      star.title = t("devOrgDefaultTitle", { branch: devOrg.targetBranch });
      main.append(star);
    }
    if (tags.length > 0) {
      main.append(element("span", "hardis-chip hardis-dev-org-tag", tags[0]));
    }
    if (tags.length > 1) {
      main.append(element("span", "hardis-dlist-note", `+${tags.length - 1}`));
    }
    if (notes.length > 0) {
      main.append(element("span", "hardis-dlist-note", notes.join(", ")));
    }
    row.append(main);
    const status = behindStatus(devOrg, t);
    if (status) {
      row.append(status);
    }
    list.append(row);
  }
}

// The list covers the whole box of its node: a foreignObject of the size of its rectangle
function createList(node) {
  const frame = node.querySelector("rect");
  const width = Number(frame?.getAttribute("width"));
  const height = Number(frame?.getAttribute("height"));
  if (!width || !height) {
    return null;
  }
  const holder = document.createElementNS(SVG_NS, "foreignObject");
  holder.setAttribute("x", frame.getAttribute("x"));
  holder.setAttribute("y", frame.getAttribute("y"));
  holder.setAttribute("width", String(width));
  holder.setAttribute("height", String(height));
  const list = element("div", "hardis-dlist");
  holder.append(list);
  node.append(holder);
  return list;
}

// Orange chip of the Pull Requests to backpromote, a check when the org has them all, nothing when
// they are not known yet
function behindStatus(devOrg, t) {
  if (!devOrg.behind) {
    return null;
  }
  const count = devOrg.behind.count || 0;
  if (count === 0) {
    const check = element(
      "span",
      "hardis-pill hardis-chip hardis-status-success",
      JOB_GLYPHS.success,
    );
    check.title = t("devOrgUpToDate", { branch: devOrg.targetBranch });
    return check;
  }
  const countText = `${count}${devOrg.behind.cutOff ? "+" : ""}`;
  const chip = action(
    "backpromote",
    devOrg.nodeName,
    "hardis-pill hardis-chip hardis-status-pending hardis-chip-backpromote",
  );
  chip.textContent =
    countText === "1"
      ? t("devOrgBehindChipOne")
      : t("devOrgBehindChip", { count: countText });
  chip.title = t("devOrgBehindChipTitle", {
    count: countText,
    branch: devOrg.targetBranch,
  });
  return chip;
}

// Status of the jobs of a Pull Request. It moves while a job is active, and opens that job.
function jobPill(pr, t) {
  const status = jobStatusOf(pr);
  const classes = `hardis-pill hardis-chip hardis-dlist-job hardis-status-${status}`;
  const label = jobStatusLabel(status, t);
  if (!getActiveJobUrl(pr)) {
    const pill = element("span", classes, JOB_GLYPHS[status]);
    pill.title = label;
    return pill;
  }
  const pill = action("job", String(pr.number), classes);
  pill.textContent = JOB_GLYPHS[status];
  pill.title = t("diagramListOpenJob", { status: label });
  pill.setAttribute("aria-label", pill.title);
  return pill;
}

function conflictGlyph(t) {
  const glyph = element("span", "hardis-dlist-sum hardis-dlist-failed", "⚠");
  glyph.title = t("legendMergeConflicts");
  return glyph;
}

// Blue for a sandbox, teal for a scratch org, a dashed outline for an org nobody used for a while
function cloudClass(devOrg) {
  if (devOrg.stale) {
    return "hardis-glyph hardis-glyph-cloud-off";
  }
  return devOrg.orgType === "scratch"
    ? "hardis-glyph hardis-glyph-cloud scratch"
    : "hardis-glyph hardis-glyph-cloud";
}

function avatar(pr) {
  const created = element(
    "span",
    getUserAvatarClass(
      pr.authorLabel,
      pr.authorPictureUrl,
      "git",
      pr.author?.name,
    ),
  );
  created.setAttribute("data-initials", getInitials(pr.authorLabel) || "?");
  return created;
}

function action(name, key, className) {
  const button = element("button", className);
  button.type = "button";
  button.setAttribute("data-list-action", name);
  button.setAttribute("data-list-key", key);
  return button;
}

function element(tag, className, text) {
  const created = document.createElement(tag);
  created.className = className;
  if (text !== undefined) {
    created.textContent = text;
  }
  return created;
}

function jobStatusOf(pr) {
  return JOB_GLYPHS[pr.jobsStatus] ? pr.jobsStatus : "unknown";
}

function jobStatusLabel(status, t) {
  return t(`jobStatus${status.charAt(0).toUpperCase()}${status.slice(1)}`);
}

function hasConflicts(pr) {
  return pr.mergeStatus === "conflicts";
}
