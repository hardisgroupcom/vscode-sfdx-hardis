/*
Where the branches of the DevOps Pipeline diagram go: which one is drawn above the other, and how
far the lists of the left column are from the branch they point to. Mermaid (dagre) decides the
positions from the order of the declarations and from the length of the links: both are computed
here. No vscode import, so it runs in the unit tests as is.
*/

export interface DiagramBranchLink {
  source: string;
  target: string;
}

export interface DiagramLayout {
  // Every branch, top to bottom
  order: string[];
  // Number of columns between the left edge of the diagram and each branch: 0 for the first column
  columns: Map<string, number>;
  // Branches no other branch flows into
  starts: string[];
}

/**
 * Layout of the branches of the diagram. The branches that merge into the same one are ordered by
 * the number of branches that flow into them, directly or not: the more there are, the lower the
 * branch. With as many, the order received is kept.
 */
export function computeDiagramLayout(
  branches: string[],
  links: DiagramBranchLink[],
): DiagramLayout {
  const known = links.filter(
    (link) =>
      link.source !== link.target &&
      branches.includes(link.source) &&
      branches.includes(link.target),
  );
  const sourcesOf = (branch: string) =>
    branches.filter((candidate) =>
      known.some((link) => link.source === candidate && link.target === branch),
    );
  const upstreamCounts = new Map(
    branches.map((branch) => [branch, countUpstream(branch, sourcesOf)]),
  );

  const order: string[] = [];
  const visit = (branch: string) => {
    if (order.includes(branch)) {
      return;
    }
    order.push(branch);
    const sources = sourcesOf(branch);
    sources
      .sort(
        (a, b) =>
          (upstreamCounts.get(a) || 0) - (upstreamCounts.get(b) || 0) ||
          branches.indexOf(a) - branches.indexOf(b),
      )
      .forEach(visit);
  };
  // From the branches that merge nowhere (production), then whatever a loop left out
  branches
    .filter((branch) => !known.some((link) => link.source === branch))
    .forEach(visit);
  branches.forEach(visit);

  const distances = new Map(
    branches.map((branch) => [branch, distanceToEnd(branch, known, [])]),
  );
  const longest = Math.max(0, ...distances.values());
  return {
    order,
    columns: new Map(
      branches.map((branch) => [
        branch,
        longest - (distances.get(branch) || 0),
      ]),
    ),
    starts: branches.filter((branch) => sourcesOf(branch).length === 0),
  };
}

function countUpstream(
  branch: string,
  sourcesOf: (branch: string) => string[],
): number {
  const seen = new Set<string>([branch]);
  const toVisit = [branch];
  while (toVisit.length > 0) {
    for (const source of sourcesOf(toVisit.pop() as string)) {
      if (!seen.has(source)) {
        seen.add(source);
        toVisit.push(source);
      }
    }
  }
  return seen.size - 1;
}

// Number of merges of the longest way from a branch to the end of the pipeline. A loop in the
// merge targets stops at the first branch met twice.
function distanceToEnd(
  branch: string,
  links: DiagramBranchLink[],
  path: string[],
): number {
  const targets = links
    .filter(
      (link) => link.source === branch && !path.includes(link.target as string),
    )
    .map((link) => link.target);
  if (targets.length === 0) {
    return 0;
  }
  return (
    1 +
    Math.max(
      ...targets.map((target) =>
        distanceToEnd(target, links, [...path, branch]),
      ),
    )
  );
}
