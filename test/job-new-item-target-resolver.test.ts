import { expect, it, vi } from "vitest";
import type { JenkinsEnvironmentStore } from "../src/storage/JenkinsEnvironmentStore";

vi.doMock("vscode", () => ({ window: { showQuickPick: ([first]: unknown[]) => first } }));
vi.doMock("../src/tree/TreeItems", () => ({
  InstanceTreeItem: class {},
  JobsFolderTreeItem: class {}
}));

const { JobNewItemTargetResolver } = await import("../src/commands/job/JobNewItemTargetResolver");
const { InstanceTreeItem, JobsFolderTreeItem } = await import("../src/tree/TreeItems");

it("resolves the same environment root from the instance, Jobs folder and picker", async () => {
  const record = { id: "ci", name: "CI", scope: "workspace", url: "https://ci.example/" };
  const resolver = new JobNewItemTargetResolver({
    listEnvironmentsWithScope: async () => [record]
  } as unknown as JenkinsEnvironmentStore);
  const { id, ...fields } = record;
  const environment = { environmentId: id, ...fields };
  const instance = Object.assign(Object.create(InstanceTreeItem.prototype), environment);
  const jobs = Object.assign(Object.create(JobsFolderTreeItem.prototype), { environment });
  const target = { environment, parentUrl: record.url, locationLabel: "CI (Workspace)" };

  expect(resolver.resolveFromTreeItem(instance)).toEqual(target);
  expect(resolver.resolveFromTreeItem(jobs)).toEqual(target);
  expect(await resolver.resolveFromEnvironmentPicker()).toEqual(target);
});
