import { buildUpdateMessageFromState } from "../src/panels/buildDetails/BuildDetailsUpdateBuilder";
import assert from "node:assert/strict";
import { it, vi } from "vitest";
import { BuildDetailsPanelState } from "../src/panels/buildDetails/BuildDetailsPanelState";
import {
  markIncompleteSummary,
  recoverPanelFields
} from "../src/panels/buildDetails/BuildDetailsRunIdentity";
import { InspectionCoordinator } from "../src/panels/buildDetails/inspection/InspectionCoordinator";
import { readPages } from "../src/panels/buildDetails/inspection/CollectionPages";
import {
  isInspectionResult,
  isInspectionSummary,
  type InspectionResult
} from "../src/panels/buildDetails/shared/Inspection";
import type { JenkinsBuildDetails } from "../src/jenkins/types";
import { buildBuildDetailsTree } from "../src/jenkins/client/JenkinsBuildTreeBuilders";

const url = "https://example.org/job/demo/1/";
const details = { number: 1, url, queueId: 4, building: false };
const files = (count: number, offset = 0) =>
  Array.from({ length: count }, (_, i) => ({
    relativePath: String(i + offset),
    fileName: String(i + offset)
  }));

function fixture(initial: JenkinsBuildDetails = details) {
  const state = new BuildDetailsPanelState();
  state.resetForLoad(
    { environmentId: "1", scope: "workspace", url: "https://example.org/" },
    url,
    "nonce"
  );
  state.updateDetails({ ...initial, artifacts: files(101) });
  const messages: InspectionResult[] = [];
  const handle = vi.fn();
  const read = vi.fn(
    async (_env, _url, { panelOffset }): Promise<JenkinsBuildDetails> => ({
      ...details,
      artifacts: files(panelOffset ? 10 : 500, panelOffset)
    })
  );
  const inspection = new InspectionCoordinator(
    state,
    { current: () => true, getArtifacts: () => ({ handle }), navigate: vi.fn() },
    () => true,
    () => 1,
    (message) => messages.push(message)
  );
  const preview = () => inspection.preview({ getBuildDetails: read } as never);
  const first = preview();
  const request = {
    type: "inspectBuild",
    loadToken: 1,
    generation: first?.inspection?.generation ?? 0,
    section: "artifacts",
    request: { kind: "load" }
  } as const;
  return { state, inspection, messages, handle, read, preview, first, request };
}

it("clears only the preview limit flags when both full collections match the summary", async () => {
  const items = Array.from({ length: 101 }, (_, i) => ({ msg: String(i), commitId: String(i) }));
  const build = { ...details, changeSet: { items }, artifacts: files(101) };
  const { inspection, read, request, first, preview } = fixture(build);
  assert.ok(first?.inspection?.artifactsPartial && first.inspection.changesPartial);
  read.mockResolvedValue(build);
  await inspection.handle(request);
  await inspection.handle({ ...request, section: "changes" });
  assert.deepEqual(preview(), {
    ...first,
    inspection: { ...first.inspection, artifactsPartial: false, changesPartial: false }
  });
});

it("clears Overview controls instead of reconstructing raw rows when verification is blocked", () => {
  const { state, preview } = fixture();
  state.getInspection = preview;
  state.updateDetails({ ...details, artifacts: [...files(2), null as never] });
  const allowed = buildUpdateMessageFromState(state);
  assert.ok(allowed.type === "updateDetails" && allowed.insights.artifacts[0].targetId);
  state.rejectStatus();
  const blocked = buildUpdateMessageFromState(state);
  assert.ok(blocked.type === "updateDetails");
  assert.equal(blocked.insights.inspection, undefined);
  assert.deepEqual(blocked.insights.artifacts, []);
});
it("loads remaining artifacts only on demand, resists stale references and avoids path messages", async () => {
  const { state, inspection, messages, handle, read, preview, first, request } = fixture();
  assert.equal(read.mock.calls.length, 0);
  const targetId = first?.artifacts[0].targetId;
  assert.ok(targetId);
  await inspection.handle(request);
  assert.equal(read.mock.calls.length, 2);
  assert.ok(messages.every(isInspectionResult));
  const model = messages.at(-1)?.model;
  assert.ok(model && "breadcrumbs" in model);
  assert.equal(model.total, 510);
  assert.equal(model.items.length, 50);
  const action = { ...request, request: { kind: "download", targetId } } as const;
  await inspection.handle(action);
  assert.equal(handle.mock.calls[0][0].relativePath, "0");
  await inspection.handle({ ...action, loadToken: 99 });
  state.updateDetails({ ...details, queueId: 5 });
  preview();
  await inspection.handle(action);
  assert.equal(handle.mock.calls.length, 1);
});

it("keeps valid paths with fresh targets across malformed summaries until a complete removal", () => {
  const { state, preview } = fixture();
  state.updateDetails({ ...details, artifacts: files(2) });
  const old = preview()?.artifacts[1];
  state.updateDetails({
    ...details,
    artifacts: [...files(1), { relativePath: "../oops", fileName: "oops" }]
  });
  const next = preview();
  assert.ok(next?.inspection?.artifactsPartial);
  assert.equal(next?.artifacts[1]?.relativePath, "1");
  assert.notEqual(old?.targetId, next.artifacts[1].targetId);
  state.updateDetails({ ...details, artifacts: files(1) });
  assert.equal(preview()?.artifacts.length, 1);
});
it("aborts delayed requests and drops responses on hide or replacement", async () => {
  const { inspection, messages, read, request } = fixture();
  let resolve!: (value: JenkinsBuildDetails) => void;
  read.mockReturnValueOnce(
    new Promise((done) => {
      resolve = done;
    })
  );
  const pending = inspection.handle(request);
  inspection.clear();
  resolve({ ...details, artifacts: files(2) });
  await pending;
  assert.equal(read.mock.calls[0][2].signal.aborted, true);
  assert.equal(
    messages.some((m) => m.model || m.error),
    false
  );
});
it("keeps a ranged overview visibly incomplete after a checkout-only response and reset", async () => {
  const { inspection, preview, read, request, messages } = fixture({
    ...details,
    changeSet: { items: files(101).map((file) => ({ msg: file.fileName })) }
  });
  read.mockResolvedValueOnce({ ...details, actions: [] });
  const load = { ...request, section: "changes" } as const;
  await inspection.handle(load);
  assert.ok(preview()?.inspection?.changesPartial);
  inspection.clear();
  const restored = preview()?.inspection;
  assert.ok(restored?.changesPartial);
  await inspection.handle({ ...load, generation: restored.generation });
  const model = messages.at(-1)?.model;
  assert.ok(model && "sourceCount" in model && model.status === "partial" && model.total === 101);
});
it("discards a late running page across concurrent sections without revoking a valid completion", async () => {
  const running = { ...details, building: true, timestamp: 1000 };
  const { inspection, read, request, state, preview } = fixture(running);
  let resolve!: (page: JenkinsBuildDetails) => void;
  read.mockReturnValueOnce(
    new Promise((done) => {
      resolve = done;
    })
  );
  const pending = inspection.handle(request);
  read.mockResolvedValueOnce({ ...details, timestamp: 1000, changeSets: [] });
  await inspection.handle({
    ...request,
    section: "changes",
    request: { kind: "load", refresh: true }
  });
  resolve({ ...running, artifacts: files(1, 888) });
  await pending;
  assert.notEqual(preview()?.artifacts[0]?.relativePath, "888");
  assert.ok(!state.actionRun?.inspectionRevoked);
  read.mockResolvedValueOnce({ ...running, artifacts: [] });
  await inspection.handle({ ...request, request: { kind: "refresh" } });
  assert.ok(state.actionRun?.inspectionRevoked);
});
it("rotates revoked targets on compatible status recovery without reviving an old transfer", async () => {
  const { inspection, state, request, handle, first, preview } = fixture();
  const targetId = first?.artifacts[0]?.targetId;
  assert.ok(targetId);
  await inspection.handle({ ...request, request: { kind: "download", targetId } });
  const check = handle.mock.calls[0][0].assertCurrent;
  state.rejectStatus();
  assert.throws(check);
  state.updateDetails({ ...details, artifacts: files(2) });
  assert.throws(check);
  const next = preview();
  const renewed = next?.artifacts[0]?.targetId;
  const generation = next?.inspection?.generation;
  assert.ok(renewed && generation);
  await inspection.handle({
    ...request,
    generation,
    request: { kind: "download", targetId: renewed }
  });
  assert.equal(handle.mock.calls.length, 2);
});
it("refreshes traditional execution timing once per live change without fetching secondary data", async () => {
  const { state, inspection, request, preview, messages, read } = fixture({
    ...details,
    building: undefined,
    startTimeMillis: 1000
  });
  const live = { ...details, building: true, estimatedDuration: 3000 };
  const merged = state.mergeLiveDetails(live);
  assert.ok(merged);
  state.updateDetails(merged);
  assert.equal(preview()?.inspection?.workflowVersion, 1);
  assert.equal(preview()?.inspection?.workflowVersion, 1);
  await inspection.handle({ ...request, section: "execution", request: { kind: "load" } });
  const execution = messages.at(-1)?.model;
  assert.ok(
    execution &&
      "timing" in execution &&
      execution.timing.running &&
      execution.timing.estimate === 3000
  );
  const updated = state.mergeLiveDetails({ ...live, estimatedDuration: 4500 });
  assert.ok(updated);
  state.updateDetails(updated);
  assert.equal(preview()?.inspection?.workflowVersion, 2);
  assert.equal(read.mock.calls.length, 0);
});
it("does not report completion when an inspection-established queue ID changes", async () => {
  const running = { ...details, building: true, queueId: undefined };
  const { state, inspection, read, request } = fixture(running);
  read.mockResolvedValueOnce({ ...running, queueId: 17, artifacts: [] });
  await inspection.handle(request);
  assert.equal(state.actionRun?.queueId, 17);
  assert.equal(state.currentDetails?.queueId, undefined);
  const result = state.updateDetails({ ...details, queueId: 18, result: "SUCCESS" });
  assert.ok(result.targetChanged && !result.completedNow);
});
it("retains continuation pages across same-run summaries with new targets and honors complete removals", async () => {
  const items = (n: number, start = 0) => files(n, start).map((file) => ({ msg: file.fileName }));
  const summary = { ...details, artifacts: files(101), changeSets: [{ items: items(101) }] };
  const { inspection, state, read, request, preview, messages } = fixture(summary);
  const load = async (generation: number) => {
    await inspection.handle({ ...request, generation, section: "changes" });
    const changes = messages.at(-1)?.model;
    assert.ok(changes && "sourceCount" in changes && changes.total === 751);
    await inspection.handle({ ...request, generation });
    const artifacts = messages.at(-1)?.model;
    assert.ok(artifacts && "breadcrumbs" in artifacts && artifacts.total === 751);
    return { artifacts, changes };
  };
  read
    .mockResolvedValueOnce({ ...details, changeSets: [{ items: items(500) }] })
    .mockResolvedValueOnce({ ...details, changeSets: [{ items: items(251, 500) }] })
    .mockResolvedValueOnce({ ...details, artifacts: files(500) })
    .mockResolvedValueOnce({ ...details, artifacts: files(251, 500) });
  const first = await load(request.generation);
  assert.equal(first.artifacts.status, "available");
  const old = preview()?.artifacts[0].targetId;
  inspection.clear();
  state.updateDetails({ ...summary, artifacts: files(101) });
  const renewed = preview();
  assert.notEqual(renewed?.artifacts[0].targetId, old);
  assert.ok(renewed?.inspection);
  read
    .mockResolvedValueOnce({ ...details, changeSets: [{ items: items(500) }] })
    .mockRejectedValueOnce(new Error())
    .mockResolvedValueOnce({ ...details, artifacts: files(500) })
    .mockRejectedValueOnce(new Error());
  const second = await load(renewed.inspection.generation);
  assert.equal(second.artifacts.status, "partial");
  assert.equal(second.changes.status, "partial");
  state.updateDetails({ ...details, artifacts: [] });
  assert.deepEqual(preview()?.artifacts, []);
  state.updateDetails({ ...details, queueId: 5, artifacts: [] });
  assert.ok(!preview()?.inspection?.hasChanges);
});
it("rejects a delayed live copy after a full refresh commits a different static snapshot", async () => {
  const running = { ...details, building: true };
  const { state, preview } = fixture({ ...running, description: "old" });
  const earlier = state.readBuildDetails(async () => ({
    ...running,
    description: "edited",
    artifacts: []
  }));
  const live = state.mergeLiveDetails(await state.readBuildDetails(async () => running));
  assert.ok(live);
  state.updateDetails(await earlier);
  assert.ok(state.updateDetails(live).superseded);
  assert.equal(state.currentDetails?.description, "edited");
  assert.deepEqual(preview()?.artifacts, []);
});
it.each(["completion", "recovery"])(
  "retains checkout-only evidence across %s before the first Changes request",
  async (phase) => {
    const sha = "a".repeat(40);
    const actions = ["one", "two"].map((name) => ({
      remoteUrls: [`https://github.com/${name}/project`],
      lastBuiltRevision: { SHA1: sha }
    }));
    const { inspection, state, read, request, preview, messages } = fixture({
      ...details,
      building: true,
      actions,
      changeSets: []
    });
    const terminal = {
      ...details,
      actions: [actions[0]],
      changeSets: [{ items: [{ commitId: sha, msg: "unassigned" }] }]
    };
    if (phase === "recovery") {
      state.rejectStatus();
      assert.equal(preview(), undefined);
    }
    state.updateDetails(terminal);
    read.mockResolvedValueOnce(terminal);
    const generation = preview()?.inspection?.generation;
    assert.ok(generation);
    await inspection.handle({ ...request, generation, section: "changes" });
    const model = messages.at(-1)?.model;
    assert.ok(model && "sources" in model && model.sourceCount === 2 && model.status === "partial");
    assert.ok(model.sources.every((source) => !source.message));
  }
);
it("keeps detailed fields through same-run summary and denied refresh", async () => {
  const entry = { commitId: "a".repeat(40), msg: "subject" };
  const summary = { ...details, changeSet: { items: [entry] } };
  const { inspection, state, read, request, preview, messages } = fixture(summary);
  read
    .mockResolvedValueOnce({
      ...details,
      changeSet: { items: [{ ...entry, comment: "subject\nbody", affectedPaths: ["report.txt"] }] }
    })
    .mockRejectedValueOnce(new Error("403"));
  const changes = { ...request, section: "changes" } as const;
  await inspection.handle(changes);
  state.updateDetails({ ...summary });
  const generation = preview()?.inspection?.generation;
  assert.ok(generation);
  await inspection.handle({ ...changes, generation, request: { kind: "load", query: "body" } });
  const model = messages.at(-1)?.model;
  assert.ok(model && "rows" in model && model.matched === 1 && model.status === "partial");
  assert.equal(model.rows[0].fileCount, 1);
  await inspection.handle({
    ...changes,
    generation,
    request: { kind: "expand", targetId: model.rows[0].targetId, chunk: 0 }
  });
  const expanded = messages.at(-1)?.model;
  assert.ok(expanded && "rows" in expanded && expanded.expanded?.message === "subject\nbody");
  assert.deepEqual(expanded.expanded.files, ["report.txt"]);
});
it.each([{ number: 2 }, { queueId: 17 }, { timestamp: 200 }])(
  "restores inspection with a new selection after a conflicting observation %o",
  async (conflict) => {
    const running = { ...details, building: true, timestamp: 100 };
    const { state, preview, first } = fixture(running);
    const old = state.actionRun;
    state.observePanelIdentity({ ...running, ...conflict });
    assert.ok(state.awaitingVerification && old?.inspectionRevoked);
    state.updateDetails(await state.readBuildDetails(async () => running));
    assert.notEqual(state.actionRun, old);
    assert.ok(state.actionRun && !state.actionRun.inspectionRevoked);
    assert.notEqual(preview()?.inspection?.generation, first?.inspection?.generation);
  }
);
it("checks the latest selected timestamp before indexing a delayed page", async () => {
  const running = { ...details, building: true, queueId: undefined };
  const { inspection, state, messages, read, request } = fixture(running);
  read.mockImplementationOnce(async () => {
    state.observePanelIdentity({ ...running, timestamp: 1000 });
    return { ...running, timestamp: 2000, artifacts: files(1) };
  });
  await inspection.handle(request);
  assert.ok(state.actionRun?.inspectionRevoked);
  assert.ok(messages.at(-1)?.error);
  assert.ok(!messages.some((message) => message.model));
});
it("refreshes header and execution timing when inspection establishes scheduling evidence", async () => {
  const { inspection, state, read, request, preview } = fixture();
  read.mockResolvedValueOnce({ ...details, timestamp: 1000, artifacts: [] });
  await inspection.handle(request);
  assert.equal(state.presentationDetails?.timestamp, 1000);
  assert.equal(state.currentDetails?.timestamp, undefined);
  assert.equal(preview()?.inspection?.workflowVersion, 1);
});
it("defers borrowing missing artifacts until an ordered completion is applied", async () => {
  const { inspection, state, request, preview, read } = fixture({ ...details, building: true });
  const pending = await state.readBuildDetails(async () => {
    const summary = { ...details };
    assert.ok(recoverPanelFields(summary, details, state.mergeLiveDetails(summary, true)));
    markIncompleteSummary(summary);
    return summary;
  });
  read.mockResolvedValueOnce({ ...details, artifacts: [] });
  await inspection.handle({ ...request, request: { kind: "refresh" } });
  state.updateDetails(pending);
  assert.deepEqual(preview()?.artifacts, []);
});
it("does not reauthorize files removed while a lightweight poll waits for inputs", async () => {
  const running = { ...details, building: true };
  const { inspection, state, read, request, preview, first, handle } = fixture(running);
  const pending = state.mergeLiveDetails(running);
  assert.ok(pending);
  read.mockResolvedValueOnce({ ...running, artifacts: [] });
  await inspection.handle({ ...request, request: { kind: "refresh" } });
  state.updateDetails(pending);
  assert.deepEqual(preview()?.artifacts, []);
  const targetId = first?.artifacts[0].targetId;
  assert.ok(targetId);
  await inspection.handle({ ...request, request: { kind: "download", targetId } });
  assert.equal(handle.mock.calls.length, 0);
  inspection.clear();
  assert.deepEqual(preview()?.artifacts, []);
});
it("refreshes a running checkout-only tab and its overview without polling for changes", async () => {
  const checkout = { lastBuiltRevision: { SHA1: "a".repeat(40) } };
  const running = { ...details, building: true, actions: [checkout], changeSets: [] };
  const { inspection, state, read, request, preview, messages } = fixture(running);
  const load = { ...request, section: "changes" } as const;
  await inspection.handle(load);
  const empty = messages.at(-1)?.model;
  assert.ok(empty && "sourceCount" in empty && empty.sourceCount === 1 && !empty.total);
  assert.equal(read.mock.calls.length, 0);
  read.mockResolvedValueOnce({
    ...running,
    actions: [checkout, { lastBuiltRevision: { SHA1: "b".repeat(40) } }],
    changeSets: [{ items: [{ msg: "second checkout" }] }]
  });
  await inspection.handle({ ...load, request: { kind: "load", refresh: true } });
  const updated = messages.at(-1)?.model;
  assert.ok(
    updated && "sourceCount" in updated && updated.sourceCount === 2 && updated.total === 1
  );
  assert.equal(preview()?.changelogItems[0]?.message, "second checkout");
  inspection.clear();
  const live = state.mergeLiveDetails({ ...details, building: true });
  assert.ok(live);
  state.updateDetails(live);
  assert.equal(preview()?.changelogItems[0]?.message, "second checkout");
  state.updateDetails({ ...running, changeSets: [{ items: [{ msg: "new summary" }] }] });
  assert.equal(preview()?.changelogItems[0]?.message, "new summary");
});
it("rejects inconsistent run evidence without echoing optional responses", async () => {
  const { inspection, messages, read, request } = fixture();
  read.mockResolvedValueOnce({
    ...details,
    queueId: 5,
    artifacts: [{ fileName: "secret", relativePath: "secret" }]
  });
  await inspection.handle(request);
  assert.ok(messages.at(-1)?.error);
  assert.doesNotMatch(JSON.stringify(messages), /secret/);
});
it("rejects resumed, conflicting and replaced runs even with partial initial evidence", async () => {
  for (const mismatch of [{ building: true }, { result: "FAILURE" }, { queueId: 7 }]) {
    const { inspection, state, read, messages, request } = fixture({
      ...details,
      queueId: undefined,
      result: "SUCCESS"
    });
    state.retainActionQueueId(4);
    read.mockResolvedValueOnce({
      ...details,
      ...mismatch,
      artifacts: [{ relativePath: "wrong", fileName: "wrong" }]
    });
    await inspection.handle(request);
    assert.ok(messages.at(-1)?.error);
    assert.doesNotMatch(JSON.stringify(messages), /wrong/);
  }
});
it("keeps admitted transfers alive across completion but rejects a replacement", async () => {
  const { inspection, state, request, first, handle, preview } = fixture({
    ...details,
    building: true
  });
  const targetId = first?.artifacts[0].targetId;
  assert.ok(targetId);
  await inspection.handle({ ...request, request: { kind: "download", targetId } });
  const check = handle.mock.calls[0][0].assertCurrent;
  inspection.clear();
  state.updateDetails(details);
  preview();
  assert.doesNotThrow(check);
  state.updateDetails({ ...details, queueId: 6 });
  assert.throws(check);
});
it("carries secondary timestamps into later polling, replacement checks and admitted transfers", async () => {
  const { inspection, read, request, handle, first, preview, state } = fixture({
    ...details,
    building: true,
    queueId: undefined
  });
  read.mockResolvedValueOnce({
    ...details,
    building: true,
    queueId: undefined,
    timestamp: 1000,
    artifacts: files(4)
  });
  await inspection.handle(request);
  const targetId = first?.artifacts[0].targetId;
  assert.ok(targetId);
  await inspection.handle({ ...request, request: { kind: "download", targetId } });
  const guard = handle.mock.calls[0][0].assertCurrent;
  inspection.clear();
  preview();
  assert.equal(state.actionRun?.timestamp, 1000);
  const replacement = { ...details, building: true, queueId: undefined, timestamp: 2000 };
  assert.equal(state.mergeLiveDetails(replacement), undefined);
  state.updateDetails(replacement);
  assert.throws(guard);
});
it("updates Overview targets on artifact refresh and exposes partly omitted changes", async () => {
  const { inspection, read, request, handle, first, preview, state } = fixture();
  const old = first?.artifacts[0].targetId;
  assert.ok(old);
  read.mockResolvedValueOnce({ ...details, artifacts: files(1, 500) });
  await inspection.handle({ ...request, request: { kind: "refresh" } });
  const updated = preview();
  assert.equal(updated?.artifacts[0].relativePath, "500");
  assert.equal(updated?.artifactsOverflow, 0);
  const id = updated?.artifacts[0].targetId;
  assert.ok(id);
  for (const targetId of [old, id])
    await inspection.handle({ ...request, request: { kind: "download", targetId } });
  assert.equal(handle.mock.calls.length, 1);
  inspection.clear();
  const restored = preview();
  assert.equal(restored?.artifacts[0].relativePath, "500");
  assert.notEqual(restored?.artifacts[0].targetId, id);
  state.updateDetails({
    ...details,
    changeSets: [{ items: [] }, { repositoryUrl: "https://github.com/org/project" }]
  });
  assert.ok(preview()?.inspection?.hasChanges);
  assert.ok(preview()?.inspection?.changesPartial);
});
it("retains identity from a compatible status and revokes transfers before conflicting hydration", async () => {
  const { inspection, state, request, handle, first } = fixture({
    ...details,
    queueId: undefined,
    building: true
  });
  const targetId = first?.artifacts[0].targetId;
  assert.ok(targetId);
  await inspection.handle({ ...request, request: { kind: "download", targetId } });
  const guard = handle.mock.calls[0][0].assertCurrent;
  inspection.clear();
  state.observePanelIdentity({ ...details, queueId: 41, building: true });
  assert.equal(state.actionRun?.queueId, 41);
  assert.doesNotThrow(guard);
  state.observePanelIdentity({ ...details, queueId: 42, building: true });
  assert.throws(guard);
});
it("uses retained queue metadata and refreshes an initially empty running browser on demand", async () => {
  const { inspection, state, request, messages, read, preview } = fixture();
  state.updateDetails({ ...details, queueId: undefined, building: true, artifacts: [] });
  state.retainActionQueueId(41);
  const generation = preview()?.inspection?.generation;
  assert.ok(generation);
  await inspection.handle({
    ...request,
    generation,
    section: "metadata",
    request: { kind: "load" }
  });
  const meta = messages.at(-1)?.model;
  assert.ok(
    meta &&
      "fields" in meta &&
      meta.fields.some((field) => field.label === "Queue ID" && field.value === "41")
  );
  read.mockResolvedValueOnce({ ...details, queueId: 41, building: true, artifacts: files(2) });
  await inspection.handle({ ...request, generation, request: { kind: "refresh" } });
  assert.equal(preview()?.artifacts.length, 2);
});
it("revokes existing and admitted artifact actions after observing a replacement", async () => {
  const { inspection, request, read, handle, first, preview, state } = fixture();
  const token = state.actionTargetToken;
  const targetId = first?.artifacts[0].targetId;
  assert.ok(targetId);
  const action = { ...request, request: { kind: "download", targetId } } as const;
  await inspection.handle(action);
  const guard = handle.mock.calls[0][0].assertCurrent;
  read.mockResolvedValueOnce({ ...details, queueId: 42 });
  await inspection.handle({ ...request, request: { kind: "refresh" } });
  assert.throws(guard);
  await inspection.handle(action);
  await inspection.handle({ ...request, request: { kind: "downloadAll" } });
  inspection.clear();
  assert.ok(state.awaitingVerification);
  assert.notEqual(state.actionTargetToken, token);
  assert.equal(preview()?.inspection, undefined);
  await inspection.handle({ ...request, request: { kind: "downloadAll" } });
  assert.equal(handle.mock.calls.length, 1);
});
it("verifies the first secondary response against the configured job even without a summary URL", async () => {
  for (const [path, allowed] of [
    ["demo", true],
    ["other", false]
  ] as const) {
    const { inspection, request, read, messages } = fixture({
      ...details,
      url: "",
      queueId: undefined
    });
    read.mockResolvedValueOnce({
      ...details,
      url: `https://internal.test/job/${path}/1/`,
      artifacts: files(1)
    });
    await inspection.handle(request);
    assert.equal(!!messages.at(-1)?.model, allowed);
  }
});
it("rejects contradictory reported URLs learned after a partial summary", async () => {
  const { inspection, request, read, messages } = fixture({ ...details, url: "" });
  read.mockResolvedValueOnce({ ...details, artifacts: files(500) }).mockResolvedValueOnce({
    ...details,
    url: "https://example.org/job/wrong/1/",
    artifacts: files(1, 500)
  });
  await inspection.handle(request);
  assert.ok(messages.at(-1)?.error);
  assert.ok(!messages.at(-1)?.model);
});
it("offers recovery for explicitly truncated or invalid empty indexes", () => {
  const { state, preview } = fixture();
  state.updateDetails({ ...details, artifacts: [], artifactsTruncated: true });
  assert.ok(preview()?.inspection?.hasArtifacts);
  state.updateDetails({ ...details, artifacts: [{ relativePath: "../oops", fileName: "oops" }] });
  assert.ok(preview()?.inspection?.hasArtifacts);
  assert.ok(preview()?.inspection?.artifactsPartial);
});
it("merges truncated artifact hydration with previous path identities", async () => {
  const { inspection, read, messages, request, first } = fixture();
  read.mockResolvedValueOnce({ ...details, artifacts: files(20, 91), artifactsTruncated: true });
  await inspection.handle({ ...request, request: { kind: "load", query: "0" } });
  const model = messages.at(-1)?.model;
  assert.ok(model && "breadcrumbs" in model);
  assert.equal(model.status, "partial");
  assert.equal(model.total, 111);
  assert.ok(
    model.items.some((item) => "targetId" in item && item.targetId === first?.artifacts[0].targetId)
  );
});
it("retains all summary artifacts across denied and missing secondary reads", async () => {
  for (const denied of [true, false]) {
    const { inspection, read, messages, request } = fixture();
    if (denied) read.mockRejectedValueOnce(new Error("403"));
    else read.mockResolvedValueOnce(details);
    await inspection.handle({ ...request, request: { kind: "load", flat: true } });
    await inspection.handle({ ...request, request: { kind: "load", flat: true, offset: 100 } });
    const model = messages.at(-1)?.model;
    assert.ok(model && "breadcrumbs" in model);
    assert.equal(model.status, "partial");
    assert.equal(model.flat, true);
    assert.equal(model.total, 101);
    assert.equal(model.items[0].name, "100");
    assert.equal(read.mock.calls.length, 1);
  }
});
it("preserves verified continuation rows when another checkout becomes unavailable", async () => {
  const a = "https://github.com/org/a";
  const b = "https://github.com/org/b";
  const page = await readPages(
    "changes",
    async (offset) => ({
      ...details,
      changeSets: offset
        ? [
            { repositoryUrl: `${a}.git`, items: [{ commitId: "last" }] },
            { repositoryUrl: b },
            { items: [{ msg: "unassigned" }] }
          ]
        : [
            { repositoryUrl: b, items: [{ msg: "B" }] },
            { repositoryUrl: a, items: files(500).map((file) => ({ commitId: file.fileName })) }
          ]
    }),
    new AbortController().signal
  );
  assert.equal(page.changeSets?.[0].items?.length, 1);
  assert.equal(page.changeSets?.[1].items?.length, 501);
  assert.equal(page.changeSets?.[1].items?.at(-1)?.commitId, "last");
  assert.ok(page.changeSets?.[0].truncated);
  assert.equal(page.changeSets?.[2].items?.[0].msg, "unassigned");
});
it("combines Jenkins tree ranges and discloses incomplete secondary pages", async () => {
  assert.match(buildBuildDetailsTree({ panel: "artifacts", panelOffset: 500 }), /\{500,1000\}/);
  const signal = new AbortController().signal;
  const changes = await readPages(
    "changes",
    async (offset) => ({
      ...details,
      changeSets: [
        { items: files(offset ? 2 : 500, offset).map((f) => ({ commitId: f.fileName })) },
        { items: [{ msg: offset ? "continuation" : "b" }], truncated: offset > 0 }
      ]
    }),
    signal
  );
  assert.equal(changes.changeSets?.[0].items?.length, 502);
  assert.ok(!changes.changeSets?.[0].truncated);
  assert.deepEqual(changes.changeSets?.[1].items, [{ msg: "b" }, { msg: "continuation" }]);
  assert.ok(changes.changeSets?.[1].truncated);
  const partial = await readPages(
    "artifacts",
    async (offset) => {
      if (offset) throw new Error("403");
      return { ...details, artifacts: files(500) };
    },
    signal
  );
  assert.equal(partial.artifacts?.length, 500);
  assert.ok(partial.artifactsTruncated);
});

it("validates inspection summary identity, optional fields and availability flags", () => {
  const summary = { generation: 1, hasChanges: true, hasArtifacts: false };
  assert.ok(isInspectionSummary(summary));
  assert.ok(
    isInspectionSummary({
      ...summary,
      queueId: 2,
      trigger: "Timer",
      workflowVersion: 0,
      changesPartial: true
    })
  );
  for (const invalid of [
    { generation: 0 },
    { queueId: -1 },
    { trigger: 42 },
    { workflowVersion: 0.5 },
    { artifactsUnavailable: "true" }
  ]) {
    assert.equal(isInspectionSummary({ ...summary, ...invalid }), false);
  }
});
