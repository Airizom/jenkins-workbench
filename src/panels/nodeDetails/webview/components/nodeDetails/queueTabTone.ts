import type { NodeQueuedWorkViewModel } from "../../../../../shared/queueWork/QueueWorkContracts";
import type { TabCountTone } from "../../../../shared/webview/components/TabCountBadge";
import { queueGroups } from "./queueGroups";

/**
 * Waiting work is normal, so the Queue count stays neutral unless an item
 * needs attention: stuck items use the failure tone, blocked ones warning.
 */
export function resolveQueueTabTone(queuedWork: NodeQueuedWorkViewModel): TabCountTone {
  const groups = queueGroups(queuedWork);
  if (groups.some((group) => group.some((item) => item.stuck))) {
    return "failure";
  }
  return groups.some((group) => group.some((item) => item.blocked)) ? "warning" : "neutral";
}
