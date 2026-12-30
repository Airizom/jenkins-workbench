import { Button } from "../../../../../shared/webview/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger
} from "../../../../../shared/webview/components/ui/tooltip";
import { TerminalIcon } from "../../../../../shared/webview/icons";
import { resolveBuildResultStyle } from "../../../../../shared/webview/lib/statusStyles";
import { cn } from "../../../../../shared/webview/lib/utils";
import type {
  PipelineLogTargetViewModel,
  PipelineStageViewModel
} from "../../../../shared/BuildDetailsContracts";
import { EmptyStepsMessage } from "./EmptyStepsMessage";
import { getStageIcon } from "./PipelineStageIcons";
import { formatStatusText } from "./pipelineStagesUtils";
export function StepsList({
  stage,
  showAll,
  compact = false,
  onSelectPipelineLog
}: {
  stage: Pick<PipelineStageViewModel, "stepsAll" | "stepsFailedOnly">;
  showAll: boolean;
  compact?: boolean;
  onSelectPipelineLog?: (target: PipelineLogTargetViewModel) => void;
}) {
  const steps = showAll ? stage.stepsAll : stage.stepsFailedOnly;
  if (steps.length === 0) {
    return <EmptyStepsMessage showAll={showAll} />;
  }

  return (
    <ul className="list-none m-0 p-0 divide-y divide-border">
      {steps.map((step) => {
        const logTarget = step.logTarget;
        const stepName = step.name || "Step";
        return (
          <li
            className={cn(
              "flex items-center justify-between gap-1.5",
              compact ? "px-2 py-1" : "px-2.5 py-1.5"
            )}
            key={step.key}
          >
            <div className="flex items-center gap-1.5 min-w-0">
              <div
                aria-hidden="true"
                className={cn(
                  "flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-full border text-micro",
                  resolveBuildResultStyle(step.statusClass).badge
                )}
              >
                {getStageIcon(step.statusClass)}
              </div>
              <span className="text-caption truncate" title={stepName}>
                {stepName}
              </span>
              <span className="sr-only">, {formatStatusText(step.statusLabel)}</span>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <span className="text-caption text-muted-foreground">
                {step.durationLabel || "—"}
              </span>
              {logTarget && onSelectPipelineLog ? (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label={`Open log for ${step.name.trim() || "step"}`}
                      className="h-5 w-5"
                      onClick={() => onSelectPipelineLog(logTarget)}
                    >
                      <TerminalIcon className="h-3 w-3" />
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent>Open step log</TooltipContent>
                </Tooltip>
              ) : null}
            </div>
          </li>
        );
      })}
    </ul>
  );
}
