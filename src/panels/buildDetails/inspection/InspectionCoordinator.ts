import { PANEL_PREVIEW_LIMIT } from "../../../jenkins/client/JenkinsBuildTreeBuilders";
import type { JenkinsDataService } from "../../../jenkins/JenkinsDataService";
import {
  type BuildSourceEvidence,
  observeBuildSource
} from "../../../shared/build/BuildCompletionEvidence";
import { panelBuildActionTarget } from "../BuildDetailsActionTarget";
import type { BuildDetailsPanelState } from "../BuildDetailsPanelState";
import { corroboratesPanelUrl } from "../BuildDetailsRunIdentity";
import type { BuildFailureInsightsViewModel } from "../shared/BuildDetailsContracts";
import type { InspectionRequest, InspectionResult, Section } from "../shared/Inspection";
import { type ArtifactSnapshot, ArtifactsSection } from "./Artifacts";
import { ChangesSection, type ChangesSnapshot, changesPreview, summarizeChanges } from "./Changes";
import { readPages } from "./CollectionPages";
import { ExecutionSection } from "./Execution";
import { InconsistentBuildResponse, type InspectionContext } from "./InspectionContext";
import { MetadataSection, triggerSummary } from "./Metadata";
import { ParametersSection } from "./Parameters";

export interface InspectionServices extends Pick<InspectionContext, "navigate"> {
  getArtifacts: () => InspectionContext["artifacts"] | undefined;
  current: (environment: InspectionContext["environment"]) => boolean;
}
export type Preview = Pick<
  BuildFailureInsightsViewModel,
  "inspection" | "changelogItems" | "changelogOverflow" | "artifacts" | "artifactsOverflow"
>;

function createSections(
  ctx: InspectionContext,
  snapshot: ChangesSnapshot | undefined,
  onChange: (snapshot: ChangesSnapshot) => void,
  protectedNames: Set<string>,
  artifacts?: ArtifactSnapshot
) {
  return {
    metadata: new MetadataSection(ctx),
    execution: new ExecutionSection(ctx),
    parameters: new ParametersSection(ctx, protectedNames),
    changes: new ChangesSection(ctx, snapshot, onChange),
    artifacts: new ArtifactsSection(ctx, artifacts)
  };
}
type Sections = ReturnType<typeof createSections>;

function dispatch(sections: Sections, message: InspectionRequest, signal: AbortSignal) {
  switch (message.section) {
    case "changes":
      return sections.changes.handle(message.request, signal);
    case "metadata":
      return sections.metadata.handle(message.request, signal);
    case "execution":
      return sections.execution.handle(message.request, signal);
    case "parameters":
      return sections.parameters.handle(message.request, signal);
    case "artifacts":
      return sections.artifacts.handle(message.request, signal);
  }
}

interface InspectionSession {
  run: BuildDetailsPanelState["runTarget"];
  summaryKey: object;
  selection: NonNullable<BuildDetailsPanelState["actionRun"]>;
  details: InspectionContext["details"];
  pipeline?: InspectionContext["pipeline"];
  timestamp?: number;
  sections: Sections;
  preview: Preview;
}

export class InspectionCoordinator {
  private generation = 0;
  // Retain only sensitivity decisions for verified retries and session
  // navigation. No parameter values, snapshots or targets survive a load.
  private readonly sensitivities = new Map<
    string,
    {
      queueId?: number;
      timestamp?: number;
      names: Set<string>;
    }
  >();

  private protectedNames(
    environment: InspectionContext["environment"],
    selection: NonNullable<BuildDetailsPanelState["actionRun"]>
  ) {
    const key = JSON.stringify([
      environment.scope,
      environment.environmentId,
      environment.url,
      selection.buildUrl
    ]);
    const prior = this.sensitivities.get(key);
    const same =
      prior &&
      (prior.queueId === undefined ||
        selection.queueId === undefined ||
        prior.queueId === selection.queueId) &&
      (prior.timestamp === undefined ||
        selection.timestamp === undefined ||
        prior.timestamp === selection.timestamp);
    const record = same
      ? prior
      : { names: new Set<string>(), queueId: undefined, timestamp: undefined };
    record.queueId ??= selection.queueId;
    record.timestamp ??= selection.timestamp;
    this.sensitivities.delete(key);
    this.sensitivities.set(key, record);
    // Match the panel's bounded navigation history.
    if (this.sensitivities.size > 50) {
      const oldest = this.sensitivities.keys().next().value;
      if (oldest) this.sensitivities.delete(oldest);
    }
    return record.names;
  }
  // Normalized evidence belongs to the selected run. Action IDs and section
  // loaders have the shorter lifetime of a single summary and document.
  private readonly collections = new WeakMap<
    object,
    {
      artifacts?: ArtifactSnapshot;
      changes?: { key: object; snapshot: ChangesSnapshot };
    }
  >();

  private session?: InspectionSession;
  private pending = new Map<Section, AbortController>();

  constructor(
    private state: BuildDetailsPanelState,
    private services: InspectionServices,
    private visible: () => boolean,
    private token: () => number,
    private publish: (message: InspectionResult) => void,
    private previewChanged?: () => void
  ) {}
  clear() {
    for (const operation of this.pending.values()) operation.abort();
    this.pending.clear();
    this.session = undefined;
  }

  private matchesSession(cached: InspectionSession, details: InspectionContext["details"]) {
    const { runTarget: run, actionRun: selection, inspectionSummary: summaryKey } = this.state;
    return (
      cached.run === run &&
      cached.selection === selection &&
      cached.summaryKey === summaryKey &&
      cached.details.artifacts === details.artifacts &&
      cached.details.changeSets === details.changeSets &&
      cached.details.changeSet === details.changeSet &&
      cached.details.timestamp === details.timestamp &&
      cached.details.url === details.url
    );
  }

  private refreshSession(cached: InspectionSession, details: InspectionContext["details"]) {
    const state = this.state;
    if (
      cached.preview.inspection &&
      (cached.pipeline !== state.currentPipelineRun ||
        cached.details.building !== details.building ||
        cached.details.estimatedDuration !== details.estimatedDuration ||
        cached.details.duration !== details.duration ||
        cached.details.result !== details.result ||
        cached.timestamp !== state.actionRun?.timestamp ||
        cached.preview.inspection.queueId !== state.actionRun?.queueId)
    ) {
      cached.pipeline = state.currentPipelineRun;
      cached.details = details;
      cached.timestamp = state.actionRun?.timestamp;
      cached.preview = {
        ...cached.preview,
        inspection: {
          ...cached.preview.inspection,
          queueId: state.actionRun?.queueId,
          workflowVersion: (cached.preview.inspection.workflowVersion ?? 0) + 1
        }
      };
    }
  }

  private createPreview(
    details: InspectionContext["details"],
    snapshot: ChangesSnapshot,
    sections: Sections,
    generation: number
  ) {
    const state = this.state;
    const changes = changesPreview(details, snapshot);
    const artifactItems = sections.artifacts.preview();
    const sets = [
      details.changeSet,
      ...(Array.isArray(details.changeSets) ? details.changeSets : [])
    ];
    const preview: Preview = {
      inspection: {
        generation,
        trigger: triggerSummary(details),
        queueId: state.actionRun?.queueId,
        hasChanges: !!(snapshot.sources.length || changes.items.length || changes.partial),
        hasArtifacts: sections.artifacts.count() > 0 || sections.artifacts.partial,
        changesUnavailable: !changes.available,
        artifactsUnavailable: !Array.isArray(details.artifacts),
        changesPartial:
          changes.partial ||
          (!snapshot.hydrated &&
            sets.some(
              (set) => set?.truncated === true || set?.items?.length === PANEL_PREVIEW_LIMIT
            )),
        artifactsPartial:
          sections.artifacts.partial || details.artifacts?.length === PANEL_PREVIEW_LIMIT
      },
      changelogItems: changes.items,
      changelogOverflow: changes.overflow,
      artifacts: artifactItems,
      artifactsOverflow: sections.artifacts.count() - artifactItems.length
    };
    return preview;
  }

  private retainIdentity(
    page: InspectionContext["details"],
    observed: BuildSourceEvidence,
    selected: BuildDetailsPanelState["actionRun"]
  ) {
    const state = this.state;
    const stamp = selected?.timestamp;
    const queue = selected?.queueId;
    state.retainActionTimestamp(page.timestamp);
    if (observed.queueId) state.retainActionQueueId(observed.queueId);
    if (stamp !== selected?.timestamp || queue !== selected?.queueId) this.previewChanged?.();
  }

  private transferGuards(
    selection: InspectionSession["selection"],
    details: InspectionContext["details"],
    environment: InspectionContext["environment"],
    loadToken: number
  ) {
    const state = this.state;
    const assertVerified = () => {
      if (selection.inspectionRevoked) throw new InconsistentBuildResponse();
    };
    const assertTransferCurrent = () => {
      assertVerified();
      const stamp = state.currentDetails?.timestamp;
      if (
        loadToken !== this.token() ||
        state.actionRun !== selection ||
        (stamp !== undefined && details.timestamp !== undefined && stamp !== details.timestamp) ||
        !this.services.current(environment)
      )
        throw new Error("Build selection changed");
    };
    return { assertVerified, assertTransferCurrent };
  }

  preview(data?: JenkinsDataService): Preview | undefined {
    const state = this.state;
    const details = state.currentDetails;
    const run = state.runTarget;
    const target = panelBuildActionTarget(state);
    const artifacts = this.services.getArtifacts();
    const selection = state.actionRun;
    if (
      !data ||
      !details ||
      !run ||
      !target ||
      !artifacts ||
      !selection ||
      state.awaitingVerification
    ) {
      this.clear();
      return;
    }
    const summaryKey = state.inspectionSummary;
    const cached = this.session;
    if (cached && this.matchesSession(cached, details)) {
      this.refreshSession(cached, details);
      return cached.preview;
    }
    this.clear();
    const generation = ++this.generation;
    const { environment, buildUrl, jobUrl } = target;
    // A same-run completion or hidden panel invalidates inspection requests,
    // but an admitted download remains valid for the lifetime of the selection.
    const loadToken = this.token();
    const collections = this.collections.get(state.inspectionRun) ?? {};
    this.collections.set(state.inspectionRun, collections);
    if (!corroboratesPanelUrl(environment.url, run, details.url)) state.revokeInspection();
    const { assertVerified, assertTransferCurrent } = this.transferGuards(
      selection,
      details,
      environment,
      loadToken
    );
    let evidence: BuildSourceEvidence = {
      buildNumber: run.buildNumber,
      queueId: run.queueId,
      isBuilding: details.building,
      result: details.result
    };

    const assertCurrent = () => {
      assertVerified();
      if (
        state.actionRun !== selection ||
        this.session?.run !== run ||
        state.runTarget !== run ||
        state.inspectionSummary !== summaryKey ||
        generation !== this.generation ||
        !this.services.current(environment)
      )
        throw new Error("Build selection changed");
    };
    const ctx: InspectionContext = {
      environment,
      buildUrl,
      jobUrl,
      artifacts,
      data,
      assertCurrent,
      assertTransferCurrent,
      onArtifactsChanged: () => {
        const session = this.session;
        if (!session?.preview.inspection || session.run !== run || generation !== this.generation)
          return;
        const index = session.sections.artifacts;
        const items = index.preview();
        // Keep the panel-private, ordered snapshot synchronized. A policy
        // reset can rebuild targets without restoring removed files or IDs.
        if (state.currentDetails) {
          collections.artifacts = index.snapshot();
          Object.assign(state.currentDetails, collections.artifacts);
          session.details = state.currentDetails;
        }
        session.preview = {
          ...session.preview,
          artifacts: items,
          artifactsOverflow: index.count() - items.length,
          inspection: {
            ...session.preview.inspection,
            hasArtifacts: index.count() > 0 || index.partial,
            artifactsPartial: index.partial,
            artifactsUnavailable: index.unavailable
          }
        };
        this.previewChanged?.();
      },
      get selectedTimestamp() {
        return state.actionRun?.timestamp;
      },
      get selectedQueueId() {
        return state.actionRun?.queueId;
      },
      get details() {
        return state.currentDetails ?? details;
      },
      get pipeline() {
        return state.currentPipelineRun;
      },
      navigate: this.services.navigate,
      read: async (section, signal) => {
        const read = async (panelOffset: number) => {
          assertCurrent();
          const startedBeforeCompletion = evidence.isBuilding !== false;
          const page = await data.getBuildDetails(environment, buildUrl, {
            panel: section,
            panelOffset,
            signal
          });
          signal.throwIfAborted();
          assertCurrent();
          const selected = state.actionRun;
          const expected =
            selected &&
            observeBuildSource(evidence, {
              number: selected.buildNumber,
              queueId: selected.queueId,
              building: selected.completed ? false : undefined,
              result: selected.completed ? selected.result : undefined
            });
          const selectedRunMatches = state.matchesActionSelection(page);
          // Overlapping reads may straddle completion and arrive in either
          // order. Discard a stale running page, never a contradictory identity.
          if (
            selectedRunMatches &&
            startedBeforeCompletion &&
            expected?.isBuilding === false &&
            page.building === true
          )
            throw new Error("Build completed while loading this section.");
          const observed = expected && observeBuildSource(expected, page);
          if (!observed || !selectedRunMatches) {
            state.rejectStatus();
            this.previewChanged?.();
            throw new InconsistentBuildResponse();
          }
          evidence = observed;
          this.retainIdentity(page, observed, selected);
          return page;
        };
        return section === "parameters" ? read(0) : readPages(section, read, signal);
      }
    };
    if (collections.changes?.key !== summaryKey) {
      collections.changes = {
        key: summaryKey,
        snapshot: summarizeChanges(details, collections.changes?.snapshot)
      };
    }
    const { snapshot } = collections.changes;
    const sections = createSections(
      ctx,
      snapshot,
      (updated) => {
        const session = this.session;
        if (!session?.preview.inspection || session.run !== run || generation !== this.generation)
          return;
        collections.changes = { key: summaryKey, snapshot: updated };
        const preview = changesPreview(details, updated);
        session.preview = {
          ...session.preview,
          changelogItems: preview.items,
          changelogOverflow: preview.overflow,
          inspection: {
            ...session.preview.inspection,
            hasChanges: !!(updated.sources.length || preview.items.length || preview.partial),
            changesPartial: preview.partial,
            changesUnavailable: !preview.available
          }
        };
        this.previewChanged?.();
      },
      this.protectedNames(environment, selection),
      collections.artifacts
    );
    collections.artifacts = sections.artifacts.snapshot();
    const preview = this.createPreview(details, snapshot, sections, generation);
    this.session = {
      selection,
      summaryKey,
      run,
      details,
      pipeline: state.currentPipelineRun,
      timestamp: state.actionRun?.timestamp,
      sections,
      preview
    };
    return preview;
  }

  async handle(message: InspectionRequest) {
    const { generation, section, loadToken } = message;
    const session = this.session;
    if (
      !session ||
      session.run !== this.state.runTarget ||
      generation !== this.generation ||
      loadToken !== this.token() ||
      !this.visible()
    )
      return;
    this.pending.get(section)?.abort();
    const operation = new AbortController();
    this.pending.set(section, operation);
    const send = (fields: Partial<InspectionResult>) => {
      if (
        !operation.signal.aborted &&
        this.visible() &&
        this.session === session &&
        session.run === this.state.runTarget
      )
        this.publish({ type: "inspectionResult", loadToken, generation, section, ...fields });
    };
    send({ loading: true });
    try {
      const model = await dispatch(session.sections, message, operation.signal);
      send(model ? { model } : {});
    } catch (error) {
      send({
        error:
          error instanceof InconsistentBuildResponse
            ? "Jenkins returned conflicting build information. Reopen this build to verify it before continuing."
            : "This build information or action is unavailable. Check your permissions and try again."
      });
    } finally {
      if (this.pending.get(section) === operation) this.pending.delete(section);
    }
  }
}
