import type * as React from "react";
import { Button } from "../../../../../shared/webview/components/ui/button";
import { TerminalIcon, WorkflowIcon } from "../../../../../shared/webview/icons";
import type { BuildDetailsTab } from "../../../hooks/useBuildDetailsTabs";

type OverviewNavigationProps = {
  hasPipelineStages: boolean;
  onNavigateTab: (tab: BuildDetailsTab) => void;
};

export function OverviewNavigation({
  hasPipelineStages,
  onNavigateTab
}: OverviewNavigationProps): React.JSX.Element {
  return (
    <div className="flex flex-wrap gap-2">
      <Button variant="secondary" size="sm" onClick={() => onNavigateTab("console")}>
        <TerminalIcon className="h-3.5 w-3.5" />
        View console
      </Button>
      {hasPipelineStages ? (
        <Button variant="secondary" size="sm" onClick={() => onNavigateTab("pipeline")}>
          <WorkflowIcon className="h-3.5 w-3.5" />
          View pipeline
        </Button>
      ) : null}
    </div>
  );
}
