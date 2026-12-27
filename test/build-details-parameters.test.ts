import {
  BuildParameterHistory,
  type ParameterVetoes
} from "../src/shared/build/BuildParameterHistory";
import { extractParameterDefinitions } from "../src/jenkins/client/JenkinsParameters";
import { mapJobParameter } from "../src/jenkins/data/JenkinsParameterMapping";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, it, vi } from "vitest";
import type { JobParameter } from "../src/jenkins/JenkinsDataService";
import type { InspectionContext } from "../src/panels/buildDetails/inspection/InspectionContext";
import {
  isParametersModel,
  isParametersRequest,
  PARAMETER_CHUNK_SIZE,
  PARAMETERS_PAGE_SIZE,
  type ParametersModel,
  type ParametersRequest
} from "../src/panels/buildDetails/shared/Parameters";
import {
  Parameters,
  ParameterResults
} from "../src/panels/buildDetails/webview/components/Parameters";

const writeText = vi.fn();
let config: Record<string, unknown> = {};
vi.doMock("vscode", () => ({
  workspace: {
    getConfiguration: () => ({ get: (key: string, fallback: unknown) => config[key] ?? fallback })
  },
  env: { clipboard: { writeText } }
}));
const { ParametersSection } = await import("../src/panels/buildDetails/inspection/Parameters");

function setup(actions: unknown, defs: JobParameter[] = [], protectedNames?: ParameterVetoes) {
  const read = vi.fn().mockResolvedValue({ actions });
  const getJobParameters = vi.fn().mockResolvedValue(defs);
  const assertCurrent = vi.fn();
  const section = new ParametersSection(
    {
      read,
      assertCurrent,
      data: { getJobParameters },
      jobUrl: "https://jenkins.example.com/job/sample/"
    } as unknown as InspectionContext,
    protectedNames
  );
  const signal = new AbortController().signal;
  const inspect = async (request: ParametersRequest = { kind: "load" }) => {
    assert.ok(isParametersRequest(request));
    const model = await section.handle(request, signal);
    assert.ok(isParametersModel(model));
    return model;
  };
  return { inspect, section, read, getJobParameters, assertCurrent, signal };
}
const string = (name: string, value: unknown) => ({
  name,
  value,
  _class: "hudson.model.StringParameterValue"
});
const stringDefinition = (name: string): JobParameter => ({
  name,
  kind: "string",
  rawType: "hudson.model.StringParameterDefinition"
});
const renderRows = (model: ParametersModel) =>
  renderToStaticMarkup(createElement(ParameterResults, { model, query: "", request: vi.fn() }));

describe("Build Details parameter inspection", () => {
  it("does not trust an unknown plugin with the same class name as a core type", async () => {
    const secret = "MASK_THIS_PLUGIN_VALUE";
    const unsafe = {
      name: "FIELD",
      value: secret,
      type: "StringParameterValue",
      _class: "example.vault.StringParameterValue"
    };
    const { inspect } = setup([{ parameters: [unsafe] }], [stringDefinition("FIELD")]);
    const model = await inspect();
    assert.equal(model.items[0].status, "masked");
    assert.doesNotMatch(JSON.stringify(model), /MASK_THIS_PLUGIN_VALUE/);
    assert.equal((await inspect({ kind: "page", query: secret, offset: 0 })).matched, 0);
    const defs = extractParameterDefinitions(
      {
        property: [
          {
            parameterDefinitions: [
              {
                name: "FIELD",
                type: "StringParameterDefinition",
                _class: "example.vault.StringParameterDefinition"
              }
            ]
          }
        ]
      },
      true
    ).map(mapJobParameter);
    const ordinary = await setup([{ parameters: [string("FIELD", secret)] }], defs).inspect();
    assert.equal(ordinary.items[0].status, "masked");
  });
  it("retains sensitivity by name even across policy changes and lost definitions", async () => {
    const names = new Set<string>();
    const actions = [{ parameters: [string("FIELD", "never-send")] }];
    config["buildTooltips.parameters.denyList"] = ["FIELD"];
    await setup(actions, [{ name: "FIELD", kind: "password" }], names).inspect();
    assert.deepEqual([...names], ["FIELD"]);
    config = {};
    for (const denied of [true, false]) {
      const { inspect, getJobParameters } = setup(actions, [stringDefinition("FIELD")], names);
      if (denied) getJobParameters.mockRejectedValue(new Error("403"));
      const model = await inspect();
      assert.equal(model.items[0].status, "masked");
      assert.doesNotMatch(JSON.stringify(model), /never-send/);
      assert.equal((await inspect({ kind: "page", query: "never-send", offset: 0 })).matched, 0);
    }
  });
  it("masks malformed types without dropping another definition's sensitivity", async () => {
    const definitions = extractParameterDefinitions(
      {
        actions: [
          {
            parameterDefinitions: [
              { name: "FIELD", type: "CredentialsParameterDefinition" },
              { name: "broken", type: 13 as never }
            ]
          }
        ]
      },
      true
    ).map(mapJobParameter);
    const { inspect, section, signal } = setup(
      [{ parameters: [string("FIELD", "private"), string("broken", "private")] }],
      definitions
    );
    const model = await inspect();
    assert.deepEqual(
      model.items.map((row) => row.status),
      ["masked", "masked"]
    );
    assert.doesNotMatch(JSON.stringify(model), /private/);
    assert.equal((await inspect({ kind: "page", query: "private", offset: 0 })).matched, 0);
    await section.handle({ kind: "copy", id: randomUUID() }, signal);
    assert.equal(writeText.mock.calls.length, 0);
  });
  it("retains conflicting password and credential definitions even after ordinary definitions", async () => {
    const parameterDefinitions = ["a", "b", "c"].map((name) => ({
      name,
      type: "StringParameterDefinition"
    }));
    const response = {
      actions: [{ parameterDefinitions }],
      property: [
        {
          parameterDefinitions: [
            { name: "a", type: "PasswordParameterDefinition" },
            {
              name: "b",
              type: "StringParameterDefinition",
              _class: "CredentialsParameterDefinition"
            },
            { name: "c", sensitive: true }
          ]
        }
      ]
    };
    assert.equal(extractParameterDefinitions(response).length, 3);
    const definitions = extractParameterDefinitions(response, true).map(mapJobParameter);
    const { inspect } = setup(
      [{ parameters: parameterDefinitions.map(({ name }) => string(name, "never-pass")) }],
      definitions
    );
    const model = await inspect();
    assert.deepEqual(
      model.items.map((row) => row.status),
      ["masked", "masked", "masked"]
    );
    assert.doesNotMatch(JSON.stringify(model), /never-pass/);
  });
  beforeEach(() => {
    config = {};
    writeText.mockClear();
  });
  it("withholds denied parameters and removes secrets before building any searchable or copyable records", async () => {
    config = {
      "buildTooltips.parameters.allowList": ["show"],
      "buildTooltips.parameters.denyList": ["deny"],
      "buildTooltips.parameters.maskPatterns": ["custom"],
      "buildTooltips.parameters.maskValue": "[private]"
    };
    const hidden = "NEVER_SEND";
    const parameters = [
      string("other", hidden),
      string("Show_Deny", hidden),
      string("SHOW_CUSTOM", hidden),
      { ...string("Show_1", hidden), _class: "hudson.model.PasswordParameterValue" },
      { ...string("Show_2", hidden), type: "CredentialsParameterValue" },
      { ...string("Show_3", hidden), isSensitive: true },
      { ...string("Show_4", hidden), sensitive: true },
      string("Show_5", hidden),
      string("Show_6", hidden),
      { ...string("Show_6", hidden), sensitive: true },
      { name: "Show_7", value: hidden },
      { name: "Show_8", value: hidden, _class: "plugin.UnfamiliarParameterValue" },
      string("Show_9", { payload: hidden }),
      string("Show_10", "public")
    ];
    const { inspect, section, signal, read, getJobParameters } = setup(
      [{ parameters }],
      Array.from(new Set(parameters.map(({ name }) => name)), (name) =>
        name === "Show_5"
          ? { name, kind: "credentials", rawType: "CredentialsParameterDefinition" }
          : stringDefinition(name)
      )
    );
    const model = await inspect();
    assert.equal(model.status, "available");
    assert.equal(model.items.filter((row) => row.status === "masked").length, 9);
    assert.doesNotMatch(JSON.stringify(model), /NEVER_SEND|other|Show_Deny/);
    const html = renderRows(model);
    assert.match(html, /\[private\]/);
    assert.doesNotMatch(html, /NEVER_SEND/);
    assert.equal(html.match(/Copy value of/g)?.length, 1);
    for (const query of [hidden, "[private]", "Show_Deny"]) {
      const filtered = await inspect({ kind: "page", offset: 0, query });
      assert.equal(filtered.matched, 0);
      assert.doesNotMatch(JSON.stringify(filtered), /NEVER_SEND/);
    }
    const row = model.items.at(-1);
    assert.ok(row?.status === "visible");
    await section.handle({ kind: "copy", id: randomUUID() }, signal);
    assert.equal(writeText.mock.calls.length, 0);
    await section.handle({ kind: "copy", id: row.id }, signal);
    assert.deepEqual(writeText.mock.calls, [["public"]]);
    config["buildTooltips.parameters.maskPatterns"] = ["show"];
    await section.handle({ kind: "copy", id: row.id }, signal);
    assert.deepEqual(writeText.mock.calls, [["public"]]);
    assert.equal(read.mock.calls.length, 1);
    assert.equal(getJobParameters.mock.calls.length, 1);
  });
  it("preserves actual multiline text, escapes markup, and distinguishes empty, unavailable, boolean, numeric and multiple values", async () => {
    const text = "a\n  <script>alert(1)</script>\r\n";
    const { inspect, section, signal } = setup(
      [
        {
          parameters: [
            { name: "body", value: text, _class: "hudson.model.TextParameterValue" },
            { name: "force", value: false, _class: "hudson.model.BooleanParameterValue" },
            { name: "count", value: 0, type: "IntegerParameterValue" },
            { name: "choice", value: ["one, two", "three"], type: "ExtendedChoiceParameterValue" },
            string("blank", ""),
            string("missing", null),
            { name: "older", sensitive: false, value: "selected" },
            { name: "changed", value: "hidden" }
          ]
        }
      ],
      [
        { name: "body", kind: "text", rawType: "hudson.model.TextParameterDefinition" },
        { name: "force", kind: "boolean", rawType: "hudson.model.BooleanParameterDefinition" },
        { name: "count", kind: "string", rawType: "IntegerParameterDefinition" },
        { name: "choice", kind: "multiChoice", rawType: "ExtendedChoiceParameterDefinition" },
        stringDefinition("blank"),
        stringDefinition("missing"),
        { name: "older", kind: "choice", rawType: "ChoiceParameterDefinition" },
        { name: "changed", kind: "string", rawType: "StringParameterDefinition" }
      ]
    );
    const model = await inspect();
    assert.deepEqual(
      model.items.map((row) => (row.status === "visible" ? row.value : row.status)),
      [
        text,
        "false",
        "0",
        JSON.stringify(["one, two", "three"]),
        "",
        "unavailable",
        "selected",
        "masked"
      ]
    );
    const markup = renderRows(model);
    assert.match(markup, /whitespace-pre-wrap/);
    assert.match(markup, /&lt;script&gt;/);
    assert.match(markup, /Empty value/);
    assert.match(markup, /Unavailable/);
    const item = model.items[0];
    assert.ok(item.status === "visible");
    await section.handle({ kind: "copy", id: item.id }, signal);
    const choice = model.items[3];
    assert.ok(choice.status === "visible" && choice.kind === "List");
    assert.match(markup, /Boolean/);
    assert.match(markup, /Number/);
    await section.handle({ kind: "copy", id: choice.id }, signal);
    assert.deepEqual(writeText.mock.calls, [[text], [JSON.stringify(["one, two", "three"])]]);
  });
  it("bounds messages, pages by name and full safe value, and expands without splitting Unicode", async () => {
    const value = `${"x".repeat(PARAMETER_CHUNK_SIZE - 1)}🚀second`;
    const parameters = [
      ...Array.from({ length: PARAMETERS_PAGE_SIZE }, (_, i) => string(`v${i}`, "small")),
      string("last", value)
    ];
    const { inspect, read } = setup(
      [{ parameters }],
      parameters.map(({ name }) => stringDefinition(name))
    );
    const model = await inspect();
    assert.equal(model.total, PARAMETERS_PAGE_SIZE + 1);
    assert.equal(model.items.length, PARAMETERS_PAGE_SIZE);
    const next = await inspect({ kind: "page", offset: PARAMETERS_PAGE_SIZE, query: "" });
    const row = next.items[0];
    assert.ok(row.status === "visible");
    assert.equal(row.value.length, 240);
    const parts = [];
    for (const chunk of [0, 1]) {
      const result = await inspect({
        kind: "page",
        query: chunk ? "SECOND" : "last",
        offset: 0,
        expanded: { id: row.id, chunk }
      });
      assert.equal(result.matched, 1);
      const part = result.items[0];
      assert.ok(part.status === "visible");
      assert.equal(part.chunk, chunk);
      parts.push(part.value);
      assert.match(renderRows(result), /Show less/);
    }
    assert.ok(parts[0].endsWith("🚀"));
    assert.equal(parts.join(""), value);
    assert.equal(read.mock.calls.length, 1);
  });
  it("distinguishes empty actions, filtered, incomplete, missing data and failed job metadata", async () => {
    const none = setup([]);
    assert.equal((await none.inspect()).status, "empty");
    assert.equal(none.getJobParameters.mock.calls.length, 0);
    assert.equal((await setup(null).inspect()).status, "unavailable");
    assert.equal(
      (await setup([{ _class: "hudson.model.ParametersAction" }]).inspect()).status,
      "unavailable"
    );
    assert.equal(
      (await setup([42, { parameters: [null, string("name", false)] }]).inspect()).status,
      "partial"
    );
    const denied = setup([{ parameters: [{ name: "field", value: "NEVER_SEND" }] }]);
    denied.getJobParameters.mockRejectedValue(new Error("forbidden"));
    const result = await denied.inspect();
    assert.equal(result.status, "partial");
    assert.doesNotMatch(JSON.stringify(result), /NEVER_SEND|forbidden/);
    config["buildTooltips.parameters.denyList"] = ["name"];
    assert.equal(
      (await setup([{ parameters: [string("name", "s")] }]).inspect()).status,
      "filtered"
    );
  });
  it("requires a safe matching definition even after successful inspection and retries failed lookups", async () => {
    const { inspect, getJobParameters, signal } = setup(
      [{ parameters: [string("FIELD", "NEVER_SEND"), string("BRANCH", "main")] }],
      [stringDefinition("BRANCH")]
    );
    getJobParameters.mockRejectedValueOnce(new Error("denied NEVER_SEND"));
    const denied = await inspect();
    assert.equal(denied.status, "partial");
    assert.doesNotMatch(JSON.stringify(denied), /NEVER_SEND|denied|main/);
    const retried = await inspect();
    assert.equal(retried.status, "available");
    assert.deepEqual(retried.items[0], {
      name: "FIELD",
      status: "masked",
      replacement: "[redacted]"
    });
    assert.match(JSON.stringify(retried), /main/);
    assert.doesNotMatch(JSON.stringify(retried), /NEVER_SEND/);
    assert.equal((await inspect({ kind: "page", offset: 0, query: "NEVER_SEND" })).matched, 0);
    assert.equal(getJobParameters.mock.calls.length, 2);
    assert.deepEqual(getJobParameters.mock.calls[1][2], { signal, bypassCache: true });
  });
  it("disregards abandoned loads, including while checking job definitions", async () => {
    const { section, getJobParameters } = setup([{ parameters: [string("field", "value")] }]);
    const abort = new AbortController();
    getJobParameters.mockImplementationOnce(async () => {
      abort.abort();
      return [];
    });
    await assert.rejects(section.handle({ kind: "load" }, abort.signal), { name: "AbortError" });
  });
  it("begins collapsed, without fetching or rendering hidden content", () => {
    const request = vi.fn();
    const markup = renderToStaticMarkup(
      createElement(Parameters, {
        request,
        active: true,
        loading: false,
        actions: ["rebuildWithChanges"],
        runAction: vi.fn()
      })
    );
    assert.match(markup, /Build Parameters/);
    assert.match(markup, /aria-expanded="false"/);
    assert.equal(request.mock.calls.length, 0);
  });
  it("rejects malicious and invalid messages", () => {
    for (const request of [
      null,
      { kind: "reveal" },
      { kind: "copy", id: "field" },
      { kind: "copy", id: randomUUID(), value: "forged" },
      { kind: "page", query: "", offset: -1 },
      { kind: "page", query: "", offset: 0, value: "forged" },
      { kind: "page", query: "a".repeat(257), offset: 0 },
      { kind: "page", query: "", offset: 0, expanded: { id: randomUUID(), chunk: 1.5 } }
    ])
      assert.equal(isParametersRequest(request), false);
    assert.equal(
      isParametersModel({
        status: "available",
        total: 1,
        matched: 1,
        offset: 0,
        items: [{ status: "masked", name: "test", replacement: "masked", value: "secret" }]
      }),
      false
    );
  });
});

it("invalidates cached copy and search when another display adds a veto", async () => {
  config = {};
  writeText.mockClear();
  const history = new BuildParameterHistory();
  const env = { scope: "global" as const, environmentId: "one", url: "https://example.com/" };
  const selected = { buildUrl: "https://example.com/job/project/1/", queueId: 45 };
  const session = history.retain(env, selected);
  const evict = () => {
    for (let i = 2; i < 60; i++)
      history.retain(env, { buildUrl: `https://example.com/job/project/${i}/` }).release();
  };

  const { section, signal, inspect } = setup(
    [{ parameters: [string("FIELD", "private")] }],
    [stringDefinition("FIELD")],
    session.names
  );
  const row = (await inspect()).items[0];
  assert.ok(row.status === "visible");
  evict();
  const hover = history.retain(env, selected);
  hover.names.add("FIELD");
  hover.release();
  await section.handle({ kind: "copy", id: row.id }, signal);
  assert.equal(writeText.mock.calls.length, 0);
  assert.equal((await inspect({ kind: "page", offset: 0, query: "private" })).matched, 0);
  session.release();
  evict();
  assert.equal(history.retain(env, selected).names.has("FIELD"), false);
});

it.each([false, true])(
  "withdraws revoked Copy controls and retries with current metadata (sensitive %s)",
  async (sensitive) => {
    const { JenkinsDataCache } = await import("../src/jenkins/data/JenkinsDataCache");
    config = {};
    writeText.mockClear();
    const cache = new JenkinsDataCache();
    const defs = await cache.getOrLoad(
      "dev:definitions",
      async () => [stringDefinition("FIELD")],
      0,
      undefined,
      { trackInvalidation: true }
    );
    const { section, signal, inspect, getJobParameters } = setup(
      [{ parameters: [string("FIELD", "PRIVATE")] }],
      defs
    );
    const initial = await inspect();
    const item = initial.items[0];
    assert.ok(item.status === "visible");
    cache.clearForEnvironment("dev");
    getJobParameters.mockResolvedValue([
      sensitive ? { ...stringDefinition("FIELD"), isSensitive: true } : stringDefinition("FIELD")
    ]);
    const revoked = await inspect({ kind: "copy", id: item.id });
    assert.equal(revoked.status, "unavailable");
    assert.equal(writeText.mock.calls.length, 0);
    const { buildDetailsReducer, buildInitialState } = await import(
      "../src/panels/buildDetails/webview/state/buildDetailsState"
    );
    const state = buildInitialState({
      loadToken: 1,
      insights: { inspection: { generation: 1, hasArtifacts: false, hasChanges: false } }
    } as Parameters<typeof buildInitialState>[0]);
    const message = {
      type: "inspectionResult",
      loadToken: 1,
      generation: 1,
      section: "parameters"
    } as const;
    const previous = buildDetailsReducer(state, { ...message, model: initial });
    const next = buildDetailsReducer(previous, { ...message, model: revoked });
    assert.equal(next.sections?.parameters?.model, revoked);
    assert.doesNotMatch(JSON.stringify(next.sections), /PRIVATE/);
    assert.match(renderRows(revoked), /Retry/);
    const refreshed = await inspect();
    const replacement = refreshed.items[0];
    if (sensitive) {
      assert.equal(replacement.status, "masked");
      assert.doesNotMatch(JSON.stringify(refreshed), /PRIVATE/);
      assert.equal((await inspect({ kind: "page", query: "PRIVATE", offset: 0 })).matched, 0);
    } else {
      assert.ok(replacement.status === "visible");
      assert.notEqual(replacement.id, item.id);
      await section.handle({ kind: "copy", id: replacement.id }, signal);
      assert.deepEqual(writeText.mock.calls, [["PRIVATE"]]);
    }
  }
);
