import type { JenkinsEnvironmentRef } from "../../jenkins/JenkinsEnvironmentRef";
import { resolveBuildIdentityForEnvironment } from "../../jenkins/urls";
import { isBuildQueueId, isBuildTimestamp } from "./BuildCompletionEvidence";

export interface ParameterVetoes {
  add(name: string): void;
  has(name: string): boolean;
}

interface RunEvidence {
  queueId?: number;
  timestamp?: number;
}
interface RunRecord extends RunEvidence {
  names: Set<string>;
  remaining: number;
  readers: number;
  incomplete?: boolean;
}

interface BuildHistory {
  records: RunRecord[];
}

const LIMIT = 50;
// Bound both the number and the total size of names retained per observation.
const NAME_BUDGET = 16_384;

// Match the Details navigation window by canonical URL. A recycled number
// can have several distinct observations, even for one open selection.
function observation(history: BuildHistory, selection: RunEvidence) {
  const queueId = isBuildQueueId(selection.queueId) ? selection.queueId : undefined;
  const timestamp = isBuildTimestamp(selection.timestamp) ? selection.timestamp : undefined;
  const index = history.records.findIndex(
    (r) => r.queueId === queueId && r.timestamp === timestamp
  );
  const record: RunRecord =
    index < 0
      ? { queueId, timestamp, names: new Set<string>(), remaining: NAME_BUDGET, readers: 0 }
      : history.records.splice(index, 1)[0];
  record.readers++;
  history.records.push(record);
  return record;
}

function compatible(a: RunEvidence, b: RunEvidence) {
  return (
    (a.queueId === undefined || b.queueId === undefined || a.queueId === b.queueId) &&
    (a.timestamp === undefined || b.timestamp === undefined || a.timestamp === b.timestamp)
  );
}

// A long-lived panel must not pin every recycled build at the same URL.
// Prefer losing unrelated evidence. If an ambiguous active selection has
// too many compatible observations, keep it masked until it can be verified.
function trimRecords({ records }: BuildHistory) {
  if (records.length <= LIMIT) return;
  const active = records.filter((record) => record.readers);
  const inactive = records.filter((record) => !record.readers);
  if (!inactive.length) return;
  const oldest =
    inactive.find((record) => !active.some((reader) => compatible(reader, record))) ?? inactive[0];
  records.splice(records.indexOf(oldest), 1);
  if (oldest.names.size || oldest.incomplete) {
    for (const reader of active) {
      if (compatible(reader, oldest)) reader.incomplete = true;
    }
  }
}

export class BuildParameterHistory {
  // All three display adapters use the same data service for this extension host.
  private static readonly histories = new WeakMap<object, BuildParameterHistory>();
  static forService(service: object) {
    let history = BuildParameterHistory.histories.get(service);
    if (!history) {
      history = new BuildParameterHistory();
      BuildParameterHistory.histories.set(service, history);
    }
    return history;
  }

  private readonly builds = new Map<string, BuildHistory>();
  private readonly navigation = new Set<string>();

  retain(
    environment: JenkinsEnvironmentRef,
    selection: RunEvidence & { buildUrl: string },
    forNavigation = false
  ) {
    const identity = resolveBuildIdentityForEnvironment(
      environment.url,
      selection.buildUrl,
      "comparison",
      undefined,
      "configured"
    );
    const key = JSON.stringify([
      environment.scope,
      environment.environmentId,
      environment.url,
      identity?.buildUrl ?? selection.buildUrl
    ]);
    const history: BuildHistory = this.builds.get(key) ?? { records: [] };
    let record = observation(history, selection);
    trimRecords(history);
    this.builds.delete(key);
    this.builds.set(key, history);
    if (forNavigation) {
      this.navigation.delete(key);
      this.navigation.add(key);
      if (this.navigation.size > LIMIT) {
        const oldest = this.navigation.values().next().value;
        if (oldest) this.navigation.delete(oldest);
      }
    }
    this.trim();
    const names: ParameterVetoes = {
      add: (name) => {
        if (record.incomplete || record.names.has(name)) return;
        record.remaining -= Math.max(16, name.length);
        if (record.remaining < 0) {
          record.incomplete = true;
          record.names.clear();
        } else record.names.add(name);
      },
      // Consult compatible observations without copying ambiguous evidence
      // into other runs.
      has: (name) =>
        history.records.some(
          (other) => compatible(record, other) && (other.incomplete || other.names.has(name))
        )
    };
    return {
      names,
      updateIdentity: () => {
        const previous = record;
        previous.readers--;
        record = observation(history, selection);
        if (previous.incomplete && compatible(previous, record)) record.incomplete = true;
        trimRecords(history);
      },
      release: () => {
        record.readers--;
        trimRecords(history);
        this.trim();
      }
    };
  }

  private trim() {
    for (const [key, history] of this.builds) {
      if (this.builds.size <= LIMIT + this.navigation.size) break;
      if (!history.records.some((record) => record.readers) && !this.navigation.has(key))
        this.builds.delete(key);
    }
  }
}
