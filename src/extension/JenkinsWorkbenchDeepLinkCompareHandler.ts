import { comparisonLinkRun, comparisonPair } from "../commands/build/BuildComparisonPair";
import { verifyComparisonNumber } from "../commands/palette/BuildReferences";
import type { HistoryService } from "../history/HistoryService";
import type { JenkinsDataService } from "../jenkins/JenkinsDataService";
import { formatJobUrlLabel } from "../jenkins/urls";
import type { BuildComparePanelLauncher } from "../panels/BuildComparePanelLauncher";
import { selectionError } from "../ui/PickerFlow";
import type { JenkinsEnvironmentUrlResolver } from "./JenkinsEnvironmentUrlResolver";
import type { WorkbenchComparisonLink } from "./WorkbenchDeepLinks";

/** Only accept the exact numbered routes the sharing flow emits. In particular,
 * untrusted links cannot claim a custom endpoint by supplying its number. */
function numberedRun(base: string, url: string) {
  const run = comparisonLinkRun(base, url, "share");
  const identity = comparisonLinkRun(base, url, "comparison");
  if (!run || !identity || run.buildUrl !== url)
    throw new Error(
      "The comparison link must contain two numbered builds on the specified Jenkins controller."
    );
  return {
    ...run,
    jobUrl: new URL("../", run.buildUrl).href,
    canonicalJobUrl: new URL("../", identity.buildUrl).href
  };
}

export class JenkinsWorkbenchDeepLinkCompareHandler {
  constructor(
    private readonly resolver: JenkinsEnvironmentUrlResolver,
    private readonly data: Pick<JenkinsDataService, "getBuildDetails">,
    private readonly launcher: Pick<BuildComparePanelLauncher, "show" | "beginSelection">,
    private readonly history: Pick<HistoryService, "run">
  ) {}

  async openComparison(link: WorkbenchComparisonLink): Promise<void> {
    const { signal } = this.launcher.beginSelection();
    try {
      await this.resolve(link, signal);
    } catch (error) {
      if (!signal.aborted) throw error;
    }
  }

  private async resolve(link: WorkbenchComparisonLink, signal: AbortSignal) {
    const first = numberedRun(link.environmentUrl, link.baselineBuildUrl);
    const second = numberedRun(link.environmentUrl, link.targetBuildUrl);
    if (first.canonicalJobUrl !== second.canonicalJobUrl)
      throw new Error("Comparison links require two builds of the same Jenkins job.");
    if (first.buildNumber >= second.buildNumber)
      throw new Error("The comparison link requires a baseline earlier than the target.");

    // Check both paths with longest-prefix matching before either status request.
    const match = await this.resolver.resolveComparison(new URL(first.buildUrl));
    if (!match || signal.aborted) return;
    if (match.environmentUrl !== link.environmentUrl)
      throw new Error("The comparison link identifies a different Jenkins controller.");
    const { environment } = match;
    const other = await this.resolver.resolveComparison(new URL(second.buildUrl), environment);
    if (!other || signal.aborted) return;
    const verify = (run: ReturnType<typeof numberedRun>) =>
      this.history
        .run({ environment, active: () => !signal.aborted }, async () => {
          await this.resolver.assertComparisonReady(environment);
          if (signal.aborted) throw new Error("Comparison cancelled.");
          return verifyComparisonNumber(
            this.data,
            {
              environment,
              jobUrl: run.jobUrl,
              label: formatJobUrlLabel(run.jobUrl, environment.url)
            },
            run.buildNumber,
            run.canonicalJobUrl
          );
        })
        .catch((error) => {
          throw new Error(`Build #${run.buildNumber} — ${selectionError(error)}`);
        });
    const [baseline, target] = await Promise.all([verify(first), verify(second)]);
    if (signal.aborted) return;
    await this.resolver.assertComparisonReady(environment);
    if (signal.aborted) return;
    const pair = comparisonPair(baseline, target);
    if (link.swapped) {
      [pair.baselineBuildUrl, pair.targetBuildUrl] = [pair.targetBuildUrl, pair.baselineBuildUrl];
      pair.label = baseline.label;
    }
    await this.launcher.show(pair);
  }
}
