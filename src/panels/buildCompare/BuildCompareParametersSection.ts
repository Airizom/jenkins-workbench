import { formatNumber } from "../../formatters/DisplayFormatters";
import type { JenkinsBuildDetails } from "../../jenkins/types";
import { formatBuildParameterValue } from "../../shared/build/BuildParameterFormatting";
import type {
  BuildParameterHistory,
  ParameterVetoes
} from "../../shared/build/BuildParameterHistory";
import type {
  BuildParameterRedactionOptions,
  InspectionDefinitions,
  ProtectedBuildParameter
} from "../../shared/build/BuildParameterProtection";
import { protectBuildParameters } from "../../shared/build/BuildParameterProtection";
import { forEachKeyedDiff } from "./BuildCompareDiff";
import type {
  BuildCompareParameterDiffItem,
  BuildCompareParametersSectionViewModel
} from "./shared/BuildCompareContracts";

// The controller owns the displayed pair until another update is delivered.
// Keep names and policy only, so queued messages can be checked again.
export class BuildCompareParameterSession {
  private readonly reservations: ReturnType<BuildParameterHistory["retain"]>[] = [];
  readonly invalidations = new Set<AbortSignal>();
  readonly comparedNames = new Set<string>();
  private policy?: string;

  constructor(private readonly currentPolicy?: () => BuildParameterRedactionOptions) {}

  retain(reservation: ReturnType<BuildParameterHistory["retain"]>) {
    this.reservations.push(reservation);
    return reservation.names;
  }

  capture(policy: BuildParameterRedactionOptions) {
    this.policy = JSON.stringify(policy);
  }

  check(model: { parameters: BuildCompareParametersSectionViewModel }) {
    const stale =
      (this.comparedNames.size > 0 && [...this.invalidations].some((signal) => signal.aborted)) ||
      (this.currentPolicy && JSON.stringify(this.currentPolicy()) !== this.policy) ||
      this.reservations.some(({ names }) =>
        [...this.comparedNames].some((name) => names.has(name))
      );
    if (stale) {
      model.parameters = {
        status: "unavailable",
        summaryLabel: "Parameter protection changed. Refresh the comparison.",
        items: [],
        unchangedCount: 0
      };
    }
  }

  dispose() {
    for (const reservation of this.reservations.splice(0)) reservation.release();
  }
}

interface ParameterSide {
  actions: JenkinsBuildDetails["actions"];
  definitions: InspectionDefinitions;
  protectedNames: ParameterVetoes;
}

function displayValue(row: ProtectedBuildParameter) {
  if (row.status === "masked") return row.replacement;
  if (row.status === "unavailable") return undefined;
  return formatBuildParameterValue(row.value);
}

export function buildParametersSection(
  baseline: ParameterSide,
  target: ParameterSide,
  options: BuildParameterRedactionOptions,
  session: BuildCompareParameterSession
): BuildCompareParametersSectionViewModel {
  session.capture(options);
  const inspect = (side: ParameterSide) => {
    const { rows, complete, invalidation } = protectBuildParameters(
      side.actions,
      side.definitions,
      options,
      side.protectedNames
    );
    if (invalidation) session.invalidations.add(invalidation);
    return { parameters: new Map(rows.map((row) => [row.name, row])), complete };
  };
  const left = inspect(baseline);
  const right = inspect(target);
  const complete = left.complete && right.complete;
  const items: BuildCompareParameterDiffItem[] = [];
  let unchangedCount = 0;
  let skipped = 0;

  function oneSide(name: string, row: ProtectedBuildParameter, added: boolean) {
    const peer = added ? baseline : target;
    const confirmed = added ? left.complete : right.complete;
    const value =
      !confirmed || peer.protectedNames.has(name) ? options.maskValue : displayValue(row);
    if (!confirmed) skipped++;
    else if (row.status === "visible" && !peer.protectedNames.has(name))
      session.comparedNames.add(name);
    items.push({
      name,
      changeType: confirmed ? (added ? "added" : "removed") : "notCompared",
      ...(added ? { targetValue: value } : { baselineValue: value })
    });
  }
  forEachKeyedDiff(left.parameters, right.parameters, {
    onAdded: (name, row) => oneSide(name, row, true),
    onRemoved: (name, row) => oneSide(name, row, false),
    onBoth: (name, a, b) => {
      if (a.status === "masked" || b.status === "masked") {
        skipped++;
        items.push({
          name,
          changeType: "notCompared",
          baselineValue: options.maskValue,
          targetValue: options.maskValue
        });
        return;
      }
      if (a.status === "unavailable" || b.status === "unavailable") {
        skipped++;
        items.push({ name, changeType: "notCompared" });
        return;
      }
      session.comparedNames.add(name);
      // Preserve scalar types and list boundaries when comparing safe values.
      if (JSON.stringify(a.value) === JSON.stringify(b.value)) {
        unchangedCount++;
        return;
      }
      items.push({
        name,
        changeType: "changed",
        baselineValue: displayValue(a),
        targetValue: displayValue(b)
      });
    }
  });

  const changed = items.length - skipped;
  const counts = [];
  if (changed) counts.push(`${formatNumber(changed)} changed parameter${changed === 1 ? "" : "s"}`);
  if (skipped) counts.push(`${formatNumber(skipped)} not compared`);
  const detail = [];
  if (unchangedCount)
    detail.push(
      `${formatNumber(unchangedCount)} parameter${unchangedCount === 1 ? "" : "s"} matched across both builds.`
    );
  if (!complete) detail.push("Jenkins returned incomplete parameter data.");
  return {
    status: items.length ? "available" : complete ? "empty" : "unavailable",
    summaryLabel:
      counts.join(", ") ||
      (complete ? "No parameter differences" : "Parameter comparison unavailable"),
    detail: detail.join(" ") || undefined,
    items,
    unchangedCount
  };
}
