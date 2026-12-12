import * as vscode from "vscode";
import { selectionError } from "../ui/PickerFlow";
import type { JenkinsEnvironmentUrlResolver } from "./JenkinsEnvironmentUrlResolver";
import type { JenkinsWorkbenchDeepLinkBuildHandler } from "./JenkinsWorkbenchDeepLinkBuildHandler";
import type { JenkinsWorkbenchDeepLinkCompareHandler } from "./JenkinsWorkbenchDeepLinkCompareHandler";
import type { JenkinsWorkbenchDeepLinkJobHandler } from "./JenkinsWorkbenchDeepLinkJobHandler";
import {
  JENKINS_WORKBENCH_EXTENSION_ID,
  parseWorkbenchComparisonLink,
  parseWorkbenchDeepLink
} from "./WorkbenchDeepLinks";

export class JenkinsWorkbenchUriHandler implements vscode.UriHandler {
  constructor(
    private readonly environmentResolver: JenkinsEnvironmentUrlResolver,
    private readonly buildHandler: JenkinsWorkbenchDeepLinkBuildHandler,
    private readonly jobHandler: JenkinsWorkbenchDeepLinkJobHandler,
    private readonly compareHandler: Pick<JenkinsWorkbenchDeepLinkCompareHandler, "openComparison">
  ) {}

  async handleUri(uri: vscode.Uri): Promise<void> {
    const action = this.getActionCandidate(uri);
    if (action?.toLowerCase() === "compare") {
      const link = parseWorkbenchComparisonLink(uri.query);
      if (
        !link ||
        uri.scheme !== vscode.env.uriScheme ||
        uri.authority.toLowerCase() !== JENKINS_WORKBENCH_EXTENSION_ID ||
        !/^\/compare\/?$/i.test(uri.path) ||
        uri.fragment
      ) {
        void vscode.window.showErrorMessage("Invalid Jenkins Workbench comparison link.");
        return;
      }
      try {
        await this.compareHandler.openComparison(link);
      } catch (error) {
        void vscode.window.showErrorMessage(
          `Unable to open build comparison. ${selectionError(error)}`
        );
      }
      return;
    }
    const link = parseWorkbenchDeepLink(action, uri.query);
    if (!link.ok) {
      void vscode.window.showErrorMessage(link.message);
      return;
    }

    const resolved = await this.environmentResolver.resolve(link.url);
    if (!resolved) {
      return;
    }
    const { environment } = resolved;

    if (link.action === "build") {
      await this.buildHandler.openBuildDetails(
        environment,
        link.url.toString(),
        link.nodeSelection
      );
      return;
    }

    await this.jobHandler.revealJob(environment, link.url.toString());
  }

  private getActionCandidate(uri: vscode.Uri): string | undefined {
    const segments = uri.path.split("/").filter((segment) => segment.length > 0);
    return segments.length > 0 ? segments[0] : uri.authority?.trim() || undefined;
  }
}
