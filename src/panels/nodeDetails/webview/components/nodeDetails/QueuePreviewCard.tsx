import type * as React from "react";
import { countQueuedWorkItems } from "../../../../../shared/queueWork/QueueWorkContracts";
import { QueueWorkItemRow } from "../../../../shared/webview/components/queueWork/QueueWorkItemRow";
import { Button } from "../../../../shared/webview/components/ui/button";
import { ClockIcon } from "../../../../shared/webview/icons";
import type { NodeDetailsState } from "../../state/nodeDetailsState";
import { OverviewCard } from "./OverviewCard";
import { queuePreviewItems } from "./queueGroups";

type QueuePreviewCardProps = {
  queuedWork: NodeDetailsState["queuedWork"];
  onOpenExternal: (url: string) => void;
  onShowQueue: () => void;
};
export function QueuePreviewCard({
  queuedWork,
  onOpenExternal,
  onShowQueue
}: QueuePreviewCardProps): React.JSX.Element {
  const icon = <ClockIcon className="h-4 w-4" />;
  if (queuedWork === null) {
    return (
      <OverviewCard icon={icon} title="Queue">
        <p className="text-xs text-warning-foreground">
          Queue unavailable. Matching builds are unknown.
        </p>
      </OverviewCard>
    );
  }
  const total = countQueuedWorkItems(queuedWork);
  const items = queuePreviewItems(queuedWork);

  return (
    <OverviewCard
      icon={icon}
      title="Queue"
      meta={
        total > 0 ? (
          <Button
            variant="link"
            size="sm"
            className="text-xs"
            onClick={onShowQueue}
            aria-label="Open the Queue tab"
          >
            {total > items.length ? `View all (${total})` : "View queue"}
          </Button>
        ) : undefined
      }
    >
      {items.length > 0 ? (
        <div className="divide-y divide-border">
          {items.map((item) => (
            <div key={item.id} className="py-2 first:pt-0 last:pb-0">
              <QueueWorkItemRow
                item={item}
                onOpenExternal={onOpenExternal}
                action="external-icon"
              />
            </div>
          ))}
        </div>
      ) : (
        <div className="text-xs text-muted-foreground">
          No queued builds currently match this node.
        </div>
      )}
    </OverviewCard>
  );
}
