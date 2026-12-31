import { fullGitRevision } from "../jenkins/JenkinsRevisionEvidence";
import { compareTrees } from "./GitComparisonFiles";
import type { GitCommit, GitComparison } from "./GitComparisonTypes";
import { LIMITS } from "./GitLimits";
import { type GitReader, LocalGitError } from "./LocalGit";

const MAX_MESSAGE = 8192;
const MAX_AUTHOR = 256;

export function safeMetadata(text: string) {
  // SCP accepts even a bare host:project. Treat colon-delimited tokens
  // conservatively, including IPv6, and check for attached path arguments.
  return text.replace(/\S+/g, (token) => {
    if (/.:./.test(token)) return "[redacted URL]";
    if (/(?:^|[^\w.-]|-[a-z]+)\/|\\/i.test(token)) return "[redacted path]";
    return token;
  });
}

function invalidHistory(): never {
  throw new LocalGitError("unavailable", "Git returned incomplete or invalid commit history.");
}

function parseHistory(data: string, count: number, hashLength: number): GitCommit[] {
  const records = data.split("\0", count * 4 + 2);
  if (records.length !== count * 4 + 1 || records.pop() !== "") invalidHistory();
  const commits: GitCommit[] = [];
  for (let i = 0; i < records.length; i += 4) {
    const sha = fullGitRevision(records[i]);
    const seconds = records[i + 2];
    const timestamp = Number(seconds) * 1000;
    if (
      !sha ||
      sha.length !== hashLength ||
      !/^\d+$/.test(seconds) ||
      !Number.isFinite(new Date(timestamp).getTime())
    )
      invalidHistory();
    const author = safeMetadata(records[i + 1]);
    const message = safeMetadata(records[i + 3]).trimEnd();
    commits.push({
      sha,
      author: author.slice(0, MAX_AUTHOR),
      timestamp,
      message: message.slice(0, MAX_MESSAGE),
      ...((message.length > MAX_MESSAGE || author.length > MAX_AUTHOR) && { truncated: true })
    });
  }
  return commits;
}

async function compareHistory(
  reader: GitReader,
  baseline: string,
  target: string,
  verified: Pick<GitComparison, "ancestor" | "commitCount">
) {
  // A shallow boundary can both hide ancestors and make a shared commit appear new.
  // File differences are independent of the reachability walk.
  const shallow = (await reader.read("rev-parse", "--is-shallow-repository")).trim();
  if (shallow === "true")
    throw new LocalGitError(
      "unavailable",
      "This checkout is shallow. Open a complete clone to verify commit history and ancestry."
    );
  if (shallow !== "false") invalidHistory();
  verified.ancestor = await reader.isAncestor(baseline, target);
  const range = `${baseline}..${target}`;
  const count = (await reader.read("rev-list", "--count", range, "--")).trim();
  const commitCount = Number(count);
  if (!/^\d+$/.test(count) || !Number.isSafeInteger(commitCount)) invalidHistory();
  verified.commitCount = commitCount;
  const commits = commitCount
    ? parseHistory(
        await reader.read(
          "log",
          "--no-show-signature",
          "--no-notes",
          "--no-color",
          "--no-ext-diff",
          "--no-textconv",
          "--no-patch",
          "--no-mailmap",
          "--encoding=UTF-8",
          `--max-count=${LIMITS.commits}`,
          "-z",
          "--format=%H%x00%an%x00%at%x00%B",
          range,
          "--"
        ),
        Math.min(commitCount, LIMITS.commits),
        target.length
      )
    : [];
  return { commits, commitCount };
}

function failure(error: unknown) {
  return error instanceof LocalGitError
    ? error
    : new LocalGitError("unavailable", "Git returned unsupported comparison data.");
}

export async function compareRevisions(
  reader: GitReader,
  baseline: string,
  target: string
): Promise<GitComparison> {
  const from = fullGitRevision(baseline);
  const to = fullGitRevision(target);
  if (!from || !to || from.length !== to.length)
    throw new LocalGitError("unavailable", "Invalid Git revisions.");
  await reader.verify(from);
  if (from === to)
    return {
      commits: [],
      files: [],
      ancestor: true,
      commitCount: 0,
      fileCount: 0,
      additions: 0,
      deletions: 0,
      notices: []
    };
  await reader.verify(to);

  // Only two concurrent reads. One failed walk must not discard the other result.
  const verified: Pick<GitComparison, "ancestor" | "commitCount"> = {};
  const [history, trees] = await Promise.allSettled([
    compareHistory(reader, from, to, verified),
    compareTrees(reader, from, to)
  ]);
  reader.check();
  if (
    history.status === "rejected" &&
    trees.status === "rejected" &&
    verified.commitCount === undefined
  ) {
    const fileError = failure(trees.reason);
    throw fileError.code === "unavailable" ? failure(history.reason) : fileError;
  }
  const result: GitComparison =
    trees.status === "fulfilled"
      ? { ...trees.value, commits: [] }
      : {
          files: [],
          commits: [],
          notices: [`Changed files unavailable. ${failure(trees.reason).message}`]
        };
  Object.assign(result, verified);
  if (history.status === "rejected") {
    const label = verified.commitCount === undefined ? "Commits" : "Commit details";
    result.notices.push(`${label} unavailable. ${failure(history.reason).message}`);
  } else {
    Object.assign(result, history.value);
    addHistoryNotices(result.notices, history.value);
  }
  return result;
}

function addHistoryNotices(notices: string[], history: Awaited<ReturnType<typeof compareHistory>>) {
  const { commits, commitCount } = history;
  if (commitCount > commits.length)
    notices.push(
      `Showing the first ${commits.length} of ${commitCount} commits. Search covers the displayed commits.`
    );
  if (commits.some((commit) => commit.truncated))
    notices.push("Some long commit messages or author names were truncated.");
}
