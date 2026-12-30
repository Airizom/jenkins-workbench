import type {
  NodeQueuedWorkViewModel,
  QueueWorkItemViewModel
} from "../../../../../shared/queueWork/QueueWorkContracts";

export function queueGroups(work: NodeQueuedWorkViewModel) {
  return [work.matchingQueueItems, work.anyQueueItems, work.selfLabelQueueItems];
}

export function queuePreviewItems(work: NodeQueuedWorkViewModel): QueueWorkItemViewModel[] {
  const items: QueueWorkItemViewModel[] = [];
  for (const group of queueGroups(work)) {
    for (const item of group) {
      items.push(item);
      if (items.length === 5) {
        return items;
      }
    }
  }
  return items;
}
