import * as vscode from "vscode";
import type { JenkinsEnvironmentRef } from "../jenkins/JenkinsEnvironmentRef";
import {
  comparisonJobIdentity,
  ensureTrailingSlash,
  parseSavedComparisonUrl,
  resolveBuildIdentityForEnvironment
} from "../jenkins/urls";
import { isBuildQueueId, isBuildTimestamp } from "../shared/build/BuildCompletionEvidence";
import { isPlainRecord, isPositiveSafeInteger } from "../shared/runtimeGuards";
import {
  type EnvironmentRecordsCopy,
  type EnvironmentRecordsRef,
  isSameEnvironmentRecordsRef,
  NO_RECORDS_COPIED
} from "./EnvironmentRecordCopy";
import type { EnvironmentRecordStore } from "./EnvironmentRecordParticipant";
import type { EnvironmentScope } from "./JenkinsEnvironmentStore";
import { createSerialTaskQueue } from "./SerialTaskQueue";

export interface SavedFollow {
  id: string;
  environment: JenkinsEnvironmentRef;
  jobUrl?: string;
  buildUrl?: string;
  buildNumber?: number;
  queueId?: number;
  inQueueSince?: number;
  timestamp?: number;
  controllerChanged?: boolean;
}

const KEY = "jenkinsWorkbench.followedBuilds.v1";

function safeUrl(value: unknown) {
  if (typeof value !== "string" || /[?#]/.test(value)) return;
  const url = parseSavedComparisonUrl(value);
  return url && ensureTrailingSlash(url.href);
}

function followTarget(value: Record<string, unknown>) {
  if (!isPlainRecord(value.environment)) return;
  const { id } = value;
  const { scope, environmentId } = value.environment;
  const url = safeUrl(value.environment.url);
  const jobUrl = safeUrl(value.jobUrl);
  if (
    !url ||
    (scope !== "workspace" && scope !== "global") ||
    typeof environmentId !== "string" ||
    !environmentId ||
    typeof id !== "string" ||
    !id ||
    (value.jobUrl !== undefined && !jobUrl?.startsWith(url))
  )
    return;
  const environment: JenkinsEnvironmentRef = { scope, environmentId, url };
  return { id, environment, ...(jobUrl && { jobUrl }) };
}

function followRecord(value: Record<string, unknown>): SavedFollow | undefined {
  const target = followTarget(value);
  if (!target) return;
  const { queueId, inQueueSince, controllerChanged } = value;
  if (
    (queueId !== undefined && !isBuildQueueId(queueId)) ||
    (inQueueSince !== undefined && (!queueId || !isBuildTimestamp(inQueueSince))) ||
    (controllerChanged !== undefined && typeof controllerChanged !== "boolean")
  )
    return;
  return {
    ...target,
    ...(queueId && { queueId }),
    ...(inQueueSince && { inQueueSince }),
    ...(controllerChanged && { controllerChanged })
  };
}

/** Whitelist on both read and write. Never serialize the original environment, label or queue data. */
function snapshot(value: unknown): SavedFollow | undefined {
  if (!isPlainRecord(value)) return;
  const record = followRecord(value);
  if (!record) return;
  const {
    queueId,
    environment: { url }
  } = record;
  const { buildNumber, timestamp } = value;
  if (timestamp !== undefined && !isBuildTimestamp(timestamp)) return;
  if (value.buildUrl === undefined)
    return queueId && buildNumber === undefined && timestamp === undefined ? record : undefined;
  const buildUrl = safeUrl(value.buildUrl);
  if (!buildUrl?.startsWith(url) || !isPositiveSafeInteger(buildNumber) || (!queueId && !timestamp))
    return;
  const run = resolveBuildIdentityForEnvironment(
    url,
    buildUrl,
    "request",
    { buildNumber },
    "configured"
  );
  if (run?.buildNumber !== buildNumber || run.buildUrl !== buildUrl) return;
  return { ...record, buildUrl, buildNumber, ...(timestamp && { timestamp }) };
}

function runKey(saved: SavedFollow) {
  if (!saved.buildUrl || !saved.buildNumber) return;
  return (
    resolveBuildIdentityForEnvironment(
      saved.environment.url,
      saved.buildUrl,
      "comparison",
      { buildNumber: saved.buildNumber },
      "configured"
    )?.buildUrl ?? saved.buildUrl
  );
}

function savedJob(record: SavedFollow) {
  const url = record.buildUrl ? new URL("../", record.buildUrl).href : record.jobUrl;
  return url && comparisonJobIdentity(record.environment.url, url, "configured");
}

function conflicts(a?: number, b?: number) {
  return a && b && a !== b;
}

function predatesQueue(build: SavedFollow, queue: SavedFollow) {
  return queue.inQueueSince && build.timestamp && build.timestamp < queue.inQueueSince;
}

function sameTarget(left: SavedFollow, right: SavedFollow) {
  if (left.buildUrl && right.buildUrl) {
    if (runKey(left) !== runKey(right)) return false;
  } else if (left.jobUrl || right.jobUrl || left.buildUrl || right.buildUrl) {
    const job = savedJob(left);
    if (!job || job !== savedJob(right)) return false;
  }
  return true;
}

function sameSubscription(left: SavedFollow, right: SavedFollow): boolean {
  if (
    left.environment.url !== right.environment.url ||
    !!left.controllerChanged !== !!right.controllerChanged ||
    conflicts(left.timestamp, right.timestamp) ||
    conflicts(left.inQueueSince, right.inQueueSince) ||
    predatesQueue(right, left) ||
    predatesQueue(left, right) ||
    conflicts(left.queueId, right.queueId)
  )
    return false;
  // Numbered URLs can be reused. Only discard a source follow when the
  // destination shares positive identity evidence for that run.
  if (!sameTarget(left, right)) return false;
  return (
    (left.queueId !== undefined && left.queueId === right.queueId) ||
    (left.timestamp !== undefined && left.timestamp === right.timestamp)
  );
}

function matches(left: SavedFollow, right: SavedFollow) {
  return JSON.stringify(left) === JSON.stringify(right);
}

function removeExpected(current: Map<string, SavedFollow>, expected: (SavedFollow | undefined)[]) {
  for (const before of expected) {
    if (!before) return false;
    const stored = current.get(before.id);
    if (!stored || !matches(stored, before)) return false;
    current.delete(before.id);
  }
  return true;
}

/** One workspace owns each subscription even when its controller is a global environment. */
export class JenkinsFollowStore implements EnvironmentRecordStore, vscode.Disposable {
  private readonly mutate = createSerialTaskQueue();
  private readonly changes = new vscode.EventEmitter<void>();
  readonly onDidChangeEnvironmentRecords = this.changes.event;
  constructor(private readonly state: vscode.Memento) {}

  dispose() {
    this.changes.dispose();
  }

  list(): SavedFollow[] {
    const stored = this.state.get<unknown>(KEY);
    if (!Array.isArray(stored)) return [];
    const records = new Map<string, SavedFollow>();
    for (const item of stored) {
      const record = snapshot(item);
      if (record && !records.has(record.id)) records.set(record.id, record);
    }
    return Array.from(records.values());
  }

  /** Atomically replace all owners of one run. Late polls cannot resurrect a stopped or moved follow. */
  replace(previous: readonly SavedFollow[], next?: SavedFollow): Promise<boolean> {
    const expected = previous.map(snapshot);
    const replacement = snapshot(next);
    return this.mutate(async () => {
      if (next && !replacement) return false;
      const records = this.list();
      const current = new Map(records.map((record) => [record.id, record]));
      if (!removeExpected(current, expected)) return false;
      if (replacement) {
        const existing = current.get(replacement.id);
        if (existing && !matches(existing, replacement)) return false;
        if (expected.length === 0 && existing) return true;
        if (expected.length === 1 && expected[0] && matches(expected[0], replacement)) return true;
        current.set(replacement.id, replacement);
      }
      await this.state.update(KEY, Array.from(current.values()));
      return true;
    });
  }

  clear(): Promise<void> {
    return this.mutate(async () => {
      await this.state.update(KEY, undefined);
    });
  }

  private async updateEnvironmentRecords(records: SavedFollow[]) {
    await this.state.update(KEY, records);
    this.changes.fire();
  }

  removeEnvironmentRecords(ref: EnvironmentRecordsRef): Promise<void> {
    return this.mutate(async () => {
      const records = this.list();
      const kept = records.filter(
        (record) => !isSameEnvironmentRecordsRef(record.environment, ref)
      );
      if (kept.length !== records.length) await this.updateEnvironmentRecords(kept);
    });
  }

  copyEnvironmentRecords(
    from: EnvironmentRecordsRef,
    to: EnvironmentRecordsRef
  ): Promise<EnvironmentRecordsCopy> {
    return this.mutate(async () => {
      if (isSameEnvironmentRecordsRef(from, to)) return NO_RECORDS_COPIED;
      const moved = new Map<string, { before: SavedFollow; after: SavedFollow }>();
      const records = this.list();
      const targets = records.filter((record) =>
        isSameEnvironmentRecordsRef(record.environment, to)
      );
      const updated = records.map((before) => {
        if (!isSameEnvironmentRecordsRef(before.environment, from)) return before;
        if (targets.some((target) => sameSubscription(before, target))) return before;
        const after = {
          ...before,
          environment: { ...before.environment, scope: to.scope, environmentId: to.environmentId }
        };
        moved.set(after.id, { before, after });
        return after;
      });
      if (!moved.size) return NO_RECORDS_COPIED;
      await this.updateEnvironmentRecords(updated);
      return {
        copied: moved.size,
        undo: () =>
          this.mutate(async () => {
            let changed = false;
            const restored = this.list().map((record) => {
              const change = moved.get(record.id);
              if (!change || !matches(record, change.after)) return record;
              changed = true;
              return change.before;
            });
            if (changed) await this.updateEnvironmentRecords(restored);
          })
      };
    });
  }

  rebaseFollowUrls(
    scope: EnvironmentScope,
    environmentId: string,
    oldBases: readonly string[],
    newBase: string
  ): Promise<number> {
    return this.mutate(async () => {
      const url = safeUrl(newBase);
      if (!url) throw new Error("Invalid controller URL for followed builds.");
      const old = new Set(oldBases.map(safeUrl));
      let moved = 0;
      const updated = this.list().map((record) => {
        const base = record.environment.url;
        if (
          !isSameEnvironmentRecordsRef(record.environment, { scope, environmentId }) ||
          base === url ||
          !old.has(base)
        )
          return record;
        // The saved base identifies the exact mount, even when old and new roots are nested.
        const next = snapshot({
          ...record,
          environment: { scope, environmentId, url },
          jobUrl: record.jobUrl && url + record.jobUrl.slice(base.length),
          buildUrl: record.buildUrl && url + record.buildUrl.slice(base.length),
          controllerChanged: true
        });
        if (!next) throw new Error("Could not move a followed build to the new controller URL.");
        moved++;
        return next;
      });
      if (moved) await this.updateEnvironmentRecords(updated);
      return moved;
    });
  }
}
