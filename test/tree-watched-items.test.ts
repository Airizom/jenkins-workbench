import { describe, it, expect } from "vitest";
import { TreeItemCollapsibleState } from "vscode";
import {
  JobTreeItem,
  PinnedJobsFolderTreeItem,
  WatchedJobsFolderTreeItem
} from "../src/tree/TreeItems";

const environment = {
  environmentId: "prod",
  scope: "global",
  url: "https://jenkins.example/"
} as const;
const options = {
  environment,
  variant: "watched",
  label: "feature/foo",
  jobUrl: "https://jenkins.example/job/team/job/service/job/feature%252Ffoo/",
  presentation: "pipeline",
  color: "blue_anime"
} as const;

describe("Watched tree items", () => {
  it("shows count including zero without changing folder identity", () => {
    const root = new WatchedJobsFolderTreeItem(environment, 0);
    const next = new WatchedJobsFolderTreeItem(environment, 1);
    expect(root.label).toBe("Watched");
    expect(root.description).toBe("0 jobs");
    expect(next.accessibilityInformation?.label).toBe("Watched, 1 job");
    expect(root.id).toBe(next.id);
    expect(root.id).not.toBe(new PinnedJobsFolderTreeItem(environment, 1).id);
    expect(root.id).not.toBe(
      new WatchedJobsFolderTreeItem({ ...environment, scope: "workspace" }, 1).id
    );
  });

  it("gives duplicate names full context and preserves the command target", () => {
    const row = new JobTreeItem({
      ...options,
      pendingInput: true,
      notifications: { categories: ["failure", "recovery"], mutedUntil: "indefinite" }
    });
    expect(row.label).toBe("feature/foo");
    expect(row.toTreeItem().label).toBe("team / service / feature/foo");
    expect(row.jobUrl).toBe(options.jobUrl);
    expect(row.accessibilityInformation?.label).toContain("team / service / feature/foo");
    expect(row.description).toBe("Running • Awaiting input • Muted • Custom notifications");
    expect(row.tooltip).toContain("Failures, Recoveries");
    expect(row.tooltip).toContain("Muted indefinitely");
    expect(row.contextValue).toBe("pipelineItem watched enabled buildable");
    expect(row.collapsibleState).toBe(TreeItemCollapsibleState.Collapsed);
    expect(row.jobScope.presentation).toBe("watched");
    expect(row.id).not.toBe(new JobTreeItem({ ...options, variant: "quickAccess" }).id);
    expect(row.id).not.toBe(new JobTreeItem({ ...options, variant: "default" }).id);
    expect(row.id).toBe(new JobTreeItem({ ...options, isPinned: true }).id);
  });

  it("describes the mute deadline and drops expired mutes", () => {
    const make = (mutedUntil: number) =>
      new JobTreeItem({
        ...options,
        color: "yellow",
        isPinned: true,
        notifications: { mutedUntil }
      });
    const expiry = Date.now() + 60000;
    expect(make(expiry).tooltip).toContain(new Date(expiry).toLocaleString());
    expect(make(expiry).description).toBe("Unstable • Muted • Pinned");
    expect(make(1).description).toBe("Unstable • Pinned");
    expect(make(1).tooltip).toContain("Inherits global notification settings");
  });

  it("limits unavailable rows to local watch management without changing identity", () => {
    const unavailable = new JobTreeItem({ ...options, pendingInput: true, unavailable: true });
    expect(unavailable.id).toBe(new JobTreeItem(options).id);
    expect(unavailable.description).toBe("Unavailable");
    expect(unavailable.canTrigger).toBe(false);
    expect(unavailable.contextValue).toBe("unavailableWatch watched");
    expect(unavailable.collapsibleState).toBe(TreeItemCollapsibleState.None);
  });
});
