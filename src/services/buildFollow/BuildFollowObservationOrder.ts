import type { FollowedBuildCompletion } from "./BuildFollowTypes";

let order = 0;

/** Orders status requests and completion notices within this extension host. */
export function nextBuildObservationOrder(): number {
  return ++order;
}

/** A numbered URL and even its queue ID can outlive a Run. Keep distinct
 * receipts until the panel load or follow ends, coalescing repeat reports. */
export function rememberRunReceipt(
  receipts: Map<string, FollowedBuildCompletion[]>,
  key: string,
  notice: FollowedBuildCompletion
): void {
  const prior = receipts.get(key);
  if (!prior) {
    receipts.set(key, [notice]);
    return;
  }
  const index = prior.findIndex(
    (item) =>
      item.timestamp === notice.timestamp &&
      item.queueId === notice.queueId &&
      item.result === notice.result
  );
  if (index < 0) prior.push(notice);
  else if ((prior[index].noticeOrder ?? 0) < (notice.noticeOrder ?? 0)) prior[index] = notice;
}
