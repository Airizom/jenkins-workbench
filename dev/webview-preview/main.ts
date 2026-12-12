import { isComparisonActionMessage } from "../../src/panels/buildCompare/shared/BuildComparePanelMessages";
import { isRunBuildActionMessage } from "../../src/panels/buildDetails/shared/BuildDetailsPanelMessages";
import { buildCompareScenarios } from "./fixtures/buildCompare";
import { buildDetailsScenarios } from "./fixtures/buildDetails";
import { environmentDiagnosticsScenarios } from "./fixtures/environmentDiagnostics";
import { jobHistoryScenarios } from "./fixtures/jobHistory";
import { nodeCapacityScenarios } from "./fixtures/nodeCapacity";
import { nodeDetailsScenarios } from "./fixtures/nodeDetails";
import { type PreviewThemeName, previewThemes } from "./themes";

type PanelName =
  | "buildDetails"
  | "buildCompare"
  | "jobHistory"
  | "jobHistoryEmbedded"
  | "nodeCapacity"
  | "nodeDetails"
  | "environmentDiagnostics";

const panels: Record<
  PanelName,
  {
    scenarios: Record<string, unknown>;
    load: () => Promise<unknown>;
    /** Panels that receive their model by message (not `__INITIAL_STATE__`) get it after "ready". */
    postScenarioOnReady?: boolean;
  }
> = {
  buildDetails: {
    scenarios: buildDetailsScenarios,
    load: () => import("../../src/panels/buildDetails/webview/index")
  },
  buildCompare: {
    scenarios: buildCompareScenarios,
    load: () => import("../../src/panels/buildCompare/webview/index")
  },
  jobHistory: {
    scenarios: jobHistoryScenarios,
    load: () => import("../../src/panels/jobHistory/webview/index"),
    postScenarioOnReady: true
  },
  jobHistoryEmbedded: {
    scenarios: jobHistoryScenarios,
    load: () => import("./jobHistoryEmbedded"),
    postScenarioOnReady: true
  },
  nodeCapacity: {
    scenarios: nodeCapacityScenarios,
    load: () => import("../../src/panels/nodeCapacity/webview/index")
  },
  environmentDiagnostics: {
    scenarios: environmentDiagnosticsScenarios,
    load: () => import("../../src/panels/environmentDiagnostics/webview/index")
  },
  nodeDetails: {
    scenarios: nodeDetailsScenarios,
    load: () => import("../../src/panels/nodeDetails/webview/index")
  }
};

const params = new URLSearchParams(window.location.search);
const panelName = (params.get("panel") ?? "buildDetails") as PanelName;
const themeName = (params.get("theme") ?? "dark") as PreviewThemeName;
const panel = panels[panelName] ?? panels.buildDetails;
const scenarioName = params.get("scenario") ?? Object.keys(panel.scenarios)[0];
const theme = previewThemes[themeName] ?? previewThemes.dark;

for (const [name, value] of Object.entries(theme.vars)) {
  document.documentElement.style.setProperty(name, value);
}
document.body.classList.add(...theme.bodyClasses);
document.title = `${panelName} / ${scenarioName} / ${themeName}`;

let panelState: unknown;
const globals = window as unknown as Record<string, unknown>;
globals.__INITIAL_STATE__ = panel.scenarios[scenarioName];
globals.acquireVsCodeApi = () => ({
  postMessage: (message: unknown) => {
    console.info("[webview → extension]", message);
    if (panel === panels.buildDetails && isRunBuildActionMessage(message)) {
      const { requestId, targetToken, loadToken } = message;
      window.postMessage({ type: "buildActionComplete", requestId, targetToken, loadToken }, "*");
    }
    if (panel === panels.buildCompare && isComparisonActionMessage(message)) {
      // The preview has no extension host picker. Simulate dismissal.
      window.postMessage({ type: "comparisonActionEnded", revision: message.revision }, "*");
    }
    const action = (message as { action?: unknown } | null)?.action;
    if (panel.postScenarioOnReady && action === "ready")
      setTimeout(() => window.postMessage(panel.scenarios[scenarioName], "*"));
  },
  getState: () => panelState,
  setState: (state: unknown) => {
    panelState = state;
    return state;
  }
});

void panel.load();
