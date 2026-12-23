import { type BuildRelationship, extractUpstreamBuilds } from "../../../jenkins/BuildRelationships";
import type { JenkinsBuildCause, JenkinsBuildDetails } from "../../../jenkins/types";
import { exactBuildNumber } from "../../../shared/build/BuildNumberReferences";
import { toPlainTextDescription } from "../../../shared/html";
import { isPlainRecord } from "../../../shared/runtimeGuards";
import type { BuildCause } from "../shared/Metadata";

const REBUILD = "com.sonyericsson.rebuild.RebuildCause";
const REPLAY = "org.jenkinsci.plugins.workflow.cps.replay.ReplayCause";
const RESTART =
  "org.jenkinsci.plugins.pipeline.modeldefinition.causes.RestartDeclarativePipelineCause";

// Only a known plugin's concrete cause class establishes the kind of event.
// For instance, BranchEventCause need not have involved a pull request.
const labels = new Map([
  ["hudson.model.Cause$UserCause", "Manual trigger"],
  ["hudson.model.Cause$UserIdCause", "Manual trigger"],
  ["hudson.model.Cause$RemoteCause", "Remote trigger"],
  ["hudson.model.Cause$UpstreamCause", "Upstream build"],
  ["org.jenkinsci.plugins.workflow.support.steps.build.BuildUpstreamCause", "Upstream build"],
  ["hudson.triggers.SCMTrigger$SCMTriggerCause", "SCM change"],
  ["com.cloudbees.jenkins.GitHubPushCause", "GitHub push"],
  ["hudson.triggers.TimerTrigger$TimerTriggerCause", "Scheduled trigger"],
  [
    "org.jenkinsci.plugins.parameterizedscheduler.ParameterizedTimerTriggerCause",
    "Scheduled trigger"
  ],
  ["jenkins.branch.BranchIndexingCause", "Branch indexing"],
  ["jenkins.branch.BranchEventCause", "Branch event"],
  ["org.jenkinsci.plugins.ghprb.GhprbCause", "Pull request event"],
  ["com.cloudbees.jenkins.GitHubPullRequestCause", "Pull request event"],
  [REBUILD, "Rebuild"],
  [REPLAY, "Pipeline replay"],
  [RESTART, "Restart from stage"]
]);

export function causesForBuild(details: JenkinsBuildDetails): JenkinsBuildCause[] | undefined {
  let causes: JenkinsBuildCause[] | undefined;
  for (const action of Array.isArray(details.actions) ? details.actions : []) {
    if (!isPlainRecord(action) || !Array.isArray(action.causes)) continue;
    for (const cause of action.causes) {
      if (!isPlainRecord(cause)) continue;
      causes ??= [];
      causes.push(cause);
    }
    if (!action.causes.length) causes ??= [];
  }
  return causes;
}

export function describeCause(cause: JenkinsBuildCause): BuildCause {
  const className = typeof cause._class === "string" ? cause._class : "";
  const simple = className
    .split(/[.$]/)
    .at(-1)
    ?.replace(/([a-z])([A-Z])/g, "$1 $2");
  const label = labels.get(className) ?? toPlainTextDescription(simple, 120) ?? "Unknown trigger";
  const user = toPlainTextDescription(cause.userName) ?? toPlainTextDescription(cause.userId);
  const description = toPlainTextDescription(cause.shortDescription, 1000);
  const stage = className === RESTART && toPlainTextDescription(cause.originStage);
  return { label: stage ? `${label} · ${stage}` : label, user, description };
}

export function triggerSummary(details: JenkinsBuildDetails): string | undefined {
  const causes = causesForBuild(details);
  if (!causes?.length) return;
  const { label, user, description } = describeCause(causes[0]);
  const summary = user
    ? `${label} · ${user}`
    : label === "Unknown trigger"
      ? (description ?? label)
      : label;
  const extra = causes.length - 1;
  return `${toPlainTextDescription(summary, 100) ?? "Unknown trigger"}${extra ? ` +${extra} more` : ""}`;
}

// Some versions expose only the plugin's description. Accept its exact #N
// templates, never a display name, a number in a stage, or arbitrary prose.
function originNumber(cause: JenkinsBuildCause): number | undefined {
  const text = typeof cause.shortDescription === "string" ? cause.shortDescription : "";
  if (cause._class === REBUILD) return cause.upstreamBuild;
  const replay = cause._class === REPLAY;
  if (!replay && cause._class !== RESTART) return;
  const field = replay ? cause.originalNumber : cause.originRunNumber;
  const match = replay
    ? (/^(?:Replayed|Rebuilt) (#[^#]+)$/.exec(text) ?? /^基于(#[^#]+) 回放$/.exec(text))
    : /^Restarted from build (#[^#]+?)(?:, stage [\s\S]+)?$/.exec(text);
  const described = exactBuildNumber(match?.[1]);
  if (described === undefined) return field;
  return field === undefined || field === described ? described : undefined;
}

export function causeReference(
  environmentUrl: string,
  cause: JenkinsBuildCause,
  details: JenkinsBuildDetails,
  jobName: string | undefined,
  sameJob: (number: number) => BuildRelationship | undefined
) {
  if (cause.upstreamUrl !== undefined) {
    const [source] = extractUpstreamBuilds(environmentUrl, {
      number: details.number,
      url: details.url,
      actions: [{ causes: [cause] }]
    });
    if (cause.upstreamProject && source?.jobName !== cause.upstreamProject) return;
    return source;
  }
  const number = originNumber(cause);
  if (!number || (cause.upstreamProject && cause.upstreamProject !== jobName)) return;
  return sameJob(number);
}
