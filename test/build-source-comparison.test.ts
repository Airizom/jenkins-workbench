import { describe, expect, it } from "vitest";
import { sourceCheckouts } from "../src/jenkins/changesets/BuildSource";
import {
  captureSource,
  pairSources,
  supplementSource
} from "../src/jenkins/changesets/BuildSourceComparison";
import type { JenkinsBuildDetails } from "../src/jenkins/types";

const app = "github.com/team/app";
const origin = "git@github.com:Team/App.git";
const library = "ssh://git@git.example:2222/team/Library.git";
const base = "a".repeat(40);
const merge = "b".repeat(40);
const pull = "c".repeat(40);
const scm = { _class: "jenkins.scm.api.SCMRevisionAction" };
const revision = {
  _class: "org.jenkinsci.plugins.github_branch_source.PullRequestSCMRevision",
  head: { sourceOwner: "fork", sourceRepo: "app", checkoutStrategy: "MERGE" },
  mergeHash: merge,
  pullHash: pull
};
const checkout = (sha: string, ...remotes: string[]) => ({
  remoteUrls: remotes.length ? remotes : [origin],
  lastBuiltRevision: { SHA1: sha }
});
const details = (...actions: NonNullable<JenkinsBuildDetails["actions"]>): JenkinsBuildDetails => ({
  number: 7,
  url: "https://jenkins.test/job/branch/7/",
  actions
});
const baseline = captureSource(details(checkout(base)));
const compare = (...actions: NonNullable<JenkinsBuildDetails["actions"]>) =>
  pairSources(baseline, captureSource(details(...actions)));

describe("Build Compare checkout evidence", () => {
  it("keeps PR display rows separate from checkout identities and remote disputes", () => {
    const build = details(
      checkout(base, library),
      { ...scm, revision },
      checkout(pull, library, "https://github.com/fork/app"),
      checkout(merge)
    );
    expect(sourceCheckouts(build)).toMatchObject([
      { repository: "git.example:2222/team/Library", revision: base },
      { ambiguousRemote: true, revision: pull },
      { repository: app, revision: merge },
      { label: "Pull request source", revision: pull },
      { label: "Pull request merge", revision: merge }
    ]);
    const snapshot = captureSource(build);
    expect([...snapshot.checkouts]).toEqual([
      ["git.example:2222/team/Library", undefined],
      [app, { sha: merge, strategy: "MERGE", pull }]
    ]);
    expect(snapshot.notices).toEqual(["A checkout has ambiguous or malformed remotes."]);
  });

  it("matches normalized distinct repositories across jobs and retains only safe evidence", () => {
    const left = captureSource(
      details(
        checkout(base.toUpperCase(), origin, "https://user:secret@github.com/team/app"),
        checkout(base, library),
        checkout(base, "https://git.example:2222/team/library")
      )
    );
    const right = captureSource({
      ...details(
        checkout(merge),
        checkout(pull, library),
        checkout(merge, "https://github.com/fork/app")
      ),
      url: "https://jenkins.test/job/feature/20/",
      number: 20
    });
    const result = pairSources(left, right);
    expect(result.pairs).toEqual([
      { repository: app, baseline: base, target: merge },
      { repository: "git.example:2222/team/Library", baseline: base, target: pull }
    ]);
    expect(result.notices.join(" ")).toMatch(
      /library.*only in the baseline.*fork\/app.*only in the target/
    );
    expect(JSON.stringify([...left.checkouts, ...left.notices, result])).not.toContain("secret");
  });

  it("accepts duplicate equivalent evidence and correctly swaps identical and SHA-256 revisions", () => {
    const other = captureSource(details(checkout(base), checkout(base)));
    expect(pairSources(baseline, other).pairs).toEqual([
      { repository: app, baseline: base, target: base }
    ]);
    const first = captureSource(details(checkout("d".repeat(64))));
    const second = captureSource(details(checkout("e".repeat(64))));
    expect(pairSources(second, first).pairs[0]).toEqual({
      repository: app,
      baseline: "e".repeat(64),
      target: "d".repeat(64)
    });
    expect(pairSources(first, baseline).pairs).toEqual([]);
  });

  it("rejects changelog, branch, absent remote and short SHA guesses", () => {
    const snapshot = captureSource({
      ...details(
        null,
        { lastBuiltRevision: { SHA1: merge } },
        { remoteUrls: [origin], lastBuiltRevision: { branch: [{ name: "main", SHA1: merge }] } }
      ),
      changeSet: { items: [{ commitId: merge, repositoryUrl: origin }] }
    });
    expect(pairSources(baseline, snapshot).pairs).toEqual([]);
    for (const sha of ["", "HEAD", "--help", merge.slice(1), `${merge} `, "z".repeat(40)])
      expect(compare(checkout(sha)).pairs).toEqual([]);
    expect(compare().notices.join(" ")).toContain("did not report");
  });

  it("rejects a conflicting checkout without blocking independent repositories", () => {
    for (const invalid of [
      checkout(pull),
      checkout("short"),
      checkout(pull, origin, "https://github.com/fork/app"),
      checkout(merge, origin, "https://example/repo?token=secret")
    ]) {
      const result = pairSources(
        captureSource(details(checkout(base), checkout(base, library))),
        captureSource(details(checkout(merge), invalid, checkout(pull, library)))
      );
      expect(result.pairs).toEqual([
        { repository: "git.example:2222/team/Library", baseline: base, target: pull }
      ]);
      expect(result.notices.join(" ")).toContain("ambiguous");
      expect(JSON.stringify(result)).not.toContain("secret");
    }
  });

  it("requires a corroborated tested merge and never pairs the fork as a checkout", () => {
    const original = captureSource(details(checkout(merge), scm));
    expect(original.needsRevisions).toBe(true);
    expect(pairSources(baseline, original).pairs).toEqual([]);
    const enriched = supplementSource(original, details(checkout(merge), { ...scm, revision }));
    expect(pairSources(baseline, enriched).pairs).toEqual([
      { repository: app, baseline: base, target: merge, targetPull: pull }
    ]);
    expect(pairSources(enriched, baseline).pairs).toEqual([
      { repository: app, baseline: merge, target: base, baselinePull: pull }
    ]);
    expect(
      pairSources(captureSource(details(checkout(base, "https://github.com/fork/app"))), enriched)
        .pairs
    ).toEqual([]);
  });

  it("fails closed on omitted, contradictory or incomplete supplemental evidence", () => {
    const before = captureSource(details(checkout(merge), scm));
    for (const response of [
      details(checkout(merge)),
      details({ ...scm, revision }),
      details(checkout(base), { ...scm, revision: { ...revision, mergeHash: base } }),
      details(checkout(merge), { ...scm, revision: { ...revision, mergeHash: base } }),
      details(checkout(merge), { ...scm, revision: { ...revision, pullHash: "" } }),
      details(checkout(merge), { ...scm, revision: { ...revision, mergeHash: undefined } }),
      details(
        checkout(merge),
        { ...scm, revision },
        { ...scm, revision: { ...revision, pullHash: base } }
      )
    ])
      expect(pairSources(baseline, supplementSource(before, response)).pairs).toEqual([]);
  });

  it("keeps disputed checkout membership when associating a PR with a tested SHA", () => {
    const left = captureSource(details(checkout(base), checkout(base, library)));
    const claim = { ...scm, revision };
    const disputed = [checkout(merge), checkout(base)];
    const shared = checkout(merge, library);
    const independent = checkout(pull, library);
    expect(
      pairSources(left, captureSource(details(...disputed, independent, claim))).pairs
    ).toEqual([{ repository: "git.example:2222/team/Library", baseline: base, target: pull }]);
    expect(pairSources(left, captureSource(details(...disputed, shared, claim))).pairs).toEqual([]);
    const original = captureSource(details(...disputed, shared, scm));
    expect(
      pairSources(left, supplementSource(original, details(checkout(base), shared, claim))).pairs
    ).toEqual([]);
    expect(
      pairSources(
        left,
        captureSource(details({ lastBuiltRevision: { SHA1: merge } }, shared, claim))
      ).pairs
    ).toEqual([]);
  });

  it("uses direct HEAD checkouts and distinguishes conflicting head metadata", () => {
    const head = {
      ...scm,
      revision: { ...revision, head: { ...revision.head, checkoutStrategy: "HEAD" } }
    };
    expect(compare(checkout(pull), head).pairs).toEqual([
      { repository: app, baseline: base, target: pull }
    ]);
    expect(compare(checkout(merge), head).pairs).toEqual([]);
    expect(compare(checkout(merge), checkout(merge, library), { ...scm, revision }).pairs).toEqual(
      []
    );
    expect(
      compare(checkout(merge), checkout(base, library), { ...scm, revision }).pairs[0].targetPull
    ).toEqual(pull);
  });

  it("rejects conflicting strategies regardless of action order", () => {
    const head = {
      ...scm,
      revision: {
        ...revision,
        head: { ...revision.head, checkoutStrategy: "HEAD" },
        pullHash: merge
      }
    };
    for (const actions of [
      [head, { ...scm, revision }],
      [{ ...scm, revision }, head]
    ])
      expect(compare(checkout(merge), ...actions).pairs).toEqual([]);
  });
  it("preserves a second checkout when duplicate PR claims surround a conflict", () => {
    const a = { ...scm, revision };
    const b = { ...scm, revision: { ...revision, pullHash: base } };
    const left = captureSource(details(checkout(base), checkout(base, library)));
    for (const actions of [
      [a, b, a],
      [a, a, b],
      [b, a, a]
    ]) {
      const right = captureSource(details(checkout(merge), checkout(pull, library), ...actions));
      expect(pairSources(left, right).pairs).toEqual([
        { repository: "git.example:2222/team/Library", baseline: base, target: pull }
      ]);
    }
  });
  it("rejects incomplete or unrecognized PR revision projections", () => {
    const original = captureSource(details(checkout(merge), scm));
    for (const value of [
      {},
      { ...revision, _class: undefined, mergeHash: base },
      { ...revision, _class: "unknown.PrRevision" }
    ]) {
      const observed = supplementSource(
        original,
        details(checkout(merge), { ...scm, revision: value })
      );
      expect(pairSources(baseline, observed).pairs).toEqual([]);
    }
  });
  it("limits malformed action metadata without exposing its contents", () => {
    const malformed = details({ remoteUrls: "secret" } as unknown as ReturnType<typeof checkout>);
    for (const input of [malformed, details(...Array(257).fill(checkout(merge)))]) {
      const result = pairSources(baseline, captureSource(input));
      expect(result.pairs).toEqual([]);
      expect(result.notices.join(" ")).toContain("limits");
      expect(result.notices.join(" ")).not.toContain("secret");
    }
  });
});
