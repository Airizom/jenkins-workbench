import { BuildActionError, CancellationError, JenkinsRequestError } from "../errors";
import type { JenkinsClient } from "../JenkinsClient";
import type { BuildMutationGuard } from "./JenkinsDataTypes";

const DELETE_REFUSED_MESSAGE =
  "Jenkins did not delete the build. It may be kept forever or protected by a dependency.";
const KEEP_RELEASE_REFUSED_MESSAGE =
  "Jenkins kept this build. It may be required by another build or retention rule.";
const KEEP_FOREVER_REFUSED_MESSAGE =
  "Jenkins did not mark this build to be kept forever. Check your permissions.";

/** Releases explicit retention only when requested, restoring it if deletion fails. */
export async function deleteBuildWithRetention(
  client: JenkinsClient,
  buildUrl: string,
  releaseKeep = false,
  active?: BuildMutationGuard
): Promise<void> {
  if (!releaseKeep && active) {
    const confirmed = await client.getBuildDetails(buildUrl, { managementOnly: true });
    active.verifyRun(confirmed);
    if (confirmed.building || confirmed.keepLog)
      throw new BuildActionError(
        "The build is now running or kept forever. Refresh the build before deleting it.",
        "unknown"
      );
  }
  const released = releaseKeep
    ? (await applyBuildKeepForever(client, buildUrl, false, active)).changed
    : false;
  try {
    if (active && !active.isCurrent()) throw new CancellationError();
    await deleteBuildAndVerify(client, buildUrl, active);
  } catch (error) {
    if (released) {
      // Restore retention even after navigation, but never toggle a replacement run.
      const rollback = active && { ...active, isCurrent: () => true };
      await restoreBuildKeepForever(client, buildUrl, rollback);
    }
    throw error;
  }
}

/**
 * Jenkins only exposes a keep-forever toggle, so the current state is read first and
 * the toggle is sent only when it differs. `changed` reports whether the toggle took.
 */
export async function applyBuildKeepForever(
  client: JenkinsClient,
  buildUrl: string,
  keep: boolean,
  active?: BuildMutationGuard
): Promise<{ value: boolean; changed: boolean }> {
  const details = await client.getBuildDetails(buildUrl, { managementOnly: true });
  const original = Boolean(details.keepLog);
  active?.verifyRun(details);
  if (active && !active.isCurrent()) throw new CancellationError();
  if (original === keep) {
    return { value: keep, changed: false };
  }
  await client.toggleBuildKeepLog(buildUrl, ...(active ? [active.isCurrent] : []));
  const verified = await client.getBuildDetails(buildUrl, { managementOnly: true });
  active?.verifyRun(verified);
  const updated = Boolean(verified.keepLog);
  if (updated === original) {
    // Exported keepLog is `getWhyKeepLog() != null`, so a build kept only by a
    // dependency reports true while its own flag is false. The toggle then set
    // that flag; send it back so the build is not left explicitly kept.
    if (!keep) {
      await client.toggleBuildKeepLog(buildUrl);
    }
    throw new BuildActionError(
      keep ? KEEP_FOREVER_REFUSED_MESSAGE : KEEP_RELEASE_REFUSED_MESSAGE,
      "unknown"
    );
  }
  return { value: updated, changed: true };
}

async function restoreBuildKeepForever(
  client: JenkinsClient,
  buildUrl: string,
  guard?: BuildMutationGuard
): Promise<void> {
  try {
    await applyBuildKeepForever(client, buildUrl, true, guard);
  } catch {
    // The delete error is the one worth reporting; the caller's refresh shows the real state.
  }
}

async function deleteBuildAndVerify(
  client: JenkinsClient,
  buildUrl: string,
  guard?: BuildMutationGuard
): Promise<void> {
  await client.deleteBuild(buildUrl, ...(guard ? [guard.isCurrent] : []));
  try {
    const details = await client.getBuildDetails(buildUrl, { statusOnly: true });
    guard?.verifyRun(details);
  } catch (error) {
    if (error instanceof JenkinsRequestError && error.statusCode === 404) {
      return;
    }
    throw error;
  }
  throw new BuildActionError(DELETE_REFUSED_MESSAGE, "unknown");
}
