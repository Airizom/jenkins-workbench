import { incompleteSummary } from "../src/jenkins/BuildSummaryProvenance";
import assert from "node:assert/strict";
import { describe, it, vi } from "vitest";
import { JenkinsBuildsApi } from "../src/jenkins/client/JenkinsBuildsApi";
import { buildBuildDetailsTree } from "../src/jenkins/client/JenkinsBuildTreeBuilders";
import { JenkinsBuildDataOperations } from "../src/jenkins/data/JenkinsBuildDataOperations";
import { JenkinsDataRuntimeContext } from "../src/jenkins/data/JenkinsDataRuntimeContext";
import { BuildActionError, JenkinsRequestError } from "../src/jenkins/errors";
import type { JenkinsClientProvider } from "../src/jenkins/JenkinsClientProvider";
import { createJenkinsClientContext } from "./helpers/jenkinsClientContext";

const environment = {
  environmentId: "demo",
  scope: "workspace" as const,
  url: "https://jenkins.example.com/"
};
const url = `${environment.url}job/demo/1/`;
const completed = { number: 1, queueId: 42, building: false, url };
const panels = ["summary", "live", "parameters", "changes", "artifacts"] as const;

function operations(client: Partial<JenkinsBuildsApi>) {
  const provider = {
    getClient: async () => client,
    getAuthSignature: async () => "auth"
  } as unknown as JenkinsClientProvider;
  return new JenkinsBuildDataOperations(
    new JenkinsDataRuntimeContext(provider, {
      buildParameterRequestPreparer: {
        prepareBuildParameters: async () => ({ hasParameters: false })
      }
    })
  );
}

describe("Build Details Jenkins projections", () => {
  it.each(panels)("includes run evidence in %s and limits optional fields", (panel) => {
    const tree = buildBuildDetailsTree({ panel });
    assert.match(tree, /^_class,number,url,queueId,result,building,/);
    assert.equal(tree.includes("parameters["), panel === "parameters");
    assert.equal(
      tree.includes("artifacts[fileName,relativePath,size]{0,"),
      panel === "summary" || panel === "artifacts"
    );
    assert.equal(tree.includes("changeSets["), panel === "summary" || panel === "changes");
    assert.equal(tree.includes("comment,paths[file,editType],affectedPaths"), panel === "changes");
    if (panel === "changes") {
      assert.match(tree, /lastBuiltRevision.*pullHash,mergeHash/);
      assert.doesNotMatch(
        buildBuildDetailsTree({ panel, panelOffset: 500 }),
        /lastBuiltRevision|pullHash/
      );
    }
    if (panel === "summary") {
      for (const field of [
        "builtOn",
        "description",
        "executor[number]",
        "startTimeInMillis",
        "previousBuild[",
        "nextBuild[",
        "causes[",
        "originRunNumber",
        "lastBuiltRevision[SHA1,branch[name,SHA1]]",
        "pullHash,mergeHash"
      ])
        assert.ok(tree.includes(field), field);
    }
    if (panel === "parameters")
      assert.match(tree, /parameters\[_class,name,value,type,sensitive,isSensitive\]/);
    if (panel === "live") {
      assert.match(tree, /failCount,skipCount,totalCount/);
      assert.doesNotMatch(
        tree,
        /lastBuiltRevision|remoteUrls|causes|previousBuild|nextBuild|workspace|description/
      );
    }
  });

  it.each([400, 414, 500, 403, 404])(
    "falls back only for summary projection failures (%i)",
    async (status) => {
      const failure = new JenkinsRequestError("Request failed", status);
      const requestJson = vi.fn().mockRejectedValueOnce(failure).mockResolvedValue(completed);
      const api = new JenkinsBuildsApi(createJenkinsClientContext({ requestJson }));
      const signal = new AbortController().signal;
      const result = api.getBuildDetails(url, { panel: "summary", signal });
      if (status === 403 || status === 404) {
        await assert.rejects(result, failure);
        assert.equal(requestJson.mock.calls.length, 1);
      } else {
        assert.deepEqual(await result, completed);
        assert.ok(incompleteSummary(await result));
        assert.equal(requestJson.mock.calls.length, 2);
        const tree = new URL(requestJson.mock.calls[1][0]).searchParams.get("tree") ?? "";
        assert.equal(tree.split("{0,101}").length, 4);
        assert.doesNotMatch(tree, /parameters|affectedPaths/);
        assert.equal(requestJson.mock.calls[1][1].signal, signal);
      }
    }
  );

  it("never populates or reads shared caches with panel projections", async () => {
    const getBuildDetails = vi
      .fn()
      .mockResolvedValueOnce(completed)
      .mockResolvedValue({ ...completed, queueId: 43 });
    const builds = operations({ getBuildDetails });
    assert.equal((await builds.getBuildDetails(environment, url)).queueId, 42);
    for (const panel of panels) {
      for (let i = 0; i < 2; i++)
        assert.equal((await builds.getBuildDetails(environment, url, { panel })).queueId, 43);
    }
    assert.equal((await builds.getBuildDetails(environment, url)).queueId, 42);
    assert.equal(getBuildDetails.mock.calls.length, 1 + 2 * panels.length);
  });

  it("falls back to identity and timing for live requests when plugin fields fail", async () => {
    const requestJson = vi
      .fn()
      .mockRejectedValueOnce(new JenkinsRequestError("Plugin failure", 500))
      .mockResolvedValue(completed);
    const api = new JenkinsBuildsApi(createJenkinsClientContext({ requestJson }));
    assert.deepEqual(await api.getBuildDetails(url, { panel: "live" }), completed);
    assert.equal(requestJson.mock.calls.length, 2);
    assert.equal(
      new URL(requestJson.mock.calls[1][0]).searchParams.get("tree"),
      "_class,number,url,queueId,result,building,timestamp,duration,estimatedDuration"
    );
  });

  it("does not include JSON parser excerpts from build responses", async () => {
    const getBuildDetails = vi
      .fn()
      .mockRejectedValue(
        new JenkinsRequestError("Failed to parse Jenkins response: https://user:secret@example.com")
      );
    await assert.rejects(
      operations({ getBuildDetails }).getBuildDetails(environment, url, { panel: "summary" }),
      { message: "Invalid Jenkins build response." }
    );
  });

  it("does not propagate parameter response contents in errors", async () => {
    const requestJson = vi
      .fn()
      .mockRejectedValue(new JenkinsRequestError("Secret response body", 500));
    const builds = operations(new JenkinsBuildsApi(createJenkinsClientContext({ requestJson })));
    await assert.rejects(
      builds.getBuildDetails(environment, url, { panel: "parameters" }),
      (error) =>
        error instanceof BuildActionError &&
        error.statusCode === 500 &&
        !error.message.includes("Secret")
    );
    assert.equal(requestJson.mock.calls.length, 1);
  });

  it("passes cancellation to section and individual artifact requests and avoids aborted work", async () => {
    const requestJson = vi.fn().mockResolvedValue(completed);
    const requestStream = vi.fn().mockResolvedValue({});
    const builds = operations(
      new JenkinsBuildsApi(createJenkinsClientContext({ requestJson, requestStream }))
    );
    const controller = new AbortController();
    const { signal } = controller;
    const options = { panel: "changes" as const, signal };
    await builds.getBuildDetails(environment, url, options);
    await builds.getArtifactStream(environment, url, "out.jar", { signal, maxBytes: 8192 });
    assert.equal(requestJson.mock.calls[0][1].signal, signal);
    assert.deepEqual(requestStream.mock.calls[0][1], { signal, maxBytes: 8192 });
    controller.abort();
    await assert.rejects(builds.getBuildDetails(environment, url, options), { name: "AbortError" });
    await assert.rejects(builds.getArtifactStream(environment, url, "out.jar", { signal }), {
      name: "AbortError"
    });
    assert.equal(requestJson.mock.calls.length, 1);
    assert.equal(requestStream.mock.calls.length, 1);
  });
});
