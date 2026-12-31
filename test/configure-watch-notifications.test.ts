import { afterEach, describe, expect, it, vi } from "vitest";
import type { BulkCommandDependencies } from "../src/commands/BulkCommand";
import type { WatchedJobEntry } from "../src/storage/JenkinsWatchStore";
import type { WatchPreferences } from "../src/storage/WatchPreferences";
import * as stub from "./helpers/vscodeStub";

const warning = vi.fn();
vi.doMock("vscode", () => ({ ...stub, window: { showWarningMessage: warning } }));
const { configureWatchNotifications } = await import(
  "../src/commands/watch/ConfigureWatchNotifications"
);
const { JobTreeItem } = await import("../src/tree/TreeItems");

const environment = {
  environmentId: "test",
  scope: "workspace" as const,
  url: "https://jenkins.example/"
};
const watch: WatchedJobEntry = {
  scope: environment.scope,
  environmentId: environment.environmentId,
  jobUrl: `${environment.url}job/demo/`,
  jobName: "demo"
};
const job = () =>
  new JobTreeItem({
    variant: "default",
    environment,
    jobUrl: watch.jobUrl,
    label: "demo",
    presentation: "job",
    isWatched: true
  });

function setup(action: string, minutes = 60, entries: WatchedJobEntry[] = [watch]) {
  const refresh = vi.fn();
  const current = vi.fn(() => true);
  const updates: WatchPreferences[] = [];
  const updatePreferences = vi.fn(
    async (entry: WatchedJobEntry, update: (prefs: WatchPreferences) => WatchPreferences) => {
      updates.push(update(entry.notifications ?? {}));
      return true;
    }
  );
  const many = vi.fn(
    async (key: string, _placeholder: string, load: () => Promise<{ value: unknown }[]>) => {
      const rows = await load();
      if (key === "watched-jobs") return rows.map((row) => row.value);
      expect(rows).toHaveLength(7);
      return ["unstable", "pendingInput"];
    }
  );
  const flow = {
    pick: vi.fn(async (key: string) => (key === "watch-settings" ? action : minutes)),
    many
  };
  const palette = {
    run: vi.fn(async (_title: string, select: (f: typeof flow) => Promise<unknown>) =>
      select(flow)
    ),
    store: {
      listEnvironmentsWithScope: async () => [{ ...environment, id: environment.environmentId }]
    },
    current,
    watches: { listWatchedJobs: async () => entries, updatePreferences }
  };
  const resolve = vi.fn((_item: unknown, selection: unknown) => selection);
  const command = configureWatchNotifications(
    { palette, treeBulkSelection: { resolve } } as unknown as BulkCommandDependencies,
    refresh
  );
  return { command, updates, refresh, updatePreferences, many, resolve, current, palette };
}
afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});
describe("Configure Watch Notifications", () => {
  it("loads visible stored watches and groups aliases without contacting Jenkins", async () => {
    const f = setup("custom", 60, [
      watch,
      { ...watch, jobUrl: watch.jobUrl.slice(0, -1) },
      { ...watch, environmentId: "hidden" }
    ]);
    await f.command();
    expect(f.resolve).not.toHaveBeenCalled();
    expect(await f.many.mock.results[0].value).toHaveLength(1);
    expect(f.updates).toEqual(Array(2).fill({ categories: ["unstable", "pendingInput"] }));
    expect(f.refresh).toHaveBeenCalledTimes(1);
  });
  it("configures each eligible watched job once across repeated tree rows", async () => {
    const f = setup("recoveries");
    const first = job();
    await f.command(first, [first, job()]);
    expect(f.many).not.toHaveBeenCalled();
    expect(f.updates).toEqual([{ categories: ["failure", "recovery"] }]);
  });
  it.each([30, 60, 240, 0])(
    "preserves custom categories while muting for %i minutes (0 for tomorrow)",
    async (minutes) => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date(2026, 1, 10, 20, 45));
      const f = setup("mute", minutes, [
        { ...watch, notifications: { categories: ["watchError"] } }
      ]);
      await f.command();
      expect(f.updates).toEqual([
        {
          categories: ["watchError"],
          mutedUntil: minutes ? Date.now() + minutes * 60_000 : new Date(2026, 1, 11).getTime()
        }
      ]);
    }
  );
  it.each([
    ["failures", { categories: ["failure"], mutedUntil: "indefinite" }],
    [
      "all",
      {
        categories: ["failure", "unstable", "recovery", "success", "other"],
        mutedUntil: "indefinite"
      }
    ],
    ["indefinite", { categories: ["success"], mutedUntil: "indefinite" }],
    ["resume", { categories: ["success"] }],
    ["reset", {}]
  ] as const)("applies %s to muted watches", async (action, expected) => {
    const f = setup(action, 60, [
      { ...watch, notifications: { categories: ["success"], mutedUntil: "indefinite" } }
    ]);
    await f.command();
    expect(f.updates).toEqual([expected]);
  });
  it("skips writes on cancellation or controller change", async () => {
    const f = setup("reset");
    f.palette.run.mockResolvedValueOnce(undefined);
    await f.command();
    expect(warning).not.toHaveBeenCalled();
    f.current.mockReturnValue(false);
    await f.command();
    expect(warning).toHaveBeenCalledTimes(1);
    expect(f.updatePreferences).not.toHaveBeenCalled();
    expect(f.refresh).not.toHaveBeenCalled();
  });
});
