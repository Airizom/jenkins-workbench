import * as React from "react";
import { PanelErrorList } from "../../shared/webview/components/PanelErrorList";
import { PanelLoadingBar } from "../../shared/webview/components/PanelLoadingBar";
import { Toaster } from "../../shared/webview/components/ui/toaster";
import { toast } from "../../shared/webview/hooks/useToast";
import { postVsCodeMessage } from "../../shared/webview/lib/vscodeApi";
import type { BuildCompareViewModel, CompareSectionStatus } from "../shared/BuildCompareContracts";
import {
  type BuildCompareIncomingMessage,
  createComparisonActionMessage
} from "../shared/BuildComparePanelMessages";
import type { BuildCompareSectionId } from "../shared/BuildComparePanelWebviewState";
import { BuildCompareBuildPair } from "./components/buildCompare/BuildCompareBuildPair";
import { BuildCompareHeader } from "./components/buildCompare/BuildCompareHeader";
import { ChangesetsSection } from "./components/buildCompare/ChangesetsSection";
import type { CompareSectionNavItem } from "./components/buildCompare/CompareSectionNav";
import { CompareSectionNav } from "./components/buildCompare/CompareSectionNav";
import { ConsoleDivergenceSection } from "./components/buildCompare/ConsoleDivergenceSection";
import {
  COMPARE_SECTION_TITLES,
  resolveCompareSectionNavChip
} from "./components/buildCompare/compareSectionNavModel";
import { ParameterDiffSection } from "./components/buildCompare/ParameterDiffSection";
import { StageTimingSection } from "./components/buildCompare/StageTimingSection";
import { SourceChangesSection } from "./components/buildCompare/source/SourceChangesSection";
import { TestDiffSection } from "./components/buildCompare/TestDiffSection";
import { useBuildCompareMessages } from "./hooks/useBuildCompareMessages";
import { useCollapsedSections } from "./hooks/useCollapsedSections";
import { useStickyOffset } from "./hooks/useStickyOffset";
import {
  type BuildCompareActionError,
  type BuildCompareBusyAction,
  buildCompareReducer,
  createBuildCompareState
} from "./state/buildCompareState";

const { useEffect, useReducer, useRef } = React;

const SECTION_ORDER: BuildCompareSectionId[] = [
  "tests",
  "parameters",
  "source",
  "changesets",
  "stages",
  "console"
];

const ACTION_MESSAGES: Record<
  BuildCompareBusyAction,
  { failureTitle: string; successTitle: string }
> = {
  refresh: {
    failureTitle: "Refresh failed",
    successTitle: "Comparison refreshed"
  },
  swap: {
    failureTitle: "Swap failed",
    successTitle: "Swapped baseline and target"
  },
  baseline: { failureTitle: "Could not change baseline", successTitle: "Changed baseline" },
  target: { failureTitle: "Could not change target", successTitle: "Changed target" },
  previous: {
    failureTitle: "Could not compare with the previous build",
    successTitle: "Changed baseline"
  },
  successful: {
    failureTitle: "Could not compare with the last successful build",
    successTitle: "Changed baseline"
  },
  copy: { failureTitle: "Could not copy comparison link", successTitle: "Copied comparison link" },
  history: { failureTitle: "Could not open Job History", successTitle: "Opened Job History" }
};

/** Sections with nothing to show start collapsed; their summary line says why. */
const QUIET_STATUSES: ReadonlySet<CompareSectionStatus> = new Set([
  "empty",
  "unavailable",
  "identical"
]);

function sectionAnchorId(id: BuildCompareSectionId): string {
  return `compare-section-${id}`;
}

/** Height of the sticky header + section nav, measured by useStickyOffset. */
const CHROME_HEIGHT_PROPERTY = "--bc-chrome-height";

const SECTION_LIST_FORMAT = new Intl.ListFormat("en", { style: "long", type: "conjunction" });

function ComparisonActionError({
  error,
  actionsBusy,
  runAction
}: {
  error?: BuildCompareActionError;
  actionsBusy: boolean;
  runAction: (action: BuildCompareBusyAction, retry: boolean) => void;
}) {
  if (!error) return null;
  return (
    <PanelErrorList
      errors={[error.message]}
      title={
        error.external
          ? "Could not open the requested comparison. Showing the previous comparison."
          : `${ACTION_MESSAGES[error.action].failureTitle}. Showing the previous comparison.`
      }
      className="flex flex-col gap-1"
      onRetry={actionsBusy || error.external ? undefined : () => runAction(error.action, true)}
    />
  );
}

function sectionErrors(model: BuildCompareViewModel) {
  // Each failed section explains itself in place; the banner only names them
  // so the same message is not shown twice.
  const failedSectionTitles = SECTION_ORDER.filter(
    (id) => id !== "source" && model[id].status === "error"
  ).map((id) => COMPARE_SECTION_TITLES[id]);
  return failedSectionTitles.length > 0
    ? [
        `${SECTION_LIST_FORMAT.format(failedSectionTitles)} could not be compared. Each section below explains why.`
      ]
    : [];
}

export function BuildCompareApp({ initialState }: { initialState: BuildCompareViewModel }) {
  const [state, dispatch] = useReducer(buildCompareReducer, initialState, createBuildCompareState);
  const { model, busyAction, actionError, completedAction, replacing } = state;
  const pending = !!replacing || !!busyAction;
  const postMessage: (message: BuildCompareIncomingMessage) => void = postVsCodeMessage;
  const { isOpen, setOpen } = useCollapsedSections();
  const rootRef = useRef<HTMLDivElement>(null);
  const chromeRef = useRef<HTMLDivElement>(null);
  useStickyOffset(chromeRef, rootRef, CHROME_HEIGHT_PROPERTY);
  useBuildCompareMessages(dispatch, initialState.revision);

  // Declared after useBuildCompareMessages so the message listener is attached
  // before the host reacts to the ready handshake by re-sending sections.
  useEffect(() => {
    postMessage({ type: "buildCompareReady" });
  }, [postMessage]);

  useEffect(() => {
    if (completedAction) {
      toast({ title: ACTION_MESSAGES[completedAction.action].successTitle });
    }
  }, [completedAction]);

  const runAction = (action: BuildCompareBusyAction, retry = false) => {
    if (pending) return;
    const message = createComparisonActionMessage(action, model.revision, retry);
    if (!message) return;
    dispatch({ type: "startAction", action });
    postMessage(message);
  };

  const disclosure = (id: BuildCompareSectionId) => ({
    open: isOpen(id, id === "source" || !QUIET_STATUSES.has(model[id].status)),
    onOpenChange: (open: boolean) => setOpen(id, open)
  });

  const openDetails = (side: "baseline" | "target") =>
    postMessage({ type: "openBuildDetails", side, revision: model.revision });
  const pairKey = JSON.stringify([model.baseline.buildUrl, model.target.buildUrl]);
  const sectionContent: Record<BuildCompareSectionId, React.ReactNode> = {
    tests: <TestDiffSection pairKey={pairKey} section={model.tests} {...disclosure("tests")} />,
    parameters: <ParameterDiffSection section={model.parameters} {...disclosure("parameters")} />,
    source: (
      <SourceChangesSection
        section={model.source}
        busy={pending || model.revision === undefined}
        request={(request) => {
          if (!pending && model.revision !== undefined)
            postMessage({
              type: "sourceAction",
              revision: model.revision,
              generation: model.source.generation,
              request
            });
        }}
        {...disclosure("source")}
      />
    ),
    changesets: <ChangesetsSection section={model.changesets} {...disclosure("changesets")} />,
    stages: <StageTimingSection section={model.stages} {...disclosure("stages")} />,
    console: (
      <ConsoleDivergenceSection
        section={model.console}
        onOpenDetails={openDetails}
        busy={pending}
        baseline={model.baseline}
        target={model.target}
        {...disclosure("console")}
      />
    )
  };

  // Source Changes has independent loading, errors and retry controls.
  const isLoading = SECTION_ORDER.some((id) => id !== "source" && model[id].status === "loading");
  // The console scan runs after the rest of the comparison and can take a while;
  // it must not lock Refresh or Swap (both restart it anyway).
  const actionsBusy =
    pending ||
    SECTION_ORDER.some(
      (id) => id !== "source" && id !== "console" && model[id].status === "loading"
    );
  const busy = isLoading || pending;

  const navItems: CompareSectionNavItem[] = SECTION_ORDER.map((id) => ({
    id: sectionAnchorId(id),
    label: COMPARE_SECTION_TITLES[id],
    chip: resolveCompareSectionNavChip(id, model)
  }));

  return (
    <div ref={rootRef} className="min-h-screen bg-background text-foreground">
      <PanelLoadingBar loading={busy} />
      {/* The header and section nav stick together, so the nav stays usable
          down the whole comparison; the inner header drops its own sticky chrome. */}
      <div ref={chromeRef} className="panel-header">
        <BuildCompareHeader
          className="static border-b-0 bg-transparent"
          baseline={model.baseline}
          target={model.target}
          busy={actionsBusy}
          busyAction={busyAction}
          access={model.access}
          onAction={runAction}
          onOpenDetails={openDetails}
        />
        <div className="mx-auto w-full max-w-7xl px-4 pb-2.5">
          <CompareSectionNav items={navItems} />
        </div>
      </div>

      <main className="mx-auto flex w-full max-w-7xl flex-col gap-4 px-4 py-4" aria-busy={busy}>
        {replacing ? <p role="status">Loading the requested comparison…</p> : null}
        <ComparisonActionError
          error={actionError}
          actionsBusy={actionsBusy}
          runAction={runAction}
        />
        <PanelErrorList
          errors={[...model.errors, ...sectionErrors(model)]}
          title="Comparison errors"
          className="flex flex-col gap-1"
          onRetry={actionsBusy ? undefined : () => runAction("refresh")}
        />
        {model.access === "history" ? (
          <p className="text-xs text-muted-foreground">
            Manage this cross-job baseline in Job History. Sharing is available for builds of the
            same job.
          </p>
        ) : null}
        <BuildCompareBuildPair
          baseline={model.baseline}
          target={model.target}
          onOpenDetails={openDetails}
          busy={actionsBusy}
        />
        {SECTION_ORDER.map((id) => (
          <div
            key={id}
            id={sectionAnchorId(id)}
            className="scroll-mt-[calc(var(--bc-chrome-height,7rem)+0.75rem)] outline-none"
          >
            {sectionContent[id]}
          </div>
        ))}
      </main>
      <Toaster />
    </div>
  );
}
