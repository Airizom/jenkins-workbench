import type * as React from "react";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger
} from "../../../../shared/webview/components/ui/accordion";
import type { NodeMonitorViewModel } from "../../../shared/NodeDetailsContracts";
import { JsonViewer } from "./JsonViewer";
import { formatMonitorLabel } from "./monitorLabels";
import { formatJson } from "./nodeDetailsUtils";
import { OverviewCard } from "./OverviewCard";

type MonitorCardProps = {
  icon: React.JSX.Element;
  title: string;
  entries: NodeMonitorViewModel[];
};
/** Same card chrome as the Overview cards, so every tab reads as one panel. */
export function MonitorCard({ icon, title, entries }: MonitorCardProps): React.JSX.Element {
  return (
    <OverviewCard
      icon={icon}
      title={title}
      meta={entries.length > 0 ? `${entries.length}` : undefined}
    >
      {entries.length === 0 ? (
        <div className="rounded border border-border bg-muted-soft px-3 py-2 text-xs text-muted-foreground">
          Jenkins reported no {title.toLowerCase()} for this node.
        </div>
      ) : (
        <Accordion type="multiple" className="space-y-1">
          {entries.map((entry) => (
            <AccordionItem
              key={entry.key}
              value={entry.key}
              className="overflow-hidden rounded-md border border-border bg-surface-sunken transition-colors data-[state=open]:border-border-strong data-[state=open]:bg-surface-raised"
            >
              <AccordionTrigger className="w-full px-3 py-1.5 hover:bg-accent-soft">
                <div className="flex min-w-0 flex-1 items-center justify-between gap-2 wrap-anywhere">
                  <span className="text-xs text-muted-foreground" title={entry.key}>
                    {formatMonitorLabel(entry.key)}
                  </span>
                  <span
                    className={
                      entry.warning
                        ? "text-right text-xs font-semibold text-warning-foreground"
                        : "text-right text-xs font-medium"
                    }
                  >
                    {entry.summary}
                  </span>
                </div>
              </AccordionTrigger>
              <AccordionContent className="border-t border-border px-3 pb-2 pt-2">
                <JsonViewer
                  compact
                  label={`${formatMonitorLabel(entry.key)} JSON`}
                  text={formatJson(entry.raw)}
                />
              </AccordionContent>
            </AccordionItem>
          ))}
        </Accordion>
      )}
    </OverviewCard>
  );
}
