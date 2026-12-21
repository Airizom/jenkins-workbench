import * as React from "react";
import { Skeleton } from "../../../../../shared/webview/components/ui/skeleton";
import { useHorizontalOverflow } from "../../../../../shared/webview/hooks/useHorizontalOverflow";
import { StageStripSegmentButton } from "./StageStripSegmentButton";
import type { StageStripSegment } from "./stageStripModel";
import { findAttentionSegmentKey } from "./stageStripModel";

const ATTENTION_ATTRIBUTE = "data-strip-attention";

type PipelineStageStripProps = {
  segments: StageStripSegment[];
  loading: boolean;
  onSelectStage: (segment: StageStripSegment) => void;
};
export function PipelineStageStrip({
  segments,
  loading,
  onSelectStage
}: PipelineStageStripProps): React.JSX.Element | null {
  if (segments.length === 0 && !loading) {
    return null;
  }

  if (segments.length === 0) {
    return (
      <div className="mx-auto w-full max-w-6xl px-4 pb-2">
        <div className="flex items-stretch gap-1" aria-hidden="true">
          {[0, 1, 2, 3].map((index) => (
            <Skeleton key={index} className="h-6 flex-1" />
          ))}
        </div>
      </div>
    );
  }

  return (
    <nav aria-label="Pipeline stages" className="mx-auto w-full max-w-6xl px-4 pb-2">
      <StageStripTrack segments={segments} onSelectStage={onSelectStage} />
    </nav>
  );
}

// Mounted only once segments exist, so the overflow hook observes a real element.
function StageStripTrack({
  segments,
  onSelectStage
}: Omit<PipelineStageStripProps, "loading">): React.JSX.Element {
  const stripRef = React.useRef<HTMLDivElement | null>(null);
  useHorizontalOverflow(stripRef, `[${ATTENTION_ATTRIBUTE}]`, ATTENTION_ATTRIBUTE);
  const attentionKey = findAttentionSegmentKey(segments);

  return (
    <div
      ref={stripRef}
      className="scrollbar-thin overflow-fade-x flex items-stretch gap-1 overflow-x-auto"
    >
      {segments.map((segment) => (
        <StageStripSegmentButton
          key={segment.key}
          segment={segment}
          attention={segment.key === attentionKey}
          onSelect={onSelectStage}
        />
      ))}
    </div>
  );
}
