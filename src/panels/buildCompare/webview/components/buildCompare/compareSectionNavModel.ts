import type {
  BuildCompareStageDiffItem,
  BuildCompareViewModel,
  CompareSectionStatus
} from "../../../shared/BuildCompareContracts";
import type { BuildCompareSectionId } from "../../../shared/BuildComparePanelWebviewState";
import { CHANGESETS_EMPTY_LABEL } from "./shared/sectionStatusBadge";
import { isNewUnsuccessfulStage, isStageStatusRegression } from "./stageDiffModel";

export type CompareNavTone = "failure" | "neutral" | "muted";

export interface CompareSectionNavChip {
  /** Short visible status, e.g. "2 new failures" or "no data". */
  text: string;
  tone: CompareNavTone;
}

export const COMPARE_SECTION_TITLES: Record<BuildCompareSectionId, string> = {
  tests: "Tests",
  parameters: "Parameters",
  source: "Source Changes",
  changesets: "Jenkins Changelog",
  stages: "Stages",
  console: "Console"
};

/** Same words as the section status badges (sectionStatusBadge.ts), shortened. */
const STATUS_CHIPS: Record<Exclude<CompareSectionStatus, "available">, CompareSectionNavChip> = {
  loading: { text: "loading", tone: "muted" },
  unavailable: { text: "no data", tone: "muted" },
  error: { text: "error", tone: "failure" },
  tooLarge: { text: "too large", tone: "muted" },
  identical: { text: "identical", tone: "neutral" },
  empty: { text: "no changes", tone: "neutral" }
};

function plural(count: number, singular: string, pluralForm = `${singular}s`): string {
  return `${count} ${count === 1 ? singular : pluralForm}`;
}

function resolveTestsChip(tests: BuildCompareViewModel["tests"]): CompareSectionNavChip {
  if (tests.newFailures.length > 0) {
    return { text: plural(tests.newFailures.length, "new failure"), tone: "failure" };
  }
  if (tests.stillFailing.length > 0) {
    return { text: `${tests.stillFailing.length} still failing`, tone: "failure" };
  }
  if (tests.newPasses.length > 0) {
    return { text: `${tests.newPasses.length} newly passing`, tone: "neutral" };
  }
  const otherCount =
    tests.addedTests.length + tests.removedTests.length + tests.otherChanges.length;
  if (otherCount > 0) {
    return { text: plural(otherCount, "change"), tone: "neutral" };
  }
  return { text: `${tests.ambiguousTests.length} ambiguous`, tone: "neutral" };
}

function hasStageChange(item: BuildCompareStageDiffItem): boolean {
  return (
    item.changeType !== "matched" ||
    item.baselineStatusClass !== item.targetStatusClass ||
    (item.deltaSignificant === true && item.deltaDirection === "faster")
  );
}

function countStageChanges(items: BuildCompareStageDiffItem[]) {
  let regressed = 0;
  let newUnsuccessful = 0;
  let slower = 0;
  let changed = 0;
  let ambiguous = 0;
  for (const item of items) {
    if (isStageStatusRegression(item)) regressed++;
    if (isNewUnsuccessfulStage(item)) newUnsuccessful++;
    if (item.deltaSignificant && item.deltaDirection === "slower") slower++;
    if (item.ambiguous) {
      ambiguous++;
    } else if (hasStageChange(item)) {
      changed++;
    }
  }
  return { regressed, newUnsuccessful, slower, changed, ambiguous };
}

function resolveStagesChip(stages: BuildCompareViewModel["stages"]): CompareSectionNavChip {
  const { regressed, newUnsuccessful, slower, changed, ambiguous } = countStageChanges(
    stages.items
  );
  if (regressed > 0 || newUnsuccessful > 0) {
    const parts = [
      regressed > 0 ? `${regressed} regressed` : undefined,
      newUnsuccessful > 0 ? `${newUnsuccessful} new failing` : undefined
    ];
    return { text: parts.filter(Boolean).join(", "), tone: "failure" };
  }
  if (slower > 0) {
    return { text: `${slower} slower`, tone: "failure" };
  }
  if (changed) return { text: plural(changed, "change"), tone: "neutral" };
  return { text: ambiguous ? `${ambiguous} ambiguous` : "no changes", tone: "neutral" };
}

/**
 * Jenkins records each build's own commits (since the build before it), so the
 * two sides are listed separately rather than summed into one misleading total.
 */
function resolveChangesetsChip(
  changesets: BuildCompareViewModel["changesets"]
): CompareSectionNavChip {
  const sides = [
    [changesets.baselineItems.length, "baseline"],
    [changesets.targetItems.length, "target"]
  ] as const;
  return {
    text: sides
      .filter(([count]) => count > 0)
      .map(([count, side]) => `${count} in ${side}`)
      .join(", "),
    tone: "neutral"
  };
}

/** Visible per-section status for the jump nav; color only reinforces the text. */
export function resolveCompareSectionNavChip(
  id: BuildCompareSectionId,
  model: BuildCompareViewModel
): CompareSectionNavChip {
  const section = model[id];
  if (id === "changesets" && section.status === "empty") {
    return { text: CHANGESETS_EMPTY_LABEL.toLowerCase(), tone: "neutral" };
  }
  if (section.status !== "available") {
    return STATUS_CHIPS[section.status];
  }
  switch (id) {
    case "tests":
      return resolveTestsChip(model.tests);
    case "parameters": {
      const { items } = model.parameters;
      const skipped = items.filter((item) => item.changeType === "notCompared").length;
      const changed = items.length - skipped;
      const parts = [changed > 0 && `${changed} changed`, skipped > 0 && `${skipped} not compared`];
      return { text: parts.filter(Boolean).join(", "), tone: "neutral" };
    }
    case "source": {
      const { fileCount, commitCount, selectedId } = model.source;
      if (!selectedId) return { text: "select repository", tone: "muted" };
      if (fileCount !== undefined && (fileCount > 0 || !commitCount))
        return { text: plural(fileCount, "file"), tone: "neutral" };
      return {
        text: commitCount !== undefined ? plural(commitCount, "commit") : "partial",
        tone: "neutral"
      };
    }
    case "changesets":
      return resolveChangesetsChip(model.changesets);
    case "stages":
      return resolveStagesChip(model.stages);
    case "console":
      return { text: "diverges", tone: "neutral" };
  }
}
