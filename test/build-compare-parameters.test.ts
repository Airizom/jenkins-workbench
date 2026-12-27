import { BuildParameterHistory } from "../src/shared/build/BuildParameterHistory";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, it, vi } from "vitest";
import type { JenkinsBuildDetails } from "../src/jenkins/types";
import type { BuildInspectionBackend } from "../src/panels/shared/backend/BuildInspectionBackend";
import { loadBuildCompareViewModel } from "../src/panels/buildCompare/BuildCompareViewModel";
import { ParameterDiffSection } from "../src/panels/buildCompare/webview/components/buildCompare/ParameterDiffSection";

const environment = {
  scope: "global" as const,
  environmentId: "env",
  url: "https://jenkins.example/proxy/"
};
const main = `${environment.url}job/team/job/main/`;
const feature = `${environment.url}job/team/job/feature%252Flogin/`;
const policy = {
  allowList: [],
  denyList: ["omit"],
  maskPatterns: ["custom"],
  maskValue: "[hidden]"
};
const compareOptions = { console: { maxBytes: 1024, maxLines: 100 }, parameterRedaction: policy };
const param = (name: string, value: unknown, type = "StringParameterValue") => ({
  name,
  value,
  type
});
const definition = (name: string, rawType = "StringParameterDefinition") => ({
  name,
  rawType,
  kind: "string" as const
});
const run = (number: number, job: string, actions: JenkinsBuildDetails["actions"]) => ({
  number,
  url: `${job}${number}/`,
  actions
});
function fixture(left: JenkinsBuildDetails, right: JenkinsBuildDetails) {
  const getJobParameters = vi.fn().mockResolvedValue([definition("FIELD")]);
  const backend = {
    inspection: { getJobParameters },
    status: {
      getBuildDetails: async (_: unknown, url: string) => (url === left.url ? left : right),
      getWorkflowRun: async () => undefined
    },
    tests: { getTestReport: async () => undefined }
  } as unknown as BuildInspectionBackend;
  const load = (overrides: Partial<Parameters<typeof loadBuildCompareViewModel>[1]> = {}) =>
    loadBuildCompareViewModel(backend, {
      compareOptions,
      environment,
      baselineBuildUrl: left.url,
      targetBuildUrl: right.url,
      ...overrides
    });
  return { load, getJobParameters, backend };
}
describe("Build Compare parameter protection", () => {
  it("never compares protected values or counts them as matches, and preserves safe changes", async () => {
    const build = (number: number) =>
      run(number, main, [
        {
          parameters: [
            param(
              "FIELD",
              `PRIVATE-${number}`,
              number === 1 ? "PasswordParameterValue" : "StringParameterValue"
            ),
            param("custom", "PRIVATE-identical"),
            param("omit", "PRIVATE"),
            param("plain", number === 1 ? "a" : "b"),
            param("same", false, "BooleanParameterValue"),
            param(number === 1 ? "before" : "after", "PRIVATE", "CredentialsParameterValue"),
            param("unsupported", { value: "PRIVATE" })
          ]
        }
      ]);
    const { load, getJobParameters } = fixture(build(1), build(2));
    getJobParameters.mockResolvedValue([
      ...["FIELD", "custom", "omit", "plain", "before", "after", "unsupported"].map((name) =>
        definition(name)
      ),
      definition("same", "BooleanParameterDefinition")
    ]);
    const model = await load();
    assert.equal(getJobParameters.mock.calls.length, 1);
    const section = model.parameters;
    assert.equal(section.unchangedCount, 1);
    assert.equal(section.summaryLabel, "3 changed parameters, 3 not compared");
    assert.deepEqual(
      section.items.map((row) => [row.name, row.changeType, row.baselineValue, row.targetValue]),
      [
        ["FIELD", "notCompared", "[hidden]", "[hidden]"],
        ["after", "added", undefined, "[hidden]"],
        ["before", "removed", "[hidden]", undefined],
        ["custom", "notCompared", "[hidden]", "[hidden]"],
        ["plain", "changed", "a", "b"],
        ["unsupported", "notCompared", undefined, undefined]
      ]
    );
    const html = renderToStaticMarkup(createElement(ParameterDiffSection, { section }));
    assert.doesNotMatch(JSON.stringify(model) + html, /PRIVATE|omit/);
    assert.match(html, /Not compared/);
  });
  it("resolves each branch separately, protects both sides, and retains vetoes across a swap", async () => {
    const left = run(1, main, [{ parameters: [param("FIELD", "PRIVATE-left")] }]);
    const right = run(2, feature, [{ parameters: [param("FIELD", "PRIVATE-right")] }]);
    const { load, getJobParameters } = fixture(left, right);
    getJobParameters.mockImplementation(async (_, url) => [
      url === feature ? definition("FIELD", "CredentialsParameterDefinition") : definition("FIELD")
    ]);
    const first = await load();
    assert.deepEqual(
      getJobParameters.mock.calls.map((args) => args[1]),
      [main, feature]
    );
    getJobParameters.mockResolvedValue([definition("FIELD")]);
    const swapped = await load({ baselineBuildUrl: right.url, targetBuildUrl: left.url });
    for (const model of [first, swapped]) {
      assert.equal(model.parameters.summaryLabel, "1 not compared");
      assert.equal(model.parameters.unchangedCount, 0);
      assert.doesNotMatch(JSON.stringify(model), /PRIVATE/);
    }
  });
  it("masks on lookup failure or missing definition and accepts a retry", async () => {
    const { load, getJobParameters } = fixture(
      run(1, main, [{ parameters: [param("FIELD", "left")] }]),
      run(2, main, [{ parameters: [param("FIELD", "right")] }])
    );
    getJobParameters.mockRejectedValueOnce(new Error("PRIVATE")).mockResolvedValueOnce([]);
    for (const model of [await load(), await load()]) {
      assert.doesNotMatch(JSON.stringify(model.parameters), /PRIVATE|left|right/);
      assert.equal(model.parameters.items[0].changeType, "notCompared");
    }
    assert.equal((await load()).parameters.items[0].changeType, "changed");
  });
  it("does not infer absence from incomplete actions and skips empty reads", async () => {
    const { load, getJobParameters } = fixture(
      run(1, main, undefined),
      run(2, feature, [{ parameters: [param("FIELD", "PRIVATE")] }])
    );
    const model = await load();
    assert.equal(model.parameters.items[0].changeType, "notCompared");
    assert.doesNotMatch(JSON.stringify(model), /PRIVATE/);
    assert.equal(getJobParameters.mock.calls.length, 1);
    const empty = fixture(run(1, main, []), run(2, main, [null]));
    assert.equal((await empty.load()).parameters.status, "empty");
    assert.equal(empty.getJobParameters.mock.calls.length, 0);
  });
  it("rejects canceled reads and uses current masking settings after metadata arrives", async () => {
    const { load, getJobParameters } = fixture(
      run(1, main, []),
      run(2, main, [{ parameters: [param("FIELD", "PRIVATE")] }])
    );
    const cancel = new AbortController();
    getJobParameters.mockImplementationOnce(async () => {
      cancel.abort();
      return [definition("FIELD")];
    });
    await assert.rejects(load({ signal: cancel.signal }), { name: "AbortError" });
    const result = await load({
      getCompareOptions: () => ({
        ...compareOptions,
        parameterRedaction: { ...policy, maskPatterns: ["field"] }
      })
    });
    assert.doesNotMatch(JSON.stringify(result), /PRIVATE/);
  });
});

it("keeps the veto when a verified run loses queue evidence or its parameter disappears", async () => {
  const left = {
    ...run(1, main, [{ parameters: [param("FIELD", "PRIVATE", "PasswordParameterValue")] }]),
    queueId: 77,
    timestamp: 33
  };
  const right = run(2, main, [{ parameters: [param("FIELD", "PRIVATE")] }]);
  const { load } = fixture(left, right);
  await load();
  left.queueId = -1;
  left.actions = [{ parameters: [param("FIELD", "PRIVATE")] }];
  const retry = await load();
  assert.doesNotMatch(JSON.stringify(retry), /PRIVATE/);
  assert.equal(retry.parameters.items[0].changeType, "notCompared");
  left.actions = [];
  const added = await load();
  assert.doesNotMatch(JSON.stringify(added), /PRIVATE/);
  assert.equal(added.parameters.items[0].changeType, "added");
});

it("shares the job inspection across a view and the canonical route", async () => {
  const view = main.replace("/job/", "/view/Team/job/");
  const { load, getJobParameters } = fixture(
    run(1, view, [{ parameters: [param("FIELD", "one")] }]),
    run(2, main, [{ parameters: [param("FIELD", "two")] }])
  );
  assert.equal((await load()).parameters.items[0].changeType, "changed");
  assert.equal(getJobParameters.mock.calls.length, 1);
  assert.equal(getJobParameters.mock.calls[0][1], view);
});

it("retains a verified parameter veto when the other build fails", async () => {
  const left = run(1, main, [{ parameters: [{ ...param("FIELD", "PRIVATE"), sensitive: true }] }]);
  const right = run(2, main, [{ parameters: [param("FIELD", "another")] }]);
  const { load, backend, getJobParameters } = fixture(left, right);
  const read = vi
    .spyOn(backend.status, "getBuildDetails")
    .mockImplementationOnce(async () => left)
    .mockRejectedValueOnce(new Error("offline"));
  await assert.rejects(load(), /offline/);
  assert.equal(getJobParameters.mock.calls.length, 0);
  read.mockRestore();
  left.actions = [{ parameters: [param("FIELD", "PRIVATE")] }];
  const model = await load();
  assert.equal(model.parameters.items[0].changeType, "notCompared");
  assert.doesNotMatch(JSON.stringify(model), /PRIVATE|another/);
});

it("retains a completed definition veto while its peer is pending and after cancellation", async () => {
  const left = run(1, main, [{ parameters: [param("FIELD", "PRIVATE")] }]);
  const right = run(2, feature, [{ parameters: [param("FIELD", "another")] }]);
  const { load, getJobParameters } = fixture(left, right);
  const abort = new AbortController();
  let finish!: () => void;
  getJobParameters
    .mockResolvedValueOnce([definition("FIELD", "PasswordParameterDefinition")])
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () => resolve([]);
        })
    );
  const pending = load({ signal: abort.signal });
  await new Promise((resolve) => setImmediate(resolve));
  const concurrent = await load();
  assert.doesNotMatch(JSON.stringify(concurrent), /PRIVATE|another/);
  abort.abort();
  finish();
  await assert.rejects(pending, { name: "AbortError" });
  assert.equal((await load()).parameters.items[0].changeType, "notCompared");
});

it("associates partial responses with the pinned queue at a recycled URL", async () => {
  const left = {
    ...run(1, main, [{ parameters: [param("FIELD", "PRIVATE", "PasswordParameterValue")] }]),
    queueId: undefined as number | undefined
  };
  const right = run(2, main, [{ parameters: [param("FIELD", "another")] }]);
  const { backend, load } = fixture(left, right);
  const history = BuildParameterHistory.forService(backend.inspection);
  const old = { buildUrl: left.url, queueId: 202 };
  history.retain(environment, old).release();
  const expectedRuns = new Map([[left.url, { buildNumber: 1, queueId: 101, completion: {} }]]);
  await load({ expectedRuns });
  left.queueId = 101;
  left.actions = [{ parameters: [param("FIELD", "PRIVATE")] }];
  const model = await load();
  assert.doesNotMatch(JSON.stringify(model), /PRIVATE|another/);
  assert.equal(history.retain(environment, old).names.has("FIELD"), false);
});

it("pins a verified side across unrelated hover churn while the other build loads", async () => {
  const left = run(1, main, [{ parameters: [param("FIELD", "PRIVATE")] }]);
  const right = run(2, main, [{ parameters: [param("FIELD", "another")] }]);
  const { backend, load } = fixture(left, right);
  let finish!: () => void;
  vi.spyOn(backend.status, "getBuildDetails")
    .mockImplementationOnce(async () => left)
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () => resolve(right);
        })
    );
  const pending = load();
  await new Promise((resolve) => setImmediate(resolve));
  const history = BuildParameterHistory.forService(backend.inspection);
  for (let n = 0; n < 60; n++)
    history.retain(environment, { buildUrl: `${feature}${n + 1}/` }).release();
  const hover = history.retain(environment, { buildUrl: left.url });
  hover.names.add("FIELD");
  hover.release();
  finish();
  assert.doesNotMatch(JSON.stringify(await pending), /PRIVATE|another/);
});

it("rejects conflicting timestamps even when Jenkins reuses the pinned queue ID", async () => {
  const left = {
    ...run(1, main, [{ parameters: [param("FIELD", "PRIVATE", "PasswordParameterValue")] }]),
    queueId: 101,
    timestamp: 120,
    building: false,
    result: "SUCCESS"
  };
  const right = { ...run(2, main, []), building: false, result: "SUCCESS" };
  const { load, getJobParameters } = fixture(left, right);
  const expectedRuns = new Map();
  await load({ expectedRuns });
  left.timestamp++;
  left.actions = [{ parameters: [param("FIELD", "PRIVATE")] }];
  await assert.rejects(load({ expectedRuns }), /different or incomplete build/);
  assert.equal(getJobParameters.mock.calls.length, 1);
});
