import { EMPTY_TEST_RESULTS_LABEL } from "../../../shared/TestReportFormatters";
import { readInitialPanelState } from "../../../shared/webview/state/createPanelStateHelpers";
import type {
  BuildDetailsCoverageStateViewModel,
  BuildDetailsTestStateViewModel,
  BuildDetailsUpdateMessage,
  BuildDetailsViewModel,
  BuildDiagnosticsViewModel,
  BuildFailureInsightsViewModel,
  BuildTestsSummaryViewModel
} from "../../shared/BuildDetailsContracts";
import {
  EMPTY_BUILD_DIAGNOSTICS,
  EMPTY_BUILD_NAVIGATION,
  EMPTY_BUILD_RELATIONSHIPS
} from "../../shared/BuildDetailsContracts";
import { splitBuildDetailsErrors } from "../../shared/BuildDetailsErrorHelpers";
import type { BuildDetailsStateMessage } from "../../shared/BuildDetailsPanelMessages";
import type { ConsoleHtmlModel } from "../lib/consoleHtml";
import { parseConsoleHtml, trimConsoleHtmlModelToTail } from "../lib/consoleHtml";

export type PendingInputProcessingAction = "approve" | "reject";

export type BuildDetailsState = Omit<BuildDetailsViewModel, "diagnostics"> & {
  diagnostics: BuildDiagnosticsViewModel;
  sections?: Partial<
    Record<
      import("../../shared/Inspection").Section,
      import("../../shared/Inspection").InspectionResult
    >
  >;
  consoleHtmlModel?: ConsoleHtmlModel;
  pipelineNodeLogHtmlModel?: ConsoleHtmlModel;
  hasLoaded: boolean;
  /** Bind incoming stage links on the first successful status, including retries. */
  initialRunToken?: number;
  /** Session state supplied by the extension for this load. */
  followState?: Pick<
    Extract<BuildDetailsStateMessage, { type: "buildFollowingChanged" }>,
    "followTargetToken" | "buildNumber" | "queueId" | "following"
  >;
  /** Webview-only: approve/reject requests awaiting `pendingInputActionComplete`. */
  processingInputActions: Record<string, PendingInputProcessingAction>;
  activeRequestId?: string;
};

export type BuildDetailsAction =
  | BuildDetailsStateMessage
  | { type: "setFollowLog"; value: boolean }
  | { type: "startPendingInputAction"; inputId: string; action: PendingInputProcessingAction }
  | { type: "startBuildAction"; requestId: string }
  | { type: "updateDetails"; payload: BuildDetailsUpdateMessage };
export const DEFAULT_INSIGHTS: BuildFailureInsightsViewModel = {
  changelogItems: [],
  changelogOverflow: 0,
  testSummaryLabel: EMPTY_TEST_RESULTS_LABEL,
  hasFailedTests: false,
  testResultsHint: undefined,
  artifacts: [],
  artifactsOverflow: 0
};

const DEFAULT_TESTS_SUMMARY: BuildTestsSummaryViewModel = {
  totalCount: 0,
  failedCount: 0,
  skippedCount: 0,
  passedCount: 0,
  summaryLabel: EMPTY_TEST_RESULTS_LABEL,
  hasAnyResults: false,
  hasDetailedResults: false,
  detailsUnavailable: false,
  logsIncluded: false,
  canLoadLogs: false
};

const DEFAULT_TEST_STATE: BuildDetailsTestStateViewModel = {
  summary: DEFAULT_TESTS_SUMMARY,
  results: {
    items: [],
    loading: false
  }
};
export const DEFAULT_COVERAGE_STATE: BuildDetailsCoverageStateViewModel = {
  status: "disabled",
  showTab: false,
  qualityGates: [],
  modifiedFiles: [],
  summaryOnly: false
};

const FALLBACK_STATE: BuildDetailsState = {
  displayName: "Build Details",
  relationships: EMPTY_BUILD_RELATIONSHIPS,
  navigation: EMPTY_BUILD_NAVIGATION,
  description: undefined,
  keptForever: false,
  canDelete: false,
  canManage: false,
  resultLabel: "Unknown",
  resultClass: "neutral",
  durationLabel: "Unknown",
  timestampLabel: "Unknown",
  culpritsLabel: "Unknown",
  pipelineStagesLoading: false,
  pipelineStages: [],
  pipelineNodeLog: {
    text: "",
    truncated: false,
    loading: false
  },
  testState: DEFAULT_TEST_STATE,
  coverageState: DEFAULT_COVERAGE_STATE,
  insights: DEFAULT_INSIGHTS,
  diagnostics: EMPTY_BUILD_DIAGNOSTICS,
  pendingInputs: [],
  consoleText: "",
  consoleHtml: undefined,
  consoleHtmlModel: undefined,
  pipelineNodeLogHtmlModel: undefined,
  consoleTruncated: false,
  consoleMaxChars: 0,
  errors: [],
  followLog: true,
  loading: true,
  hasLoaded: false,
  processingInputActions: Object.create(null),
  activeRequestId: undefined
};
export function buildInitialState(initialState: BuildDetailsViewModel): BuildDetailsState {
  const merged = mergeBuildDetailsDefaults(initialState);
  const parsed = merged.consoleHtml ? parseConsoleHtml(merged.consoleHtml) : undefined;
  const tail = parsed && trimConsoleHtml(parsed, merged.consoleMaxChars, merged.consoleTruncated);
  return {
    ...merged,
    initialRunToken: merged.buildNumber !== undefined ? merged.actionMenu?.targetToken : undefined,
    pipelineNodeLogHtmlModel: parsePipelineNodeLogHtml(merged.pipelineNodeLog),
    consoleHtml: undefined,
    consoleHtmlModel: tail?.model,
    consoleTruncated: tail?.truncated ?? merged.consoleTruncated,
    hasLoaded: !merged.loading,
    processingInputActions: Object.create(null),
    activeRequestId: undefined
  };
}
export function buildDetailsReducer(
  state: BuildDetailsState,
  action: BuildDetailsAction
): BuildDetailsState {
  switch (action.type) {
    case "inspectionResult": {
      if (
        action.generation !== state.insights.inspection?.generation ||
        action.loadToken !== state.loadToken
      )
        return state;
      const old = state.sections?.[action.section];
      return {
        ...state,
        sections: {
          ...state.sections,
          [action.section]: { ...action, model: action.model ?? old?.model }
        }
      };
    }
    // The host sends read failures and recoveries through setErrors. The bytes
    // themselves may be a retained snapshot delivered after a failed read.
    case "appendConsole": {
      if (!action.text) {
        return state;
      }
      return {
        ...state,
        consoleText: state.consoleText + action.text,
        consoleHtml: undefined,
        consoleHtmlModel: undefined
      };
    }
    case "appendConsoleHtml": {
      if (!action.html) {
        return state;
      }
      const appended = appendConsoleHtmlModel(state.consoleHtmlModel, action.html);
      const tail = trimConsoleHtml(appended, state.consoleMaxChars, state.consoleTruncated);
      return {
        ...state,
        consoleHtml: undefined,
        consoleHtmlModel: tail.model,
        consoleTruncated: tail.truncated
      };
    }
    case "setConsole": {
      return {
        ...state,
        consoleText: action.text,
        consoleHtml: undefined,
        consoleHtmlModel: undefined,
        consoleTruncated: action.truncated
      };
    }
    case "setConsoleHtml": {
      const parsed = parseConsoleHtml(action.html);
      const tail = trimConsoleHtml(parsed, state.consoleMaxChars, action.truncated);
      return {
        ...state,
        consoleHtml: undefined,
        consoleHtmlModel: tail.model,
        consoleTruncated: tail.truncated
      };
    }
    case "setPipelineNodeLog": {
      return {
        ...state,
        pipelineNodeLog: action.log,
        pipelineNodeLogHtmlModel: parsePipelineNodeLogHtml(action.log)
      };
    }
    case "appendPipelineNodeLogHtml": {
      if (state.pipelineNodeLog.target?.key !== action.targetKey || !action.html) {
        return state;
      }
      const appendedModel = appendConsoleHtmlModel(state.pipelineNodeLogHtmlModel, action.html);
      // Progressive node logs have no host-side window, so cap accumulation to
      // the same character budget as the main console stream.
      const tail = trimConsoleHtml(
        appendedModel,
        state.consoleMaxChars,
        state.pipelineNodeLog.truncated
      );
      return {
        ...state,
        pipelineNodeLog: {
          ...state.pipelineNodeLog,
          text: tail.model.text,
          truncated: tail.truncated,
          html: undefined,
          loading: false,
          error: undefined
        },
        pipelineNodeLogHtmlModel: tail.model
      };
    }
    case "setPipelineNodeLogLoading": {
      if (!matchesPipelineLogTarget(state, action.targetKey)) {
        return state;
      }
      return {
        ...state,
        pipelineNodeLog: {
          ...state.pipelineNodeLog,
          loading: action.loading
        }
      };
    }
    case "setPipelineNodeLogError": {
      if (!matchesPipelineLogTarget(state, action.targetKey)) {
        return state;
      }
      return {
        ...state,
        pipelineNodeLog: {
          ...state.pipelineNodeLog,
          loading: false,
          error: action.error
        }
      };
    }
    case "setErrors": {
      const { consoleError, displayErrors } = splitBuildDetailsErrors(action.errors);
      return {
        ...state,
        errors: displayErrors,
        consoleError
      };
    }
    case "setBuildRelationships": {
      return { ...state, relationships: action.relationships };
    }
    case "buildFollowingChanged": {
      if (
        action.loadToken !== state.loadToken ||
        (state.followState && action.followTargetToken < state.followState.followTargetToken)
      )
        return state;
      const { followTargetToken, buildNumber, queueId, following } = action;
      return { ...state, followState: { followTargetToken, buildNumber, queueId, following } };
    }
    case "setBuildNavigation": {
      return { ...state, navigation: action.navigation };
    }
    case "setBuildDiagnostics": {
      return { ...state, diagnostics: action.diagnostics };
    }
    case "setFollowLog": {
      return { ...state, followLog: action.value };
    }
    case "setLoading": {
      return { ...state, loading: action.value };
    }
    case "startPendingInputAction": {
      if (Object.hasOwn(state.processingInputActions, action.inputId)) {
        return state;
      }
      return {
        ...state,
        processingInputActions: Object.assign(Object.create(null), state.processingInputActions, {
          [action.inputId]: action.action
        })
      };
    }
    case "startBuildAction": {
      return state.activeRequestId ? state : { ...state, activeRequestId: action.requestId };
    }
    case "buildActionComplete": {
      if (
        state.loadToken !== action.loadToken ||
        state.actionMenu?.targetToken !== action.targetToken ||
        state.activeRequestId !== action.requestId
      )
        return state;
      return { ...state, activeRequestId: undefined };
    }
    case "pendingInputActionComplete": {
      return {
        ...state,
        processingInputActions: omitKey(state.processingInputActions, action.inputId)
      };
    }
    case "updateDetails": {
      const payload = action.payload;
      if (payload.loadToken !== undefined && payload.loadToken !== state.loadToken) return state;
      if (
        payload.actionMenu &&
        state.actionMenu &&
        payload.actionMenu.targetToken < state.actionMenu.targetToken
      )
        return state;
      return {
        ...state,
        actionMenu: payload.actionMenu,
        initialRunToken:
          state.initialRunToken ??
          (payload.buildNumber !== undefined ? payload.actionMenu?.targetToken : undefined),
        activeRequestId:
          state.actionMenu?.targetToken === payload.actionMenu?.targetToken
            ? state.activeRequestId
            : undefined,
        followTargetToken: payload.followTargetToken,
        buildNumber: payload.buildNumber,
        queueId: payload.queueId,
        displayName: payload.displayName,
        description: payload.description,
        keptForever: payload.keptForever,
        canDelete: payload.canDelete,
        canManage: payload.canManage,
        resultLabel: payload.resultLabel,
        resultClass: payload.resultClass,
        durationLabel: payload.durationLabel,
        timestampLabel: payload.timestampLabel,
        culpritsLabel: payload.culpritsLabel,
        pipelineStagesLoading: payload.pipelineStagesLoading,
        testState:
          payload.reuseTestItems &&
          payload.buildNumber === state.buildNumber &&
          payload.queueId === state.queueId
            ? {
                ...payload.testState,
                results: { ...payload.testState.results, items: state.testState.results.items }
              }
            : payload.testState,
        coverageState: payload.coverageState,
        sections:
          payload.insights.inspection?.generation === state.insights.inspection?.generation
            ? state.sections
            : undefined,
        insights: payload.insights,
        pipelineStages: payload.pipelineStages,
        pipelineNodeLog: payload.pipelineNodeLog,
        pipelineNodeLogHtmlModel:
          parsePipelineNodeLogHtml(payload.pipelineNodeLog) ??
          (state.pipelineNodeLog.target?.key === payload.pipelineNodeLog.target?.key
            ? state.pipelineNodeLogHtmlModel
            : undefined),
        pendingInputs: payload.pendingInputs ?? [],
        processingInputActions: prunePendingInputActions(
          state.processingInputActions,
          payload.pendingInputs ?? []
        ),
        hasLoaded: true
      };
    }
    default:
      return state;
  }
}
export function getInitialState(): BuildDetailsViewModel {
  return readInitialPanelState(FALLBACK_STATE, mergeBuildDetailsDefaults);
}

function mergeBuildDetailsDefaults(
  candidate: BuildDetailsViewModel
): BuildDetailsViewModel & Pick<BuildDetailsState, "diagnostics" | "loading"> {
  return {
    ...FALLBACK_STATE,
    ...candidate,
    relationships: candidate.relationships ?? EMPTY_BUILD_RELATIONSHIPS,
    navigation: candidate.navigation ?? EMPTY_BUILD_NAVIGATION,
    testState: candidate.testState ?? DEFAULT_TEST_STATE,
    coverageState: candidate.coverageState ?? DEFAULT_COVERAGE_STATE,
    insights: candidate.insights ?? DEFAULT_INSIGHTS,
    diagnostics: candidate.diagnostics ?? EMPTY_BUILD_DIAGNOSTICS,
    pipelineNodeLog: candidate.pipelineNodeLog ?? FALLBACK_STATE.pipelineNodeLog,
    pendingInputs: candidate.pendingInputs ?? [],
    loading: candidate.loading ?? false
  };
}

function parsePipelineNodeLogHtml(log: { html?: string }): ConsoleHtmlModel | undefined {
  return log.html ? parseConsoleHtml(log.html) : undefined;
}

function trimConsoleHtml(
  source: ConsoleHtmlModel,
  maxChars: number,
  truncated: boolean
): { model: ConsoleHtmlModel; truncated: boolean } {
  const model = maxChars > 0 ? trimConsoleHtmlModelToTail(source, maxChars) : source;
  return { model, truncated: truncated || model !== source };
}

function appendConsoleHtmlModel(
  current: ConsoleHtmlModel | undefined,
  htmlChunk: string
): ConsoleHtmlModel {
  const parsed = parseConsoleHtml(htmlChunk);
  if (!current) {
    return parsed;
  }
  return {
    nodes: [...current.nodes, ...parsed.nodes],
    text: current.text + parsed.text
  };
}

function omitKey<T>(record: Record<string, T>, key: string): Record<string, T> {
  if (!Object.hasOwn(record, key)) {
    return record;
  }
  const rest: Record<string, T> = Object.assign(Object.create(null), record);
  delete rest[key];
  return rest;
}

// Inputs that are no longer pending cannot be acted on again, so drop their busy state.
function prunePendingInputActions(
  current: Record<string, PendingInputProcessingAction>,
  pendingInputs: ReadonlyArray<{ id: string }>
): Record<string, PendingInputProcessingAction> {
  const ids = Object.keys(current);
  if (ids.length === 0) {
    return current;
  }
  const activeIds = new Set(pendingInputs.map((input) => input.id));
  if (ids.every((id) => activeIds.has(id))) {
    return current;
  }
  const next: Record<string, PendingInputProcessingAction> = Object.create(null);
  for (const id of ids) {
    if (activeIds.has(id)) {
      next[id] = current[id];
    }
  }
  return next;
}

function matchesPipelineLogTarget(state: BuildDetailsState, targetKey?: string): boolean {
  return !targetKey || state.pipelineNodeLog.target?.key === targetKey;
}
