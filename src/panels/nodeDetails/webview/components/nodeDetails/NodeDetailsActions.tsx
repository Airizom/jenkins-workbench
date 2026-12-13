import { ActionMenu, type MenuAction } from "../../../../shared/webview/components/ActionMenu";
import type { NodeManagementAction } from "../../../shared/NodeDetailsPanelMessages";

export function NodeDetailsActions({
  disabled,
  canManageNode,
  canDisconnectAgent,
  onTakeOffline,
  onAction
}: {
  disabled: boolean;
  canManageNode: boolean;
  canDisconnectAgent: boolean;
  onTakeOffline?: () => void;
  onAction: (action: NodeManagementAction) => void;
}): React.JSX.Element | null {
  if (!canManageNode && !canDisconnectAgent && !onTakeOffline) {
    return null;
  }
  const actions: MenuAction[] = [];
  const action = (id: NodeManagementAction, label: string) => ({
    id,
    label,
    run: () => onAction(id)
  });
  if (canManageNode) {
    actions.push(action("editNodeLabels", "Edit labels…"), action("copyNode", "Copy node…"));
  }
  const disruptive: MenuAction[] = [];
  if (onTakeOffline)
    disruptive.push({ id: "takeNodeOffline", label: "Take offline…", run: onTakeOffline });
  if (canDisconnectAgent) disruptive.push(action("disconnectNodeAgent", "Disconnect agent…"));
  if (canManageNode) disruptive.push(action("deleteNode", "Delete node…"));
  if (actions.length && disruptive[0]) disruptive[0].separatorBefore = true;
  actions.push(...disruptive);
  return <ActionMenu label="Node actions" disabled={disabled} actions={actions} />;
}
