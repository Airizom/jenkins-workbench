import { describeTreeLoadError } from "../src/tree/TreeLoadErrors";
import {
  parameterDefinitionFailure,
  protectBuildParameters
} from "../src/shared/build/BuildParameterProtection";
import assert from "node:assert/strict";
import { describe, it, vi } from "vitest";
import type { JenkinsClientProvider } from "../src/jenkins/JenkinsClientProvider";
import { JenkinsJobsApi } from "../src/jenkins/client/JenkinsJobsApi";
import { JenkinsBuildDataOperations } from "../src/jenkins/data/JenkinsBuildDataOperations";
import { JenkinsDataRuntimeContext } from "../src/jenkins/data/JenkinsDataRuntimeContext";
import { JenkinsJobDataOperations } from "../src/jenkins/data/JenkinsJobDataOperations";
import { mapJobParameter } from "../src/jenkins/data/JenkinsParameterMapping";
import { BuildActionError, JenkinsRequestError } from "../src/jenkins/errors";
import { createJenkinsClientContext } from "./helpers/jenkinsClientContext";

const environment = {
  environmentId: "env-1",
  scope: "workspace" as const,
  url: "https://jenkins.example.com/"
};
const url = `${environment.url}job/demo/`;
const inspection = { signal: new AbortController().signal };
const ordinary = { name: "FIELD", type: "StringParameterDefinition" };

function runtime(client: object) {
  const getAuthSignature = vi.fn().mockResolvedValue("auth");
  const context = new JenkinsDataRuntimeContext(
    { getClient: async () => client, getAuthSignature } as unknown as JenkinsClientProvider,
    {
      cacheTtlMs: 10000,
      buildParameterRequestPreparer: {
        prepareBuildParameters: async () => ({ hasParameters: false })
      }
    }
  );
  return { getAuthSignature, context, jobs: new JenkinsJobDataOperations(context) };
}

describe("parameter inspection metadata", () => {
  it("requests only classification fields and preserves conflicting evidence across containers", async () => {
    const requests: string[] = [];
    const response = {
      actions: [null, { parameterDefinitions: [{ ...ordinary, defaultValue: "NEVER_SEND" }] }],
      property: [
        {
          parameterDefinitions: [
            ordinary,
            {
              ...ordinary,
              type: "plugin.Unknown",
              _class: "hudson.model.StringParameterDefinition"
            },
            { ...ordinary, name: "OTHER", sensitive: true },
            { ...ordinary, name: "LAST", isSensitive: "false" }
          ]
        }
      ]
    };
    const api = new JenkinsJobsApi(
      createJenkinsClientContext({
        requestJson: async <T>(request: string) => {
          requests.push(request);
          return response as T;
        }
      })
    );
    const result = (await api.getJobParameters(url, inspection)).map(mapJobParameter);
    const fields = "parameterDefinitions[_class,name,type,sensitive,isSensitive]";
    assert.equal(
      new URL(requests[0]).searchParams.get("tree"),
      `actions[${fields}],property[${fields}]`
    );
    assert.doesNotMatch(JSON.stringify(result), /NEVER_SEND/);
    assert.deepEqual(
      result.map((row) => [row.name, row.rawType, row.rawClass]),
      [
        ["FIELD", ordinary.type, undefined],
        ["FIELD", "plugin.Unknown", "hudson.model.StringParameterDefinition"],
        ["OTHER", "Sensitive", undefined],
        ["LAST", "Sensitive", undefined]
      ]
    );
    const editor = await api.getJobParameters(url);
    assert.equal(editor[0].defaultValue, "NEVER_SEND");
    assert.equal(editor.length, 3);
  });

  it.each([
    {},
    { actions: [{}], property: {} },
    { property: [{ parameterDefinitions: [ordinary, null] }] }
  ])("rejects malformed inspection metadata %#", async (response) => {
    const api = new JenkinsJobsApi(
      createJenkinsClientContext({
        requestJson: async <T>() => response as T
      })
    );
    await assert.rejects(
      api.getJobParameters(url, inspection),
      /Incomplete Jenkins parameter definitions/
    );
  });

  it("separates editor, auth, environment and job entries, refreshing after edits, expiry and invalidation", async () => {
    const getJobParameters = vi.fn().mockResolvedValue([ordinary]);
    const { context, jobs, getAuthSignature } = runtime({
      getJobParameters,
      updateJobConfigXml: vi.fn()
    });
    const read = (bypassCache = false) =>
      jobs.getJobParameters(environment, url, { ...inspection, bypassCache });
    await jobs.getJobParameters(environment, url);
    await read();
    await jobs.getJobParameters(environment, url.slice(0, -1), inspection);
    assert.equal(getJobParameters.mock.calls.length, 2);
    await jobs.getJobParameters(environment, `${url}job/branch/`, inspection);
    await jobs.getJobParameters({ ...environment, environmentId: "env-2" }, url, inspection);
    await read();
    assert.equal(getJobParameters.mock.calls.length, 4);
    getAuthSignature.mockResolvedValue("other");
    await read();
    await read(true);
    assert.equal(getJobParameters.mock.calls.length, 6);
    await jobs.updateJobConfigXml(environment, url, "<project/>");
    await read();
    context.clearCacheForEnvironment(environment.environmentId);
    await read();
    assert.equal(getJobParameters.mock.calls.length, 8);
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 11000);
    try {
      await read();
      assert.equal(getJobParameters.mock.calls.length, 9);
    } finally {
      clock.mockRestore();
    }
  });

  it("shares in-flight inspection while allowing a caller to cancel independently", async () => {
    const first = new AbortController();
    const getJobParameters = vi.fn(async (_url: string, options: { signal: AbortSignal }) => {
      first.abort();
      assert.equal(options.signal.aborted, false);
      return [ordinary];
    });
    const { jobs } = runtime({ getJobParameters });
    const abandoned = jobs.getJobParameters(environment, url, { signal: first.signal });
    const peer = jobs.getJobParameters(environment, url, inspection);
    await assert.rejects(abandoned, { name: "AbortError" });
    assert.equal((await peer)[0].name, ordinary.name);
    assert.equal(getJobParameters.mock.calls.length, 1);
  });

  it("drops excerpts and response bodies from errors and retries failed inspection", async () => {
    const failure = new JenkinsRequestError("Invalid JSON: NEVER_SEND", 403, "NEVER_SEND");
    const request = vi.fn().mockRejectedValue(failure);
    const { context, jobs } = runtime({
      getBuilds: request,
      getBuildDetails: request,
      getJobParameters: request
    });
    const builds = new JenkinsBuildDataOperations(context);
    const read = () => jobs.getJobParameters(environment, url, inspection);
    for (const load of [
      read,
      read,
      () => builds.getBuildDetails(environment, `${url}1/`, { includeParameters: true }),
      () => builds.getBuildDetails(environment, `${url}1/`, { panel: "parameters" })
    ]) {
      await assert.rejects(load(), (error) => {
        assert.ok(error instanceof BuildActionError);
        assert.equal(error.statusCode, 403);
        assert.equal(error.code, "forbidden");
        assert.match(error.message, /HTTP 403.*permissions/);
        assert.doesNotMatch(`${error.message} ${JSON.stringify(error)}`, /NEVER_SEND/);
        return true;
      });
    }
    assert.equal(request.mock.calls.length, 4);
  });
});

it("retains vetoes from malformed responses without caching or trusting safe siblings", async () => {
  const requestJson = vi
    .fn()
    .mockResolvedValueOnce({
      property: [
        {
          parameterDefinitions: [
            null,
            { name: "FIELD", type: "PasswordParameterDefinition" },
            { ...ordinary, name: "OTHER" }
          ]
        }
      ]
    })
    .mockResolvedValueOnce({
      property: [{ parameterDefinitions: [ordinary, { ...ordinary, name: "OTHER" }] }]
    });
  const { jobs } = runtime(new JenkinsJobsApi(createJenkinsClientContext({ requestJson })));
  const actions = [
    {
      parameters: ["FIELD", "OTHER"].map((name) => ({
        name,
        type: "string",
        value: name === "FIELD" ? "SYNTHETIC_PRIVATE" : "public"
      }))
    }
  ];
  const vetoes = new Set<string>();
  const read = async () =>
    protectBuildParameters(
      actions,
      await jobs.getJobParameters(environment, url, inspection).catch(parameterDefinitionFailure),
      { allowList: [], denyList: [], maskPatterns: [], maskValue: "hidden" },
      vetoes
    );
  assert.deepEqual(
    (await read()).rows.map((row) => row.status),
    ["masked", "masked"]
  );
  const retry = await read();
  assert.deepEqual(
    retry.rows.map((row) => row.status),
    ["masked", "visible"]
  );
  assert.doesNotMatch(JSON.stringify(retry), /SYNTHETIC_PRIVATE/);
  assert.equal(requestJson.mock.calls.length, 2);
});
it.each([
  [new JenkinsRequestError("PRIVATE", 401, "PRIVATE"), "auth"],
  [
    new JenkinsRequestError("PRIVATE", 403, "PRIVATE", {
      "x-you-are-authenticated-as": "anonymous",
      other: "PRIVATE"
    }),
    "auth"
  ],
  [new JenkinsRequestError("PRIVATE", 403, "PRIVATE"), undefined],
  [new JenkinsRequestError("PRIVATE", 404, "PRIVATE"), undefined],
  [new JenkinsRequestError("PRIVATE", 503, "PRIVATE"), undefined],
  [Object.assign(new Error("PRIVATE"), { code: "ECONNREFUSED" }), "unreachable"]
] as const)("retains only safe tree recovery signals %#", async (error, issue) => {
  const { context } = runtime({ getBuilds: vi.fn().mockRejectedValue(error) });
  await assert.rejects(
    new JenkinsBuildDataOperations(context).getBuildsForJob(environment, url, 10, {
      includeParameters: true
    }),
    (failure) => {
      assert.equal(describeTreeLoadError(failure).issue, issue);
      if (error instanceof JenkinsRequestError)
        assert.ok(describeTreeLoadError(failure).message.includes(`HTTP ${error.statusCode}`));
      assert.doesNotMatch(JSON.stringify([failure, describeTreeLoadError(failure)]), /PRIVATE/);
      return true;
    }
  );
});

it("rejects null editor responses without caching them as an empty job", async () => {
  const requestJson = vi
    .fn()
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce({ actions: [{ parameterDefinitions: [ordinary] }] });
  const { jobs } = runtime(new JenkinsJobsApi(createJenkinsClientContext({ requestJson })));
  await assert.rejects(jobs.getJobParameters(environment, url));
  assert.equal((await jobs.getJobParameters(environment, url))[0].name, ordinary.name);
  assert.equal(requestJson.mock.calls.length, 2);
});

it("deduplicates mirrored classes with a redundant simple type", async () => {
  const entry = { name: ordinary.name, _class: "hudson.model.StringParameterDefinition" };
  const requestJson = vi.fn().mockResolvedValue({
    actions: [{ parameterDefinitions: [entry] }],
    property: [{ parameterDefinitions: [{ ...ordinary, ...entry }] }]
  });
  const { jobs } = runtime(new JenkinsJobsApi(createJenkinsClientContext({ requestJson })));
  const definitions = await jobs.getJobParameters(environment, url, inspection);
  assert.equal(definitions.length, 1);
  assert.equal(definitions[0].rawType, entry._class);
});

it("shares and invalidates canonical inspection entries through a view alias", async () => {
  const getJobParameters = vi.fn().mockResolvedValue([ordinary]);
  const { jobs } = runtime({ getJobParameters, updateJobConfigXml: vi.fn() });
  const alias = url.replace("/job/", "/view/Team/job/");
  await jobs.getJobParameters(environment, alias, inspection);
  await jobs.getJobParameters(environment, url, inspection);
  assert.equal(getJobParameters.mock.calls.length, 1);
  await jobs.updateJobConfigXml(environment, url, "<project/>");
  await jobs.getJobParameters(environment, alias, inspection);
  assert.equal(getJobParameters.mock.calls.length, 2);
});

it("merges safe mirrored type aliases but rejects a value class as definition evidence", async () => {
  const safeClass = "hudson.model.StringParameterDefinition";
  const requestJson = vi.fn().mockResolvedValue({
    actions: [{ parameterDefinitions: [{ name: "FIELD", _class: safeClass }] }],
    property: [
      {
        parameterDefinitions: [
          { ...ordinary, type: "string", _class: safeClass },
          ordinary,
          { ...ordinary, name: "OTHER", _class: "hudson.model.StringParameterValue" }
        ]
      }
    ]
  });
  const { jobs } = runtime(new JenkinsJobsApi(createJenkinsClientContext({ requestJson })));
  const definitions = await jobs.getJobParameters(environment, url, inspection);
  assert.equal(definitions.length, 2);
  const result = protectBuildParameters(
    [
      {
        parameters: [
          { name: "FIELD", type: "string", value: "ordinary" },
          { name: "OTHER", type: "string", value: "NEVER_SEND" }
        ]
      }
    ],
    definitions,
    { allowList: [], denyList: [], maskPatterns: [], maskValue: "hidden" }
  );
  assert.deepEqual(
    result.rows.map((row) => row.status),
    ["visible", "masked"]
  );
  assert.doesNotMatch(JSON.stringify(result), /NEVER_SEND/);
});

it("refreshes independently of a pending hover and guards against stale cache writes", async () => {
  let finish!: (entries: (typeof ordinary)[]) => void;
  const delayed = new Promise<(typeof ordinary)[]>((resolve) => {
    finish = resolve;
  });
  const getJobParameters = vi
    .fn()
    .mockReturnValueOnce(delayed)
    .mockResolvedValue([{ ...ordinary, type: "PasswordParameterDefinition" }]);
  const { jobs } = runtime({ getJobParameters });
  const hover = jobs.getJobParameters(environment, url, inspection);
  await new Promise<void>((resolve) => setImmediate(resolve));
  const refreshed = await jobs.getJobParameters(environment, url, {
    ...inspection,
    bypassCache: true
  });
  assert.equal(refreshed[0].kind, "password");
  finish([ordinary]);
  await assert.rejects(hover, /invalidated/);
  assert.equal((await jobs.getJobParameters(environment, url, inspection))[0].kind, "password");
  assert.equal(getJobParameters.mock.calls.length, 2);
});

it.each(["during", "after"])(
  "revokes an ordinary job definition %s cross-job comparison loading",
  async (timing) => {
    const { loadBuildCompareViewModel } = await import(
      "../src/panels/buildCompare/BuildCompareViewModel"
    );
    const { BuildCompareParameterSession } = await import(
      "../src/panels/buildCompare/BuildCompareParametersSection"
    );
    const peer = `${environment.url}job/peer/`;
    let resolvePeer!: (value: (typeof ordinary)[]) => void;
    const delayed = new Promise<(typeof ordinary)[]>((resolve) => {
      resolvePeer = resolve;
    });
    let sensitive = false;
    const { jobs } = runtime({
      getJobParameters: async (owner: string) =>
        owner === peer
          ? delayed
          : [{ ...ordinary, type: sensitive ? "PasswordParameterDefinition" : ordinary.type }]
    });
    const session = new BuildCompareParameterSession();
    const backend = {
      inspection: jobs,
      status: {
        getBuildDetails: async (_: unknown, buildUrl: string) => ({
          url: buildUrl,
          number: 1,
          actions: [
            {
              parameters: [
                {
                  name: "FIELD",
                  type: "string",
                  value: buildUrl.startsWith(peer) ? "PRIVATE_RIGHT" : "PRIVATE_LEFT"
                }
              ]
            }
          ]
        }),
        getWorkflowRun: async () => undefined
      },
      tests: { getTestReport: async () => undefined }
    } as unknown as Parameters<typeof loadBuildCompareViewModel>[0];
    const supersede = async () => {
      sensitive = true;
      const definitions = await jobs.getJobParameters(environment, url, {
        ...inspection,
        bypassCache: true
      });
      assert.equal(definitions[0].kind, "password");
    };
    try {
      const pending = loadBuildCompareViewModel(backend, {
        environment,
        parameterSession: session,
        baselineBuildUrl: `${url}1/`,
        targetBuildUrl: `${peer}1/`,
        compareOptions: {
          console: { maxBytes: 100, maxLines: 10 },
          parameterRedaction: { allowList: [], denyList: [], maskPatterns: [], maskValue: "***" }
        }
      });
      await new Promise<void>((resolve) => setImmediate(resolve));
      if (timing === "during") await supersede();
      resolvePeer([ordinary]);
      const model = await pending;
      if (timing === "after") {
        assert.equal(model.parameters.items[0].changeType, "changed");
        await supersede();
      } else {
        assert.equal(model.parameters.items[0].changeType, "notCompared");
        assert.doesNotMatch(JSON.stringify(model), /PRIVATE/);
      }
      session.check(model);
      assert.doesNotMatch(JSON.stringify(model), /PRIVATE/);
    } finally {
      session.dispose();
    }
  }
);
