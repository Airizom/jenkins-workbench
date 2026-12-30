import { isPlainRecord, isPositiveSafeInteger } from "../../../shared/runtimeGuards";
import { isArtifactsModel, isArtifactsRequest } from "./Artifacts";
import { isChangesModel, isChangesRequest } from "./Changes";
import { isExecutionModel, isExecutionRequest } from "./Execution";
import { isMetadataModel, isMetadataRequest } from "./Metadata";
import { isParametersModel, isParametersRequest } from "./Parameters";

export interface InspectionSummary {
  generation: number;
  hasChanges: boolean;
  hasArtifacts: boolean;
  trigger?: string;
  changesUnavailable?: boolean;
  artifactsUnavailable?: boolean;
  changesPartial?: boolean;
  artifactsPartial?: boolean;
  workflowVersion?: number;
  queueId?: number;
}

type Guarded<G> = G extends (value: unknown) => value is infer T ? T : never;

export type Section = keyof typeof guards;
export type Requests = { [K in Section]: Guarded<(typeof guards)[K]["request"]> };
export type Models = { [K in Section]: Guarded<(typeof guards)[K]["model"]> };

interface Identity {
  loadToken: number;
  generation: number;
}
export type InspectionRequest = Identity & { type: "inspectBuild" } & {
    [K in Section]: { section: K; request: Requests[K] };
  }[Section];
export type InspectionResult = Identity & {
  type: "inspectionResult";
  section: Section;
  model?: Models[Section];
  error?: string;
  loading?: boolean;
};

function optional(value: unknown, validate: (field: unknown) => boolean) {
  return value === undefined || validate(value);
}
export function isInspectionSummary(value: unknown): value is InspectionSummary {
  return (
    isPlainRecord(value) &&
    isPositiveSafeInteger(value.generation) &&
    typeof value.hasChanges === "boolean" &&
    typeof value.hasArtifacts === "boolean" &&
    optional(value.trigger, (field) => typeof field === "string") &&
    optional(value.queueId, isPositiveSafeInteger) &&
    optional(value.workflowVersion, Number.isSafeInteger) &&
    ["changesUnavailable", "artifactsUnavailable", "changesPartial", "artifactsPartial"].every(
      (k) => value[k] === undefined || typeof value[k] === "boolean"
    )
  );
}
const guards = {
  metadata: { request: isMetadataRequest, model: isMetadataModel },
  execution: { request: isExecutionRequest, model: isExecutionModel },
  changes: { request: isChangesRequest, model: isChangesModel },
  artifacts: { request: isArtifactsRequest, model: isArtifactsModel },
  parameters: { request: isParametersRequest, model: isParametersModel }
};
function envelope(value: unknown): value is Record<string, unknown> & { section: Section } {
  return (
    isPlainRecord(value) &&
    isPositiveSafeInteger(value.loadToken) &&
    isPositiveSafeInteger(value.generation) &&
    typeof value.section === "string" &&
    Object.hasOwn(guards, value.section)
  );
}
export function isInspectionRequest(value: unknown): value is InspectionRequest {
  return (
    envelope(value) &&
    value.type === "inspectBuild" &&
    Object.keys(value).length === 5 &&
    guards[value.section].request(value.request)
  );
}
export function isInspectionResult(value: unknown): value is InspectionResult {
  return (
    envelope(value) &&
    value.type === "inspectionResult" &&
    (value.model === undefined || guards[value.section].model(value.model)) &&
    (value.error === undefined || typeof value.error === "string") &&
    (value.loading === undefined || typeof value.loading === "boolean")
  );
}
