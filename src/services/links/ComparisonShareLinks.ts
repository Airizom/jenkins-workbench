import * as vscode from "vscode";
import { comparisonLinkRun, comparisonSides } from "../../commands/build/BuildComparisonPair";
import { formatWorkbenchComparisonLink } from "../../extension/WorkbenchDeepLinks";
import type { BuildComparePanelLaunchRequest } from "../../panels/BuildComparePanelLauncher";
import { copyLink, escapeMarkdownLabel } from "./BuildShareLinks";

export function comparisonLinks(pair: BuildComparePanelLaunchRequest) {
  const { baseline, target } = comparisonSides(pair);
  const environmentUrl = pair.environment.url;
  const canonical = (url: string) => comparisonLinkRun(environmentUrl, url, "share");
  const from = canonical(baseline.buildUrl);
  const to = canonical(target.buildUrl);
  if (!from || !to) throw new Error("Jenkins could not verify the numbered comparison URLs.");
  const swapped = from.buildNumber > to.buildNumber;
  const workbench = formatWorkbenchComparisonLink(vscode.env.uriScheme, {
    environmentUrl,
    baselineBuildUrl: swapped ? to.buildUrl : from.buildUrl,
    targetBuildUrl: swapped ? from.buildUrl : to.buildUrl,
    swapped
  });
  if (!workbench) throw new Error("The comparison URL is invalid or too long to share.");
  const label = `Compare ${from.label} → #${to.buildNumber}`.replace(/[\r\n]+/g, " ");
  return { workbench, markdown: `[${escapeMarkdownLabel(label)}](${workbench})`, label };
}

export async function copyComparisonLink(
  pair: BuildComparePanelLaunchRequest,
  signal: AbortSignal,
  current: () => boolean = () => true
): Promise<void> {
  if (signal.aborted || !current()) return;
  const { workbench, markdown, label } = comparisonLinks(pair);
  const token = new vscode.CancellationTokenSource();
  const abort = () => token.cancel();
  signal.addEventListener("abort", abort, { once: true });
  try {
    const selection = await vscode.window.showQuickPick(
      [
        { label: "Copy Workbench Comparison Link", text: workbench },
        { label: "Copy Markdown Comparison Link", text: markdown }
      ],
      { title: "Copy Comparison Link", placeHolder: label },
      token.token
    );
    if (selection && !signal.aborted && current())
      await copyLink(selection.text, "comparison link");
  } finally {
    signal.removeEventListener("abort", abort);
    token.dispose();
  }
}
