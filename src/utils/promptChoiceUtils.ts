/**
 * Marks as selected the choice a single choice question proposes, so the panel and the QuickPick
 * read the same one. sfdx-hardis gives it as a value or as the index of a choice: a yes/no
 * question is a list whose initial is 1 when it proposes No.
 */
export function markProposedChoice(prompt: any): void {
  if (prompt?.type !== "select" || !Array.isArray(prompt.choices)) {
    return;
  }
  if (prompt.choices.some((choice: any) => choice?.selected === true)) {
    return;
  }
  const proposed =
    findProposedChoice(prompt.choices, prompt.default) ??
    findProposedChoice(prompt.choices, prompt.initial);
  if (proposed) {
    proposed.selected = true;
  }
}

/** Same rule as resolveDefaultChoiceValue of sfdx-hardis: a value first, then an index */
function findProposedChoice(choices: any[], proposed: unknown): any {
  if (proposed === undefined || proposed === null) {
    return undefined;
  }
  const byValue = choices.find((choice) => choice?.value === proposed);
  if (byValue) {
    return byValue;
  }
  return typeof proposed === "number" ? choices[proposed] : undefined;
}
