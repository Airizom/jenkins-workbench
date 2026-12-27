import assert from "node:assert/strict";
import { describe, it } from "vitest";
import { JenkinsBuildsApi } from "../src/jenkins/client/JenkinsBuildsApi";
import {
  buildBuildDetailsTree,
  buildBuildsTree
} from "../src/jenkins/client/JenkinsBuildTreeBuilders";
import type { JenkinsClientContext } from "../src/jenkins/client/JenkinsClientContext";
import { createJenkinsClientContext } from "./helpers/jenkinsClientContext";

interface ContextHarness {
  context: JenkinsClientContext;
  requestedUrls: string[];
}

function createContextHarness(): ContextHarness {
  const requestedUrls: string[] = [];
  const context: JenkinsClientContext = createJenkinsClientContext({
    requestJson: async <T>(url: string): Promise<T> => {
      requestedUrls.push(url);
      return { builds: [] } as T;
    }
  });
  return { context, requestedUrls };
}

function getTreeParameter(url: string): string {
  const tree = new URL(url).searchParams.get("tree");
  assert.ok(tree, `expected a tree parameter on ${url}`);
  return tree;
}

describe("JenkinsBuildsApi getBuilds tree range", () => {
  it("supports exclusive offset ranges for bounded history paging", async () => {
    const { context, requestedUrls } = createContextHarness();
    await new JenkinsBuildsApi(context).getBuilds("https://jenkins.example.com/job/demo/", 100, {
      offset: 100
    });
    assert.match(getTreeParameter(requestedUrls[0]), /\{100,200\}$/);
    assert.match(getTreeParameter(requestedUrls[0]), /^allBuilds\[/);
  });
  it("reads the allBuilds response for explicit paging, including the first page", async () => {
    const builds = [{ number: 401, url: "https://jenkins.example.com/job/demo/401/" }];
    const context = createJenkinsClientContext({
      requestJson: async <T>() => ({ allBuilds: builds }) as T
    });
    assert.deepEqual(
      await new JenkinsBuildsApi(context).getBuilds("https://jenkins.example.com/job/demo/", 100, {
        offset: 0
      }),
      builds
    );
  });
  it("requests {0,limit} so the exclusive Stapler range returns `limit` builds", async () => {
    const { context, requestedUrls } = createContextHarness();
    const api = new JenkinsBuildsApi(context);

    await api.getBuilds("https://jenkins.example.com/job/demo/", 20);

    assert.equal(requestedUrls.length, 1);
    assert.match(getTreeParameter(requestedUrls[0]), /\{0,20\}$/);
  });

  it("requests {0,1} for limit=1 instead of the empty range {0,0}", async () => {
    const { context, requestedUrls } = createContextHarness();
    const api = new JenkinsBuildsApi(context);

    await api.getBuilds("https://jenkins.example.com/job/demo/", 1);

    assert.equal(requestedUrls.length, 1);
    assert.match(getTreeParameter(requestedUrls[0]), /\{0,1\}$/);
  });

  it("uses the default limit of 20 when none is provided", async () => {
    const { context, requestedUrls } = createContextHarness();
    const api = new JenkinsBuildsApi(context);

    await api.getBuilds("https://jenkins.example.com/job/demo/");

    assert.equal(requestedUrls.length, 1);
    assert.match(getTreeParameter(requestedUrls[0]), /\{0,20\}$/);
  });

  it("returns an empty list without a request when limit is zero or negative", async () => {
    const { context, requestedUrls } = createContextHarness();
    const api = new JenkinsBuildsApi(context);

    assert.deepEqual(await api.getBuilds("https://jenkins.example.com/job/demo/", 0), []);
    assert.deepEqual(await api.getBuilds("https://jenkins.example.com/job/demo/", -5), []);
    assert.equal(requestedUrls.length, 0);
  });
});

describe("Jenkins build tree builders", () => {
  it("fetches 50 revision records without changelogs, parameters, artifacts or reports", async () => {
    const { context, requestedUrls } = createContextHarness();
    const api = new JenkinsBuildsApi(context);
    await api.getBuilds("https://jenkins.example.com/job/demo/", 50, { includeRevisions: true });
    const tree = getTreeParameter(requestedUrls[0]);
    assert.match(tree, /\{0,50\}$/);
    assert.match(tree, /lastBuiltRevision\[SHA1\]/);
    assert.match(tree, /pullHash/);
    assert.doesNotMatch(tree, /changeSet|parameters|artifacts|failCount/);
    assert.match(buildBuildDetailsTree({ revisionsOnly: true }), /,queueId,/);
    assert.doesNotMatch(
      buildBuildDetailsTree({ revisionsOnly: true }),
      /changeSet|parameters|artifacts|failCount/
    );
  });

  it.each([
    { includeDetails: true, includeParameters: false },
    { includeDetails: false, includeParameters: true },
    { includeDetails: true, includeParameters: true }
  ])("combines revision fields with requested action fields: %o", async (options) => {
    const { context, requestedUrls } = createContextHarness();
    await new JenkinsBuildsApi(context).getBuilds("https://jenkins.example.com/job/demo/", 20, {
      ...options,
      includeRevisions: true
    });

    const tree = getTreeParameter(requestedUrls[0]);
    const actionFields = [
      "_class,lastBuiltRevision[SHA1],remoteUrls",
      "revision[_class,pullHash,mergeHash,head[sourceOwner,sourceRepo,checkoutStrategy]]"
    ];
    if (options.includeDetails) {
      actionFields.push(
        "causes[_class,shortDescription,userId,userName,upstreamProject,upstreamUrl,upstreamBuild]"
      );
    }
    if (options.includeParameters) {
      actionFields.push("parameters[_class,name,value,type,sensitive,isSensitive]");
    }
    assert.ok(tree.endsWith(`,actions[${actionFields.join(",")}]]{0,20}`));
    assert.equal(tree.split("actions[").length - 1, 1);
  });

  it("requests only status fields for lightweight build polling", async () => {
    const { context, requestedUrls } = createContextHarness();
    const api = new JenkinsBuildsApi(context);

    await api.getBuildDetails("https://jenkins.example.com/job/demo/15/", {
      statusOnly: true
    });

    assert.equal(requestedUrls.length, 1);
    const fields = "number,url,queueId,result,building,timestamp";
    assert.equal(getTreeParameter(requestedUrls[0]), fields);
    assert.equal(buildBuildDetailsTree({ statusOnly: true }), fields);
  });

  it("includes shared change set and action fragments for build lists with details", () => {
    assert.equal(
      buildBuildsTree({ includeDetails: true, includeParameters: true }),
      "builds[number,url,queueId,result,building,timestamp,duration,estimatedDuration,keepLog,displayName,changeSet[items[commitId,msg,author[fullName]]],changeSets[items[commitId,msg,author[fullName]]],actions[_class,urlName,lastBuiltRevision[SHA1],remoteUrls,causes[_class,shortDescription,userId,userName,upstreamProject,upstreamUrl,upstreamBuild],parameters[_class,name,value,type,sensitive,isSensitive]]]{limit}"
    );
  });

  it("keeps keepLog and displayName but leaves large descriptions out of build lists by default", async () => {
    const { context, requestedUrls } = createContextHarness();
    const api = new JenkinsBuildsApi(context);
    await api.getBuilds("https://jenkins.example.com/job/demo/", 100, { offset: 200 });

    assert.equal(
      buildBuildsTree(),
      "builds[number,url,queueId,result,building,timestamp,duration,estimatedDuration,keepLog,displayName]{limit}"
    );
    assert.equal(
      getTreeParameter(requestedUrls[0]),
      "allBuilds[number,url,queueId,result,building,timestamp,duration,estimatedDuration,keepLog,displayName]{200,300}"
    );
  });

  it("adds descriptions to build lists only when requested", async () => {
    const { context, requestedUrls } = createContextHarness();
    await new JenkinsBuildsApi(context).getBuilds("https://jenkins.example.com/job/demo/", 20, {
      includeDescription: true,
      includeParameters: true
    });

    assert.equal(
      getTreeParameter(requestedUrls[0]),
      "builds[number,url,queueId,result,building,timestamp,duration,estimatedDuration,keepLog,displayName,description,actions[_class,urlName,lastBuiltRevision[SHA1],remoteUrls,parameters[_class,name,value,type,sensitive,isSensitive]]]{0,20}"
    );
  });

  it("includes shared change set and action fragments for build details", () => {
    assert.equal(
      buildBuildDetailsTree({ includeCauses: true, includeParameters: true }),
      "_class,number,url,queueId,result,building,timestamp,duration,estimatedDuration,keepLog,displayName,fullDisplayName,description,culprits[fullName],artifacts[fileName,relativePath],changeSet[items[commitId,msg,author[fullName]]],changeSets[items[commitId,msg,author[fullName]]],actions[_class,urlName,lastBuiltRevision[SHA1],remoteUrls,failCount,skipCount,totalCount,causes[_class,shortDescription,userId,userName,upstreamProject,upstreamUrl,upstreamBuild],parameters[_class,name,value,type,sensitive,isSensitive]]"
    );
  });
});
