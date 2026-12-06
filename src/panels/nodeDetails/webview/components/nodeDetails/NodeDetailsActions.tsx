import { ActionMenu } from "../../../../shared/webview/components/ActionMenu";
import type { NodeManagementAction } from "../../../shared/NodeDetailsPanelMessages";

export function NodeDetailsActions({
  disabled,
  canManageNode,
  canDisconnectAgent,
  onAction
}: {
  disabled: boolean;
  canManageNode: boolean;
  canDisconnectAgent: boolean;
  onAction: (action: NodeManagementAction) => void;
}): React.JSX.Element | null {
  if (!canManageNode && !canDisconnectAgent) {
    return null;
  }
  const actions = [];
  const action = (id: NodeManagementAction, label: string) => ({
    id,
    label,
    run: () => onAction(id)
  });
  if (canManageNode) actions.push(action("editNodeLabels", "Edit labels…"));
  if (canDisconnectAgent) actions.push(action("disconnectNodeAgent", "Disconnect agent…"));
  if (canManageNode) {
    actions.push(action("copyNode", "Copy node…"), action("deleteNode", "Delete node…"));
  }
  return <ActionMenu label="Node actions" disabled={disabled} actions={actions} />;
}
