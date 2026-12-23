import * as React from "react";
import { Button } from "../../shared/webview/components/ui/button";
import { postVsCodeMessage } from "../../shared/webview/lib/vscodeApi";
import type { BuildAction } from "../shared/BuildActionContracts";
import type { BuildDetailsTab } from "../shared/BuildDetailsPanelWebviewState";
import type { Models, Requests, Section } from "../shared/Inspection";
import type { SectionProps } from "../shared/InspectionSection";
import { Artifacts } from "./components/Artifacts";
import { Changes } from "./components/Changes";
import { Execution } from "./components/Execution";
import { Metadata } from "./components/Metadata";
import { Parameters } from "./components/Parameters";
import { getBuildDetailsPanelUiState } from "./lib/buildDetailsPanelState";
import type { BuildDetailsState } from "./state/buildDetailsState";

export interface InspectionProps {
  hasChanges: boolean;
  hasArtifacts: boolean;
  trigger?: string;
  details: React.ReactNode;
  changes: React.ReactNode;
  artifacts: React.ReactNode;
}

export function collectionTabs(state: BuildDetailsState) {
  const summary = state.insights?.inspection;
  return {
    hasChanges: Boolean(summary?.hasChanges || state.sections?.changes),
    hasArtifacts: Boolean(summary?.hasArtifacts || state.sections?.artifacts)
  };
}

function sectionActive(section: Section, selected: BuildDetailsTab) {
  return section === "artifacts" || section === "changes"
    ? selected === section
    : selected === "details";
}

function useSectionLoads(
  state: BuildDetailsState,
  selected: BuildDetailsTab,
  send: { [K in Section]: (request: Requests[K]) => void }
) {
  const summary = state.insights.inspection;
  const generation = summary?.generation;
  const active = selected === "details";
  const { displayName, description, keptForever, resultLabel } = state;
  // biome-ignore lint/correctness/useExhaustiveDependencies: refresh the mirrored fields after management edits.
  React.useEffect(() => {
    if (active) send.metadata({ kind: "load" });
  }, [active, send, displayName, description, keptForever, resultLabel, summary?.queueId]);
  const workflowVersion = summary?.workflowVersion;
  const executionBusy = state.sections?.execution?.loading;
  const lastWorkflow = React.useRef<{ generation?: number; version?: number }>({});
  const canLoadExecution = active && !executionBusy;
  React.useEffect(() => {
    if (!canLoadExecution) return;
    const last = lastWorkflow.current;
    if (last.generation === generation && last.version === workflowVersion) return;
    lastWorkflow.current = { generation, version: workflowVersion };
    send.execution({ kind: "load" });
  }, [canLoadExecution, send, generation, workflowVersion]);
  const changes = state.sections?.changes;
  const artifacts = state.sections?.artifacts;
  React.useEffect(() => {
    if (selected === "changes" && !changes) send.changes({ kind: "load" });
  }, [selected, changes, send]);
  const needsArtifacts =
    selected === "artifacts" &&
    !(artifacts && (artifacts.loading || artifacts.model || artifacts.error));
  React.useEffect(() => {
    if (needsArtifacts)
      send.artifacts({ kind: "load", flat: getBuildDetailsPanelUiState().artifactFlat });
  }, [needsArtifacts, send]);

  return { changes, artifacts };
}

export function useInspection(
  state: BuildDetailsState,
  selected: BuildDetailsTab,
  actions: readonly BuildAction[],
  runAction: (action: BuildAction) => void
) {
  const summary = state.insights.inspection;
  const generation = summary?.generation;
  const loadToken = state.loadToken;
  const send = React.useMemo(() => {
    function sender<K extends Section>(section: K) {
      return (request: Requests[K]) => {
        if (generation && loadToken)
          postVsCodeMessage({ type: "inspectBuild", loadToken, generation, section, request });
      };
    }
    return {
      metadata: sender("metadata"),
      execution: sender("execution"),
      changes: sender("changes"),
      parameters: sender("parameters"),
      artifacts: sender("artifacts")
    };
  }, [generation, loadToken]);
  const running = state.resultClass === "running";
  const { changes, artifacts } = useSectionLoads(state, selected, send);
  function props<K extends Section>(section: K): SectionProps<Models[K], Requests[K]> {
    const result = state.sections?.[section];
    return {
      model: result?.model as Models[K] | undefined,
      error: result?.error,
      loading: !!result?.loading,
      active: sectionActive(section, selected),
      actions,
      runAction,
      request: send[section] as (request: Requests[K]) => void
    };
  }
  const inspection: InspectionProps = {
    ...collectionTabs(state),
    trigger: summary?.trigger,
    details: summary ? (
      <React.Fragment key={generation}>
        <Metadata {...props("metadata")} />
        <Parameters {...props("parameters")} />
        <Execution {...props("execution")} />
        {(summary.changesUnavailable || running) && !summary.hasChanges && (
          <section>
            {summary.changesUnavailable ? "Changelog unavailable. " : "No changes reported yet. "}
            <Button variant="link" onClick={() => send.changes({ kind: "load", refresh: true })}>
              Check Changes
            </Button>
            {changes?.error}
          </section>
        )}
        {(summary.artifactsUnavailable || running) && !summary.hasArtifacts && (
          <section>
            {summary.artifactsUnavailable
              ? "Artifact list unavailable. "
              : "No artifacts reported yet. "}
            <Button
              variant="link"
              onClick={() =>
                send.artifacts({
                  kind: "refresh",
                  flat: getBuildDetailsPanelUiState().artifactFlat
                })
              }
            >
              Check Artifacts
            </Button>
            {artifacts?.error}
          </section>
        )}
      </React.Fragment>
    ) : (
      <p>Build information unavailable.</p>
    ),
    changes: <Changes key={generation} {...props("changes")} />,
    artifacts: <Artifacts key={generation} {...props("artifacts")} />
  };
  return { inspection, artifactRequest: send.artifacts };
}
