import assert from "node:assert/strict";
import { describe, it } from "vitest";
import { BuildParameterHistory } from "../src/shared/build/BuildParameterHistory";
import { protectBuildParameters } from "../src/shared/build/BuildParameterProtection";

const policy = { allowList: ["field"], denyList: [], maskPatterns: [], maskValue: "hidden" };
const definition = { name: "FIELD", kind: "string" as const, rawType: "StringParameterDefinition" };
const item = {
  name: "FIELD",
  _class: "hudson.model.StringParameterValue",
  value: "synthetic-private-value"
};
const actions = [{ parameters: [item] }];

describe("display parameter protection", () => {
  it.each([
    { type: "PasswordParameterValue" },
    { _class: "CredentialsParameterValue" },
    { type: "BooleanParameterValue" },
    { type: "StringParameterDefinition" },
    { _class: "hudson.model.StringParameterDefinition" },
    { _class: "third.party.StringParameterValue" },
    { sensitive: "false" },
    { isSensitive: true, sensitive: false },
    { _class: undefined },
    { _class: null, sensitive: false }
  ])("rejects unsafe run evidence %j even for allowed names", (evidence) => {
    const result = protectBuildParameters(
      [{ parameters: [{ ...item, ...evidence }] }],
      [definition],
      policy
    );
    assert.deepEqual(result.rows, [{ name: "FIELD", status: "masked", replacement: "hidden" }]);
  });

  it("rejects missing, conflicting, unknown, and sensitive definition evidence", () => {
    for (const defs of [
      undefined,
      [],
      [definition, definition],
      ...[
        { rawType: undefined },
        { rawType: "BooleanParameterDefinition" },
        { rawClass: "plugin.StringParameterDefinition" },
        { rawClass: "BooleanParameterDefinition" },
        { rawClass: "hudson.model.StringParameterValue" },
        { rawType: "StringParameterValue" },
        { isSensitive: true }
      ].map((overrides) => [{ ...definition, ...overrides }])
    ]) {
      assert.deepEqual(protectBuildParameters(actions, defs, policy).rows, [
        { name: "FIELD", status: "masked", replacement: "hidden" }
      ]);
    }
  });

  it("remembers normalized duplicates across actions before filtering, scoped to the observed run", () => {
    const history = new BuildParameterHistory();
    const env = { environmentId: "dev", scope: "global" as const, url: "https://example.com/" };
    const run = { buildUrl: `${env.url}job/example/1/`, queueId: 1 };
    const names = history.retain(env, run).names;
    const result = protectBuildParameters(
      [...actions, { parameters: [{ ...item, name: " FIELD " }] }],
      [definition],
      { ...policy, denyList: ["FIELD"] },
      names
    );
    assert.deepEqual(result.rows, []);
    assert.equal(
      protectBuildParameters(actions, [definition], policy, history.retain(env, run).names).rows[0]
        .status,
      "masked"
    );
    assert.equal(history.retain({ ...env, environmentId: "prod" }, run).names.has("FIELD"), false);
    assert.equal(history.retain(env, { ...run, queueId: 2 }).names.has("FIELD"), false);
  });

  it("withholds unsupported structures without serializing them", () => {
    const value = {
      toJSON() {
        throw new Error("unsafe serialization");
      }
    };
    assert.deepEqual(
      protectBuildParameters([{ parameters: [{ ...item, value: [value] }] }], [definition], policy)
        .rows,
      [{ name: "FIELD", status: "unavailable" }]
    );
  });
});

it.each([
  ["Integer", "Double", "Integer", "Integer"],
  ["Integer", "Integer", "Integer", "Double"],
  ["Integer", "Integer", "Double", "Double"],
  ["ExtendedChoice", "MultiSelect", "MultiSelect", "MultiSelect"]
])("keeps distinct concrete types separate %#", (a, b, c, d) => {
  const result = protectBuildParameters(
    [{ parameters: [{ ...item, _class: `${a}ParameterValue`, type: `${b}ParameterValue` }] }],
    [{ ...definition, rawClass: `${c}ParameterDefinition`, rawType: `${d}ParameterDefinition` }],
    policy
  );
  assert.equal(result.rows[0].status, "masked");
});

it("keeps separate veto histories for recycled build URLs", () => {
  const history = new BuildParameterHistory();
  const env = { scope: "workspace" as const, environmentId: "one", url: "https://example.com/" };
  const buildUrl = "https://example.com/job/demo/8/";
  const names = (queueId: number) => history.retain(env, { buildUrl, queueId }).names;
  names(202).add("FIELD");
  names(101).add("OLDER");
  assert.ok(names(-1).has("FIELD"));
  assert.ok(names(-1).has("OLDER"));
  assert.ok(names(202).has("FIELD"));
  assert.ok(!names(202).has("OLDER"));
  assert.ok(names(101).has("OLDER"));
  assert.ok(!names(101).has("FIELD"));
});

it("uses strengthened Details identity and retains navigation across unrelated hovers", () => {
  const history = new BuildParameterHistory();
  const env = { scope: "workspace" as const, environmentId: "one", url: "https://example.com/" };
  const selected = {
    buildUrl: "https://example.com/job/demo/8/",
    queueId: undefined as number | undefined
  };
  const session = history.retain(env, selected, true);
  selected.queueId = 101;
  session.updateIdentity();
  session.names.add("FIELD");
  session.release();
  for (let n = 0; n < 60; n++)
    history.retain(env, { buildUrl: `${env.url}job/other/${n + 1}/` }).release();
  const other = history.retain(env, { ...selected, queueId: 202 });
  assert.equal(other.names.has("FIELD"), false);
  other.release();
  assert.ok(history.retain(env, selected, true).names.has("FIELD"));
});

it("pins compatible observations before and during an active inspection", () => {
  const history = new BuildParameterHistory();
  const env = { scope: "global" as const, environmentId: "one", url: "https://example.com/" };
  const selected = { buildUrl: "https://example.com/job/demo/8/", queueId: 101 };
  const prior = history.retain(env, selected);
  prior.names.add("BEFORE");
  prior.release();
  const active = history.retain(env, { ...selected, timestamp: 201 });
  const hover = history.retain(env, selected);
  hover.names.add("DURING");
  hover.release();
  for (let n = 0; n < 60; n++)
    history.retain(env, { buildUrl: `${env.url}job/other/${n + 1}/` }).release();
  assert.ok(active.names.has("BEFORE"));
  assert.ok(active.names.has("DURING"));
  active.release();
});

it("reserves one navigation slot per URL across identity upgrades", () => {
  const history = new BuildParameterHistory();
  const env = { scope: "global" as const, environmentId: "one", url: "https://example.com/" };
  for (let n = 1; n <= 50; n++) {
    const selection = {
      buildUrl: `${env.url}job/demo/${n}/`,
      queueId: undefined as number | undefined
    };
    const entry = history.retain(env, selection, true);
    selection.queueId = n;
    entry.updateIdentity();
    entry.names.add("FIELD");
    entry.release();
  }
  for (let n = 1; n <= 60; n++)
    history.retain(env, { buildUrl: `${env.url}job/other/${n}/` }).release();
  const back = history.retain(env, { buildUrl: `${env.url}job/demo/1/`, queueId: 1 }, true);
  assert.ok(back.names.has("FIELD"));
  back.release();
});

it("bounds inactive identities while a panel pins an older build at the same URL", () => {
  const history = new BuildParameterHistory();
  const env = { scope: "global" as const, environmentId: "one", url: "https://example.com/" };
  const buildUrl = "https://example.com/job/demo/8/";
  const active = history.retain(env, { buildUrl, queueId: 101, timestamp: 123 }, true);
  const partial = history.retain(env, { buildUrl, queueId: 101 });
  partial.names.add("FIELD");
  partial.release();
  for (let queueId = 200; queueId < 300; queueId++) {
    const hover = history.retain(env, { buildUrl, queueId });
    hover.names.add("OTHER");
    hover.release();
  }
  const expired = history.retain(env, { buildUrl, queueId: 200 });
  assert.equal(expired.names.has("OTHER"), false);
  assert.equal(active.names.has("OTHER"), false);
  assert.equal(active.names.has("FIELD"), true);
  expired.release();
  active.release();
});

it("keeps overflow protection when an active selection learns its timestamp", () => {
  const history = new BuildParameterHistory();
  const env = { scope: "global" as const, environmentId: "one", url: "https://example.com/" };
  const buildUrl = "https://example.com/job/demo/8/";
  const selection = { buildUrl, queueId: 5, timestamp: undefined as number | undefined };
  const active = history.retain(env, selection, true);
  for (let timestamp = 100; timestamp < 160; timestamp++) {
    const hover = history.retain(env, {
      buildUrl,
      timestamp,
      queueId: timestamp === 100 ? 5 : undefined
    });
    hover.names.add(timestamp === 100 ? "FIELD" : "OTHER");
    hover.release();
  }
  assert.ok(active.names.has("FIELD"));
  selection.timestamp = 100;
  active.updateIdentity();
  assert.ok(active.names.has("FIELD"));
  active.release();
  const next = history.retain(env, selection);
  assert.ok(next.names.has("FIELD"));
  next.release();
});

it("bounds names per run and masks on overflow without affecting distinct queues", () => {
  const history = new BuildParameterHistory();
  const env = { scope: "global" as const, environmentId: "one", url: "https://example.com/" };
  const buildUrl = "https://example.com/job/demo/8/";
  const active = history.retain(env, { buildUrl, queueId: 5 });
  for (let i = 0; i < 2500; i++) active.names.add(`VETO_${i}`);
  assert.equal(
    protectBuildParameters(actions, [definition], policy, active.names).rows[0].status,
    "masked"
  );
  const other = history.retain(env, { buildUrl, queueId: 6 });
  assert.equal(other.names.has("FIELD"), false);
  other.release();
  active.release();
});
