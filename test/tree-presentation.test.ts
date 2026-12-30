import assert from "node:assert/strict";
import { describe, it } from "vitest";
import { JenkinsRequestError } from "../src/jenkins/errors";
import type { JenkinsEnvironmentRef } from "../src/jenkins/JenkinsEnvironmentRef";
import { ArtifactTreeItem, BuildTreeItem } from "../src/tree/items/TreeBuildItems";
import { JenkinsFolderTreeItem } from "../src/tree/items/TreeJobItems";
import { PlaceholderTreeItem } from "../src/tree/items/TreePlaceholderItem";
import {
  ActivityFolderTreeItem,
  ActivityGroupTreeItem,
  BuildQueueFolderTreeItem,
  InstanceTreeItem,
  JobsFolderTreeItem,
  NodesFolderTreeItem,
  PinnedJobsFolderTreeItem
} from "../src/tree/items/TreeRootItems";
import { buildActivityViewModel } from "../src/tree/activity/ActivityViewModelBuilder";
import { describeTreeLoadError } from "../src/tree/TreeLoadErrors";
import {
  formatJobFilterDescription,
  formatTreeViewSummary
} from "../src/tree/TreeViewPresentation";

const environment: JenkinsEnvironmentRef = {
  environmentId: "env-1",
  scope: "workspace",
  url: "https://jenkins.example/"
};

describe("formatTreeViewSummary", () => {
  it("hides the banner and badge when nothing is happening", () => {
    assert.deepEqual(
      formatTreeViewSummary({ running: 0, queue: 0, watchErrors: 0, hasData: true }),
      { message: undefined, badge: undefined }
    );
  });

  it("badges running jobs and lists only non-zero counts", () => {
    assert.deepEqual(
      formatTreeViewSummary({ running: 2, queue: 0, watchErrors: 0, hasData: true }),
      { message: undefined, badge: { value: 2, tooltip: "2 running" } }
    );
  });

  it("keeps the badge meaning stable when watch errors appear", () => {
    const presentation = formatTreeViewSummary({
      running: 1,
      queue: 3,
      watchErrors: 1,
      hasData: true
    });
    assert.deepEqual(presentation.badge, { value: 1, tooltip: "1 running • 3 queued" });
    assert.equal(presentation.message, "Could not check 1 watched job. Retrying on the next poll.");
  });
});

describe("formatJobFilterDescription", () => {
  it("names the active filter and stays empty when unfiltered", () => {
    assert.equal(formatJobFilterDescription("all"), undefined);
    assert.equal(formatJobFilterDescription("failing"), "Filter: failing jobs");
    assert.equal(formatJobFilterDescription("running"), "Filter: running jobs");
  });
});

describe("describeTreeLoadError", () => {
  it("classifies authentication failures", () => {
    const presentation = describeTreeLoadError(new JenkinsRequestError("Unauthorized", 401));
    assert.equal(presentation.issue, "auth");
    assert.equal(presentation.message, "Unauthorized");
    assert.ok(presentation.hint);
    const anonymous = new JenkinsRequestError("Forbidden", 403, undefined, {
      "x-you-are-authenticated-as": "anonymous"
    });
    assert.equal(describeTreeLoadError(anonymous).issue, "auth");
  });

  it("treats a signed-in user's missing permission as an item-level failure", () => {
    const forbidden = new JenkinsRequestError("Forbidden", 403, undefined, {
      "x-you-are-authenticated-as": "alice"
    });
    assert.equal(describeTreeLoadError(forbidden).issue, undefined);
    assert.equal(describeTreeLoadError(new JenkinsRequestError("Forbidden", 403)).issue, undefined);
  });

  it("classifies connection failures as unreachable", () => {
    const refused = Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" });
    assert.equal(describeTreeLoadError(refused).issue, "unreachable");
  });

  it("does not flag the environment for one slow or reset request", () => {
    assert.equal(
      describeTreeLoadError(new JenkinsRequestError("Request timed out after 30000ms")).issue,
      undefined
    );
    const reset = Object.assign(new Error("socket hang up"), { code: "ECONNRESET" });
    assert.equal(describeTreeLoadError(reset).issue, undefined);
  });

  it("does not flag the whole environment for item-level failures", () => {
    assert.equal(describeTreeLoadError(new JenkinsRequestError("Not Found", 404)).issue, undefined);
    assert.equal(describeTreeLoadError("boom").message, "Unexpected error.");
  });
});

describe("root section items", () => {
  it("keeps labels plain and puts counts in descriptions", () => {
    const jobs = new JobsFolderTreeItem(environment, {
      total: 12,
      jobs: 5,
      pipelines: 4,
      failing: 1,
      folders: 3,
      running: 2,
      disabled: 0
    });
    const nodes = new NodesFolderTreeItem(environment, { total: 3, online: 3, offline: 0 });
    const queue = new BuildQueueFolderTreeItem(environment, { total: 0 });
    const pinned = new PinnedJobsFolderTreeItem(environment, 1);

    assert.equal(jobs.label, "Jobs");
    assert.equal(jobs.description, "12 items • 2 running");
    assert.equal(nodes.label, "Nodes");
    assert.equal(nodes.description, "3 online");
    assert.equal(queue.label, "Build Queue");
    assert.equal(queue.description, "Empty");
    assert.equal(pinned.description, "1 job");
    for (const row of [jobs, nodes, queue, pinned]) {
      assert.equal(row.accessibilityInformation?.label, `${row.label}, ${row.description}`);
    }
  });

  it("names filters before loading, then counts direct matches and retains overall totals", () => {
    const totals = {
      total: 8,
      jobs: 3,
      pipelines: 3,
      folders: 2,
      running: 0,
      failing: 1,
      disabled: 1
    };
    const filtered = new JobsFolderTreeItem(environment, totals, "failing");
    assert.equal(new JobsFolderTreeItem(environment, undefined, "running").description, "Running");
    assert.equal(filtered.description, "Failing • 1 match");
    assert.match(String(filtered.tooltip), /Total: 8/);
    assert.equal(
      new JobsFolderTreeItem(environment, totals, "running").description,
      "Running • 0 matches"
    );
  });

  it("keeps the highest priority group and partial scan warning in a busy summary", () => {
    const row = new ActivityFolderTreeItem(environment, {
      displayedTotal: 4,
      limit: 2,
      isTruncated: true,
      scanLimited: true,
      groups: [
        { kind: "awaitingInput", displayedCount: 1, isTruncated: false },
        { kind: "failing", displayedCount: 2, isTruncated: true },
        { kind: "unstable", displayedCount: 0, isTruncated: false },
        { kind: "running", displayedCount: 1, isTruncated: false }
      ]
    });
    assert.equal(row.description, "Partial scan • 1 awaiting input • 4+ total");
    assert.equal(
      row.tooltip,
      "Awaiting Input: 1\nFailing: 2+\nRunning: 1\n" +
        "The scan reached its job or folder limit. More activity may exist.\n\n" +
        "Lists are capped; + means more may exist."
    );
  });

  it("marks truncated activity counts with a plus", () => {
    const activity = new ActivityFolderTreeItem(environment, {
      displayedTotal: 12,
      limit: 10,
      isTruncated: true,
      groups: [
        { kind: "failing", displayedCount: 10, isTruncated: true },
        { kind: "running", displayedCount: 2, isTruncated: false }
      ]
    });
    const failing = new ActivityGroupTreeItem(environment, "failing", 10, true);

    assert.equal(activity.label, "Activity");
    assert.equal(activity.description, "10+ failing • 2 running");
    assert.equal(failing.label, "Failing");
    assert.equal(failing.description, "10+");
    assert.equal(failing.accessibilityInformation?.label, "Failing, 10+");
    activity.updateSummary(undefined);
    assert.equal(activity.accessibilityInformation?.label, "Activity");
  });
});

describe("InstanceTreeItem", () => {
  it.each([true, false, undefined, "true"])(
    "shows a persistent TLS warning only for an explicit opt-in: %s",
    (allowInsecureTls) => {
      const item = new InstanceTreeItem({
        id: "tls-env",
        scope: "workspace",
        url: "https://jenkins.example/",
        allowInsecureTls: allowInsecureTls as boolean | undefined
      });
      assert.equal(item.allowInsecureTls, allowInsecureTls === true ? true : undefined);
      assert.equal(
        String(item.tooltip).includes("TLS verification disabled"),
        allowInsecureTls === true
      );
    }
  );

  const stored = { id: "env-1", scope: "workspace" as const, url: "https://jenkins.example/" };

  it("shows the user so environments on one host can be told apart", () => {
    const item = new InstanceTreeItem({ ...stored, username: "alice" });
    assert.equal(item.description, "Workspace • alice");
  });

  it("surfaces an environment-wide issue on the row", () => {
    const item = new InstanceTreeItem(stored, { kind: "auth", message: "Unauthorized" });
    assert.equal(item.description, "Sign-in failed • Workspace");
    assert.match(String(item.tooltip), /Sign-in failed: Unauthorized/);
  });

  it("labels an unnamed environment by host and keeps the URL in the tooltip", () => {
    const item = new InstanceTreeItem({ ...stored, username: "alice" });
    assert.equal(item.label, "jenkins.example");
    assert.equal(item.name, undefined);
    assert.equal(item.tooltip, "https://jenkins.example/\nScope: Workspace\nUser: alice");
  });

  it("labels a named environment by name and moves the host into the description", () => {
    const item = new InstanceTreeItem({ ...stored, name: "  Production  ", username: "alice" });
    assert.equal(item.label, "Production");
    assert.equal(item.name, "Production");
    assert.equal(item.description, "jenkins.example • Workspace • alice");
    assert.equal(
      item.tooltip,
      "Name: Production\nhttps://jenkins.example/\nScope: Workspace\nUser: alice"
    );
  });

  it("puts the problem before the host when a named environment has an issue", () => {
    const item = new InstanceTreeItem(
      { ...stored, name: "Production" },
      { kind: "auth", message: "Unauthorized" }
    );
    assert.equal(item.description, "Sign-in failed • jenkins.example • Workspace");
  });

  it("treats a whitespace-only name as unnamed", () => {
    const item = new InstanceTreeItem({ ...stored, name: "   " });
    assert.equal(item.label, "jenkins.example");
    assert.equal(item.name, undefined);
    assert.equal(item.description, "Workspace");
    assert.doesNotMatch(String(item.tooltip), /Name:/);
  });
});

describe("PlaceholderTreeItem retry", () => {
  it("attaches a retry command to error placeholders only once", () => {
    const error = new PlaceholderTreeItem("Unable to load jobs.", "Forbidden", "error");
    const retry = { command: "jenkinsWorkbench.refresh", title: "Retry" };
    error.attachRetryCommand(retry);
    error.attachRetryCommand({ command: "other", title: "Other" });
    assert.equal(error.command, retry);
    assert.match(String(error.tooltip), /Click to retry\.$/);

    const empty = new PlaceholderTreeItem("No builds found.");
    empty.attachRetryCommand(retry);
    assert.equal(empty.command, undefined);
  });
});

describe("ArtifactTreeItem", () => {
  it("previews text artifacts on click and uses the file icon theme", () => {
    const item = new ArtifactTreeItem(environment, "b", 1, "reports/out.log", "out.log");
    assert.equal(
      (item.command as { command: string } | undefined)?.command,
      "jenkinsWorkbench.previewArtifact"
    );
    assert.equal((item.resourceUri as { path: string }).path, "/reports/out.log");
  });

  it("does not pull binary archives into an editor on click", () => {
    const item = new ArtifactTreeItem(environment, "b", 1, "dist/app.jar", "app.jar");
    assert.equal(item.command, undefined);
    assert.match(String(item.tooltip), /Download/);
  });
});

describe("BuildTreeItem context", () => {
  const url = "https://jenkins.example/job/demo/7/";

  it("adds a keptForever token only for kept builds", () => {
    assert.equal(new BuildTreeItem(environment, { number: 7, url }).contextValue, "build");
    assert.equal(
      new BuildTreeItem(environment, { number: 7, url, keepLog: false }).contextValue,
      "build"
    );
    const kept = new BuildTreeItem(environment, { number: 7, url, keepLog: true });
    assert.equal(kept.contextValue, "build keptForever");
    assert.equal(kept.keptForever, true);
  });

  it("orders running, awaiting input, and kept tokens", () => {
    const item = new BuildTreeItem(
      environment,
      { number: 7, url, building: true, keepLog: true },
      undefined,
      undefined,
      undefined,
      true
    );
    assert.equal(item.contextValue, "buildRunning awaitingInput keptForever");
  });

  it("keeps the #N label when a custom display name is set", () => {
    const item = new BuildTreeItem(environment, {
      number: 7,
      url,
      displayName: "release-1.2",
      result: "SUCCESS"
    });
    assert.equal(item.label, "#7");
    assert.match(String(item.description), /^Success • release-1\.2/);
  });
});

describe("multibranch folder context", () => {
  it("only exposes Clear Branch Filter when a filter is set", () => {
    const url = "https://jenkins.example/job/repo/";
    const plain = new JenkinsFolderTreeItem(environment, "repo", url, "multibranch");
    const filtered = new JenkinsFolderTreeItem(environment, "repo", url, "multibranch", undefined, {
      branchFilter: "main"
    });
    assert.equal(plain.contextValue, "multibranchFolder");
    assert.equal(filtered.contextValue, "multibranchFolder branchFiltered");
  });
});

describe("activity job names", () => {
  it("decodes multibranch branch names", () => {
    const url = "https://jenkins.example/job/repo/job/feature%252Fsmoke/";
    const viewModel = buildActivityViewModel(
      new Map([
        [
          "unstable",
          [
            {
              name: "feature%2Fsmoke",
              url,
              kind: "pipeline",
              fullName: "repo/feature%2Fsmoke",
              path: [
                { name: "repo", url: "https://jenkins.example/job/repo/", kind: "multibranch" },
                { name: "feature%2Fsmoke", url, kind: "pipeline" }
              ]
            }
          ]
        ]
      ]),
      10
    );
    assert.equal(viewModel.groups[0]?.items[0]?.name, "feature/smoke");
  });
});
