import type * as vscode from "vscode";
import {
  type EnvironmentPanelRenderOptions,
  EnvironmentPanelView
} from "../shared/webview/PanelViewHelpers";
import type { BuildDetailsPanelState } from "./BuildDetailsPanelState";
import { renderBuildDetailsHtml } from "./BuildDetailsRenderer";
import { buildUpdateMessageFromState } from "./BuildDetailsUpdateBuilder";
import type { BuildDetailsViewModel } from "./BuildDetailsViewModel";
import type { BuildDetailsOutgoingMessage } from "./shared/BuildDetailsPanelMessages";

export type BuildDetailsPanelRenderOptions = EnvironmentPanelRenderOptions;

export class BuildDetailsPanelView extends EnvironmentPanelView<BuildDetailsViewModel> {
  private sentRows?: {
    report: BuildDetailsPanelState["currentTestReport"];
    run: BuildDetailsPanelState["runTarget"];
    buildNumber?: number;
    queueId?: number;
    logs: boolean;
    source?: (className?: string) => boolean;
  };

  constructor(panel: vscode.WebviewPanel, extensionUri: vscode.Uri) {
    super(panel, extensionUri, "buildDetails", "build", "Build Details", renderBuildDetailsHtml);
  }

  renderBuildDetails(
    model: BuildDetailsViewModel,
    assets: NonNullable<ReturnType<BuildDetailsPanelView["resolveAssets"]>>,
    options: BuildDetailsPanelRenderOptions
  ): void {
    this.sentRows = undefined;
    this.renderModel(model, assets, options);
  }

  isVisible(): boolean {
    return this.panel.visible;
  }

  postMessage(message: BuildDetailsOutgoingMessage): void {
    void this.panel.webview.postMessage(message);
  }

  postStateUpdate(
    state: BuildDetailsPanelState,
    options?: {
      canOpenSource?: (className?: string) => boolean;
      loadToken?: number;
      coverageEnabled?: boolean;
      forceFull?: boolean;
    }
  ): void {
    const rows = {
      report: state.currentTestReport,
      run: state.runTarget,
      buildNumber: state.currentDetails?.number,
      queueId: state.currentDetails?.queueId,
      logs: state.testReportLogsIncluded,
      source: options?.canOpenSource
    };
    const previous = this.sentRows;
    const reuseTestItems = Boolean(
      !options?.forceFull &&
        this.isVisible() &&
        rows.report &&
        previous &&
        rows.report === previous.report &&
        rows.run === previous.run &&
        rows.buildNumber === previous.buildNumber &&
        rows.queueId === previous.queueId &&
        rows.logs === previous.logs &&
        rows.source === previous.source
    );
    const message = buildUpdateMessageFromState(state, { ...options, reuseTestItems });
    // Associate all partial messages with the full snapshot they rely on.
    if (!reuseTestItems) this.sentRows = this.isVisible() && rows.report ? rows : undefined;
    const snapshot = this.sentRows;
    const invalidate = () => {
      if (this.sentRows === snapshot) this.sentRows = undefined;
    };
    void Promise.resolve(this.panel.webview.postMessage(message)).then((delivered) => {
      if (!delivered) invalidate();
    }, invalidate);
  }

  postErrors(errors: string[]): void {
    this.postMessage({ type: "setErrors", errors });
  }

  setLoading(value: boolean): void {
    this.postMessage({ type: "setLoading", value });
  }

  postConsoleSnapshot(snapshot: {
    consoleTextResult?: { text: string; truncated: boolean };
    consoleHtmlResult?: { html: string; truncated: boolean };
  }): void {
    if (snapshot.consoleHtmlResult) {
      this.postMessage({
        type: "setConsoleHtml",
        html: snapshot.consoleHtmlResult.html,
        truncated: snapshot.consoleHtmlResult.truncated
      });
      return;
    }
    if (!snapshot.consoleTextResult) {
      return;
    }
    this.postMessage({
      type: "setConsole",
      text: snapshot.consoleTextResult.text,
      truncated: snapshot.consoleTextResult.truncated
    });
  }
}
