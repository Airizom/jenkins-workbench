import assert from "node:assert/strict";
import { describe, it } from "vitest";
import { buildNodeDetailsViewModel } from "../src/panels/nodeDetails/NodeDetailsViewModel";
import type { JenkinsNodeDetails } from "../src/jenkins/types";

describe("NodeDetailsViewModel", () => {
  it.each([
    ["(built-in)", false, false, false],
    ["agent", false, true, true],
    ["agent", true, true, false]
  ] as const)("checks management for %s with offline=%s", (name, offline, manage, disconnect) => {
    const model = buildNodeDetailsViewModel({
      details: { displayName: name, offline, temporarilyOffline: false },
      fallbackUrl: `https://jenkins.example/computer/${name}/`,
      errors: []
    });
    assert.equal(model.canManageNode, manage);
    assert.equal(model.canDisconnectAgent, disconnect);
  });

  it("uses stable fallback fields when node details are missing", () => {
    const viewModel = buildNodeDetailsViewModel({
      errors: ["load failed"],
      fallbackUrl: "https://jenkins.example/computer/missing/",
      updatedAt: "2026-05-30T18:00:00.000Z",
      advancedLoaded: false
    });

    assert.equal(viewModel.detailsAvailable, false);
    assert.equal(viewModel.canManageNode, false);
    assert.equal(viewModel.canDisconnectAgent, false);
    assert.equal(viewModel.displayName, "Node Details");
    assert.equal(viewModel.name, "Unknown");
    assert.equal(viewModel.url, "https://jenkins.example/computer/missing/");
    assert.equal(viewModel.updatedAt, "2026-05-30T18:00:00.000Z");
    assert.equal(viewModel.statusLabel, "Unknown");
    assert.equal(viewModel.statusClass, "unknown");
    assert.equal(viewModel.activityLabel, "Not available");
    assert.equal(viewModel.executorsLabel, "Not available");
    assert.equal(viewModel.queuedWork, null);
    assert.deepEqual(viewModel.errors, ["load failed"]);
    assert.equal(viewModel.advancedLoaded, false);
    assert.equal(viewModel.rawJson, "");
    assert.equal(viewModel.refreshFailed, false);
    assert.equal(viewModel.environmentLabel, "Jenkins");
  });

  it("carries the environment label, refresh failure, and offline-since time", () => {
    const viewModel = buildNodeDetailsViewModel({
      details: {
        displayName: "agent-2",
        offline: true,
        temporarilyOffline: true,
        offlineCause: { description: "Draining", timestamp: 1_700_000_000_000 }
      },
      errors: ["HTTP 502"],
      refreshFailed: true,
      environmentLabel: "jenkins.example",
      updatedAt: "2026-05-30T18:00:00.000Z"
    });

    assert.equal(viewModel.environmentLabel, "jenkins.example");
    assert.equal(viewModel.refreshFailed, true);
    assert.equal(viewModel.offlineSinceMs, 1_700_000_000_000);
    assert.equal(viewModel.updatedAt, "2026-05-30T18:00:00.000Z");
  });

  it("ignores offline cause timestamps for online nodes", () => {
    const viewModel = buildNodeDetailsViewModel({
      details: {
        displayName: "agent-3",
        offline: false,
        temporarilyOffline: false,
        offlineCause: { timestamp: 1_700_000_000_000 }
      },
      errors: []
    });

    assert.equal(viewModel.offlineSinceMs, undefined);
  });

  it("formats executor progress, work labels, and duration fallbacks", () => {
    const details: JenkinsNodeDetails = {
      displayName: "Agent One",
      name: "agent-one",
      url: "https://jenkins.example/computer/agent-one/",
      offline: false,
      temporarilyOffline: false,
      idle: false,
      numExecutors: 2,
      busyExecutors: 1,
      executors: [
        {
          number: 0,
          idle: false,
          progress: 135,
          currentExecutable: {
            fullDisplayName: "folder/job #42",
            result: "SUCCESS",
            url: "https://jenkins.example/job/folder/job/job/42/",
            timestamp: 1_000,
            duration: 0,
            estimatedDuration: 120_000,
            building: true
          }
        }
      ],
      oneOffExecutors: [
        {
          idle: false,
          progress: 25.5,
          currentWorkUnit: {
            displayName: "ad-hoc #7",
            estimatedDuration: 90_000,
            building: false
          }
        }
      ]
    };

    const viewModel = buildNodeDetailsViewModel({
      details,
      errors: [],
      updatedAt: "2026-05-30T18:00:00.000Z",
      nowMs: 61_000,
      queuedWork: {
        matchingQueueItems: [
          {
            id: 10,
            name: "queued-job",
            position: 1,
            statusLabel: "Waiting",
            queuedForLabels: ["agent-one"],
            blocked: false,
            buildable: true,
            stuck: false
          }
        ],
        anyQueueItems: [],
        selfLabelQueueItems: []
      },
      advancedLoaded: true
    });

    assert.equal(viewModel.displayName, "Agent One");
    assert.equal(viewModel.name, "agent-one");
    assert.equal(viewModel.statusLabel, "Online");
    assert.equal(viewModel.detailsAvailable, true);
    assert.equal(viewModel.activityLabel, "Running builds");
    assert.equal(viewModel.executorsLabel, "1 of 2 busy");
    assert.equal(viewModel.canTakeOffline, true);
    assert.equal(viewModel.advancedLoaded, true);
    assert.equal(viewModel.queuedWork?.matchingQueueItems[0]?.name, "queued-job");

    assert.equal(viewModel.executors[0]?.id, "#0");
    assert.equal(viewModel.executors[0]?.progressPercent, 100);
    assert.equal(viewModel.executors[0]?.progressLabel, "100%");
    assert.equal(viewModel.executors[0]?.workLabel, "folder/job #42 (SUCCESS)");
    assert.equal(viewModel.executors[0]?.workDurationMs, 60_000);
    assert.equal(viewModel.executors[0]?.workDurationLabel, "1m");

    assert.equal(viewModel.oneOffExecutors[0]?.id, "One-off 1");
    assert.equal(viewModel.oneOffExecutors[0]?.progressPercent, 25);
    assert.equal(viewModel.oneOffExecutors[0]?.progressLabel, "25%");
    assert.equal(viewModel.oneOffExecutors[0]?.workLabel, "ad-hoc #7");
    assert.equal(viewModel.oneOffExecutors[0]?.workDurationMs, 90_000);
    assert.equal(viewModel.oneOffExecutors[0]?.workDurationLabel, "Est. 1m 30s");
  });

  it("uses the base executor work label and url, adding only the result suffix", () => {
    const viewModel = buildNodeDetailsViewModel({
      details: {
        displayName: "agent-one",
        offline: false,
        temporarilyOffline: false,
        executors: [
          {
            number: 0,
            currentExecutable: {
              fullDisplayName: "folder/job #42",
              result: " FAILURE ",
              url: "  https://jenkins.example/job/folder/job/job/42/  "
            }
          },
          {
            number: 1,
            currentWorkUnit: {
              url: " https://jenkins.example/job/unit/ ",
              result: "SUCCESS"
            }
          },
          { number: 2, idle: true }
        ]
      },
      errors: [],
      updatedAt: "2026-05-30T18:00:00.000Z"
    });

    const [executable, workUnit, idle] = viewModel.executors;
    assert.equal(executable?.workLabel, "folder/job #42 (FAILURE)");
    assert.equal(executable?.workUrl, "https://jenkins.example/job/folder/job/job/42/");
    assert.equal(workUnit?.workLabel, "https://jenkins.example/job/unit/ (SUCCESS)");
    assert.equal(workUnit?.workUrl, "https://jenkins.example/job/unit/");
    assert.equal(idle?.workLabel, undefined);
    assert.equal(idle?.workUrl, undefined);
  });

  it("summarizes monitor values and serializes node details as indented JSON", () => {
    const details: JenkinsNodeDetails = {
      displayName: "Built-in Node",
      name: "built-in",
      offline: true,
      temporarilyOffline: true,
      idle: true,
      monitorData: {
        arrayEmpty: [],
        arrayValue: ["a", "b"],
        booleanValue: false,
        nullValue: null,
        objectEmpty: {},
        objectFields: { alpha: true, beta: false },
        objectNumber: { count: 3 },
        objectString: { message: "Disk low" }
      },
      loadStatistics: {
        zeta: undefined,
        alpha: { total: 8 }
      }
    };
    const viewModel = buildNodeDetailsViewModel({
      details,
      errors: [],
      updatedAt: "2026-05-30T18:00:00.000Z"
    });

    assert.deepEqual(
      viewModel.monitorData.map(({ key, summary }) => [key, summary]),
      [
        ["arrayEmpty", "Empty list"],
        ["arrayValue", "2 items"],
        ["booleanValue", "false"],
        ["nullValue", "Not available"],
        ["objectEmpty", "Empty object"],
        ["objectFields", "2 fields"],
        ["objectNumber", "3"],
        ["objectString", "Disk low"]
      ]
    );
    assert.deepEqual(
      viewModel.loadStatistics.map(({ key, summary }) => [key, summary]),
      [
        ["alpha", "8"],
        ["zeta", "Not available"]
      ]
    );
    assert.equal(viewModel.rawJson, JSON.stringify(details, null, 2));
  });

  it("reports offline executors as offline instead of idle", () => {
    const viewModel = buildNodeDetailsViewModel({
      details: {
        displayName: "agent-offline",
        name: "agent-offline",
        offline: true,
        temporarilyOffline: false,
        idle: true,
        numExecutors: 4,
        busyExecutors: 0
      } as JenkinsNodeDetails,
      errors: [],
      updatedAt: "2026-05-30T18:00:00.000Z"
    });

    assert.equal(viewModel.executorsLabel, "4 offline");
    assert.equal(viewModel.activityLabel, "Offline");
  });
});

describe("Node Details monitor summaries", () => {
  it("uses Jenkins thresholds and units and puts low space first", () => {
    const disk = { size: 512 * 1024 ** 2, threshold: 1024, warningThreshold: 1024 ** 3 };
    const { monitorData } = buildNodeDetailsViewModel({
      details: {
        displayName: "agent",
        offline: false,
        temporarilyOffline: false,
        monitorData: {
          "hudson.node_monitors.ClockMonitor": { diff: -30 },
          "hudson.node_monitors.DiskSpaceMonitor": disk,
          "hudson.node_monitors.TemporarySpaceMonitor": { size: 51_753_000_000 },
          "hudson.node_monitors.ResponseTimeMonitor": { average: 0, timestamp: 100 },
          "hudson.node_monitors.SwapSpaceMonitor": { availableSwapSpace: 2048 }
        }
      },
      errors: []
    });
    assert.equal(monitorData[0].raw, disk);
    assert.deepEqual(
      monitorData.map(({ summary, warning }) => [summary, warning]),
      [
        ["Low space · 512 MiB free", true],
        ["-30 ms offset", undefined],
        ["0 ms", undefined],
        ["2 KiB free", undefined],
        ["48.2 GiB free", undefined]
      ]
    );
  });

  it("keeps unknown data inspectable and doesn't infer units from plugin field names", () => {
    const { monitorData } = buildNodeDetailsViewModel({
      details: {
        displayName: "agent",
        offline: false,
        temporarilyOffline: false,
        monitorData: {
          _class: "metadata",
          "hudson.node_monitors.SwapSpaceMonitor": { availableSwapSpace: -1 },
          "hudson.node_monitors.TemporarySpaceMonitor": { size: 12, threshold: 12 },
          "plugin.ResponseTimeMonitor": { average: 42 },
          samples: [1]
        }
      },
      errors: []
    });
    assert.deepEqual(
      monitorData.map(({ summary }) => summary),
      ["Not available", "12 B free", "1 field", "1 item"]
    );
    assert.deepEqual(monitorData[2].raw, { average: 42 });
  });
});
