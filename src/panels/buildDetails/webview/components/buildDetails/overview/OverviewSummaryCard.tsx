import type * as React from "react";
import { ResultBadge } from "../../../../../shared/webview/components/ResultBadge";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle
} from "../../../../../shared/webview/components/ui/card";
import { GaugeIcon } from "../../../../../shared/webview/icons";
import type { BuildDetailsTab } from "../../../hooks/useBuildDetailsTabs";
import { BuildDetailsMetaFields } from "../BuildDetailsMetaFields";
import { OverviewNavigation } from "./OverviewNavigation";

type OverviewSummaryCardProps = {
  resultLabel: string;
  resultClass: string;
  durationLabel: string;
  timestampLabel: string;
  hasPipelineStages: boolean;
  onNavigateTab: (tab: BuildDetailsTab) => void;
};

/**
 * Fallback for builds that report no tests, coverage, changes, artifacts, or
 * diagnostics, so the default tab is never blank and points somewhere useful.
 */
export function OverviewSummaryCard({
  resultLabel,
  resultClass,
  durationLabel,
  timestampLabel,
  hasPipelineStages,
  onNavigateTab
}: OverviewSummaryCardProps): React.JSX.Element {
  return (
    <Card>
      <CardHeader className="flex-row items-center justify-between gap-2 pb-3">
        <div className="flex items-center gap-2">
          <GaugeIcon className="h-4 w-4" />
          <CardTitle>Build summary</CardTitle>
        </div>
        <ResultBadge label={resultLabel} status={resultClass} />
      </CardHeader>
      <CardContent className="space-y-3 pb-4">
        <BuildDetailsMetaFields
          idSuffix="-overview"
          durationLabel={durationLabel}
          timestampLabel={timestampLabel}
          culpritsLabel=""
          className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground"
        />
        <p className="text-xs text-muted-foreground">
          This build reported no tests, coverage, changes, or artifacts.
        </p>
        <OverviewNavigation hasPipelineStages={hasPipelineStages} onNavigateTab={onNavigateTab} />
      </CardContent>
    </Card>
  );
}
