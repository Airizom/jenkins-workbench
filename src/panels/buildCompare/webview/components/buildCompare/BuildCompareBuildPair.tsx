import type { BuildCompareBuildViewModel } from "../../../shared/BuildCompareContracts";
import { BuildCard } from "./BuildCard";
import { haveDifferentJobs } from "./buildIdentity";

export function BuildCompareBuildPair({
  baseline,
  target,
  busy,
  onOpenDetails
}: {
  baseline: BuildCompareBuildViewModel;
  target: BuildCompareBuildViewModel;
  busy: boolean;
  onOpenDetails: (side: "baseline" | "target") => void;
}) {
  const showJob = haveDifferentJobs(baseline, target);
  return (
    <section aria-label="Compared builds" className="grid gap-4 sm:grid-cols-2">
      <BuildCard
        build={baseline}
        side="baseline"
        showJob={showJob}
        busy={busy}
        onOpenDetails={onOpenDetails}
      />
      <BuildCard
        build={target}
        side="target"
        showJob={showJob}
        busy={busy}
        onOpenDetails={onOpenDetails}
      />
    </section>
  );
}
