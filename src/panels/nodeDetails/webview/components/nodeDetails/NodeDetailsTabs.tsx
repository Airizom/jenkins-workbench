import * as React from "react";
import { countQueuedWorkItems } from "../../../../../shared/queueWork/QueueWorkContracts";
import { TabCountBadge } from "../../../../shared/webview/components/TabCountBadge";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger
} from "../../../../shared/webview/components/ui/tabs";
import {
  AlertTriangleIcon,
  ClockIcon,
  CpuIcon,
  GaugeIcon,
  StatusIcon
} from "../../../../shared/webview/icons";
import { emptyNodeAgentLogState } from "../../../shared/NodeAgentLogContracts";
import {
  isNodeDetailsTab,
  NODE_DETAILS_TABS,
  type NodeDetailsTab
} from "../../../shared/NodeDetailsTabs";
import type { NodeDetailsState } from "../../state/nodeDetailsState";
import { NodeAgentLogSection } from "./NodeAgentLogSection";
import { NodeDetailsAdvancedSection } from "./NodeDetailsAdvancedSection";
import { NodeDetailsExecutorsSection } from "./NodeDetailsExecutorsSection";
import { NodeDetailsOverviewSection } from "./NodeDetailsOverviewSection";
import { NodeDetailsQueuedWorkSection } from "./NodeDetailsQueuedWorkSection";
import { resolveQueueTabTone } from "./queueTabTone";

type NodeDetailsTabsProps = {
  state: NodeDetailsState;
  onDiagnosticsToggle: (value: NodeDetailsTab) => void;
  onRetryDiagnostics: () => void;
  onCopyJson: () => void;
  onOpenExternal: (url: string) => void;
  onLogFollow?: () => void;
  onLogRefresh?: () => void;
  onLogCopy?: () => void;
};
export function NodeDetailsTabs({
  state,
  onDiagnosticsToggle,
  onRetryDiagnostics,
  onCopyJson,
  onOpenExternal,
  onLogFollow,
  onLogRefresh,
  onLogCopy
}: NodeDetailsTabsProps): React.JSX.Element {
  const activeTab = state.activeTab ?? NODE_DETAILS_TABS.OVERVIEW;
  // Radix reports one mouse click twice (focus, then mousedown) before React
  // re-renders, so compare against a ref rather than the rendered state.
  const activeTabRef = React.useRef<NodeDetailsTab>(activeTab);
  const tabsRef = React.useRef<HTMLDivElement>(null);
  const focusRequested = React.useRef<NodeDetailsTab | undefined>(undefined);
  React.useLayoutEffect(() => {
    if (focusRequested.current !== activeTab) return;
    focusRequested.current = undefined;
    tabsRef.current
      ?.querySelector<HTMLButtonElement>('[role="tab"][aria-selected="true"]')
      ?.focus();
    // A shortcut near the bottom of Overview may leave the new content above the viewport.
    if ((tabsRef.current?.getBoundingClientRect().top ?? 0) < 0) {
      tabsRef.current?.scrollIntoView({ block: "start" });
    }
  }, [activeTab]);

  const handleValueChange = (value: string) => {
    if (!isNodeDetailsTab(value) || value === activeTabRef.current) {
      return;
    }
    activeTabRef.current = value;
    onDiagnosticsToggle(value);
  };

  return (
    <Tabs ref={tabsRef} value={activeTab} onValueChange={handleValueChange}>
      <div className="sticky top-0 z-10 -mx-4 bg-background px-4 py-1">
        <TabsList aria-label="Node details">
          <TabsTrigger value={NODE_DETAILS_TABS.OVERVIEW} className="text-xs">
            <StatusIcon className="h-3.5 w-3.5" />
            Overview
          </TabsTrigger>
          <TabsTrigger value={NODE_DETAILS_TABS.EXECUTORS} className="text-xs">
            <CpuIcon className="h-3.5 w-3.5" />
            Executors
            {/* Matches the hero's busy/idle counts; one-off executors are listed
                separately in the tab. */}
            <TabCountBadge count={state.executors.length} />
          </TabsTrigger>
          <TabsTrigger value={NODE_DETAILS_TABS.QUEUE} className="text-xs">
            <ClockIcon className="h-3.5 w-3.5" />
            Queue
            {state.queuedWork ? (
              <TabCountBadge
                count={countQueuedWorkItems(state.queuedWork)}
                tone={resolveQueueTabTone(state.queuedWork)}
              />
            ) : (
              <>
                <AlertTriangleIcon className="h-3.5 w-3.5 text-warning" aria-hidden="true" />
                <span className="sr-only"> unavailable</span>
              </>
            )}
          </TabsTrigger>
          <TabsTrigger value={NODE_DETAILS_TABS.DIAGNOSTICS} className="text-xs">
            <GaugeIcon className="h-3.5 w-3.5" />
            Diagnostics
          </TabsTrigger>
          <TabsTrigger value={NODE_DETAILS_TABS.AGENT_LOG} className="text-xs">
            Agent Log
          </TabsTrigger>
        </TabsList>
      </div>

      <TabsContent value={NODE_DETAILS_TABS.OVERVIEW} className="space-y-3">
        <NodeDetailsOverviewSection
          state={state}
          onOpenExternal={onOpenExternal}
          onShowTab={(value) => {
            focusRequested.current = value;
            handleValueChange(value);
          }}
        />
      </TabsContent>

      <TabsContent value={NODE_DETAILS_TABS.EXECUTORS} className="space-y-3">
        <NodeDetailsExecutorsSection
          executors={state.executors}
          oneOffExecutors={state.oneOffExecutors}
          isOffline={state.isOffline}
          onOpenExternal={onOpenExternal}
        />
      </TabsContent>

      <TabsContent value={NODE_DETAILS_TABS.QUEUE} className="space-y-3">
        <NodeDetailsQueuedWorkSection
          queuedWork={state.queuedWork}
          onOpenExternal={onOpenExternal}
        />
      </TabsContent>

      <TabsContent value={NODE_DETAILS_TABS.AGENT_LOG} className="space-y-3">
        <NodeAgentLogSection
          state={state.agentLog ?? emptyNodeAgentLogState()}
          onFollow={onLogFollow}
          onRefresh={onLogRefresh}
          onCopy={onLogCopy}
        />
      </TabsContent>

      <TabsContent value={NODE_DETAILS_TABS.DIAGNOSTICS} className="space-y-3">
        <NodeDetailsAdvancedSection
          advancedLoaded={state.advancedLoaded}
          advancedRequested={state.advancedRequested}
          loading={state.loading}
          monitorData={state.monitorData}
          loadStatistics={state.loadStatistics}
          rawJson={state.rawJson}
          onCopyJson={onCopyJson}
          onRetry={onRetryDiagnostics}
        />
      </TabsContent>
    </Tabs>
  );
}
