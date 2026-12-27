import { randomUUID } from "node:crypto";
import * as vscode from "vscode";
import {
  getBuildParameterRedactionOptions,
  getExtensionConfiguration
} from "../../../extension/ExtensionConfig";
import { formatBuildParameterValue } from "../../../shared/build/BuildParameterFormatting";
import type { ParameterVetoes } from "../../../shared/build/BuildParameterHistory";
import {
  hasBuildParameters,
  type ProtectedBuildParameter,
  parameterDefinitionFailure,
  protectBuildParameters,
  rememberBuildParameterVetoes
} from "../../../shared/build/BuildParameterProtection";
import {
  PARAMETER_CHUNK_SIZE,
  PARAMETERS_PAGE_SIZE,
  type ParameterItem,
  type ParametersModel,
  type ParametersRequest
} from "../shared/Parameters";
import type { InspectionContext } from "./InspectionContext";

interface ParametersSnapshot {
  invalidation?: AbortSignal;
  policy: string;
  status: ParametersModel["status"];
  rows: ParameterItem[];
}

function parameterItem(row: ProtectedBuildParameter): ParameterItem {
  if (row.status !== "visible") return row;
  const { name, value: raw } = row;
  const kind = Array.isArray(raw)
    ? "List"
    : typeof raw === "number"
      ? "Number"
      : typeof raw === "boolean"
        ? "Boolean"
        : "String";
  const value = formatBuildParameterValue(raw);
  return { name, kind, status: "visible", id: randomUUID(), value, length: value.length };
}

function snapshotStatus(
  rowCount: number,
  nameCount: number,
  complete: boolean
): ParametersModel["status"] {
  if (rowCount) return complete ? "available" : "partial";
  if (!complete) return "unavailable";
  return nameCount ? "filtered" : "empty";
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
    private readonly protectedNames: ParameterVetoes = new Set<string>()
  ) {}

  private invalidateStaleSnapshot() {
    const policy = getBuildParameterRedactionOptions(getExtensionConfiguration());
    if (this.snapshot?.invalidation?.aborted || this.snapshot?.policy !== JSON.stringify(policy))
      this.snapshot = undefined;
    // A tooltip or comparison may have established a veto since the last page.
    if (
      this.snapshot?.rows.some(
        (row) => row.status === "visible" && this.protectedNames.has(row.name)
      )
    )
      this.snapshot = undefined;
  }

  async handle(
    request: ParametersRequest,
    signal: AbortSignal
  ): Promise<ParametersModel | undefined> {
    signal.throwIfAborted();
    this.ctx.assertCurrent();
    this.invalidateStaleSnapshot();
    if (request.kind === "copy") {
      // An empty response leaves the old buttons in the webview. Withdraw
      // revoked IDs and offer the existing Retry action without copying.
      if (!this.snapshot)
        return { status: "unavailable", total: 0, matched: 0, offset: 0, items: [] };
      const row = this.snapshot.rows.find(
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
      rememberBuildParameterVetoes(actions, this.protectedNames);
      const { jobUrl, data, environment } = this.ctx;
      const definitions = !hasBuildParameters(actions)
        ? []
        : jobUrl
          ? await data
              .getJobParameters(environment, jobUrl, { signal, bypassCache: true })
              .catch(parameterDefinitionFailure)
          : undefined;
      signal.throwIfAborted();
      this.ctx.assertCurrent();
      const currentPolicy = getBuildParameterRedactionOptions(getExtensionConfiguration());
      const { rows, complete, nameCount, invalidation } = protectBuildParameters(
        actions,
        definitions,
        currentPolicy,
        this.protectedNames
      );
      this.snapshot = {
        invalidation,
        policy: JSON.stringify(currentPolicy),
        status: snapshotStatus(rows.length, nameCount, complete && Array.isArray(definitions)),
        rows: rows.map(parameterItem)
      };
    }
    return page(this.snapshot, request);
  }
}
