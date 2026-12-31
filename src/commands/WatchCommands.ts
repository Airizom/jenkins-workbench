import * as vscode from "vscode";
import { type BulkCommandDependencies, createBulkCommandHandler } from "./BulkCommand";
import { configureWatchNotifications } from "./watch/ConfigureWatchNotifications";

export function registerWatchCommands(
  context: vscode.ExtensionContext,
  bulk: BulkCommandDependencies,
  refresh?: () => void
): void {
  context.subscriptions.push(
    vscode.commands.registerCommand(
      "jenkinsWorkbench.configureWatchNotifications",
      configureWatchNotifications(bulk, refresh)
    ),
    vscode.commands.registerCommand(
      "jenkinsWorkbench.watchJob",
      createBulkCommandHandler(bulk, "watch")
    ),
    vscode.commands.registerCommand(
      "jenkinsWorkbench.unwatchJob",
      createBulkCommandHandler(bulk, "unwatch")
    )
  );
}
