import { randomUUID } from "node:crypto";
import * as vscode from "vscode";
import {
  getBuildParameterRedactionOptions,
  getExtensionConfiguration
} from "../../../extension/ExtensionConfig";
import type { JobParameter } from "../../../jenkins/JenkinsDataService";
import type { JenkinsBuildDetails } from "../../../jenkins/types";
import {
  normalizeBuildParameterName,
  visitMatchingBuildParameters
} from "../../../shared/build/BuildParameterCollection";
import { formatBuildParameterValueForCompare } from "../../../shared/build/BuildParameterFormatting";
import { isPlainRecord } from "../../../shared/runtimeGuards";
import { isSensitiveParameter } from "../../../ui/buildParameterPrompts/ParameterSensitivity";
import {
  PARAMETER_CHUNK_SIZE,
  PARAMETERS_PAGE_SIZE,
  type ParameterItem,
  type ParametersModel,
  type ParametersRequest
} from "../shared/Parameters";
import type { InspectionContext } from "./InspectionContext";

type Policy = ReturnType<typeof getBuildParameterRedactionOptions>;
interface ParametersSnapshot {
  policy: string;
  status: ParametersModel["status"];
  rows: ParameterItem[];
}

const SAFE_TYPES =
  /^(?:string|text|boolean|choice|extendedchoice|multichoice|multiselect|run|file|number|double|integer|long|float|numeric|whide)(?:parameter(?:value|definition)?)?$/i;

// Never discard the package qualifier. An unfamiliar plugin can export a
// value with exactly the same simple class name as a Jenkins core type.
const CORE_CLASS =
  /^hudson\.model\.(?:String|Text|Boolean|Choice|File|Run)Parameter(?:Value|Definition)$/;
const EXTENDED_CHOICE_CLASS =
  /^com\.cwctravel\.hudson\.plugins\.extended_choice_parameter\.ExtendedChoiceParameter(?:Value|Definition)$/;
function knownType(value: unknown): boolean {
  return (
    typeof value === "string" &&
    (SAFE_TYPES.test(value) || CORE_CLASS.test(value) || EXTENDED_CHOICE_CLASS.test(value))
  );
}

// A definition describes today's job. It can flag a sensitive value even if
// Jenkins serialized it as a string, but cannot override an unknown build type.
function canDisplay(parameter: Record<string, unknown>, definition?: JobParameter): boolean {
  for (const flag of [parameter.sensitive, parameter.isSensitive]) {
    if (flag !== undefined && flag !== false) return false;
  }
  const types = [parameter._class, parameter.type].filter((type) => type !== undefined);
  return types.length
    ? types.every(knownType)
    : (parameter.sensitive === false || parameter.isSensitive === false) &&
        knownType(definition?.rawType);
}

function isScalar(value: unknown): boolean {
  return (
    typeof value === "boolean" ||
    typeof value === "string" ||
    (typeof value === "number" && Number.isFinite(value))
  );
}

function indexDefinitions(definitions: JobParameter[] | undefined, protectedNames: Set<string>) {
  const byName = new Map<string, JobParameter>();
  // This run's sensitivity vetoes survive document and policy changes.
  // Remember names only, independently of the configurable display filters.
  for (const definition of definitions ?? []) {
    const name = normalizeBuildParameterName(definition?.name);
    if (!name) continue;
    if (
      byName.has(name) ||
      isSensitiveParameter(definition) ||
      (definition.rawType !== undefined && !knownType(definition.rawType))
    )
      protectedNames.add(name);
    byName.set(name, definition);
  }

  return byName;
}

function inspectItems(
  items: unknown[],
  names: Set<string>,
  protectedNames: Set<string>,
  byName: Map<string, JobParameter>
) {
  let complete = true;
  for (const item of items) {
    if (!isPlainRecord(item)) {
      complete = false;
      continue;
    }
    const name = normalizeBuildParameterName(item.name);
    if (!name || name.length > 1024) {
      complete = false;
      continue;
    }
    // Never let the first record hide a conflicting type or sensitivity flag.
    if (names.has(name) || !canDisplay(item, byName.get(name))) protectedNames.add(name);
    names.add(name);
  }
  return complete;
}

function inspectActions(
  actions: NonNullable<JenkinsBuildDetails["actions"]>,
  byName: Map<string, JobParameter>,
  protectedNames: Set<string>,
  missingDefinitions: boolean
) {
  let incomplete = missingDefinitions;
  const names = new Set<string>();
  for (const action of actions) {
    if (action === null) continue;
    if (!isPlainRecord(action)) {
      incomplete = true;
      continue;
    }
    if (!Array.isArray(action.parameters)) {
      if ("parameters" in action || action._class === "hudson.model.ParametersAction")
        incomplete = true;
      continue;
    }
    if (!inspectItems(action.parameters, names, protectedNames, byName)) incomplete = true;
  }

  return { names, incomplete };
}

function sanitize(
  actions: JenkinsBuildDetails["actions"],
  definitions: JobParameter[] | undefined,
  policy: Policy,
  protectedNames: Set<string>
): ParametersSnapshot {
  const rows: ParameterItem[] = [];
  const snapshot: ParametersSnapshot = {
    rows,
    policy: JSON.stringify(policy),
    status: "unavailable"
  };
  if (!Array.isArray(actions)) return snapshot;

  const byName = indexDefinitions(definitions, protectedNames);
  const { names, incomplete } = inspectActions(actions, byName, protectedNames, !definitions);
  visitMatchingBuildParameters(actions, policy, (name, parameter, masked) => {
    if (!names.has(name)) return;
    if (masked || !definitions || protectedNames.has(name)) {
      rows.push({ name, status: "masked", replacement: policy.maskValue });
      return;
    }
    const raw = parameter.value;
    if (!isScalar(raw) && !(Array.isArray(raw) && raw.every(isScalar))) {
      rows.push({ name, status: "unavailable" });
      return;
    }
    const kind = Array.isArray(raw)
      ? "List"
      : typeof raw === "number"
        ? "Number"
        : typeof raw === "boolean"
          ? "Boolean"
          : "String";
    const value = Array.isArray(raw)
      ? JSON.stringify(raw)
      : formatBuildParameterValueForCompare(parameter);
    rows.push({ name, kind, status: "visible", id: randomUUID(), value, length: value.length });
  });
  if (rows.length) snapshot.status = incomplete ? "partial" : "available";
  else if (!incomplete) snapshot.status = names.size ? "filtered" : "empty";
  return snapshot;
}

function boundary(value: string, offset: number): number {
  const character = value.charCodeAt(offset);
  return character >= 0xdc00 && character <= 0xdfff ? offset + 1 : offset;
}

function page(
  snapshot: ParametersSnapshot,
  request: Extract<ParametersRequest, { kind: "load" | "page" }>
): ParametersModel {
  const { offset, query, expanded } =
    request.kind === "page" ? request : { offset: 0, query: "", expanded: undefined };
  const term = query.trim().toLowerCase();
  const matches = !term
    ? snapshot.rows
    : snapshot.rows.filter(
        (row) =>
          row.name.toLowerCase().includes(term) ||
          (row.status === "visible" && row.value.toLowerCase().includes(term))
      );
  const start = offset < matches.length ? offset : 0;
  const items = matches.slice(start, start + PARAMETERS_PAGE_SIZE).map((row) => {
    if (row.status !== "visible") return row;
    const chunk =
      expanded?.id === row.id && expanded.chunk * PARAMETER_CHUNK_SIZE < row.length
        ? expanded.chunk
        : undefined;
    const from = (chunk ?? 0) * PARAMETER_CHUNK_SIZE;
    const to =
      from +
      (chunk === undefined
        ? row.value.slice(0, 240).split("\n", 5).join("\n").length
        : PARAMETER_CHUNK_SIZE);
    return {
      ...row,
      value: row.value.slice(boundary(row.value, from), boundary(row.value, to)),
      chunk
    };
  });
  return {
    status: snapshot.status,
    total: snapshot.rows.length,
    matched: matches.length,
    offset: start,
    items
  };
}

export class ParametersSection {
  private snapshot?: ParametersSnapshot;

  constructor(
    private readonly ctx: InspectionContext,
    private readonly protectedNames = new Set<string>()
  ) {}

  async handle(
    request: ParametersRequest,
    signal: AbortSignal
  ): Promise<ParametersModel | undefined> {
    signal.throwIfAborted();
    this.ctx.assertCurrent();
    const policy = getBuildParameterRedactionOptions(getExtensionConfiguration());
    if (this.snapshot?.policy !== JSON.stringify(policy)) this.snapshot = undefined;
    if (request.kind === "copy") {
      const row = this.snapshot?.rows.find(
        (row) => row.status === "visible" && row.id === request.id
      );
      if (row?.status === "visible") await vscode.env.clipboard.writeText(row.value);
      return;
    }
    if (
      !this.snapshot ||
      this.snapshot.status === "unavailable" ||
      (request.kind === "load" && this.snapshot.status === "partial")
    ) {
      const { actions } = await this.ctx.read("parameters", signal);
      signal.throwIfAborted();
      this.ctx.assertCurrent();
      const { jobUrl, data, environment } = this.ctx;
      const needsDefinitions =
        Array.isArray(actions) &&
        actions.some(
          (action) =>
            isPlainRecord(action) &&
            "parameters" in action &&
            Array.isArray(action.parameters) &&
            action.parameters.length
        );
      const definitions = !needsDefinitions
        ? []
        : jobUrl
          ? await data.getJobParameters(environment, jobUrl, { signal }).catch(() => undefined)
          : undefined;
      signal.throwIfAborted();
      this.ctx.assertCurrent();
      this.snapshot = sanitize(
        actions,
        definitions,
        getBuildParameterRedactionOptions(getExtensionConfiguration()),
        this.protectedNames
      );
    }
    return page(this.snapshot, request);
  }
}
