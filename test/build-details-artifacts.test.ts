import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, it, vi } from "vitest";
import type { JenkinsBuildDetails } from "../src/jenkins/types";
import type { InspectionContext } from "../src/panels/buildDetails/inspection/InspectionContext";
import {
  ARTIFACTS_BATCH_LIMIT,
  ARTIFACTS_PAGE_SIZE,
  type ArtifactsModel,
  type ArtifactsRequest,
  isArtifactsModel,
  isArtifactsRequest
} from "../src/panels/buildDetails/shared/Artifacts";
import { Artifacts } from "../src/panels/buildDetails/webview/components/Artifacts";
import * as vscodeStub from "./helpers/vscodeStub";

const writeText = vi.fn();
vi.doMock("vscode", () => ({ ...vscodeStub, env: { clipboard: { writeText } } }));
const { ArtifactsSection } = await import("../src/panels/buildDetails/inspection/Artifacts");

const url = "https://example.net/job/demo/12/";
function fixture(
  fields: Partial<JenkinsBuildDetails> = {},
  previous?: Partial<JenkinsBuildDetails>
) {
  const read = vi.fn(async (): Promise<JenkinsBuildDetails> => ({ url, number: 12 }));
  const handle = vi.fn();
  const assertCurrent = vi.fn();
  const ctx = {
    details: { url, number: 12, ...fields },
    environment: { environmentId: "1", scope: "workspace", url: "https://example.net" },
    buildUrl: "https://user:secret@example.net/job/demo/12/?token=123#private",
    artifacts: { handle },
    read,
    assertCurrent
  } as unknown as InspectionContext;
  const section = new ArtifactsSection(ctx, previous);
  const run = (request: ArtifactsRequest) => section.handle(request, new AbortController().signal);
  const load = async (options: Omit<Extract<ArtifactsRequest, { kind: "load" }>, "kind"> = {}) => {
    const model = await run({ kind: "load", ...options });
    assert.ok(isArtifactsModel(model));
    return model;
  };
  return { read, handle, run, load, assertCurrent, section };
}

function file(relativePath: string) {
  return { relativePath, fileName: relativePath.split("/").at(-1) ?? "" };
}

function render(model: ArtifactsModel) {
  return renderToStaticMarkup(
    createElement(Artifacts, {
      model,
      active: true,
      loading: false,
      actions: [],
      runAction: vi.fn(),
      request: vi.fn()
    })
  );
}

describe("Build Details artifact browser", () => {
  it("indexes incoming files once and appends missing snapshot paths with fresh IDs", () => {
    const retained = { ...file("old"), size: 1 };
    const previous = fixture({ artifacts: [retained, { ...file("shared"), size: 2 }] }).section;
    const incoming = { ...file("shared"), size: 3 };
    const artifacts = [file("new"), incoming];
    const iterations = vi.spyOn(artifacts, Symbol.iterator);
    const { section } = fixture({ artifacts, artifactsTruncated: true }, previous.snapshot());

    assert.equal(iterations.mock.calls.length, 1);
    assert.deepEqual(section.snapshot(), {
      artifacts: [{ ...file("new"), size: undefined }, incoming, retained],
      artifactsTruncated: true
    });
    const oldIds = new Set(previous.preview().map((item) => item.targetId));
    for (const item of section.preview()) assert.ok(!oldIds.has(item.targetId));
  });

  it("paginates the full cached collection and searches across folders", async () => {
    const artifacts = Array.from({ length: 5010 }, (_, i) => file(`results/job${i}/report.xml`));
    const { load, read, section } = fixture({ artifacts });
    assert.equal(section.count(), 5010);
    assert.equal(section.preview().length, 20);
    const flat = await load({ flat: true });
    assert.equal(flat.items.length, ARTIFACTS_PAGE_SIZE);
    assert.equal(flat.total, 5010);
    assert.equal(flat.matches, 5010);
    const lastPage = await load({ flat: true, offset: 5000 });
    assert.equal(lastPage.items.length, 10);
    const result = await load({ query: "JOB5001/RePoRt" });
    assert.deepEqual(result.items, [lastPage.items[1]]);
    assert.equal((await load({ query: "report.xml" })).matches, 5010);
    assert.equal((await load({ query: "missing" })).matches, 0);
    assert.equal(read.mock.calls.length, 0);
  });

  it("uses opaque folder navigation, breadcrumbs and distinct file actions for matching basenames", async () => {
    const { load, handle, run } = fixture({
      artifacts: [{ ...file("qa/reports/test.xml"), size: 1024 }, file("prod/reports/test.xml")]
    });
    const root = await load();
    const [qa] = root.items;
    assert.ok("folderId" in qa);
    const folder = await load({ folderId: qa.folderId });
    const [reports] = folder.items;
    assert.ok("folderId" in reports);
    const nested = await load({ folderId: reports.folderId });
    assert.deepEqual(nested.breadcrumbs, [qa, reports]);
    const [test] = nested.items;
    assert.ok("targetId" in test);
    assert.equal(test.size, 1024);
    const html = render(nested);
    assert.match(html, /Select qa\/reports\/test.xml/);
    assert.match(html, /Download All Artifacts as ZIP/);
    assert.match(html, /Copy Jenkins URL/);
    const both = await load({ flat: true });
    const [first, second] = both.items;
    assert.ok("targetId" in first && "targetId" in second);
    assert.notEqual(first.targetId, second.targetId);
    await run({ kind: "preview", targetId: first.targetId });
    await run({ kind: "download", targetId: second.targetId });
    await run({ kind: "downloadSelected", targetIds: [first.targetId, second.targetId] });
    await run({ kind: "downloadAll" });
    assert.equal(handle.mock.calls[0][0].relativePath, "qa/reports/test.xml");
    assert.equal(handle.mock.calls[1][0].relativePath, "prod/reports/test.xml");
    assert.deepEqual(handle.mock.calls[2][0].files, [
      file("qa/reports/test.xml"),
      file("prod/reports/test.xml")
    ]);
    assert.equal(handle.mock.calls[3][0].action, "downloadAll");
  });

  it("generates credential-free encoded artifact URLs only from host references", async () => {
    const { load, run } = fixture({ artifacts: [file("binaries/a #1%.zip")] });
    const [asset] = (await load({ flat: true })).items;
    assert.ok("targetId" in asset);
    await run({ kind: "copyPath", targetId: asset.targetId });
    await run({ kind: "copyUrl", targetId: asset.targetId });
    assert.deepEqual(writeText.mock.calls, [
      ["binaries/a #1%.zip"],
      ["https://example.net/job/demo/12/artifact/binaries/a%20%231%25.zip"]
    ]);
  });

  it("distinguishes absent, empty and incomplete data, rejecting invalid paths", async () => {
    const omitted = fixture();
    assert.equal((await omitted.load()).status, "unavailable");
    assert.equal(omitted.read.mock.calls.length, 1);
    const empty = fixture({ artifacts: [] });
    assert.equal((await empty.load()).status, "empty");
    assert.equal(empty.read.mock.calls.length, 0);
    const partial = fixture({ artifacts: [file("a.txt")], artifactsTruncated: true });
    assert.equal((await partial.load()).status, "partial");
    const invalid = fixture({
      artifacts: ["../a", "/root", "a/../b", "a\\b", "C:/test", "a\0a", "a", "a"].map(file)
    });
    const safe = await invalid.load();
    assert.equal(safe.status, "partial");
    assert.equal(safe.total, 1);
    assert.equal(safe.items[0].name, "a");
  });

  it("ignores a stale refresh and rejects unknown or removed targets before any transfer", async () => {
    const { section, load, read, handle, run } = fixture({ artifacts: [file("ok.txt")] });
    const [known] = (await load()).items;
    assert.ok("targetId" in known);
    await assert.rejects(
      run({ kind: "downloadSelected", targetIds: [known.targetId, randomUUID()] })
    );
    await assert.rejects(load({ folderId: randomUUID() }));
    const abort = new AbortController();
    read.mockImplementationOnce(async () => {
      abort.abort();
      return { url, number: 12, artifacts: [] };
    });
    await assert.rejects(section.handle({ kind: "refresh" }, abort.signal));
    assert.equal(section.count(), 1);
    read.mockResolvedValueOnce({ url, number: 12, artifacts: [] });
    await run({ kind: "refresh" });
    await assert.rejects(run({ kind: "preview", targetId: known.targetId }));
    assert.equal(handle.mock.calls.length, 0);
  });

  it("bounds queries, pages, identifiers and selection batches and rejects path payloads", () => {
    const id = randomUUID();
    for (const request of [
      { kind: "download", relativePath: "../foo" },
      { kind: "download", targetId: id, relativePath: "foo" },
      { kind: "downloadAll", url: "https://example.net" },
      { kind: "preview", targetId: "abc" },
      { kind: "downloadSelected", targetIds: [id, id] },
      { kind: "downloadSelected", targetIds: [] },
      {
        kind: "downloadSelected",
        targetIds: Array.from({ length: ARTIFACTS_BATCH_LIMIT + 1 }, () => randomUUID())
      },
      { kind: "load", offset: -50 },
      { kind: "load", query: "x".repeat(257) },
      { kind: "load", folderId: "dir" }
    ]) {
      assert.equal(isArtifactsRequest(request), false);
    }
    assert.equal(
      isArtifactsRequest({ kind: "load", query: "hello", offset: 50, flat: true }),
      true
    );
    assert.equal(isArtifactsRequest({ kind: "downloadSelected", targetIds: [id] }), true);
  });
});
