import type { JenkinsEnvironmentRef } from "../../jenkins/JenkinsEnvironmentRef";
import { resolveExactJobUrlForEnvironment } from "../../jenkins/urls";
import type { JenkinsDiagnosticProfileBindingStore } from "../../storage/JenkinsDiagnosticProfileBindingStore";
import type { EnvironmentScope } from "../../storage/JenkinsEnvironmentStore";
import type { JenkinsParameterPresetStore } from "../../storage/JenkinsParameterPresetStore";
import type { JenkinsPinStore } from "../../storage/JenkinsPinStore";
import type { JenkinsWatchStore } from "../../storage/JenkinsWatchStore";

export interface JobMetadataStores {
  bindingStore: JenkinsDiagnosticProfileBindingStore;
  presetStore: JenkinsParameterPresetStore;
  pinStore: JenkinsPinStore;
  watchStore: JenkinsWatchStore;
}

export interface JobMetadataContext {
  scope: EnvironmentScope;
  environmentId: string;
  jobUrl: string;
  aliases?: readonly string[];
}

export function jobMetadataContext(
  stores: JobMetadataStores,
  job: { environment: JenkinsEnvironmentRef; jobUrl: string; aliases?: readonly string[] }
): JobMetadataContext {
  const { environment, jobUrl } = job;
  const { scope, environmentId } = environment;
  if (!job.aliases) return { scope, environmentId, jobUrl };
  const bindings = stores.bindingStore
    .listBindings()
    .filter((entry) => entry.scope === scope && entry.environmentId === environmentId)
    .map((entry) => entry.jobScopeUrl);
  const aliases = [
    ...job.aliases,
    ...bindings,
    ...stores.presetStore.jobAliases(environment, jobUrl)
  ].filter(
    (url) => resolveExactJobUrlForEnvironment(environment.url, url, "comparison") === jobUrl
  );
  return { scope, environmentId, jobUrl, aliases };
}
function storageKeys(context: JobMetadataContext) {
  return [...new Set([context.jobUrl, ...(context.aliases ?? [])])];
}

export interface JobMetadataUpdateResult {
  failures: unknown[];
}

type JobMetadataOperation = () => Promise<unknown>;

async function settleJobMetadataOperations(
  operations: JobMetadataOperation[]
): Promise<JobMetadataUpdateResult> {
  const results = await Promise.allSettled(
    operations.map((operation) => Promise.resolve().then(operation))
  );

  return {
    failures: results.flatMap((result) => (result.status === "rejected" ? [result.reason] : []))
  };
}

export async function updateJobMetadataOnRename(
  stores: JobMetadataStores,
  context: JobMetadataContext,
  newJobUrl: string,
  newJobName: string
): Promise<JobMetadataUpdateResult> {
  return settleJobMetadataOperations(
    storageKeys(context).flatMap((jobUrl) => [
      () =>
        stores.bindingStore.updateBindingUrl(
          context.scope,
          context.environmentId,
          jobUrl,
          newJobUrl
        ),
      () =>
        stores.presetStore.updatePresetUrl(context.scope, context.environmentId, jobUrl, newJobUrl),
      () =>
        stores.pinStore.updatePinUrl(
          context.scope,
          context.environmentId,
          jobUrl,
          newJobUrl,
          newJobName
        ),
      () =>
        stores.watchStore.updateWatchUrl(
          context.scope,
          context.environmentId,
          jobUrl,
          newJobUrl,
          newJobName
        )
    ])
  );
}

export async function removeJobMetadataOnDelete(
  stores: JobMetadataStores,
  context: JobMetadataContext
): Promise<JobMetadataUpdateResult> {
  return settleJobMetadataOperations(
    storageKeys(context).flatMap((jobUrl) => [
      () => stores.bindingStore.removeBindingsForJob(context.scope, context.environmentId, jobUrl),
      () => stores.presetStore.removePresetsForJob(context.scope, context.environmentId, jobUrl),
      () => stores.pinStore.removePin(context.scope, context.environmentId, jobUrl),
      () => stores.watchStore.removeWatch(context.scope, context.environmentId, jobUrl)
    ])
  );
}
