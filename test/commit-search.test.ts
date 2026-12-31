import { describe, expect, it, vi } from "vitest";
import { matchCommit } from "../src/commitSearch/CommitEvidence";
import {
  type CommitSearchRequest,
  normalizeCommitQuery,
  searchCommits
} from "../src/commitSearch/CommitSearch";
import { HistoryService } from "../src/history/HistoryService";
import type { JenkinsDataService } from "../src/jenkins/JenkinsDataService";
import type { JenkinsBuild } from "../src/jenkins/types";

const environment = {
  scope: "global" as const,
  environmentId: "one",
  url: "https://ci.example/jenkins/"
};
const folder = `${environment.url}job/team/`;
const job = `${folder}job/main/`;
const head = `abcd123${"1".repeat(33)}`;
const other = `abcd123${"2".repeat(33)}`;
const merge = "e".repeat(40);
const remote = "git@github.com:team/demo.git";
const checkout = (sha: string, repo = remote) => ({
  lastBuiltRevision: { SHA1: sha },
  remoteUrls: [repo]
});
const run = (number: number, sha = head, url = job): JenkinsBuild => ({
  number,
  url: `${url + number}/`,
  actions: [checkout(sha)]
});
const pull = {
  _class: "jenkins.scm.api.SCMRevisionAction",
  revision: {
    _class: "org.jenkinsci.plugins.github_branch_source.PullRequestSCMRevision",
    pullHash: head,
    mergeHash: merge,
    head: { sourceOwner: "fork", sourceRepo: "demo", checkoutStrategy: "MERGE" }
  }
};
const limits = { maxJobs: 50, maxBuildsPerJob: 500, maxRequests: 100, timeoutSeconds: 60 };
const input: CommitSearchRequest = {
  scope: { kind: "job", url: job },
  environment,
  limits,
  sha: head,
  signal: new AbortController().signal
};
type Data = Parameters<typeof searchCommits>[1]["data"];

function fixture(builds: Data["getBuildsForJob"], extra?: Partial<Data>) {
  const data: Data = {
    getBuildsForJob: vi.fn<Data["getBuildsForJob"]>((...args) => {
      args[3]?.beforeRequest?.();
      return builds(...args);
    }),

    async *iterateJobsForEnvironment() {
      yield [];
    },
    ...extra,
    getJobsForFolder: async (...args) => {
      args[2]?.beforeRequest?.();
      return extra?.getJobsForFolder?.(...args) ?? [];
    }
  };
  return { data, history: new HistoryService(data as JenkinsDataService) };
}

describe("Git revision search evidence", () => {
  it.each(["", "abcdef", "aaaaaa-", "z".repeat(40), "a".repeat(65)])(
    "rejects invalid queries %s",
    (query) => {
      expect(normalizeCommitQuery(query)).toBeUndefined();
    }
  );
  it("accepts full and abbreviated IDs and requires full revision evidence", () => {
    expect(normalizeCommitQuery(" ABCD123 ")).toBe("abcd123");
    for (const sha of [head, "f".repeat(64)]) {
      for (const prefix of [sha, sha.slice(0, 7)])
        expect(matchCommit(run(7, sha), prefix).evidence).toMatchObject([
          { kind: "checkout", sha, repository: "github.com/team/demo", verified: true }
        ]);
    }
    expect(matchCommit(run(7, "abcd123"), "abcd123")).toMatchObject({
      incomplete: true,
      evidence: []
    });
    expect(matchCommit(run(7), other).evidence).toEqual([]);
  });
  it("preserves ambiguous, conflicting and missing repositories as unverified", () => {
    for (const actions of [
      [checkout(head), checkout(other)],
      [checkout(head), checkout(head, "https://github.com/fork/demo")],
      [{ ...checkout(head), remoteUrls: [remote, "https://github.com/fork/demo"] }],
      [{ lastBuiltRevision: { SHA1: head } }]
    ]) {
      const { evidence } = matchCommit({ ...run(7), actions }, head);
      expect(evidence.length).toBeGreaterThan(0);
      expect(evidence.every((entry) => !entry.verified)).toBe(true);
    }
  });
  it("corroborates fork PR source independently from the tested merge", () => {
    const build = { ...run(7), actions: [checkout(merge), pull] };
    expect(matchCommit(build, head).evidence).toMatchObject([
      {
        kind: "prSource",
        sha: head,
        verified: true,
        repository: "github.com/fork/demo",
        testedSha: merge
      }
    ]);
    expect(matchCommit(build, merge).evidence).toMatchObject([
      { kind: "testedMerge", sha: merge, verified: true, repository: "github.com/team/demo" }
    ]);
    for (const revision of [
      { ...pull.revision, mergeHash: other },
      { ...pull.revision, head: {} },
      { ...pull.revision, mergeHash: undefined }
    ]) {
      const evidence = matchCommit(
        { ...run(7), actions: [checkout(merge), { ...pull, revision }] },
        head
      ).evidence;
      expect(evidence).toMatchObject([{ kind: "prSource", verified: false }]);
    }
  });
  it("distinguishes changelog membership and rejects sentinel matches beyond the changelog limit", () => {
    const changeSet = { items: [{ commitId: head }] };
    const found = matchCommit({ ...run(7, merge), changeSet, changeSets: [changeSet] }, head);
    expect(found.evidence).toMatchObject([{ kind: "changelog", verified: false }]);
    const large = { items: [...Array(100).fill({ commitId: other }), { commitId: head }] };
    expect(matchCommit({ ...run(7, merge), changeSet: large }, head)).toMatchObject({
      evidence: [],
      truncated: true
    });
    expect(
      matchCommit(
        { ...run(7, merge), changeSets: [...Array(10).fill({ items: [] }), changeSet] },
        head
      )
    ).toMatchObject({ evidence: [], truncated: true });
  });
});

describe("bounded Git commit search", () => {
  it("uses strict, cancellable allBuilds pages beyond 100, deduplicates and publishes progressively", async () => {
    const deps = fixture(async (_, __, limit, options) =>
      options?.offset
        ? [run(2), run(1)]
        : Array.from({ length: limit }, (_, i) => run(101 - i, i === 99 ? head : other))
    );
    const progress: number[] = [];
    const output = await searchCommits(
      { ...input, limits: { ...limits, maxBuildsPerJob: 105 } },
      deps,
      (p) => progress.push(p.matches.length)
    );
    expect(output).toMatchObject({ requests: 2, jobs: 1, builds: 101 });
    expect(output.matches.map((match) => match.build.number)).toEqual([2, 1]);
    expect(output.matches[0].build).not.toHaveProperty("actions");
    expect(progress).toEqual([1, 2]);
    expect(deps.data.getBuildsForJob).toHaveBeenNthCalledWith(
      2,
      environment,
      job,
      5,
      expect.objectContaining({
        offset: 100,
        detailLevel: "commitSearch",
        requireHistoryPage: true,
        signal: expect.any(AbortSignal)
      })
    );
  });
  it("reports full SHA prefix collisions and repository ambiguity without picking a winner", async () => {
    const second = { ...run(7), actions: [checkout(head, "https://github.com/fork/demo")] };
    const deps = fixture(async () => [run(9), run(8, other), second]);
    const output = await searchCommits(
      { ...input, sha: "ABCD123", repositories: ["github.com/fork/demo"] },
      deps
    );
    expect(output.ambiguousPrefixes).toEqual([head, other]);
    expect(output.ambiguousRepositories).toEqual(["github.com/team/demo", "github.com/fork/demo"]);
    expect(output.matches[0].build.number).toBe(7);
    expect(output.matches).toHaveLength(3);
  });
  it("searches the preferred branch before applying the job limit and excludes unrelated children", async () => {
    const deps = fixture(async () => [run(1)], {
      getJobsForFolder: async () => [
        { kind: "job", name: "outside", url: `${environment.url}job/outside/` },
        { kind: "pipeline", name: "test", url: `${folder}job/test/` },
        { kind: "pipeline", name: "main", url: job }
      ]
    });
    const output = await searchCommits(
      {
        ...input,
        scope: { kind: "multibranch", url: folder, preferredJobUrl: job },
        limits: { ...limits, maxJobs: 1 }
      },
      deps
    );
    expect(output).toMatchObject({
      requests: 2,
      jobs: 1,
      builds: 1,
      matches: [{ branch: "main", jobName: "team / main" }]
    });
    expect(output.issues).toContain("Job limit reached.");
  });
  it("shares a request budget with index retries, scanning across jobs before requesting second pages", async () => {
    const deps = fixture(
      async (_, url, limit) => Array.from({ length: limit }, (_, i) => run(100 - i, other, url)),
      {
        async *iterateJobsForEnvironment(_, options) {
          options?.reserveRequest?.();
          options?.reserveRequest?.();
          options?.onFolderError?.(new Error("secret"));
          yield ["a", "a", "b"].map((name) => ({
            name,
            kind: "pipeline" as const,
            url: `${folder}job/${name}/`,
            path: [],
            fullName: name
          }));
        }
      }
    );
    const output = await searchCommits(
      { ...input, scope: { kind: "environment" }, limits: { ...limits, maxRequests: 4 } },
      deps
    );
    expect(output).toMatchObject({ jobs: 2, builds: 200, requests: 4 });
    expect(output.issues).toEqual([
      "Some folders could not be searched.",
      "Request limit reached."
    ]);
    expect(deps.data.getBuildsForJob).toHaveBeenCalledTimes(2);
  });
  it("retains good results alongside partial failures and unavailable evidence", async () => {
    const deps = fixture(
      async (_, url) => {
        if (url !== job) throw new Error("secret");
        return [run(9), { ...run(8), actions: [] }, run(7, head, `${environment.url}job/outside/`)];
      },
      {
        getJobsForFolder: async () => [
          { kind: "job", name: "main", url: job },
          { kind: "job", name: "bad", url: `${folder}job/bad/` }
        ]
      }
    );
    const output = await searchCommits(
      { ...input, scope: { kind: "multibranch", url: folder } },
      deps
    );
    expect(output.matches).toHaveLength(1);
    expect(output.issues.join(" ")).toMatch(/mismatched.*Missing.*unavailable/);
    expect(JSON.stringify(output)).not.toContain("secret");
  });
  it("does not attribute non-Git revisions or discard changelog ambiguity", () => {
    const change = { items: [{ commitId: head }] };
    expect(
      matchCommit({ ...run(1), actions: [], changeSet: { kind: "hg", ...change } }, head).evidence
    ).toEqual([]);
    const ambiguous = { ...change, remoteUrls: [remote, "https://example.org/other/project.git"] };
    for (const sets of [
      [change, ambiguous],
      [ambiguous, change]
    ]) {
      expect(
        matchCommit({ ...run(1), actions: [], changeSets: sets }, head).evidence
      ).toMatchObject([{ kind: "changelog", ambiguous: true }]);
    }
  });
  it.each(["timestamp", "queueId"])(
    "withdraws conflicting %s identities from later snapshots",
    async (field) => {
      const deps = fixture(async (_, __, ___, options) =>
        options?.offset
          ? [{ ...run(101), [field]: 88 }]
          : Array.from({ length: 100 }, (_, i) => ({
              ...run(101 - i, i ? merge : head),
              [field]: 77
            }))
      );
      const sizes: number[] = [];
      const output = await searchCommits(input, deps, (p) => sizes.push(p.matches.length));
      expect(sizes).toEqual([1, 0]);
      expect(output.issues.join()).toContain("conflicting build identities");
    }
  );
  it.each(["same", "different", "later match"])(
    "merges run identity on overlapping history pages with %s revision evidence",
    async (mode) => {
      const deps = fixture(async (_, __, ___, options) =>
        options?.offset
          ? [{ ...run(101, mode === "different" ? other : head), queueId: 22 }]
          : Array.from({ length: 100 }, (_, i) => ({
              ...run(101 - i, i || mode === "later match" ? other : head),
              timestamp: 99
            }))
      );
      const snapshots: JenkinsBuild[] = [];
      const output = await searchCommits(input, deps, (p) => {
        if (p.matches.length) snapshots.push(p.matches[0].build);
      });
      if (mode !== "later match") expect(snapshots[0].queueId).toBeUndefined();
      expect(output.matches[0].build).toMatchObject({ timestamp: 99, queueId: 22 });
      expect(output.matches[0].evidence[0].verified).toBe(mode === "same");
    }
  );

  it("downgrades a checkout contradicted by later revision evidence for the same run", async () => {
    const deps = fixture(async (_, __, ___, options) =>
      options?.offset
        ? [{ ...run(101), actions: [checkout(head), checkout(other)] }]
        : Array.from({ length: 100 }, (_, i) => run(101 - i, i ? other : head))
    );
    const proofs: boolean[] = [];
    const output = await searchCommits(input, deps, (p) =>
      proofs.push(p.matches[0].evidence[0].verified)
    );
    expect(proofs).toEqual([true, false]);
    expect(output.matches[0].evidence[0].ambiguous).toBe(true);
  });
  it("never verifies a revision absent from the earlier overlapping page", async () => {
    const deps = fixture(async (_, __, ___, options) =>
      options?.offset ? [run(101)] : Array.from({ length: 100 }, (_, i) => run(101 - i, other))
    );
    const output = await searchCommits(input, deps);
    expect(output.matches[0].evidence[0]).toMatchObject({ ambiguous: true, verified: false });
  });
  it("searches direct branch jobs when Jenkins omits class metadata", async () => {
    const deps = fixture(async () => [run(7)], {
      getJobsForFolder: async () => [{ kind: "unknown", name: "main", url: job }]
    });
    const output = await searchCommits(
      { ...input, scope: { kind: "multibranch", url: folder } },
      deps
    );
    expect(output.matches[0].branch).toBe("main");
  });
  it.each([true, false])(
    "withdraws overlapping identity conflicts even with a malformed status (first=%s)",
    async (first) => {
      const malformed = { result: {} as string };
      const deps = fixture(async (_, __, ___, options) =>
        options?.offset
          ? [{ ...run(101), queueId: 999, ...(!first && malformed) }]
          : Array.from({ length: 100 }, (_, i) => ({
              ...run(101 - i, i ? merge : head),
              queueId: 2,
              ...(!i && first && malformed)
            }))
      );
      const result = await searchCommits(input, deps);
      expect(result.matches).toEqual([]);
      expect(result.issues.join()).toContain("conflicting build identities");
      expect(result.issues.join()).toContain("malformed");
    }
  );

  it("isolates malformed status records from progressive results", async () => {
    const output = await searchCommits(
      input,
      fixture(async () => [{ ...run(11), result: {} as string }, run(10)])
    );
    expect(output.matches.map((m) => m.build.number)).toEqual([10]);
    expect(output.issues.join()).toContain("malformed");
  });
  it("charges manual job discovery to the same request limit", async () => {
    const deps = fixture(async () => [run(1)]);
    const output = await searchCommits(
      { ...input, discoveryRequests: 1, limits: { ...limits, maxRequests: 1 } },
      deps
    );
    expect(output.requests).toEqual(1);
    expect(output.issues).toContain("Request limit reached.");
    expect(deps.data.getBuildsForJob).not.toHaveBeenCalled();
  });
  it("reports exhausted history limits", async () => {
    const output = await searchCommits(
      { ...input, limits: { ...limits, maxBuildsPerJob: 1 } },
      fixture(async () => [run(1)])
    );
    expect(output.issues.join(" ")).toMatch(/Build limit/);
  });
  it("stops at cancellation and preserves previously published rows", async () => {
    const controller = new AbortController();
    const deps = fixture(async (_, __, limit) =>
      Array.from({ length: limit }, (_, i) => run(100 - i))
    );
    const output = await searchCommits({ ...input, signal: controller.signal }, deps, () =>
      controller.abort()
    );
    expect(output).toMatchObject({ requests: 1, builds: 100, cancelled: true });
    expect(output.matches).toHaveLength(100);
    expect(deps.data.getBuildsForJob).toHaveBeenCalledTimes(1);
  });
  it("drops in-flight results when the shared history generation changes", async () => {
    const deps = fixture(async () => {
      deps.history.invalidate();
      return [run(1)];
    });
    const output = await searchCommits(input, deps);
    expect(output.matches).toHaveLength(0);
    expect(output.issues.join(" ")).toMatch(/environment changed/);
  });
  it("aborts in-flight reads when the time budget expires", async () => {
    vi.useFakeTimers();
    try {
      const deps = fixture(
        async (_, __, ___, options) =>
          new Promise((_, reject) =>
            options?.signal?.addEventListener("abort", () => reject(new Error("aborted")))
          )
      );
      const pending = searchCommits(input, deps);
      await vi.advanceTimersByTimeAsync(60000);
      const output = await pending;
      expect(output).toMatchObject({
        matches: [],
        cancelled: false,
        issues: ["Time limit reached."]
      });
    } finally {
      vi.useRealTimers();
    }
  });
});
