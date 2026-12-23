import { randomUUID } from "node:crypto";
import { resolveBuildResultLabel } from "../../../formatters/BuildStatusFormatters";
import type { BuildRelationship } from "../../../jenkins/BuildRelationships";
import { resolvePermalinkBuildIdentity } from "../../../jenkins/PermalinkBuildUrl";
import type { JenkinsBuildPermalink, JenkinsBuildSummary } from "../../../jenkins/types";
import { parseJobUrl, resolveBuildIdentityForEnvironment } from "../../../jenkins/urls";
import { isBuildQueueId } from "../../../shared/build/BuildCompletionEvidence";
import { toPlainTextDescription } from "../../../shared/html";
import {
  type BuildLink,
  CAUSES_PER_PAGE,
  type MetadataModel,
  type MetadataRequest
} from "../shared/Metadata";
import { causeReference, causesForBuild, describeCause } from "./BuildCauses";
import type { InspectionContext } from "./InspectionContext";

export { triggerSummary } from "./BuildCauses";

function buildFields(
  { environment, buildUrl, details, selectedQueueId }: InspectionContext,
  jobName?: string
) {
  const fields: MetadataModel["fields"] = [];
  const add = (label: string, value?: string) => {
    if (value) fields.push({ label, value });
  };
  const url = new URL(buildUrl);
  url.username = url.password = url.search = url.hash = "";
  add("Environment", toPlainTextDescription(environment.name) ?? url.host);
  add("Job", jobName);
  add("Build", `#${details.number}`);
  add("Display name", toPlainTextDescription(details.displayName ?? details.fullDisplayName));
  add(
    "Result",
    resolveBuildResultLabel(
      typeof details.result === "string" ? details.result : undefined,
      details.building === true
    )
  );
  add("Description", toPlainTextDescription(details.description, 2000));
  if (typeof details.keepLog === "boolean") add("Keep forever", details.keepLog ? "Yes" : "No");
  const queueId = isBuildQueueId(details.queueId) ? details.queueId : selectedQueueId;
  if (isBuildQueueId(queueId)) add("Queue ID", String(queueId));
  if (url.protocol === "https:" || url.protocol === "http:") add("Jenkins build URL", url.href);
  return fields;
}

export class MetadataSection {
  private readonly targets = new Map<string, BuildRelationship | JenkinsBuildPermalink>();
  private readonly jobName?: string;
  private offset = 0;

  constructor(private readonly ctx: InspectionContext) {
    if (ctx.jobUrl) this.jobName = parseJobUrl(ctx.jobUrl, ctx.environment.url)?.fullPath.join("/");
  }

  async handle(request: MetadataRequest, signal: AbortSignal): Promise<MetadataModel | undefined> {
    signal.throwIfAborted();
    this.ctx.assertCurrent();
    if (request.kind === "load") return this.model(request.offset ?? 0);
    const destination = this.targets.get(request.targetId);
    if (!destination) return;
    let target: BuildRelationship | undefined;
    if (typeof destination === "string") {
      const { data, environment, jobUrl } = this.ctx;
      if (!jobUrl) return;
      const ref = await data.getBuildPermalink(environment, jobUrl, destination);
      signal.throwIfAborted();
      this.ctx.assertCurrent();
      if (this.targets.get(request.targetId) !== destination) return;
      target = ref && this.sameJob(ref);
    } else {
      target = destination;
    }
    if (!target) return this.model(this.offset, "Jenkins did not provide a matching build.");
    if (target.buildUrl === this.ctx.buildUrl)
      return this.model(this.offset, "You are already viewing this build.");
    await this.ctx.navigate(target);
    return undefined;
  }

  private sameJob(ref: JenkinsBuildSummary): BuildRelationship | undefined {
    const { environment, jobUrl } = this.ctx;
    if (!jobUrl || !this.jobName || !Number.isSafeInteger(ref.number) || ref.number <= 0) return;
    if (ref.url !== undefined && typeof ref.url !== "string") return;
    const identity = resolvePermalinkBuildIdentity(environment.url, jobUrl, ref.number, ref.url);
    if (!identity) return;
    // A reference may advertise an internal Jenkins origin. Compare the
    // canonical job and number but always navigate on the configured host.
    if (ref.url !== undefined) {
      const known = { buildNumber: ref.number };
      const canonical = resolveBuildIdentityForEnvironment(
        environment.url,
        identity.buildUrl,
        "comparison",
        known,
        "configured"
      );
      const reported = resolveBuildIdentityForEnvironment(
        environment.url,
        ref.url,
        "comparison",
        known
      );
      if (!reported || reported.buildUrl !== canonical?.buildUrl) return;
    }
    return {
      jobName: this.jobName,
      jobUrl,
      buildUrl: identity.buildUrl,
      number: ref.number,
      timestamp:
        typeof ref.timestamp === "number" &&
        Number.isSafeInteger(ref.timestamp) &&
        ref.timestamp > 0
          ? ref.timestamp
          : undefined,
      queueId: isBuildQueueId(ref.queueId) ? ref.queueId : undefined,
      result: typeof ref.result === "string" ? ref.result : undefined,
      building: typeof ref.building === "boolean" ? ref.building : undefined
    };
  }

  private link(label: string, target: BuildRelationship | JenkinsBuildPermalink): BuildLink {
    const targetId = randomUUID();
    this.targets.set(targetId, target);
    return { label, targetId };
  }

  private model(offset: number, notice?: string): MetadataModel {
    this.targets.clear();
    const { environment, details } = this.ctx;
    const navigation: BuildLink[] = [];
    const previous = details.previousBuild;
    const next = details.nextBuild;
    if (previous && previous.number < details.number) {
      const target = this.sameJob(previous);
      if (target) navigation.push(this.link(`Previous build #${target.number}`, target));
    }
    if (next && next.number > details.number) {
      const target = this.sameJob(next);
      if (target) navigation.push(this.link(`Next build #${target.number}`, target));
    }
    if (this.jobName)
      navigation.push(
        this.link("Last successful build", "lastSuccessfulBuild"),
        this.link("Last failed build", "lastFailedBuild"),
        this.link("Latest build", "lastBuild")
      );
    const all = causesForBuild(details);
    this.offset = offset < (all?.length ?? 0) ? offset : 0;
    const causes = (all ?? []).slice(this.offset, this.offset + CAUSES_PER_PAGE).map((cause) => {
      const item = describeCause(cause);
      const source = causeReference(environment.url, cause, details, this.jobName, (number) =>
        this.sameJob({ number })
      );
      if (source && source.buildUrl !== this.ctx.buildUrl) {
        item.source = this.link(`${source.jobName} #${source.number}`, source);
      }
      return item;
    });
    return {
      fields: buildFields(this.ctx, this.jobName),
      navigation,
      causes,
      causeCount: all?.length,
      causeOffset: this.offset,
      notice
    };
  }
}
