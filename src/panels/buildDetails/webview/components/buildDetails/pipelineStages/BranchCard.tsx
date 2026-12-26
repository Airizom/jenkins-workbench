import * as React from "react";
import { getResultBadgeClass } from "../../../../../shared/webview/components/resultBadgeClass";
import { Button } from "../../../../../shared/webview/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger
} from "../../../../../shared/webview/components/ui/collapsible";
import { ChevronDownIcon, TerminalIcon } from "../../../../../shared/webview/icons";
import { cn } from "../../../../../shared/webview/lib/utils";
import type {
  PipelineLogTargetViewModel,
  PipelineStageViewModel
} from "../../../../shared/BuildDetailsContracts";
import { EmptyStepsMessage } from "./EmptyStepsMessage";
import { getStageIcon } from "./PipelineStageIcons";
import { formatStatusText } from "./pipelineStagesUtils";
import { StepsList } from "./StepsList";

const { useState } = React;
export function BranchCard({
  branch,
  expandedPath,
  showAll,
  onSelectPipelineLog
}: {
  branch: PipelineStageViewModel;
  expandedPath?: PipelineStageViewModel[];
  showAll: boolean;
  onSelectPipelineLog?: (target: PipelineLogTargetViewModel) => void;
}) {
  const [expanded, setExpanded] = useState(() => expandedPath?.includes(branch) ?? false);
  const hasBranches = branch.parallelBranches.length > 0;
  const hasDirectSteps = branch.stepsAll.length > 0;
  const steps = showAll ? branch.stepsAll : branch.stepsFailedOnly;
  const branchIcon = getStageIcon(branch.statusClass);
  const statusClass = getResultBadgeClass(branch.statusClass);
  const branchTarget = branch.logTarget;
  const branchName = branch.name || "Branch";
  const branchLogLabel = `Open log for ${branch.name.trim() || "branch"}`;

  return (
    <Collapsible
      data-stage-key={branch.key}
      open={expanded}
      onOpenChange={setExpanded}
      className="group/branch"
    >
      <div className="border-l-2 border-border transition-colors group-data-[state=open]/branch:border-border-strong">
        <div className="flex items-center gap-1.5 px-2.5 py-2 hover:bg-accent-soft">
          <CollapsibleTrigger asChild>
            <button
              type="button"
              className="flex min-w-0 flex-1 items-center justify-between gap-2 text-left"
            >
              <div className="flex min-w-0 items-center gap-1.5">
                <div
                  aria-hidden="true"
                  className={cn(
                    "flex h-5 w-5 shrink-0 items-center justify-center rounded-full border text-[9px]",
                    statusClass
                  )}
                >
                  {branchIcon}
                </div>
                <span className="truncate text-caption font-medium" title={branchName}>
                  {branchName}
                </span>
                <span className="sr-only">, {formatStatusText(branch.statusLabel)}</span>
              </div>
              <div className="flex shrink-0 items-center gap-1.5 text-caption text-muted-foreground">
                <span>{branch.durationLabel}</span>
                <ChevronDownIcon
                  className={cn(
                    "h-3.5 w-3.5 -rotate-90 text-muted-foreground transition-transform duration-200",
                    "group-data-[state=open]/branch:rotate-0 group-data-[state=open]/branch:text-foreground"
                  )}
                />
              </div>
            </button>
          </CollapsibleTrigger>
          {branchTarget && onSelectPipelineLog ? (
            <Button
              variant="ghost"
              size="icon"
              aria-label={branchLogLabel}
              className="h-5 w-5 shrink-0"
              onClick={() => onSelectPipelineLog(branchTarget)}
            >
              <TerminalIcon className="h-3 w-3" />
            </Button>
          ) : null}
        </div>
        {hasDirectSteps || hasBranches ? (
          <CollapsibleContent className="space-y-2 border-t border-border px-2.5 pb-2 pt-1.5">
            {hasBranches ? (
              <div className="space-y-2">
                {branch.parallelBranches.map((nestedBranch) => (
                  <BranchCard
                    key={nestedBranch.key}
                    branch={nestedBranch}
                    expandedPath={expandedPath}
                    showAll={showAll}
                    onSelectPipelineLog={onSelectPipelineLog}
                  />
                ))}
              </div>
            ) : null}
            {hasDirectSteps ? (
              steps.length > 0 ? (
                <StepsList steps={steps} compact onSelectPipelineLog={onSelectPipelineLog} />
              ) : (
                <EmptyStepsMessage showAll={showAll} />
              )
            ) : null}
          </CollapsibleContent>
        ) : null}
      </div>
    </Collapsible>
  );
}
