import type { JenkinsEnvironmentRef } from "../jenkins/JenkinsEnvironmentRef";
import type { BuildRunExpectation } from "../shared/build/BuildCompletionEvidence";

export interface WatchContext {
  readonly storedJobUrl?: string;
  readonly jobLabel: string;
  readonly jobUrl: string;
  readonly environment: Readonly<
    Pick<JenkinsEnvironmentRef, "scope" | "environmentId" | "url" | "name">
  >;
}

export type WatchBuildTarget = Readonly<BuildRunExpectation & { buildUrl: string }>;

export interface WatchBuildContext extends WatchContext {
  /** A number can be reliable even when Jenkins omits the evidence needed for actions. */
  readonly buildNumber?: number;
  readonly target?: WatchBuildTarget;
}

export type WatchBuildNotification = WatchBuildContext &
  (
    | { kind: "failure" | "unstable" | "recovery" }
    | { kind: "completion"; result?: string; color?: string }
    | { kind: "pendingInput"; inputCount: number; inputMessage?: string }
  );

export type WatchNotification =
  | WatchBuildNotification
  | (WatchContext & {
      kind: "watchError";
    } & ({ reason: "missing" } | { reason: "polling"; attempts: number }));

export interface StatusNotifier {
  notify(notification: WatchNotification): void;
}
