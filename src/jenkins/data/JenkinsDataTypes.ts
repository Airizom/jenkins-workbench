import type { BuildSourceObservation } from "../../shared/build/BuildCompletionEvidence";
import type {
  JenkinsConsoleText,
  JenkinsConsoleTextTail,
  JenkinsFlowNodeLog,
  JenkinsJobKind,
  JenkinsNode,
  JenkinsProgressiveConsoleHtml,
  JenkinsProgressiveConsoleText,
  JenkinsView,
  JenkinsWorkflowStage
} from "../JenkinsClient";

export type { BuildParameterPayload } from "../BuildParameterRequests";

export type JenkinsActionErrorCode =
  | "forbidden"
  | "not_found"
  | "auth"
  | "redirect"
  | "duplicate_item"
  | "unknown";

export type JobParameterKind =
  | "boolean"
  | "choice"
  | "password"
  | "string"
  | "credentials"
  | "run"
  | "file"
  | "text"
  | "multiChoice";

export interface JobParameter {
  name: string;
  kind: JobParameterKind;
  defaultValue?: string | number | boolean | string[];
  choices?: string[];
  description?: string;
  rawType?: string;
  rawClass?: string;
  isSensitive?: boolean;
  runProjectName?: string;
  multiSelectDelimiter?: string;
  allowsMultiple?: boolean;
  /** Set when `rawType` names a plugin type the mapper doesn't know, so `kind` is only a fallback. */
  isUnrecognizedType?: boolean;
}

export interface PendingInputAction {
  id: string;
  message: string;
  submitter?: string;
  proceedText?: string;
  proceedUrl?: string;
  abortUrl?: string;
  parameters: JobParameter[];
}

export interface PendingInputSummary {
  availability?: "supported" | "unsupported";
  awaitingInput: boolean;
  count: number;
  signature?: string;
  message?: string;
  inputs?: PendingInputSummaryEntry[];
  fetchedAt: number;
}

export interface PendingInputSummaryEntry {
  id: string;
  signature: string;
  message?: string;
}

export type ConsoleTextResult = JenkinsConsoleText;
export type ConsoleTextTailResult = JenkinsConsoleTextTail;
export type ProgressiveConsoleTextResult = JenkinsProgressiveConsoleText;
export type ProgressiveConsoleHtmlResult = JenkinsProgressiveConsoleHtml;
export type FlowNodeLogResult = JenkinsFlowNodeLog;
export type FlowNodeDetailsResult = JenkinsWorkflowStage;

/**
 * Result of a Pipeline stop escalation (`/term` or `/kill`). Only Pipeline runs expose those
 * endpoints, so other build types and a 404 from the endpoint are reported as unsupported.
 */
export type BuildStopEscalationResult =
  | { sent: true; queueId?: number }
  | "not-running"
  | "unsupported"
  | "cancelled";

/** Fresh, uncached build fields used to manage a single build. */
export interface BuildMutationGuard {
  isCurrent: () => boolean;
  verifyRun: (observed: BuildSourceObservation) => void;
}

export interface JenkinsBuildManagementState extends BuildSourceObservation {
  keepLog: boolean;
  displayName?: string;
  description?: string;
}

export interface JenkinsJobInfo {
  name: string;
  url: string;
  color?: string;
  buildable?: boolean;
  kind: JenkinsJobKind;
}

export interface JenkinsNodeInfo extends JenkinsNode {
  nodeUrl?: string;
}

export interface JenkinsViewInfo extends JenkinsView {}

export interface JenkinsRootJobCollectionScope {
  kind: "root";
}

export interface JenkinsViewJobCollectionScope {
  kind: "view";
  viewUrl: string;
}

export type JenkinsJobCollectionScope =
  | JenkinsRootJobCollectionScope
  | JenkinsViewJobCollectionScope;

export interface JenkinsJobCollectionRequest {
  scope: JenkinsJobCollectionScope;
  folderUrl?: string;
}

export interface JenkinsJobFetchOptions {
  beforeRequest?: () => void;
  signal?: AbortSignal;
  mode?: "cached" | "refresh";
}

export interface JenkinsQueueItemInfo {
  id: number;
  name: string;
  position: number;
  reason?: string;
  inQueueSince?: number;
  taskUrl?: string;
  assignedLabelName?: string;
  blocked?: boolean;
  buildable?: boolean;
  stuck?: boolean;
}

export interface JobPathSegment {
  name: string;
  url: string;
  kind: JenkinsJobKind;
}

export interface JobSearchEntry extends JenkinsJobInfo {
  fullName: string;
  path: JobPathSegment[];
}

export type CancellationChecker = () => boolean;

export interface CancellationSignal {
  isCancellationRequested: boolean;
}

export type CancellationInput = CancellationChecker | CancellationSignal;

export interface JobSearchOptions {
  signal?: AbortSignal;
  /** Called before each uncached root or folder attempt, including retries. */
  reserveRequest?: () => boolean;
  /** Opt in to a partial result when a folder cannot be read. */
  onFolderError?: (error: unknown) => void;
  mode?: "cached" | "refresh";
  cancellation?: CancellationInput;
  maxResults?: number;
  /** Optional budget for folder requests, including retries. Root reads are separate. */
  maxFolderRequests?: number;
  onLimitReached?: () => void;
  batchSize?: number;
  concurrency?: number;
  backoffBaseMs?: number;
  backoffMaxMs?: number;
  maxRetries?: number;
}
