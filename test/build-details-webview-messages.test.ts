import assert from "node:assert/strict";
import { describe, it } from "vitest";
import {
  isInspectionRequest,
  isInspectionResult
} from "../src/panels/buildDetails/shared/Inspection";

describe("Build Details inspection messages", () => {
  it("requires a scoped artifact target and rejects path or URL payloads", () => {
    const message = {
      type: "inspectBuild",
      loadToken: 1,
      generation: 2,
      section: "artifacts",
      request: { kind: "preview", targetId: crypto.randomUUID() }
    };
    assert.ok(isInspectionRequest(message));
    for (const patch of [
      { loadToken: 0 },
      { generation: 1.5 },
      { section: "__proto__" },
      { request: { kind: "downloadAll", url: "https://third.party" } },
      { request: { ...message.request, relativePath: "relative" } },
      { request: { kind: "download", targetId: "path" } }
    ]) {
      assert.equal(isInspectionRequest({ ...message, ...patch }), false);
    }
  });
  it("rejects malformed section payloads", () => {
    const result = { type: "inspectionResult", loadToken: 1, generation: 1, section: "parameters" };
    assert.ok(isInspectionResult({ ...result, loading: true }));
    assert.equal(
      isInspectionResult({ ...result, model: { items: [{ status: "masked", value: "leak" }] } }),
      false
    );
  });
});
