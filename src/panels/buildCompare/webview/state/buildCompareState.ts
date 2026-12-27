import { readInjectedPanelState } from "../../../shared/webview/state/createPanelStateHelpers";
import type {
  BuildCompareConsoleSectionViewModel,
  BuildCompareViewModel
} from "../../shared/BuildCompareContracts";
import type {
  ComparisonAction,
  UpdateParameterSectionMessage
} from "../../shared/BuildComparePanelMessages";
import type { SourceUpdateMessage } from "../../shared/SourceChanges";

/** Host round trips the webview starts; the header disables both while one runs. */
export type BuildCompareBusyAction = "refresh" | "swap" | ComparisonAction;

export interface BuildCompareActionError {
  action: BuildCompareBusyAction;
  message: string;
  external?: boolean;
}

export interface BuildCompareState {
  model: BuildCompareViewModel;
  busyAction?: BuildCompareBusyAction;
  replacing?: boolean;
  /** Last refresh/swap failure; the previous comparison stays on screen. */
  actionError?: BuildCompareActionError;
  /** Increments each time a refresh/swap lands, so the app can confirm it once. */
  completedAction?: { action: BuildCompareBusyAction; sequence: number };
}

export type BuildCompareAction =
  | UpdateParameterSectionMessage
  | SourceUpdateMessage
  | { type: "updateConsoleSection"; console: BuildCompareConsoleSectionViewModel }
  | { type: "replacementStarted" }
  | { type: "replaceComparison"; model: BuildCompareViewModel; external?: boolean }
  | { type: "startAction"; action: BuildCompareBusyAction }
  | { type: "actionEnded" }
  | { type: "actionFailed"; message: string; external?: boolean };

export function createBuildCompareState(model: BuildCompareViewModel): BuildCompareState {
  return { model };
}

export function buildCompareReducer(
  state: BuildCompareState,
  action: BuildCompareAction
): BuildCompareState {
  switch (action.type) {
    case "updateSourceChanges":
      if (
        action.revision !== state.model.revision ||
        action.source.generation <= state.model.source.generation
      )
        return state;
      return { ...state, model: { ...state.model, source: action.source } };
    case "updateParameterSection":
      return action.revision === state.model.revision
        ? { ...state, model: { ...state.model, parameters: action.parameters } }
        : state;
    case "updateConsoleSection":
      return { ...state, model: { ...state.model, console: action.console } };
    case "replacementStarted":
      return { ...state, replacing: true, busyAction: undefined, actionError: undefined };
    case "replaceComparison":
      return {
        model: action.model,
        completedAction:
          !action.external && state.busyAction
            ? {
                action: state.busyAction,
                sequence: (state.completedAction?.sequence ?? 0) + 1
              }
            : state.completedAction
      };
    case "actionEnded":
      return { ...state, busyAction: undefined, replacing: false };
    case "startAction":
      if (state.busyAction || state.replacing) return state;
      return { ...state, busyAction: action.action, actionError: undefined };
    case "actionFailed":
      return {
        ...state,
        busyAction: undefined,
        replacing: false,
        actionError: {
          action: state.busyAction ?? "refresh",
          message: action.message,
          ...(action.external && { external: true })
        }
      };
    default:
      return state;
  }
}

export function getInitialState(): BuildCompareViewModel | undefined {
  return readInjectedPanelState<BuildCompareViewModel>();
}
