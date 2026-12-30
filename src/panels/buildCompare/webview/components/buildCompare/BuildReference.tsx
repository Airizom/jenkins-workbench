import { cn } from "../../../../shared/webview/lib/utils";
import type { BuildCompareBuildViewModel } from "../../../shared/BuildCompareContracts";

export function BuildReference({
  build,
  showJob,
  variant = "header"
}: {
  build: BuildCompareBuildViewModel;
  showJob: boolean;
  variant?: "header" | "card";
}) {
  const card = variant === "card";
  const jobName = showJob ? build.jobDisplayName : undefined;
  return (
    // Only a visible job name may shrink (wrapping on narrow panels); "#N" is never clipped.
    <span
      className={cn(
        "flex max-w-full items-baseline",
        card ? "gap-1.5 text-sm font-semibold" : "gap-1",
        jobName ? "min-w-0" : "shrink-0"
      )}
      title={build.displayName}
    >
      <span
        className={cn(
          "shrink-0 font-medium text-muted-foreground",
          card ? "text-xs" : "text-caption"
        )}
      >
        {build.roleLabel}
      </span>
      {jobName ? (
        <span className={cn("min-w-0 [overflow-wrap:anywhere]", !card && "font-normal")}>
          {jobName}
        </span>
      ) : null}
      <span className="shrink-0 tabular-nums">{build.buildNumberLabel}</span>
    </span>
  );
}
