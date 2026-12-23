import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, it, vi } from "vitest";
import type { JenkinsBuildCause, JenkinsBuildDetails } from "../src/jenkins/types";
import type { InspectionContext } from "../src/panels/buildDetails/inspection/InspectionContext";
import { MetadataSection, triggerSummary } from "../src/panels/buildDetails/inspection/Metadata";
import {
  isMetadataModel,
  isMetadataRequest,
  type MetadataModel
} from "../src/panels/buildDetails/shared/Metadata";
import {
  matchesPanelSelection,
  relationshipSelection
} from "../src/panels/buildDetails/BuildDetailsRunIdentity";
import { Metadata } from "../src/panels/buildDetails/webview/components/Metadata";

const jobUrl = "https://ci.example/jenkins/job/acme/job/service/";
const upstreamUrl = "job/acme/job/lib/";
const replay = "org.jenkinsci.plugins.workflow.cps.replay.ReplayCause";
const restart =
  "org.jenkinsci.plugins.pipeline.modeldefinition.causes.RestartDeclarativePipelineCause";
const rebuild = "com.sonyericsson.rebuild.RebuildCause";
const signal = new AbortController().signal;

function setup(input: Partial<JenkinsBuildDetails> = {}) {
  const navigate = vi.fn();
  const getBuildPermalink = vi.fn();
  const details = { number: 10, url: `${jobUrl}10/`, ...input };
  const ctx = {
    environment: { url: "https://ci.example/jenkins/", name: "Production" },
    jobUrl,
    buildUrl: details.url,
    details,
    data: { getBuildPermalink },
    assertCurrent: vi.fn(),
    navigate
  } as unknown as InspectionContext;
  const section = new MetadataSection(ctx);
  const load = async (offset = 0) => {
    const model = await section.handle({ kind: "load", offset }, signal);
    assert.ok(isMetadataModel(model));
    return model;
  };
  const open = (targetId: string, abort = signal) =>
    section.handle({ kind: "navigate", targetId }, abort);
  return { getBuildPermalink, details, load, open, navigate };
}

function render(model: MetadataModel) {
  return renderToStaticMarkup(
    createElement(Metadata, {
      model,
      loading: false,
      active: true,
      actions: [],
      runAction: vi.fn(),
      request: vi.fn()
    })
  );
}

describe("Build metadata and causes", () => {
  it("keeps the triggering user separate from culprits and strips markup", async () => {
    const { load, details } = setup({
      queueId: 123,
      displayName: "Example",
      description: "<script>hidden</script><strong>Notes</strong> &amp; changes",
      keepLog: false,
      url: "https://alice:token@ci.example/jenkins/job/acme/job/service/10/?secret=hidden#hidden",
      result: "SUCCESS",
      culprits: [{ fullName: "Culprit" }],
      actions: [
        null,
        {},
        {
          causes: [{ _class: "hudson.model.Cause$UserIdCause", userName: "Alice", userId: "alice" }]
        },
        {
          causes: [
            { _class: "example.PluginCause", shortDescription: "<b>Promoted</b> &lt;button&gt;" }
          ]
        }
      ]
    });
    const model = await load();
    assert.equal(triggerSummary(details), "Manual trigger · Alice +1 more");
    assert.deepEqual(
      model.causes.map((c) => c.label),
      ["Manual trigger", "Plugin Cause"]
    );
    const html = render(model);
    for (const expected of [
      "Production",
      "acme/service",
      "#10",
      "Example",
      "Notes &amp; changes",
      "Success",
      "No",
      "123",
      "Triggered by Alice",
      "Promoted &lt;button&gt;"
    ]) {
      assert.ok(html.includes(expected), expected);
    }
    assert.doesNotMatch(html, /Culprit|hidden|<button>|token|secret/);
    assert.match(html, /https:\/\/ci\.example\/jenkins\/job\/acme\/job\/service\/10\//);
  });

  it("classifies concrete Jenkins causes and avoids guesses from descriptions", async () => {
    const classes = [
      "hudson.triggers.SCMTrigger$SCMTriggerCause",
      "hudson.triggers.TimerTrigger$TimerTriggerCause",
      "hudson.model.Cause$RemoteCause",
      "jenkins.branch.BranchIndexingCause",
      "jenkins.branch.BranchEventCause",
      "org.jenkinsci.plugins.ghprb.GhprbCause"
    ];
    const { load } = setup({
      actions: [
        {
          causes: [
            ...classes.map((_class) => ({ _class })),
            { shortDescription: "Replayed #1", userId: "team" }
          ]
        }
      ]
    });
    const model = await load();
    assert.deepEqual(
      model.causes.map((c) => c.label),
      [
        "SCM change",
        "Scheduled trigger",
        "Remote trigger",
        "Branch indexing",
        "Branch event",
        "Pull request event",
        "Unknown trigger"
      ]
    );
    assert.equal(model.causes.at(-1)?.source, undefined);
    assert.equal(model.causes.at(-1)?.user, "team");
  });

  it("paginates all causes, distinguishing missing, malformed and empty data", async () => {
    const { load } = setup({
      actions: [{ causes: Array.from({ length: 31 }, (_, i) => ({ userId: `user${i}` })) }]
    });
    assert.equal((await load()).causes.length, 25);
    const second = await load(25);
    assert.equal(second.causeCount, 31);
    assert.equal(second.causes.length, 6);
    assert.equal(second.causes[0].user, "user25");
    assert.match(render(second), /26–31 of 31/);
    assert.equal((await setup({ actions: [{ causes: [] }] }).load()).causeCount, 0);
    assert.equal(
      (await setup({ actions: [{ causes: [null] as unknown as JenkinsBuildCause[] }] }).load())
        .causeCount,
      undefined
    );
    assert.equal((await setup().load()).causeCount, undefined);
  });

  it("only offers reliable upstream, rebuild, replay, restart references", async () => {
    const { load, open, navigate } = setup({
      actions: [
        {
          causes: [
            { _class: "hudson.model.Cause$UpstreamCause", upstreamUrl, upstreamBuild: 50 },
            { _class: rebuild, upstreamBuild: 3 },
            { _class: replay, shortDescription: "Replayed #4" },
            { _class: restart, shortDescription: "Restarted from build #5, stage Deploy (#67)" },
            { _class: replay, originalNumber: 6 },
            { _class: restart, originRunNumber: 7, originStage: "Verify" },
            { _class: replay, originalNumber: 8, shortDescription: "Replayed #9" },
            { _class: replay, shortDescription: "Replayed Release #9" },
            {
              _class: restart,
              shortDescription: "Restarted from build Release, stage Deploy (#9)"
            },
            { _class: rebuild, upstreamUrl: "https://other.example/job/a/", upstreamBuild: 8 },
            { _class: rebuild, upstreamBuild: -2 },
            { _class: rebuild, upstreamBuild: 10 }
          ]
        }
      ]
    });
    const model = await load();
    const linked = model.causes.flatMap((c) => c.source ?? []);
    assert.equal(linked.length, 6);
    for (const link of linked) await open(link.targetId);
    assert.deepEqual(
      navigate.mock.calls.map(([target]) => target.buildUrl),
      [
        "https://ci.example/jenkins/job/acme/job/lib/50/",
        ...[3, 4, 5, 6, 7].map((n) => `${jobUrl}${n}/`)
      ]
    );
    assert.match(render(model), /Restart from stage · Verify/);
  });

  it("checks localized replay and restart origins against structured evidence", async () => {
    const { load } = setup({
      actions: [
        {
          causes: [
            { _class: replay, shortDescription: "Replayed #1,234" },
            { _class: restart, shortDescription: "Restarted from build #١٬٢٣٤, stage Test #7" },
            { _class: replay, shortDescription: "Replayed #1’234", originalNumber: 1 },
            {
              _class: restart,
              shortDescription: "Restarted from build #1,234, stage #5",
              originRunNumber: 5
            }
          ]
        }
      ]
    });
    const { causes } = await load();
    assert.deepEqual(
      causes.map((c) => c.source?.label.endsWith("#1234")),
      [true, true, undefined, undefined]
    );
  });
  it("uses Jenkins neighbors across deleted numbers and discards invalid or stale targets", async () => {
    const { load, open, navigate, getBuildPermalink } = setup({
      previousBuild: {
        number: 5,
        url: `${jobUrl}5/`,
        building: false,
        result: "SUCCESS",
        queueId: 401
      },
      nextBuild: { number: 22 }
    });
    const model = await load();
    assert.deepEqual(
      model.navigation.slice(0, 2).map((link) => link.label),
      ["Previous build #5", "Next build #22"]
    );
    await open(model.navigation[0].targetId);
    await open(model.navigation[1].targetId);
    assert.deepEqual(
      navigate.mock.calls.map(([target]) => [target.number, target.queueId]),
      [
        [5, 401],
        [22, undefined]
      ]
    );
    await load();
    await open(model.navigation[1].targetId);
    await open("https://external.invalid/");
    assert.equal(navigate.mock.calls.length, 2);
    assert.equal(getBuildPermalink.mock.calls.length, 0);
    const invalid = await setup({
      previousBuild: { number: 15 },
      nextBuild: { number: 12, url: "https://ci.example/jenkins/job/acme/job/different/12/" }
    }).load();
    assert.ok(!invalid.navigation.some((link) => link.label.includes("#")));
  });

  it("resolves only requested permalinks and ignores late responses", async () => {
    const { load, open, getBuildPermalink, navigate } = setup();
    const model = await load();
    assert.equal(getBuildPermalink.mock.calls.length, 0);
    getBuildPermalink.mockResolvedValueOnce({ number: 8, url: `${jobUrl}8/`, timestamp: 100 });
    await open(model.navigation[0].targetId);
    assert.equal(getBuildPermalink.mock.calls[0][2], "lastSuccessfulBuild");
    assert.equal(navigate.mock.calls[0][0].number, 8);
    const selection = relationshipSelection(navigate.mock.calls[0][0]);
    assert.equal(selection.timestamp, 100);
    assert.equal(
      matchesPanelSelection(selection, { number: 8, url: `${jobUrl}8/`, timestamp: 200 }),
      false
    );
    const abort = new AbortController();
    getBuildPermalink.mockResolvedValueOnce({ number: 9 });
    const pending = open(model.navigation[1].targetId, abort.signal);
    abort.abort();
    await assert.rejects(pending);
    assert.match((await open(model.navigation[2].targetId))?.notice ?? "", /did not provide/);
    getBuildPermalink.mockResolvedValueOnce({ number: 10 });
    assert.match(
      (await open((await load()).navigation[2].targetId))?.notice ?? "",
      /already viewing/
    );
    assert.equal(navigate.mock.calls.length, 1);
  });

  it("validates both sides of the contract", async () => {
    const model = await setup().load();
    const request = { kind: "navigate", targetId: model.navigation[0].targetId };
    assert.ok(isMetadataRequest(request));
    assert.ok(isMetadataRequest({ kind: "load" }));
    for (const invalid of [
      null,
      {},
      { ...request, url: "https://example.test/" },
      { kind: "load", offset: -1 },
      { kind: "load", offset: 0.25 },
      { kind: "load", offset: Number.MAX_VALUE },
      { kind: "navigate", targetId: "javascript:alert(1)" }
    ]) {
      assert.equal(isMetadataRequest(invalid), false);
    }
    assert.equal(
      isMetadataModel({
        ...model,
        causes: [{ label: "test", source: { label: "Build", targetId: "bad" } }]
      }),
      false
    );
  });
});
