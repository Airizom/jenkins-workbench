import * as vscode from "vscode";
import type { EnvironmentScopedRefreshHost } from "../extension/ExtensionRefreshHost";
import type { JenkinsDataService } from "../jenkins/JenkinsDataService";
import type { JenkinsEnvironmentStore } from "../storage/JenkinsEnvironmentStore";
import type { NodesFolderTreeItem, NodeTreeItem } from "../tree/TreeItems";
import * as handlers from "./node/NodeCommandHandlers";
import { pickNode } from "./palette/NodePicker";
import type { PaletteTargets } from "./palette/PaletteTargets";

export function registerNodeCommands(
  context: vscode.ExtensionContext,
  dataService: JenkinsDataService,
  refreshHost: EnvironmentScopedRefreshHost,
  environmentStore: JenkinsEnvironmentStore,
  palette?: PaletteTargets
): void {
  const treeActions = {
    takeNodeOffline: handlers.takeNodeOffline,
    bringNodeOnline: handlers.bringNodeOnline,
    launchNodeAgent: handlers.launchNodeAgent,
    editNodeLabels: handlers.editNodeLabels,
    disconnectNodeAgent: handlers.disconnectNodeAgent,
    copyNode: handlers.copyNode,
    deleteNode: handlers.deleteNode
  };

  function withNode(
    title: string,
    action: handlers.NodeActionMethod | "showNodeAgentLog" | "showNodeDetails"
  ) {
    return async (item?: NodeTreeItem) => {
      if (item !== undefined || !palette) {
        if (action === "showNodeDetails" || action === "showNodeAgentLog") {
          return handlers.showNodeDetails(
            dataService,
            refreshHost,
            context.extensionUri,
            item,
            action === "showNodeAgentLog" ? "agentLog" : undefined
          );
        }
        return treeActions[action](dataService, refreshHost, item);
      }
      const target = await palette.run(title, (flow) => pickNode(palette, flow, action));
      if (!target) return;
      if (action === "showNodeDetails" || action === "showNodeAgentLog") {
        return handlers.showNodeForTarget(
          dataService,
          refreshHost,
          context.extensionUri,
          target,
          action === "showNodeAgentLog" ? "agentLog" : undefined
        );
      }
      return handlers.runNodeActionForTarget(dataService, refreshHost, target, action);
    };
  }

  context.subscriptions.push(
    vscode.commands.registerCommand("jenkinsWorkbench.createNode", (item?: NodesFolderTreeItem) =>
      handlers.createNode(dataService, environmentStore, refreshHost, context.extensionUri, item)
    ),
    vscode.commands.registerCommand(
      "jenkinsWorkbench.editNodeLabels",
      withNode("Edit Node Labels", "editNodeLabels")
    ),
    vscode.commands.registerCommand(
      "jenkinsWorkbench.disconnectNodeAgent",
      withNode("Disconnect Node Agent", "disconnectNodeAgent")
    ),
    vscode.commands.registerCommand("jenkinsWorkbench.copyNode", withNode("Copy Node", "copyNode")),
    vscode.commands.registerCommand(
      "jenkinsWorkbench.deleteNode",
      withNode("Delete Node", "deleteNode")
    ),
    vscode.commands.registerCommand(
      "jenkinsWorkbench.showNodeAgentLog",
      withNode("View Agent Log", "showNodeAgentLog")
    ),
    vscode.commands.registerCommand(
      "jenkinsWorkbench.showNodeDetails",
      withNode("View Node Details", "showNodeDetails")
    ),
    vscode.commands.registerCommand(
      "jenkinsWorkbench.takeNodeOffline",
      withNode("Take Node Offline", "takeNodeOffline")
    ),
    vscode.commands.registerCommand(
      "jenkinsWorkbench.bringNodeOnline",
      withNode("Bring Node Online", "bringNodeOnline")
    ),
    vscode.commands.registerCommand(
      "jenkinsWorkbench.launchNodeAgent",
      withNode("Launch Node Agent", "launchNodeAgent")
    )
  );
}
