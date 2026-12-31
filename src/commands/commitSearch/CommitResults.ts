import * as vscode from "vscode";
import {
  type CommitEvidence,
  type CommitMatch,
  type CommitSearchRequest,
  type CommitSearchResult,
  searchCommits
} from "../../commitSearch/CommitSearch";
import { formatOptionalLocaleTimestamp } from "../../formatters/DisplayFormatters";
import { displayEnvironment, formatEnvironmentDisplayName } from "../../jenkins/EnvironmentLabels";
import { buildIcon } from "../../tree/formatters";
import { type Choice, type PickerFlow, selectionError } from "../../ui/PickerFlow";
import type { PaletteTargets } from "../palette/PaletteTargets";

type Query = Omit<CommitSearchRequest, "signal">;
type ResultChoice = CommitMatch | "stop";
type Action = "details" | "log" | "browser" | "copy";

const evidenceNames: Record<CommitEvidence["kind"], string> = {
  checkout: "Checkout",
  prSource: "Pull request source",
  testedMerge: "Tested merge",
  changelog: "Changelog only",
  unverified: "Unverified revision"
};

function evidenceLabel(evidence: CommitEvidence, observations: CommitEvidence[]) {
  const proof = evidence.ambiguous
    ? "Ambiguous"
    : evidence.verified
      ? "Verified"
      : evidence.kind === "changelog" || evidence.kind === "unverified"
        ? ""
        : "Unverified";
  const kind =
    evidence.kind === "changelog" &&
    observations.some((other) => other.sha === evidence.sha && other.kind !== "changelog")
      ? "Changelog"
      : evidenceNames[evidence.kind];
  return [
    [proof, kind].filter(Boolean).join(" "),
    evidence.sha,
    evidence.repository,
    evidence.testedSha && evidence.testedSha !== evidence.sha
      ? `Tested ${evidence.testedSha}`
      : undefined
  ]
    .filter(Boolean)
    .join(" · ");
}

function summary(result: CommitSearchResult) {
  return `${result.matches.length} matches · ${result.jobs} jobs · ${result.builds} builds · ${result.requests} requests`;
}

function warnings(result: CommitSearchResult, running: boolean) {
  const messages: string[] = [];
  if (result.ambiguousPrefixes.length)
    messages.push(
      `Ambiguous prefix — ${result.ambiguousPrefixes.length} matching commits. Compare full SHAs or search again.`
    );
  if (result.ambiguousRepositories.length)
    messages.push(`Ambiguous repository — ${result.ambiguousRepositories.join(", ")}`);
  if (result.cancelled && !running) messages.push("Search stopped — results are incomplete.");
  for (const issue of result.issues) messages.push(`Incomplete — ${issue}`);
  return messages.map((label) => ({ label: `$(warning) ${label}`, alwaysShow: true }));
}

function resultRows(
  { environment }: Query,
  result: CommitSearchResult,
  running: boolean
): Choice<ResultChoice>[] {
  const rows: Choice<ResultChoice>[] = [];
  if (running)
    rows.push({
      label: "$(debug-stop) Stop Search and Keep Results",
      description: summary(result),
      value: "stop",
      alwaysShow: true
    });
  else if (!result.matches.length)
    rows.push({
      label: "No matching builds found",
      description: summary(result),
      alwaysShow: true
    });
  else rows.push({ label: summary(result), kind: vscode.QuickPickItemKind.Separator });
  rows.push(...warnings(result, running));
  for (const match of result.matches) {
    const { build, jobName, branch, evidence } = match;
    rows.push({
      id: build.url,
      label: `$(${buildIcon(build).id}) ${jobName} #${build.number}`,
      description: [
        formatEnvironmentDisplayName(environment),
        branch && `$(git-branch) ${branch}`,
        build.building ? "Running" : (build.result ?? "Unknown result"),
        formatOptionalLocaleTimestamp(build.timestamp) || "Time unavailable"
      ]
        .filter(Boolean)
        .join(" · "),
      detail: evidence.map((item) => evidenceLabel(item, evidence)).join("  /  "),
      value: match
    });
  }
  return rows;
}

function emptyResult(): CommitSearchResult {
  return {
    matches: [],
    jobs: 0,
    builds: 0,
    requests: 0,
    issues: [],
    ambiguousPrefixes: [],
    ambiguousRepositories: [],
    cancelled: false
  };
}

/** Reuse only the last displayed result when Back returns from the action menu. */
export class CommitResults {
  private previous?: { key: string; result: CommitSearchResult };

  async pick(flow: PickerFlow, palette: PaletteTargets, query: Query, authRevision: number) {
    const { environment, sha, scope } = query;
    const key = JSON.stringify([
      environment.scope,
      environment.environmentId,
      environment.url,
      authRevision,
      scope,
      sha
    ]);
    const placeholder = `Builds matching ${sha} · ${displayEnvironment(environment)}`;
    const load = async (
      signal: AbortSignal,
      publish: (rows: Choice<ResultChoice>[]) => void,
      refresh: boolean
    ) => {
      if (!refresh && this.previous?.key === key)
        return resultRows(query, this.previous.result, false);
      let result = emptyResult();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const update = (progress: CommitSearchResult) => {
        if (signal.aborted) return;
        result = progress;
        this.previous = { key, result: { ...result, cancelled: true } };
        // Coalesce fast cached pages without losing a partial result on Stop.
        if (!timer)
          timer = setTimeout(() => {
            timer = undefined;
            if (!signal.aborted) publish(resultRows(query, result, true));
          }, 100);
      };
      update(result);
      publish(resultRows(query, result, true));
      try {
        result = await searchCommits(
          { ...query, signal },
          { data: palette.data, history: palette.history },
          update
        );
      } catch (error) {
        result = { ...result, issues: [...result.issues, selectionError(error)] };
      } finally {
        clearTimeout(timer);
      }
      if (signal.aborted) return [];
      this.previous = { key, result };
      return resultRows(query, result, false);
    };
    // Stop aborts the live request through PickerFlow. Its next step shows the saved snapshot.
    let step = 0;
    let selected: ResultChoice;
    do {
      selected = await flow.pick<ResultChoice>(`${key}:${step++}`, placeholder, load);
    } while (selected === "stop");
    const snapshot = this.previous?.result ?? emptyResult();
    // The coalesced picker may still be showing a run contradicted by a later page.
    if (!snapshot.matches.includes(selected))
      throw new Error("The selected build changed during the search. Search again.");
    const action = await flow.pick<Action>(
      "commit-action",
      `${selected.jobName} #${selected.build.number} · ${displayEnvironment(environment)}`,
      async () => [
        { label: "$(open-preview) View Build Details", value: "details" },
        { label: "$(output) Preview Log", value: "log" },
        { label: "$(link-external) Open in Jenkins", value: "browser" },
        { label: "$(copy) Copy Jenkins Link", value: "copy" },
        ...warnings(snapshot, false),
        ...selected.evidence.map((item) => ({
          label: `$(git-commit) ${evidenceLabel(item, selected.evidence)}`
        }))
      ]
    );
    return { match: selected, action };
  }
}
