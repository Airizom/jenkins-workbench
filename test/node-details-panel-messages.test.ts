import assert from "node:assert/strict";
import { describe, it } from "vitest";
import type { NodeDetailsViewModel } from "../src/panels/nodeDetails/shared/NodeDetailsContracts";
import {
  isNodeDetailsViewModel,
  parseNodeDetailsOutgoingMessage
} from "../src/panels/nodeDetails/shared/NodeDetailsPanelMessages";

function createNodeDetailsViewModel(
  overrides: Partial<Record<keyof NodeDetailsViewModel, unknown>> = {}
): Record<string, unknown> {
  return {
    detailsAvailable: true,
    refreshFailed: false,
    environmentLabel: "jenkins.example.com",
    displayName: "agent-1",
    name: "agent-1",
    description: "Linux agent",
    url: "https://jenkins.example.com/computer/agent-1/",
    updatedAt: "2026-09-23T00:00:00.000Z",
    statusLabel: "Online",
    statusClass: "online",
    isOffline: false,
    isTemporarilyOffline: false,
    canTakeOffline: true,
    canBringOnline: false,
    canLaunchAgent: false,
    canOpenAgentInstructions: false,
    activityLabel: "Idle",
    executorsLabel: "0 of 2 busy",
    labels: ["linux"],
    executors: [{ id: "0", statusLabel: "Idle", isIdle: true }],
    oneOffExecutors: [],
    queuedWork: {
      matchingQueueItems: [],
      anyQueueItems: [],
      selfLabelQueueItems: []
    },
    monitorData: [{ key: "disk", summary: "10 GB", raw: { free: 10 } }],
    loadStatistics: [],
    rawJson: "{}",
    errors: [],
    advancedLoaded: false,
    ...overrides
  };
}

describe("NodeDetailsPanelMessages", () => {
  it("accepts update messages with a valid payload", () => {
    const payload = createNodeDetailsViewModel();
    const parsed = parseNodeDetailsOutgoingMessage({ type: "updateNodeDetails", payload });

    assert.deepEqual(parsed, { type: "updateNodeDetails", payload });
    assert.ok(parsed && parsed.type === "updateNodeDetails");
    assert.equal(parsed.payload, payload);
  });

  it("rejects update messages without a payload record", () => {
    for (const payload of [undefined, null, "agent-1", 42, [createNodeDetailsViewModel()]]) {
      assert.equal(
        parseNodeDetailsOutgoingMessage({ type: "updateNodeDetails", payload }),
        undefined
      );
    }
    assert.equal(parseNodeDetailsOutgoingMessage({ type: "updateNodeDetails" }), undefined);
  });

  for (const collection of ["executors", "oneOffExecutors"] as const) {
    it(`rejects malformed optional executor fields in ${collection}`, () => {
      for (const invalidFields of [
        { progressPercent: "50" },
        { progressLabel: {} },
        { workDurationLabel: 42 },
        { workDurationMs: "1000" },
        { progressPercent: null },
        { progressLabel: null },
        { workDurationLabel: null },
        { workDurationMs: null }
      ]) {
        const payload = createNodeDetailsViewModel({
          [collection]: [{ id: "0", statusLabel: "Running", isIdle: false, ...invalidFields }]
        });

        assert.equal(
          parseNodeDetailsOutgoingMessage({ type: "updateNodeDetails", payload }),
          undefined
        );
      }
    });

    it(`accepts valid or omitted optional executor fields in ${collection}`, () => {
      for (const optionalFields of [
        {},
        {
          progressPercent: 50,
          progressLabel: "50%",
          workDurationLabel: "1 second",
          workDurationMs: 1000
        },
        {
          progressPercent: undefined,
          progressLabel: undefined,
          workDurationLabel: undefined,
          workDurationMs: undefined
        }
      ]) {
        const payload = createNodeDetailsViewModel({
          [collection]: [{ id: "0", statusLabel: "Running", isIdle: false, ...optionalFields }]
        });

        assert.deepEqual(parseNodeDetailsOutgoingMessage({ type: "updateNodeDetails", payload }), {
          type: "updateNodeDetails",
          payload
        });
      }
    });
  }

  it("rejects each malformed payload field independently", () => {
    const invalidPayloads: Record<string, unknown>[] = [
      createNodeDetailsViewModel({ displayName: undefined }),
      createNodeDetailsViewModel({ name: 7 }),
      createNodeDetailsViewModel({ updatedAt: null }),
      createNodeDetailsViewModel({ statusLabel: undefined }),
      createNodeDetailsViewModel({ statusClass: "bogus" }),
      createNodeDetailsViewModel({ description: 3 }),
      createNodeDetailsViewModel({ offlineReason: false }),
      createNodeDetailsViewModel({ isOffline: "false" }),
      createNodeDetailsViewModel({ canTakeOffline: undefined }),
      createNodeDetailsViewModel({ advancedLoaded: 1 }),
      createNodeDetailsViewModel({ activityLabel: undefined }),
      createNodeDetailsViewModel({ detailsAvailable: undefined }),
      createNodeDetailsViewModel({ refreshFailed: undefined }),
      createNodeDetailsViewModel({ environmentLabel: undefined }),
      createNodeDetailsViewModel({ offlineSinceMs: "yesterday" }),
      createNodeDetailsViewModel({ offlineSinceMs: Number.NaN }),
      createNodeDetailsViewModel({ executorsLabel: undefined }),
      createNodeDetailsViewModel({ rawJson: undefined }),
      createNodeDetailsViewModel({ labels: "linux" }),
      createNodeDetailsViewModel({ labels: [1] }),
      createNodeDetailsViewModel({ errors: undefined }),
      createNodeDetailsViewModel({ errors: ["error", false] }),
      createNodeDetailsViewModel({ executors: undefined }),
      createNodeDetailsViewModel({ executors: [{ id: 0, statusLabel: "Idle", isIdle: true }] }),
      createNodeDetailsViewModel({ oneOffExecutors: [null] }),
      createNodeDetailsViewModel({ executors: { id: "0", statusLabel: "Idle", isIdle: true } }),
      createNodeDetailsViewModel({ oneOffExecutors: undefined }),
      createNodeDetailsViewModel({ monitorData: [{ key: "disk" }] }),
      createNodeDetailsViewModel({ monitorData: "disk" }),
      createNodeDetailsViewModel({ monitorData: ["disk"] }),
      createNodeDetailsViewModel({ loadStatistics: {} }),
      createNodeDetailsViewModel({ loadStatistics: [null] }),
      createNodeDetailsViewModel({ queuedWork: undefined }),
      createNodeDetailsViewModel({
        queuedWork: { matchingQueueItems: [], anyQueueItems: [null], selfLabelQueueItems: [] }
      }),
      createNodeDetailsViewModel({ queuedWork: { matchingQueueItems: [] } }),
      createNodeDetailsViewModel({
        queuedWork: { matchingQueueItems: [], anyQueueItems: "none", selfLabelQueueItems: [] }
      })
    ];

    for (const payload of invalidPayloads) {
      assert.equal(isNodeDetailsViewModel(payload), false);
      assert.equal(
        parseNodeDetailsOutgoingMessage({ type: "updateNodeDetails", payload }),
        undefined
      );
    }
  });

  it("accepts payloads that omit optional string fields", () => {
    const payload = createNodeDetailsViewModel({
      description: undefined,
      url: undefined,
      offlineReason: undefined,
      jnlpAgentLabel: undefined,
      launchSupportedLabel: undefined,
      manualLaunchLabel: undefined,
      offlineSinceMs: undefined
    });

    assert.equal(isNodeDetailsViewModel(payload), true);
    assert.equal(isNodeDetailsViewModel(createNodeDetailsViewModel({ offlineSinceMs: 1 })), true);
  });

  it("parses copy result messages only with a boolean success flag", () => {
    for (const success of [true, false]) {
      assert.deepEqual(parseNodeDetailsOutgoingMessage({ type: "copyNodeJsonResult", success }), {
        type: "copyNodeJsonResult",
        success
      });
    }
    for (const success of [undefined, null, "true", 1]) {
      assert.equal(
        parseNodeDetailsOutgoingMessage({ type: "copyNodeJsonResult", success }),
        undefined
      );
    }
  });

  it("still parses setLoading messages and rejects unknown types", () => {
    assert.deepEqual(parseNodeDetailsOutgoingMessage({ type: "setLoading", value: true }), {
      type: "setLoading",
      value: true
    });
    for (const message of [undefined, null, "updateNodeDetails", 42, { type: "refresh" }]) {
      assert.equal(parseNodeDetailsOutgoingMessage(message), undefined);
    }
  });
});

it("accepts explicit queue unavailability and validates monitor warning flags", () => {
  const entry = { key: "disk", summary: "Low space", raw: {} };
  assert.ok(
    isNodeDetailsViewModel(
      createNodeDetailsViewModel({ queuedWork: null, monitorData: [{ ...entry, warning: true }] })
    )
  );
  assert.equal(
    isNodeDetailsViewModel(
      createNodeDetailsViewModel({ monitorData: [{ ...entry, warning: "false" }] })
    ),
    false
  );
});
