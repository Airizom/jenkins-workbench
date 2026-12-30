import assert from "node:assert/strict";
import { describe, it, vi } from "vitest";
import type { JenkinsFlowNodeLog, JenkinsProgressiveConsoleHtml } from "../src/jenkins/types";
import type { BuildDetailsConsoleBackend } from "../src/panels/buildDetails/BuildDetailsBackend";
import {
  PipelineNodeLogFetcher,
  type PipelineNodeLogFetchResult
} from "../src/panels/buildDetails/PipelineNodeLogFetcher";
import { readFlowNodeLogSnapshot } from "../src/panels/buildDetails/PipelineNodeLogContent";
import { PipelineNodeLogManager } from "../src/panels/buildDetails/PipelineNodeLogManager";
import { PipelineStageLogAggregator } from "../src/panels/buildDetails/PipelineStageLogAggregator";
import { isWorkflowNodeActive } from "../src/panels/buildDetails/PipelineWorkflowStatus";
import { MAX_CONSOLE_CHARS } from "../src/services/ConsoleOutputConfig";
import type {
  PipelineLogTargetViewModel,
  PipelineNodeLogViewModel
} from "../src/panels/buildDetails/shared/BuildDetailsContracts";

interface ProgressiveCall {
  nodeId: string;
  start: number;
  annotator?: string;
}

interface FakeBackend {
  backend: BuildDetailsConsoleBackend;
  calls: ProgressiveCall[];
  resolveNext(value: JenkinsProgressiveConsoleHtml | undefined): void;
}

function createFakeBackend(): FakeBackend {
  const calls: ProgressiveCall[] = [];
  const pendingResolvers: Array<(value: JenkinsProgressiveConsoleHtml | undefined) => void> = [];
  const backend = {
    getFlowNodeLogHtmlProgressive: (
      _environment: unknown,
      _buildUrl: string,
      nodeId: string,
      start: number,
      annotator?: string
    ) => {
      calls.push({ nodeId, start, annotator });
      return new Promise<JenkinsProgressiveConsoleHtml | undefined>((resolve) => {
        pendingResolvers.push(resolve);
      });
    },
    getFlowNodeLog: async () => undefined
  } as unknown as BuildDetailsConsoleBackend;
  return {
    backend,
    calls,
    resolveNext(value) {
      const resolve = pendingResolvers.shift();
      assert.ok(resolve, "expected a pending progressive request");
      resolve(value);
    }
  };
}

function createFetcher(backend: BuildDetailsConsoleBackend): PipelineNodeLogFetcher {
  return new PipelineNodeLogFetcher({
    backend,
    environment: { environmentId: "env-1", scope: "global", url: "https://jenkins.example/" },
    buildUrl: "https://jenkins.example/job/example/1/"
  });
}

function buildTarget(nodeId: string): PipelineLogTargetViewModel {
  return { key: `step:${nodeId}`, kind: "step", name: `Step ${nodeId}`, nodeId };
}

function buildChunk(
  overrides?: Partial<JenkinsProgressiveConsoleHtml>
): JenkinsProgressiveConsoleHtml {
  return {
    html: "line<br>",
    textSize: 100,
    textSizeKnown: true,
    moreData: true,
    ...overrides
  };
}

async function resolveFetchAfterReset(
  fake: FakeBackend,
  fetcher: PipelineNodeLogFetcher,
  staleValue: JenkinsProgressiveConsoleHtml | undefined
): Promise<PipelineNodeLogFetchResult> {
  const staleFetch = fetcher.fetch(buildTarget("11"), true, undefined);
  fetcher.reset();
  fake.resolveNext(staleValue);
  return staleFetch;
}

async function fetchFreshAfterReset(
  fake: FakeBackend,
  fetcher: PipelineNodeLogFetcher
): Promise<PipelineNodeLogFetchResult> {
  const freshFetch = fetcher.fetch(buildTarget("22"), true, undefined);
  fake.resolveNext(buildChunk({ html: "fresh<br>", textSize: 7, moreData: false }));
  return freshFetch;
}

describe("readFlowNodeLogSnapshot", () => {
  it("reads a truncated finished snapshot as escaped text that does not poll", () => {
    assert.deepEqual(
      readFlowNodeLogSnapshot({
        text: "a &lt;b&gt;<br>c",
        hasMore: true,
        nodeStatus: "SUCCESS",
        consoleUrl: "http://jenkins/log"
      }),
      {
        html: "a &lt;b&gt;\nc",
        text: "a <b>\nc",
        hasMore: true,
        active: false,
        consoleUrl: "http://jenkins/log"
      }
    );
  });

  it("marks an in-progress snapshot active and defaults missing fields", () => {
    assert.deepEqual(readFlowNodeLogSnapshot({ nodeStatus: "IN_PROGRESS" }), {
      html: "",
      text: "",
      hasMore: false,
      active: true,
      consoleUrl: undefined
    });
  });
});

describe("PipelineNodeLogFetcher", () => {
  it.each(["IN_PROGRESS", "PAUSED_PENDING_INPUT", "QUEUED", "NOT_STARTED", "RUNNING"])(
    "polls while workflow status is %s",
    (status) => {
      assert.equal(isWorkflowNodeActive(` ${status.toLowerCase()} `), true);
    }
  );

  it("discards in-flight completions after reset so the next fetch starts at offset 0", async () => {
    const fake = createFakeBackend();
    const fetcher = createFetcher(fake.backend);

    // Target switch: the manager resets the fetcher while the old node's
    // response is still in flight.
    const staleResult = await resolveFetchAfterReset(
      fake,
      fetcher,
      buildChunk({ textSize: 500, annotator: "stale-annotator" })
    );

    assert.equal(staleResult.log, undefined);
    assert.equal(staleResult.appendHtml, undefined);
    assert.equal(staleResult.cachedLog, undefined);

    const freshResult = await fetchFreshAfterReset(fake, fetcher);

    assert.equal(fake.calls.length, 2);
    assert.deepEqual(fake.calls[1], { nodeId: "22", start: 0, annotator: undefined });
    assert.equal(freshResult.log?.text, "fresh\n");
  });

  it("keeps stale failures from disabling progressive mode after reset", async () => {
    const fake = createFakeBackend();
    const fetcher = createFetcher(fake.backend);

    // Resolving with undefined makes the fetcher treat the chunk as
    // unsupported; a stale completion must not record that.
    await resolveFetchAfterReset(fake, fetcher, undefined);

    const freshResult = await fetchFreshAfterReset(fake, fetcher);

    assert.equal(fake.calls.length, 2, "fresh fetch should still try the progressive endpoint");
    assert.equal(freshResult.log?.text, "fresh\n");
  });

  it("resets progressive state when fetching a different node without an explicit reset", async () => {
    const fake = createFakeBackend();
    const fetcher = createFetcher(fake.backend);

    const firstFetch = fetcher.fetch(buildTarget("11"), true, undefined);
    fake.resolveNext(buildChunk({ textSize: 500, annotator: "node-11-annotator" }));
    await firstFetch;

    const secondFetch = fetcher.fetch(buildTarget("22"), true, undefined);
    fake.resolveNext(buildChunk({ html: "node 22<br>", textSize: 8, moreData: false }));
    const secondResult = await secondFetch;

    assert.equal(fake.calls.length, 2);
    assert.deepEqual(fake.calls[1], { nodeId: "22", start: 0, annotator: undefined });
    assert.equal(secondResult.log?.text, "node 22\n");
  });

  it("preserves annotated HTML at the text limit and prior truncation on append", async () => {
    const fake = createFakeBackend();
    const fetcher = createFetcher(fake.backend);
    const target = buildTarget("11");
    const prefix = "a".repeat(MAX_CONSOLE_CHARS - 1);
    const tail = "<b>&amp;</b>";
    const initial = fetcher.fetch(target, true, undefined);
    fake.resolveNext(buildChunk({ html: prefix + tail }));
    const { log } = await initial;
    assert.ok(log);
    assert.equal(log.html, prefix + tail);
    assert.equal(log.text, prefix + "&");
    assert.equal(log.truncated, false);

    for (const truncated of [false, true]) {
      const append = fetcher.fetch(target, false, { ...log, text: prefix, truncated });
      fake.resolveNext(buildChunk({ html: tail }));
      const { cachedLog, appendHtml } = await append;
      assert.equal(appendHtml, tail);
      assert.equal(cachedLog?.text, log.text);
      assert.equal(cachedLog?.truncated, truncated);
    }
  });

  it("caps accumulated progressive node log text at the console window", async () => {
    const fake = createFakeBackend();
    const fetcher = createFetcher(fake.backend);
    const cached: PipelineNodeLogViewModel = {
      target: buildTarget("11"),
      text: "a".repeat(MAX_CONSOLE_CHARS),
      truncated: false,
      loading: false,
      polling: true
    };

    // Establish progressive support with an initial fetch.
    const initialFetch = fetcher.fetch(buildTarget("11"), true, undefined);
    fake.resolveNext(buildChunk({ html: "", textSize: cached.text.length }));
    await initialFetch;

    const appendFetch = fetcher.fetch(buildTarget("11"), false, cached);
    fake.resolveNext(buildChunk({ html: "b".repeat(10), textSize: cached.text.length + 10 }));
    const appendResult = await appendFetch;

    assert.ok(appendResult.cachedLog, "expected an appended cached log");
    assert.equal(appendResult.cachedLog?.text.length, MAX_CONSOLE_CHARS);
    assert.ok(appendResult.cachedLog?.text.endsWith("b".repeat(10)));
    assert.equal(appendResult.cachedLog?.truncated, true);
  });

  it("windows an oversized initial progressive node log and flags it as truncated", async () => {
    const fake = createFakeBackend();
    const fetcher = createFetcher(fake.backend);
    const html = `${"a".repeat(MAX_CONSOLE_CHARS)}<b>tail</b>`;

    const initialFetch = fetcher.fetch(buildTarget("11"), true, undefined);
    fake.resolveNext(buildChunk({ html, textSize: html.length, moreData: false }));
    const result = await initialFetch;

    assert.equal(result.log?.text.length, MAX_CONSOLE_CHARS);
    assert.ok(result.log?.text.endsWith("tail"));
    assert.equal(result.log?.truncated, true);
    assert.equal(result.log?.html, result.log?.text);
  });

  it("keeps a small initial progressive node log intact", async () => {
    const fake = createFakeBackend();
    const fetcher = createFetcher(fake.backend);

    const initialFetch = fetcher.fetch(buildTarget("11"), true, undefined);
    fake.resolveNext(buildChunk({ html: "<b>ok</b><br>", textSize: 3, moreData: false }));
    const result = await initialFetch;

    assert.equal(result.log?.html, "<b>ok</b><br>");
    assert.equal(result.log?.text, "ok\n");
    assert.equal(result.log?.truncated, false);
  });
});

describe("PipelineStageLogAggregator", () => {
  it("rediscovers children while a stage is RUNNING", async () => {
    let detailsCallCount = 0;
    const logCalls: string[] = [];
    const backend = {
      getFlowNodeDetails: async () => {
        detailsCallCount += 1;
        return detailsCallCount === 1
          ? { id: "stage-1", status: "RUNNING", stageFlowNodes: [] }
          : { id: "stage-1", status: "RUNNING", stageFlowNodes: [{ id: "child-1" }] };
      },
      getFlowNodeLog: async (_environment: unknown, _buildUrl: string, nodeId: string) => {
        logCalls.push(nodeId);
        return { nodeId, text: `log ${nodeId}`, hasMore: false };
      }
    } as unknown as BuildDetailsConsoleBackend;
    const aggregator = new PipelineStageLogAggregator({
      backend,
      environment: { environmentId: "env-1", scope: "global", url: "https://jenkins.example/" },
      buildUrl: "https://jenkins.example/job/example/1/"
    });
    const target: PipelineLogTargetViewModel = {
      key: "stage:stage-1",
      kind: "stage",
      name: "Stage 1",
      nodeId: "stage-1"
    };

    const firstResult = await aggregator.fetch(target, true);
    const secondResult = await aggregator.fetch(target, false);

    assert.equal(firstResult.polling, true);
    assert.equal(detailsCallCount, 2);
    assert.deepEqual(logCalls, ["stage-1", "child-1"]);
    assert.match(secondResult.text, /log child-1/);
  });

  it("keeps refreshing an active child node after it reports no more data", async () => {
    let logCallCount = 0;
    const backend = {
      getFlowNodeDetails: async () => ({
        id: "stage-1",
        status: "SUCCESS",
        stageFlowNodes: [{ id: "child-1" }]
      }),
      getFlowNodeLog: async (_environment: unknown, _buildUrl: string, nodeId: string) => {
        logCallCount += 1;
        return logCallCount === 1
          ? { nodeId, text: "first", hasMore: false, nodeStatus: "IN_PROGRESS" }
          : { nodeId, text: "first\nsecond", hasMore: false, nodeStatus: "SUCCESS" };
      }
    } as unknown as BuildDetailsConsoleBackend;
    const aggregator = new PipelineStageLogAggregator({
      backend,
      environment: { environmentId: "env-1", scope: "global", url: "https://jenkins.example/" },
      buildUrl: "https://jenkins.example/job/example/1/"
    });
    const target: PipelineLogTargetViewModel = {
      key: "stage:stage-1",
      kind: "stage",
      name: "Stage 1",
      nodeId: "stage-1"
    };

    const firstResult = await aggregator.fetch(target, true);
    const secondResult = await aggregator.fetch(target, false);
    const thirdResult = await aggregator.fetch(target, false);

    assert.equal(firstResult.polling, true);
    assert.match(secondResult.text, /second/);
    assert.equal(secondResult.polling, false);
    assert.equal(thirdResult.polling, false);
    assert.equal(logCallCount, 2);
  });

  it("stops refreshing a completed child node whose snapshot is truncated", async () => {
    let logCallCount = 0;
    const backend = {
      getFlowNodeDetails: async () => ({
        id: "stage-1",
        status: "SUCCESS",
        stageFlowNodes: [{ id: "child-1" }]
      }),
      getFlowNodeLog: async (_environment: unknown, _buildUrl: string, nodeId: string) => {
        logCallCount += 1;
        return { nodeId, text: "partial", hasMore: true, nodeStatus: "SUCCESS" };
      }
    } as unknown as BuildDetailsConsoleBackend;
    const aggregator = new PipelineStageLogAggregator({
      backend,
      environment: { environmentId: "env-1", scope: "global", url: "https://jenkins.example/" },
      buildUrl: "https://jenkins.example/job/example/1/"
    });
    const target: PipelineLogTargetViewModel = {
      key: "stage:stage-1",
      kind: "stage",
      name: "Stage 1",
      nodeId: "stage-1"
    };

    const firstResult = await aggregator.fetch(target, true);
    const secondResult = await aggregator.fetch(target, false);

    assert.equal(firstResult.truncated, true);
    assert.equal(firstResult.polling, false);
    assert.equal(secondResult.polling, false);
    assert.equal(logCallCount, 1);
  });

  it("starts every request in the capped stage-log batch before awaiting results", async () => {
    const nodeIds = ["1", "2", "3", "4", "5", "6"];
    const calls: string[] = [];
    const pending = new Map<string, (value: JenkinsFlowNodeLog) => void>();
    const backend = {
      getFlowNodeLog: (_environment: unknown, _buildUrl: string, nodeId: string) => {
        calls.push(nodeId);
        return new Promise<JenkinsFlowNodeLog>((resolve) => pending.set(nodeId, resolve));
      }
    } as unknown as BuildDetailsConsoleBackend;
    const aggregator = new PipelineStageLogAggregator({
      backend,
      environment: { environmentId: "env-1", scope: "global", url: "https://jenkins.example/" },
      buildUrl: "https://jenkins.example/job/example/1/"
    });
    const fetch = aggregator.fetch(
      { key: "stage:1", kind: "stage", name: "Stage 1", childNodeIds: nodeIds },
      true
    );

    await Promise.resolve();
    assert.deepEqual(calls, nodeIds);

    for (const nodeId of nodeIds) {
      pending.get(nodeId)?.({ nodeId, text: `log ${nodeId}`, hasMore: false });
    }
    const result = await fetch;

    assert.equal(
      result.text,
      nodeIds.map((nodeId) => `===== Node ${nodeId} =====\nlog ${nodeId}`).join("\n\n")
    );
  });

  it("keeps the other node logs when one child node fetch fails", async () => {
    const calls: string[] = [];
    const backend = {
      getFlowNodeLog: async (_environment: unknown, _buildUrl: string, nodeId: string) => {
        calls.push(nodeId);
        if (nodeId === "2") {
          throw new Error("boom");
        }
        return { nodeId, text: `log ${nodeId}`, hasMore: false, nodeStatus: "SUCCESS" };
      }
    } as unknown as BuildDetailsConsoleBackend;
    const aggregator = new PipelineStageLogAggregator({
      backend,
      environment: { environmentId: "env-1", scope: "global", url: "https://jenkins.example/" },
      buildUrl: "https://jenkins.example/job/example/1/"
    });
    const target: PipelineLogTargetViewModel = {
      key: "stage:1",
      kind: "stage",
      name: "Stage 1",
      childNodeIds: ["1", "2", "3"]
    };

    const result = await aggregator.fetch(target, true);
    assert.ok(result.text.includes("===== Node 1 =====\nlog 1"));
    assert.ok(result.text.includes("===== Node 2 =====\nFailed to load node log: boom"));
    assert.ok(result.text.includes("===== Node 3 =====\nlog 3"));
    assert.equal(result.loading, false);
    assert.equal(result.polling, true);

    calls.length = 0;
    await aggregator.fetch(target, true);
    assert.deepEqual(calls, ["2"]);
  });

  it("rethrows when every child node fetch fails", async () => {
    const backend = {
      getFlowNodeLog: async () => {
        throw new Error("down");
      }
    } as unknown as BuildDetailsConsoleBackend;
    const aggregator = new PipelineStageLogAggregator({
      backend,
      environment: { environmentId: "env-1", scope: "global", url: "https://jenkins.example/" },
      buildUrl: "https://jenkins.example/job/example/1/"
    });

    await assert.rejects(
      aggregator.fetch(
        { key: "stage:1", kind: "stage", name: "Stage 1", childNodeIds: ["1", "2"] },
        true
      ),
      /down/
    );
  });
});

describe("PipelineNodeLogManager", () => {
  it.each(["step", "stage"] as const)(
    "does not issue follow-up %s log reads after disposal",
    async (kind) => {
      const getFlowNodeLog = vi.fn();
      const manager = new PipelineNodeLogManager({
        backend: {
          getFlowNodeDetails: async () => ({ id: "1", stageFlowNodes: [{ id: "2" }] }),
          getFlowNodeLogHtmlProgressive: async () => undefined,
          getFlowNodeLog
        } as unknown as BuildDetailsConsoleBackend,
        environment: { environmentId: "env-1", scope: "global", url: "https://jenkins.example/" },
        buildUrl: "https://jenkins.example/job/example/1/",
        getRefreshIntervalMs: () => 1000,
        formatError: String,
        callbacks: {
          onSetLog: vi.fn(),
          onAppendHtml: vi.fn(),
          onLoading: vi.fn(),
          onError: vi.fn()
        }
      });
      manager.selectTarget({ ...buildTarget("1"), kind });
      manager.dispose();
      await new Promise((resolve) => setImmediate(resolve));
      assert.equal(getFlowNodeLog.mock.calls.length, 0);
    }
  );

  it.each(["transient", "persistent"])(
    "schedules bounded retries for a %s partial stage-log failure",
    async (failure) => {
      vi.useFakeTimers();
      try {
        const calls: string[] = [];
        let failedNodeCalls = 0;
        const backend = {
          getFlowNodeDetails: async () => ({
            id: "stage-1",
            status: "SUCCESS",
            stageFlowNodes: [{ id: "1" }, { id: "2" }]
          }),
          getFlowNodeLog: async (_environment: unknown, _buildUrl: string, nodeId: string) => {
            calls.push(nodeId);
            if (nodeId === "2") {
              failedNodeCalls += 1;
              if (failure === "persistent" || failedNodeCalls === 1) {
                throw new Error("outage");
              }
            }
            return { text: `log ${nodeId}`, hasMore: false, nodeStatus: "SUCCESS" };
          }
        } as unknown as BuildDetailsConsoleBackend;
        const manager = new PipelineNodeLogManager({
          backend,
          environment: { environmentId: "env-1", scope: "global", url: "https://jenkins.example/" },
          buildUrl: "https://jenkins.example/job/example/1/",
          getRefreshIntervalMs: () => 1000,
          formatError: String,
          callbacks: {
            onSetLog: () => undefined,
            onAppendHtml: () => undefined,
            onLoading: () => undefined,
            onError: () => assert.fail("partial failures should retain the aggregate")
          }
        });
        const target: PipelineLogTargetViewModel = {
          key: "stage:stage-1",
          kind: "stage",
          name: "Stage 1",
          nodeId: "stage-1"
        };

        manager.selectTarget(target);
        await vi.advanceTimersByTimeAsync(0);
        assert.deepEqual(calls, ["1", "2"]);
        assert.match(manager.getActiveLog()?.text ?? "", /Failed to load node log: outage/);
        assert.equal(manager.getActiveLog()?.loading, false);
        assert.equal(manager.getActiveLog()?.polling, true);
        assert.equal(vi.getTimerCount(), 1);

        await vi.advanceTimersByTimeAsync(1000);
        assert.deepEqual(calls, ["1", "2", "2"]);
        if (failure === "transient") {
          assert.equal(
            manager.getActiveLog()?.text,
            "===== Node 1 =====\nlog 1\n\n===== Node 2 =====\nlog 2"
          );
        }

        await vi.advanceTimersByTimeAsync(10_000);
        assert.equal(failedNodeCalls, failure === "transient" ? 2 : 4);
        assert.equal(manager.getActiveLog()?.polling, false);
        assert.equal(vi.getTimerCount(), 0);

        if (failure === "persistent") {
          manager.selectTarget(target);
          await vi.advanceTimersByTimeAsync(10_000);
          assert.equal(failedNodeCalls, 8, "reselecting renews the failed node's retry budget");
          assert.equal(calls.filter((nodeId) => nodeId === "1").length, 1);
          assert.equal(vi.getTimerCount(), 0);
        }
        manager.dispose();
      } finally {
        vi.useRealTimers();
      }
    }
  );

  it.each(["reselect", "resume"])(
    "stops retries with a cached active log until %s",
    async (recovery) => {
      vi.useFakeTimers();
      try {
        let snapshotCalls = 0;
        const backend = {
          getFlowNodeLogHtmlProgressive: async () => undefined,
          getFlowNodeLog: async (): Promise<JenkinsFlowNodeLog> => {
            snapshotCalls += 1;
            if (snapshotCalls === 1) {
              return { text: "active log", hasMore: false, nodeStatus: "IN_PROGRESS" };
            }
            throw new Error("persistent outage");
          }
        } as unknown as BuildDetailsConsoleBackend;
        const errors: string[] = [];
        const manager = new PipelineNodeLogManager({
          backend,
          environment: { environmentId: "env-1", scope: "global", url: "https://jenkins.example/" },
          buildUrl: "https://jenkins.example/job/example/1/",
          getRefreshIntervalMs: () => 1000,
          formatError: (error) => (error instanceof Error ? error.message : String(error)),
          callbacks: {
            onSetLog: () => undefined,
            onAppendHtml: () => undefined,
            onLoading: () => undefined,
            onError: (_targetKey, error) => errors.push(error)
          }
        });

        manager.selectTarget(buildTarget("7"));
        await vi.advanceTimersByTimeAsync(0);
        assert.equal(manager.getActiveLog()?.polling, true);

        await vi.advanceTimersByTimeAsync(10_000);
        assert.equal(snapshotCalls, 5, "one success followed by a failure and three retries");
        assert.equal(errors.length, 4);
        assert.equal(manager.getActiveLog()?.text, "active log");
        assert.equal(vi.getTimerCount(), 0);

        if (recovery === "reselect") {
          manager.selectTarget(buildTarget("7"));
        } else {
          manager.resume();
        }
        await vi.advanceTimersByTimeAsync(0);
        assert.equal(snapshotCalls, 6);

        await vi.advanceTimersByTimeAsync(10_000);
        assert.equal(snapshotCalls, 9, "recovery resets the retry budget");
        assert.equal(errors.length, 8);
        assert.equal(vi.getTimerCount(), 0);
        manager.dispose();
      } finally {
        vi.useRealTimers();
      }
    }
  );

  it("retries an uncached target after its initial fetch fails", async () => {
    vi.useFakeTimers();
    try {
      let snapshotCalls = 0;
      const backend = {
        getFlowNodeLogHtmlProgressive: async () => undefined,
        getFlowNodeLog: async (): Promise<JenkinsFlowNodeLog> => {
          snapshotCalls += 1;
          if (snapshotCalls === 1) {
            throw new Error("temporary outage");
          }
          return { text: "recovered", hasMore: false, nodeStatus: "SUCCESS" };
        }
      } as unknown as BuildDetailsConsoleBackend;
      const logs: PipelineNodeLogViewModel[] = [];
      const errors: string[] = [];
      const manager = new PipelineNodeLogManager({
        backend,
        environment: { environmentId: "env-1", scope: "global", url: "https://jenkins.example/" },
        buildUrl: "https://jenkins.example/job/example/1/",
        getRefreshIntervalMs: () => 1000,
        formatError: (error) => (error instanceof Error ? error.message : String(error)),
        callbacks: {
          onSetLog: (log) => logs.push(log),
          onAppendHtml: () => undefined,
          onLoading: () => undefined,
          onError: (_targetKey, error) => errors.push(error)
        }
      });

      manager.selectTarget(buildTarget("7"));
      await vi.advanceTimersByTimeAsync(0);
      assert.deepEqual(errors, ["temporary outage"]);
      assert.equal(snapshotCalls, 1);

      await vi.advanceTimersByTimeAsync(1000);

      assert.equal(snapshotCalls, 2);
      assert.equal(logs.at(-1)?.text, "recovered");
      assert.equal(manager.getActiveLog()?.text, "recovered");

      await vi.advanceTimersByTimeAsync(5000);
      assert.equal(snapshotCalls, 2);
      manager.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("stops retrying a target after repeated fetch failures", async () => {
    vi.useFakeTimers();
    try {
      let snapshotCalls = 0;
      const backend = {
        getFlowNodeLogHtmlProgressive: async () => undefined,
        getFlowNodeLog: async (): Promise<JenkinsFlowNodeLog> => {
          snapshotCalls += 1;
          throw new Error("forbidden");
        }
      } as unknown as BuildDetailsConsoleBackend;
      const manager = new PipelineNodeLogManager({
        backend,
        environment: { environmentId: "env-1", scope: "global", url: "https://jenkins.example/" },
        buildUrl: "https://jenkins.example/job/example/1/",
        getRefreshIntervalMs: () => 1000,
        formatError: (error) => (error instanceof Error ? error.message : String(error)),
        callbacks: {
          onSetLog: () => undefined,
          onAppendHtml: () => undefined,
          onLoading: () => undefined,
          onError: () => undefined
        }
      });

      manager.selectTarget(buildTarget("7"));
      await vi.advanceTimersByTimeAsync(10_000);
      assert.equal(snapshotCalls, 4);

      manager.selectTarget(buildTarget("7"));
      await vi.advanceTimersByTimeAsync(0);
      assert.equal(snapshotCalls, 5);
      manager.dispose();
    } finally {
      vi.useRealTimers();
    }
  });
});

it("renders wfapi timestamp markup as readable stage log text", async () => {
  const aggregator = new PipelineStageLogAggregator({
    environment: { environmentId: "env-1", scope: "global", url: "https://jenkins.example/" },
    buildUrl: "https://jenkins.example/job/example/1/",
    backend: {
      getFlowNodeLog: async () => ({
        text: '<span class="timestamp"><b>12:00:00</b></span> hello &lt;world&gt;\n',
        hasMore: false
      })
    } as unknown as BuildDetailsConsoleBackend
  });
  const log = await aggregator.fetch(
    { key: "stage:1", kind: "stage", name: "Build", childNodeIds: ["2"] },
    true
  );
  assert.ok(log.text.includes("12:00:00 hello <world>"));
  assert.ok(!log.text.includes("<span"));
  assert.ok(!log.html?.includes("&lt;span"));
});
