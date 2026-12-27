import { IncompleteParameterDefinitions } from "../../jenkins/client/JenkinsParameters";
import { cacheInvalidation } from "../../jenkins/data/JenkinsDataCache";
import { mapJobParameter } from "../../jenkins/data/JenkinsParameterMapping";
import type { JobParameter } from "../../jenkins/JenkinsDataService";
import { isPlainRecord } from "../runtimeGuards";
import {
  type BuildParameterFilterOptions,
  normalizeBuildParameterName
} from "./BuildParameterCollection";
import { shouldIncludeBuildParameter, shouldMaskBuildParameter } from "./BuildParameterFilters";
import type { ParameterVetoes } from "./BuildParameterHistory";
import { safeParameterType } from "./BuildParameterTypes";

export interface BuildParameterRedactionOptions extends BuildParameterFilterOptions {
  maskValue: string;
}

type Scalar = string | number | boolean;
export type ProtectedBuildParameter =
  | { name: string; status: "visible"; value: Scalar | Scalar[] }
  | { name: string; status: "masked"; replacement: string }
  | { name: string; status: "unavailable" };

function definitionTypes(definitions: JobParameter[] | undefined, protectedNames: ParameterVetoes) {
  const types = new Map<string, string>();
  for (const definition of definitions ?? []) {
    const name = normalizeBuildParameterName(definition?.name);
    if (!name) continue;
    const type = safeParameterType("definition", definition.rawType, definition.rawClass);
    if (
      !type ||
      types.has(name) ||
      definition.kind === "password" ||
      definition.kind === "credentials" ||
      (definition.isSensitive !== undefined && definition.isSensitive !== false)
    ) {
      protectedNames.add(name);
    } else {
      types.set(name, type);
    }
  }
  return types;
}

function unsafeBuildType(item: Record<string, unknown>, definition?: string) {
  if ([item.sensitive, item.isSensitive].some((flag) => flag !== undefined && flag !== false))
    return true;
  if (item._class === undefined && item.type === undefined)
    return item.sensitive !== false && item.isSensitive !== false;
  const type = safeParameterType("value", item._class, item.type);
  if (!type) return true;
  if (!definition || type === definition) return false;
  // Jenkins records several string-backed definitions as StringParameterValue.
  return !(
    type === "string" &&
    ["choice", "text", "extendedchoice", "multichoice", "multiselect", "whide"].includes(definition)
  );
}

function isScalar(value: unknown): value is Scalar {
  return (
    typeof value === "string" ||
    typeof value === "boolean" ||
    (typeof value === "number" && Number.isFinite(value))
  );
}

export function hasBuildParameters(actions: unknown): boolean {
  return (
    Array.isArray(actions) &&
    actions.some(
      (action) =>
        isPlainRecord(action) && Array.isArray(action.parameters) && action.parameters.length > 0
    )
  );
}

export function parameterDefinitionFailure(error: unknown) {
  return error instanceof IncompleteParameterDefinitions ? error : undefined;
}

export type InspectionDefinitions = JobParameter[] | IncompleteParameterDefinitions | undefined;

function inspectActions(
  actions: unknown,
  protectedNames: ParameterVetoes,
  types?: Map<string, string>
) {
  const items = new Map<string, Record<string, unknown>>();
  let complete = Array.isArray(actions);
  function inspectItem(item: unknown) {
    const name = isPlainRecord(item) && normalizeBuildParameterName(item.name);
    if (!name || name.length > 1024) {
      complete = false;
      return;
    }
    if (items.has(name) || unsafeBuildType(item, types?.get(name))) protectedNames.add(name);
    items.set(name, item);
  }

  for (const action of Array.isArray(actions) ? actions : []) {
    if (action === null) continue;
    if (!isPlainRecord(action)) {
      complete = false;
      continue;
    }
    if (!Array.isArray(action.parameters)) {
      if ("parameters" in action || action._class === "hudson.model.ParametersAction")
        complete = false;
      continue;
    }
    for (const item of action.parameters) inspectItem(item);
  }
  return { items, complete };
}

function inspectDefinitions(definitions: InspectionDefinitions, protectedNames: ParameterVetoes) {
  return definitionTypes(
    definitions instanceof IncompleteParameterDefinitions
      ? definitions.entries.map(mapJobParameter)
      : definitions,
    protectedNames
  );
}

// A verified response can establish a veto even if a later lookup or the
// other half of a comparison fails. No values are read in this pass.
export function rememberBuildParameterVetoes(
  actions: unknown,
  protectedNames: ParameterVetoes,
  definitions?: InspectionDefinitions
) {
  inspectActions(
    actions,
    protectedNames,
    definitions && inspectDefinitions(definitions, protectedNames)
  );
}

// Inspect every occurrence before filtering. Only affirmative vetoes survive
// retries. A failed or missing definition masks this read and can be retried.
export function protectBuildParameters(
  actions: unknown,
  definitions: InspectionDefinitions,
  policy: BuildParameterRedactionOptions,
  protectedNames: ParameterVetoes = new Set<string>()
) {
  const rows: ProtectedBuildParameter[] = [];
  const invalidation = cacheInvalidation(definitions);
  const types = inspectDefinitions(definitions, protectedNames);
  const { items, complete } = inspectActions(actions, protectedNames, types);
  for (const [name, item] of items) {
    if (!shouldIncludeBuildParameter(name, policy.allowList, policy.denyList)) continue;
    if (
      invalidation?.aborted ||
      !Array.isArray(definitions) ||
      !types.has(name) ||
      protectedNames.has(name) ||
      shouldMaskBuildParameter(name, policy.maskPatterns)
    ) {
      rows.push({ name, status: "masked", replacement: policy.maskValue });
      continue;
    }
    const value = item.value;
    if (isScalar(value) || (Array.isArray(value) && value.every(isScalar))) {
      rows.push({ name, status: "visible", value });
    } else rows.push({ name, status: "unavailable" });
  }
  return { rows, complete, nameCount: items.size, invalidation };
}
