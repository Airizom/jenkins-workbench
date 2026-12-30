import { randomUUID } from "node:crypto";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  buildChangelog,
  commitWebUrl,
  reconcileCheckouts,
  sourceCheckouts
} from "../src/jenkins/changesets/BuildSource";
import type { JenkinsBuildDetails } from "../src/jenkins/types";
import type { InspectionContext } from "../src/panels/buildDetails/inspection/InspectionContext";
import {
  isChangesRequest,
  isChangesModel,
  type ChangesModel
} from "../src/panels/buildDetails/shared/Changes";
import { Changes } from "../src/panels/buildDetails/webview/components/Changes";

const app = "github.com/team/project";
const sha = "a".repeat(40);
const other = "b".repeat(40);
const build = { number: 1, url: "https://jenkins.example/job/app/1/" };
const gitAction = {
  remoteUrls: ["https://user:secret@github.com/team/project.git"],
  lastBuiltRevision: {
    SHA1: sha,
    branch: [
      { name: "origin/main", SHA1: sha },
      { name: "wrong", SHA1: other }
    ]
  }
};
const openLocal = vi.fn();
const openExternal = vi.fn();
const copy = vi.fn();
vi.doMock("vscode", () => ({
  env: { clipboard: { writeText: copy }, openExternal },
  Uri: { parse: (url: string) => url }
}));
vi.doMock("../src/git/LocalRevision", () => ({
  localRevisionRepositories: async () => new Set([app]),
  openLocalRevision: openLocal
}));
const { ChangesSection, hasChanges, changesPreview } = await import(
  "../src/panels/buildDetails/inspection/Changes"
);

function inspect(details: JenkinsBuildDetails, read = vi.fn(async () => details)) {
  const section = new ChangesSection({
    details,
    read,
    assertCurrent: vi.fn()
  } as unknown as InspectionContext);
  const controller = new AbortController();
  const send = async (request: Parameters<typeof section.handle>[0]) => {
    expect(isChangesRequest(request)).toBe(true);
    const result = await section.handle(request, controller.signal);
    expect(isChangesModel(result)).toBe(true);
    return result as ChangesModel;
  };
  return { read, send, section, controller };
}

describe("Build Details source evidence", () => {
  it("renders checkout metadata without credentials or unrelated branches", async () => {
    const model = await inspect({ ...build, actions: [gitAction] }).send({ kind: "load" });
    const html = renderToStaticMarkup(
      createElement(Changes, {
        model,
        loading: false,
        active: true,
        request: vi.fn(),
        runAction: vi.fn(),
        actions: []
      })
    );
    expect(html).toContain("origin/main");
    expect(html).toContain(app);
    expect(html).toContain(sha);
    expect(html).not.toMatch(/secret|wrong/);
  });
  it.each([1, 2])(
    "enriches %i independent reduced checkouts and commits in either order",
    async (count) => {
      const repos = [gitAction.remoteUrls[0], "https://github.com/team/library"].slice(0, count);
      const revisions = [sha, other];
      const projection = (rich: boolean) => ({
        ...build,
        actions: repos.map((url, i) => ({
          remoteUrls: [url],
          lastBuiltRevision: {
            SHA1: revisions[i],
            ...(rich && { branch: [{ name: "origin/main", SHA1: revisions[i] }] })
          }
        })),
        changeSets: repos.map((url, i) => ({
          ...(rich && { repositoryUrl: url }),
          items: [
            {
              commitId: revisions[i],
              msg: "subject",
              ...(rich && { comment: "subject\nbody", affectedPaths: ["a"] })
            }
          ]
        }))
      });
      for (const rich of [true, false]) {
        const model = await inspect(
          projection(rich),
          vi.fn(async () => projection(!rich))
        ).send({ kind: "load" });
        expect(model).toMatchObject({ total: count, sourceCount: count, status: "available" });
        expect(model.sources.every((row) => row.ref === "origin/main")).toBe(true);
        expect(model.rows.every((row) => row.fileCount === 1)).toBe(true);
      }
    }
  );
  it("matches shared SHAs by checkout, withholding contradictory and ambiguous enrichment", async () => {
    const fork = "https://github.com/fork/project";
    const first = gitAction.remoteUrls[0];
    const actions = [gitAction, { ...gitAction, remoteUrls: [fork] }];
    const set = (repositoryUrl: string, msg: string) => ({
      repositoryUrl,
      items: [{ commitId: sha, msg }]
    });
    const enriched = await inspect({
      ...build,
      actions,
      changeSets: [set(first, "app"), set(fork, "fork")]
    }).send({ kind: "load" });
    expect(enriched.sources.map((s) => s.message)).toEqual(["app", "fork"]);
    const disputed = await inspect({
      ...build,
      actions: [gitAction],
      changeSet: {
        repositoryUrl: first,
        items: [{ commitId: sha, msg: "other", repositoryUrl: fork }]
      }
    }).send({ kind: "load" });
    expect(disputed.sources[0].message).toBeUndefined();
    const unknown = await inspect({
      ...build,
      actions,
      changeSet: { items: [{ commitId: sha, msg: "unattributed" }] }
    }).send({ kind: "load" });
    expect(unknown.sources.every((source) => !source.message)).toBe(true);
  });
  it("retains a missing fork and prevents false SHA-only enrichment across partial projections", async () => {
    const details = {
      ...build,
      actions: [gitAction, { ...gitAction, remoteUrls: ["https://github.com/fork/project"] }],
      changeSets: [{ items: [{ msg: "shared", commitId: sha }] }]
    };
    const { send } = inspect(
      details,
      vi.fn().mockResolvedValue({ ...details, actions: [gitAction] })
    );
    const model = await send({ kind: "load" });
    expect(model.status).toBe("partial");
    expect(model.sources.map((entry) => entry.repository)).toEqual([
      app,
      "github.com/fork/project"
    ]);
    expect(model.sources.every((entry) => !entry.message)).toBe(true);
  });
  it("lists independent checkouts and keeps the most recent change separate from checkout evidence", async () => {
    const details = {
      ...build,
      actions: [
        gitAction,
        { remoteUrls: ["git@github.com:fork/project.git"], lastBuiltRevision: { SHA1: other } }
      ],
      changeSet: {
        items: [
          { commitId: sha, author: { fullName: "Ada" }, msg: "Built" },
          { commitId: "d".repeat(40), msg: "Newest" }
        ]
      }
    };
    const { send, section, controller } = inspect(details);
    const model = await send({ kind: "load" });
    expect(model.sources[0]).toMatchObject({
      revision: sha,
      repository: app,
      ref: "origin/main",
      author: "Ada",
      message: "Built",
      remote: "https://github.com/team/project"
    });
    expect(model.sources[1]).toMatchObject({
      revision: other,
      repository: "github.com/fork/project",
      remote: "ssh://github.com/fork/project"
    });
    expect(model.sources[1].actions).toEqual(["copy", "web"]);
    expect(model.rows[1].actions).toEqual(["copy"]);
    expect(JSON.stringify(model)).not.toContain("secret");
    expect(hasChanges(details)).toBe(true);
    expect(hasChanges(build)).toBe(false);
    const targetId = model.sources[0].targetId;
    for (const action of ["web", "diff", "copy"] as const)
      await section.handle({ kind: "action", targetId, action }, controller.signal);
    expect(openExternal).toHaveBeenCalledWith(`https://${app}/commit/${sha}`);
    expect(openLocal).toHaveBeenCalledWith(
      app,
      sha,
      "diff",
      expect.any(Function),
      controller.signal
    );
    expect(copy).toHaveBeenCalledWith(sha);
    await send({ kind: "load", query: "Updated" });
    await section.handle({ kind: "action", targetId, action: "copy" }, controller.signal);
    await section.handle(
      { kind: "action", targetId: randomUUID(), action: "web" },
      controller.signal
    );
    await section.handle(
      { kind: "action", targetId: model.rows[0].targetId, action: "compare" },
      controller.signal
    );
    expect(copy).toHaveBeenCalledTimes(1);
    expect(openExternal).toHaveBeenCalledTimes(1);
    expect(openLocal).toHaveBeenCalledTimes(1);
  });

  it("uses verified PR merge evidence and does not associate a fork with an unverified host", () => {
    const pr = {
      _class: "jenkins.scm.api.SCMRevisionAction",
      revision: {
        _class: "org.jenkinsci.plugins.github_branch_source.PullRequestSCMRevision",
        head: {
          number: 12,
          sourceOwner: "fork",
          sourceRepo: "project",
          sourceBranch: "patch",
          checkoutStrategy: "MERGE"
        },
        pullHash: other,
        mergeHash: sha
      }
    };
    const entries = sourceCheckouts({ ...build, actions: [gitAction, pr] });
    expect(entries[1]).toMatchObject({
      label: "Pull request #12 source",
      ref: "patch",
      revision: other,
      repository: "github.com/fork/project"
    });
    const ambiguous = sourceCheckouts({
      ...build,
      actions: [
        gitAction,
        { ...gitAction, remoteUrls: ["https://elsewhere.example/team/project"] },
        pr
      ]
    });
    for (const merged of [
      reconcileCheckouts(entries, ambiguous),
      reconcileCheckouts(ambiguous, entries)
    ]) {
      const sources = merged.sources.filter((row) => row.label.endsWith(" source"));
      expect(sources).toHaveLength(1);
      expect(sources[0].repository).toBeUndefined();
    }
    expect(entries[2]).toMatchObject({ label: "Pull request #12 merge", revision: sha });
    expect(
      sourceCheckouts({ ...build, actions: [gitAction, gitAction, pr] })[2].repository
    ).toBeUndefined();
    expect(
      sourceCheckouts({
        ...build,
        actions: [gitAction, { ...pr, revision: { ...pr.revision, mergeHash: other } }]
      })[1].repository
    ).toBeUndefined();
  });

  it("keeps malformed and conflicting remotes unverified and limits provider URLs", () => {
    for (const remote of [
      "file:///user/secret",
      "https://github.com/team/project?token=secret",
      "command:test(secret)",
      "https://github.com/fork/project"
    ]) {
      const rows = sourceCheckouts({
        ...build,
        actions: [null, { ...gitAction, remoteUrls: [remote, ...gitAction.remoteUrls] }]
      });
      expect(rows[0].repository).toBeUndefined();
      expect(JSON.stringify(rows)).not.toContain("secret");
    }
    expect(commitWebUrl("github.com/team/project", sha.slice(0, 7))).toBeUndefined();
    expect(commitWebUrl("github.com.evil/team/project", sha)).toBeUndefined();
    expect(commitWebUrl("github.com/../project", sha)).toBeUndefined();
    expect(commitWebUrl("bitbucket.org/team/project", sha)).toBe(
      `https://bitbucket.org/team/project/commits/${sha}`
    );
    expect(commitWebUrl("gitlab.com/group/team/project", sha)).toBe(
      `https://gitlab.com/group/team/project/-/commit/${sha}`
    );
  });

  it("keeps unassigned commits separate across checkouts while suppressing mirrored sets", () => {
    const set = (path: string) => ({
      items: [{ commitId: sha, msg: "common", affectedPaths: [path] }]
    });
    const result = buildChangelog({
      ...build,
      changeSet: set("a"),
      changeSets: [set("a"), set("b")]
    });
    expect(result.entries.map((row) => row.files)).toEqual([["a"], ["b"]]);
  });

  it("deduplicates mirrored commits within a repository and preserves ambiguous or missing IDs", () => {
    const entry = { commitId: sha, msg: "one" };
    const first = { repositoryUrl: gitAction.remoteUrls[0], items: [entry] };
    const result = buildChangelog({
      ...build,
      changeSet: first,
      changeSets: [
        first,
        {
          repositoryUrl: "https://github.com/fork/project",
          items: [
            entry,
            { msg: "same" },
            { msg: "same" },
            { ...entry, remoteUrls: gitAction.remoteUrls }
          ]
        }
      ]
    });
    expect(result.entries).toHaveLength(5);
    expect(result.entries.map((change) => change.repository)).toEqual([
      app,
      "github.com/fork/project",
      "github.com/fork/project",
      "github.com/fork/project",
      undefined
    ]);
  });
});

describe("Complete changelog", () => {
  it("matches a checkout summary by subject while retaining the multiline comment", () => {
    const item = { commitId: sha, msg: "subject", author: { fullName: "Jane" } };
    const comment = "subject\nbody";
    const detailed = { repositoryUrl: gitAction.remoteUrls[0], items: [{ ...item, comment }] };
    const result = buildChangelog(
      { ...build, changeSet: detailed },
      { ...build, changeSet: { items: [item] } },
      undefined,
      sourceCheckouts({ ...build, actions: [gitAction] })
    );
    expect(result).toMatchObject({
      partial: false,
      entries: [{ repository: app, message: comment }]
    });
  });

  it("preserves ID-less occurrences as a group on a less detailed summary", () => {
    const brief = { msg: "subject", author: { fullName: "Jane" } };
    const rich = ["one", "two"].map((name) => ({
      ...brief,
      comment: `subject\n${name}`,
      affectedPaths: [name]
    }));
    const previous = buildChangelog({ ...build, changeSet: { items: rich } });
    for (const less of [
      rich.map(({ comment }) => ({ ...brief, comment })),
      rich.map(({ affectedPaths }) => ({ ...brief, affectedPaths }))
    ]) {
      const earlier = buildChangelog({ ...build, changeSet: { items: less } });
      const enriched = buildChangelog({ ...build, changeSet: { items: rich } }, undefined, earlier);
      expect(enriched.entries).toEqual(previous.entries);
      expect(enriched.partial).toBe(false);
    }
    const first = buildChangelog({ ...build, changeSet: { items: [rich[0]], truncated: true } });
    const second = buildChangelog(
      { ...build, changeSet: { items: [{ ...brief, comment: rich[1].comment }], truncated: true } },
      undefined,
      first
    );
    expect(second.entries).toHaveLength(2);
    expect(second.entries[0].files).toBeUndefined();
    expect(second.entries[1]).toEqual(first.entries[0]);
    for (const items of [[brief, brief], [brief]]) {
      const result = buildChangelog({ ...build, changeSet: { items } }, undefined, previous);
      expect(result.entries).toEqual(previous.entries);
    }
    for (const second of [
      rich[1],
      { ...brief, comment: rich[1].comment },
      { ...brief, affectedPaths: ["two"] }
    ]) {
      const partial = buildChangelog(
        { ...build, changeSet: { items: [second], truncated: true } },
        undefined,
        previous
      );
      expect(partial.entries).toEqual([...previous.entries].reverse());
      expect(partial.partial).toBe(true);
    }
  });
  it.each([true, false])(
    "keeps continuation pages and ID-less occurrences searchable when refresh truncation is flagged %s",
    async (truncated) => {
      const items = Array.from({ length: 751 }, (_, i) =>
        i > 748 ? { msg: "repeat" } : { msg: `change-${i}`, commitId: String(i) }
      );
      const make = (count: number, truncated = false) => ({
        ...build,
        changeSets: [
          { items: items.slice(0, count), truncated, repositoryUrl: "https://github.com/org/app" }
        ]
      });
      const read = vi
        .fn()
        .mockResolvedValueOnce(make(751))
        .mockResolvedValueOnce(make(truncated ? 500 : 200, truncated))
        .mockResolvedValue(make(751));
      const { send } = inspect(make(101), read);
      expect((await send({ kind: "load" })).total).toBe(751);
      expect(await send({ kind: "load", refresh: true, query: "repeat" })).toMatchObject({
        status: "partial",
        total: 751,
        matched: 2
      });
      expect(await send({ kind: "load", query: "change-742" })).toMatchObject({ matched: 1 });
      expect(await send({ kind: "load", refresh: true })).toMatchObject({
        status: "available",
        total: 751
      });
    }
  );
  it("pages and searches beyond Overview without reloading or overposting, and expands affected files and full messages", async () => {
    const items = Array.from({ length: 751 }, (_, i) => ({
      commitId: i.toString(16).padStart(40, "0"),
      msg: `Commit ${i}`,
      author: { fullName: i === 750 ? "Ada" : "Sam" }
    }));
    const details = { ...build, changeSets: [{ items }] };
    const rich = {
      ...build,
      changeSets: [
        {
          items: items.map((item, i) =>
            i !== 750
              ? item
              : {
                  ...item,
                  comment: `${"a".repeat(9000)}release`,
                  paths: [{ file: "<script>", editType: "add" }],
                  affectedPaths: ["<script>", ...Array.from({ length: 35 }, (_, n) => `file-${n}`)]
                }
          )
        }
      ]
    };
    const { send, read } = inspect(
      details,
      vi.fn(async () => rich)
    );
    const preview = changesPreview(details);
    expect(preview.items).toHaveLength(20);
    expect(preview.overflow).toBe(731);
    const model = await send({ kind: "load" });
    expect(model).toMatchObject({ total: 751, status: "available", matched: 751, page: 0 });
    expect(model.rows).toHaveLength(25);
    expect((await send({ kind: "load", page: 30 })).rows[0].author).toBe("Ada");
    for (const query of ["aDa", "Release", "002ee"]) {
      const match = await send({ kind: "load", query });
      expect(match.matched).toBe(1);
      expect(match.rows[0].fileCount).toBe(36);
      expect(JSON.stringify(match).length).toBeLessThan(1200);
      const targetId = match.rows[0].targetId;
      const first = await send({ kind: "expand", targetId, chunk: 0 });
      expect(first.expanded?.files).toHaveLength(25);
      expect(first.expanded?.files[0]).toBe("add  <script>");
      const second = await send({ kind: "expand", targetId, chunk: 1 });
      expect(second.expanded?.files).toHaveLength(11);
      expect(second.expanded?.message).toContain("release");
      const html = renderToStaticMarkup(
        createElement(Changes, {
          model: first,
          loading: false,
          active: true,
          request: vi.fn(),
          runAction: vi.fn(),
          actions: []
        })
      );
      expect(html).toContain("Refresh changes");
      expect(html).toContain("Search changelog");
      expect(html).toContain("&lt;script&gt;");
      expect(html).toContain("Next commit details page");
    }
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("retains unmatched checkout summaries alongside additional commits and files", async () => {
    const a = gitAction.remoteUrls[0];
    const b = "https://github.com/fork/project";
    const entries = (count: number) =>
      Array.from({ length: count }, (_, i) => ({ commitId: String(i), msg: `commit ${i}` }));
    const details = {
      ...build,
      changeSets: [
        { repositoryUrl: a, items: entries(101) },
        { repositoryUrl: b, items: entries(10) }
      ]
    };
    const { send } = inspect(
      details,
      vi.fn(async () => ({
        ...build,
        changeSets: [
          {
            repositoryUrl: a,
            items: entries(150).map((item) => ({ ...item, affectedPaths: ["a"] }))
          }
        ]
      }))
    );
    const model = await send({ kind: "load" });
    expect(model).toMatchObject({ status: "partial", total: 160 });
    expect(model.rows[0].fileCount).toBe(1);
    const last = await send({ kind: "load", page: 6 });
    expect(last.rows.map((row) => row.repository)).toEqual(
      Array(10).fill("github.com/fork/project")
    );
  });
  it("reports omitted, empty, malformed, and truncated changelogs independently", async () => {
    const empty = inspect({ ...build, changeSets: [] });
    expect((await empty.send({ kind: "load" })).status).toBe("empty");
    expect(empty.read).not.toHaveBeenCalled();
    const missing = inspect(build);
    expect((await missing.send({ kind: "load" })).status).toBe("unavailable");
    const partial = inspect({ ...build, changeSet: { truncated: true, items: [{ msg: "ok" }] } });
    expect((await partial.send({ kind: "load" })).status).toBe("partial");
    const invalid = inspect({
      ...build,
      changeSets: [null, { items: [null, {}, { id: 1 }] }]
    } as unknown as JenkinsBuildDetails);
    expect((await invalid.send({ kind: "load" })).status).toBe("partial");
  });

  it("retains basic changes on permission errors and disregards aborted requests", async () => {
    const details = { ...build, changeSet: { items: [{ commitId: sha, msg: "Summary" }] } };
    const read = vi.fn(async (): Promise<JenkinsBuildDetails> => {
      throw new Error("403 secret");
    });
    const { send, controller } = inspect(details, read);
    const model = await send({ kind: "load" });
    expect(model.status).toBe("partial");
    expect(model.rows[0].message).toBe("Summary");
    expect(model.warning).not.toContain("secret");
    controller.abort();
    await expect(send({ kind: "load", refresh: true })).rejects.toMatchObject({
      name: "AbortError"
    });
  });

  it("validates actions, page requests and messages", () => {
    for (const invalid of [
      null,
      {},
      { kind: "action", action: "read", targetId: randomUUID() },
      { kind: "action", targetId: "https://evil", action: "web" },
      { kind: "expand", targetId: randomUUID(), chunk: -1 },
      { kind: "load", query: "a".repeat(257) },
      { kind: "load", page: 0.1 },
      { kind: "load", sourcePage: -1 },
      { kind: "action", action: "copy", targetId: randomUUID(), url: "https://evil" },
      { kind: "load", path: "../unsafe" }
    ]) {
      expect(isChangesRequest(invalid)).toBe(false);
      expect(isChangesModel(invalid)).toBe(false);
    }
  });
});
