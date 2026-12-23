import { randomUUID } from "node:crypto";
import * as vscode from "vscode";
import type { JenkinsNodeInfo } from "../../../jenkins/JenkinsDataService";
import { isPipelineRun } from "../../../jenkins/types";
import { buildActionUrl, resolveExactJobUrlForEnvironment } from "../../../jenkins/urls";
import { isBuildQueueId } from "../../../shared/build/BuildCompletionEvidence";
import type { ExecutionModel, ExecutionRequest } from "../shared/Execution";
import { buildAllocations, labels, matchesExecutable } from "./BuildAllocations";
import { buildTiming } from "./BuildTiming";
import type { InspectionContext } from "./InspectionContext";

function workspacePath(value: unknown) {
  if (typeof value !== "string" || value.length > 1024 || !/^(\/|[A-Za-z]:[\\/]|\\\\)/.test(value))
    return;
  if (/[\r\n?#]/.test(value) || value.includes("://") || /@tmp[\\/]secretFiles/i.test(value))
    return;
  return value;
}

export class ExecutionSection {
  private page = 0;
  private inventory: ExecutionModel["inventory"] = "idle";
  private nodes: JenkinsNodeInfo[] = [];
  private targets = new Map<string, JenkinsNodeInfo>();
  private queued?: number;
  private queueChecked = false;
  constructor(private readonly ctx: InspectionContext) {}

  private workspaceUrl() {
    const { jobUrl, details, environment, pipeline } = this.ctx;
    if (!jobUrl || pipeline || isPipelineRun(details._class)) return;
    if (details._class !== "hudson.model.FreeStyleBuild" && !workspacePath(details.workspace))
      return;
    const job = resolveExactJobUrlForEnvironment(environment.url, jobUrl, "request", "configured");
    return job && buildActionUrl(job, "ws/");
  }

  private model(): ExecutionModel {
    const { details, pipeline } = this.ctx;
    const targets = new Map<string, JenkinsNodeInfo>();
    const priorIds = new Map([...this.targets].map(([id, node]) => [node.nodeUrl, id]));
    const allocations = buildAllocations(
      this.ctx,
      this.nodes,
      (node) => {
        const id = priorIds.get(node.nodeUrl) ?? randomUUID();
        targets.set(id, node);
        return id;
      },
      this.page
    );
    this.page = allocations.page;
    this.targets = targets;
    const executor = details.executor?.number;
    const timing = buildTiming(
      { ...details, timestamp: details.timestamp ?? this.ctx.selectedTimestamp },
      pipeline,
      this.queued
    );
    return {
      ...allocations,
      timing,
      queue:
        timing.queued !== undefined
          ? "available"
          : this.queueChecked || !isBuildQueueId(this.ctx.selectedQueueId ?? details.queueId)
            ? "unavailable"
            : "idle",
      inventory: this.inventory,
      workspace: workspacePath(details.workspace),
      canBrowseWorkspace: !!this.workspaceUrl(),
      assignedLabels: labels(details.assignedLabels),
      executor:
        typeof executor === "number" && Number.isSafeInteger(executor) && executor >= 0
          ? executor
          : undefined
    };
  }

  private async loadQueue(check: () => void) {
    const { environment, data, details } = this.ctx;
    const id = this.ctx.selectedQueueId ?? details.queueId;
    if (isBuildQueueId(id) && !this.queued) {
      const item = await data.getQueueItem(environment, id).catch(() => undefined);
      check();
      this.queueChecked = true;
      if (item?.id === id && matchesExecutable(this.ctx, item.executable)) {
        this.queued = item.inQueueSince;
      }
    }
  }

  async handle(
    request: ExecutionRequest,
    signal: AbortSignal
  ): Promise<ExecutionModel | undefined> {
    const { environment, data } = this.ctx;
    const check = () => {
      signal.throwIfAborted();
      this.ctx.assertCurrent();
    };
    check();
    switch (request.kind) {
      case "page":
        this.page = request.page;
        return this.model();
      case "load":
        return this.model();
      case "queue": {
        await this.loadQueue(check);
        return this.model();
      }
      case "inventory": {
        const list = await data
          .getNodes(environment, { mode: this.inventory === "idle" ? "cached" : "refresh" })
          .catch(() => undefined);
        check();
        this.nodes = Array.isArray(list) ? list : [];
        this.inventory = Array.isArray(list) ? "loaded" : "unavailable";
        return this.model();
      }
      case "capacity":
        await vscode.commands.executeCommand("jenkinsWorkbench.showNodeCapacity", environment);
        return;
      case "workspace": {
        const url = this.workspaceUrl();
        if (url) await vscode.env.openExternal(vscode.Uri.parse(url));
        return;
      }
      case "node":
      case "jenkins": {
        const node = this.targets.get(request.targetId);
        if (!node?.nodeUrl) return;
        if (request.kind === "node") {
          const { NodeTreeItem } = await import("../../../tree/items/TreeNodeItems");
          check();
          await vscode.commands.executeCommand(
            "jenkinsWorkbench.showNodeDetails",
            new NodeTreeItem(environment, node)
          );
        } else {
          await vscode.env.openExternal(vscode.Uri.parse(node.nodeUrl));
        }
        return;
      }
    }
  }
}
