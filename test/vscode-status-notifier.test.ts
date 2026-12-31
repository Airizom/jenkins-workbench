import { beforeEach, describe, it, vi, expect } from "vitest";
import type { WatchNotificationOptions } from "../src/extension/ExtensionConfig";
import type { JenkinsBuildDetails } from "../src/jenkins/types";
import type { WatchNotification } from "../src/watch/StatusNotifier";
import { watchBuildContext, watchContext } from "../src/watch/WatchNotificationTarget";
import { JenkinsWatchStore, WATCHED_JOBS_KEY } from "../src/storage/JenkinsWatchStore";
import { createExtensionContext } from "./helpers/storageMocks";
import * as vscodeStub from "./helpers/vscodeStub";

const message = () => vi.fn(async (..._args: string[]): Promise<string | undefined> => undefined);
const information = message();
const warning = message();
const error = message();
const openExternal = vi.fn(async (_uri: vscodeStub.Uri) => true);
vi.doMock("vscode", () => ({
  ...vscodeStub,
  CodeActionKind: { QuickFix: "quickfix" },
  window: {
    showInformationMessage: information,
    showWarningMessage: warning,
    showErrorMessage: error
  },
  workspace: { getConfiguration: () => ({ get: () => undefined }) },
  env: { openExternal }
}));
const { VscodeStatusNotifier } = await import("../src/extension/VscodeStatusNotifier");

const environment = {
  scope: "workspace" as const,
  environmentId: "env",
  url: "https://host/ci/",
  name: "Production"
};
const entry = { ...environment, jobUrl: "job/demo/", jobKind: "job" as const };
const job = { name: "demo", url: entry.jobUrl };
const build = {
  number: 428,
  url: "https://host/ci/job/demo/428/",
  queueId: 91,
  timestamp: 10000,
  building: false,
  result: "FAILURE"
};
const failure = {
  kind: "failure",
  ...watchBuildContext(environment, entry, { ...job, lastCompletedBuild: build }, "failure")
} as const;
const recovery = {
  kind: "recovery",
  ...watchBuildContext(
    environment,
    entry,
    { ...job, lastCompletedBuild: { ...build, result: "SUCCESS" } },
    "recovery"
  )
} as const;
const pending = {
  kind: "pendingInput",
  ...watchBuildContext(
    environment,
    entry,
    { ...job, lastBuild: { ...build, result: undefined, building: true } },
    "pendingInput"
  ),
  inputCount: 1,
  inputMessage: "Deploy?"
} as const;
const polling = {
  ...watchContext(environment, entry, "demo"),
  kind: "watchError",
  reason: "polling",
  attempts: 3
} as const;
const completion = { ...failure, kind: "completion", result: "FAILURE" } as const;
const buttons = ["View Build Details", "Preview Log", "Open in Jenkins"];
const notices: WatchNotification[] = [failure, recovery, completion, pending, polling];

function allEnabled(): WatchNotificationOptions {
  return {
    enabled: true,
    unstable: true,
    failure: true,
    recovery: true,
    completion: true,
    pendingInput: true,
    watchError: true
  };
}

function fixture(options = allEnabled, watches?: JenkinsWatchStore) {
  const getEnvironments = vi.fn(async () => [
    { id: "env", url: environment.url, name: environment.name }
  ]);
  const isCurrentController = vi.fn(() => true);
  const getBuildDetails = vi.fn(async (): Promise<JenkinsBuildDetails> => build);
  const showBuildDetails = vi.fn(async () => {});
  const previewLog = vi.fn(async () => {});
  const show = vi.fn(async () => {});
  const notifier = new VscodeStatusNotifier(options, {
    watches,
    store: { getEnvironments, isCurrentController },
    dataService: { getBuildDetails },
    actions: { showBuildDetails, previewLog },
    diagnostics: { show }
  });
  return {
    notifier,
    getEnvironments,
    isCurrentController,
    getBuildDetails,
    showBuildDetails,
    previewLog,
    show
  };
}
function selection() {
  let resolve!: (choice: string) => void;
  const promise = new Promise<string>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
beforeEach(() => {
  vi.clearAllMocks();
});

describe("watched job notifications", () => {
  it("applies the live master switch, mute, override, and inherited preferences in order", async () => {
    const watches = new JenkinsWatchStore(createExtensionContext());
    await watches.addWatch(entry.scope, entry);
    const settings = { ...allEnabled(), failure: false, completion: false };
    const { notifier } = fixture(() => settings, watches);
    notifier.notify(failure);
    expect(error).not.toHaveBeenCalled();
    await watches.updatePreferences(entry, () => ({ categories: ["failure"] }));
    for (const event of notices) notifier.notify(event);
    expect(error).toHaveBeenCalledTimes(1);
    expect(warning).toHaveBeenCalledTimes(1);
    expect(information).not.toHaveBeenCalled();
    await watches.updatePreferences(entry, (prev) => ({ ...prev, mutedUntil: Date.now() + 60000 }));
    notifier.notify(failure);
    await watches.updatePreferences(entry, (prev) => ({ ...prev, mutedUntil: Date.now() - 1 }));
    settings.enabled = false;
    notifier.notify(failure);
    settings.enabled = true;
    expect(error).toHaveBeenCalledTimes(1);
    notifier.notify(failure);
    expect(error).toHaveBeenCalledTimes(2);
    await watches.updatePreferences(entry, () => ({}));
    notifier.notify(failure);
    expect(error).toHaveBeenCalledTimes(2);
  });
  it("preserves preferences across sync, concurrent updates, and rebasing", async () => {
    const ctx = createExtensionContext();
    const watches = new JenkinsWatchStore(ctx);
    const stored = { environmentId: "env", jobUrl: job.url };
    await ctx.globalState.update(WATCHED_JOBS_KEY, [stored]);
    const [watch] = await watches.listWatchedJobs();
    const expiry = Date.now() + 3600000;
    await Promise.all([
      watches.updatePreferences(watch, () => ({
        categories: ["other", "unstable"],
        mutedUntil: expiry
      })),
      watches.updateWatchStatus("global", "env", job.url, { lastStatus: "success" })
    ]);
    const synced = new JenkinsWatchStore(createExtensionContext({ globalState: ctx.globalState }));
    await synced.rebaseWatchUrls("global", "env", [environment.url], "https://new/ci/");
    expect(await synced.listWatchedJobs()).toMatchObject([
      {
        scope: "global",
        lastStatus: "success",
        notifications: { categories: ["other", "unstable"], mutedUntil: expiry }
      }
    ]);
  });

  it("shows an unstable warning with the exact run actions when enabled", () => {
    const settings = allEnabled();
    const { notifier } = fixture(() => settings);
    const notice = { ...failure, kind: "unstable" } as const;
    notifier.notify(notice);
    settings.unstable = false;
    notifier.notify(notice);
    expect(warning.mock.calls).toEqual([
      ["Job demo #428 became unstable in Production.", ...buttons]
    ]);
  });

  it("uses the expected action labels, order, severity, build number and environment", () => {
    const { notifier } = fixture();
    for (const n of notices) notifier.notify(n);
    notifier.notify({ ...polling, reason: "missing" });
    expect(error.mock.calls).toEqual([["Job demo #428 failed in Production.", ...buttons]]);
    expect(information.mock.calls).toEqual([
      ["Job demo #428 recovered in Production.", ...buttons],
      ["Job demo #428 is awaiting input in Production. Prompt: Deploy?", buttons[0], buttons[2]]
    ]);
    expect(warning.mock.calls).toEqual([
      ["Job demo #428 completed (Failed) in Production.", ...buttons],
      [expect.stringContaining("after 3 attempts"), "Test Connection"],
      ["Job demo is unavailable in Production. Keeping the watch and retrying."]
    ]);
  });

  it.each(["enabled", "failure", "recovery", "completion", "pendingInput", "watchError"] as const)(
    "reads live %s preferences for each event",
    (key) => {
      const settings = allEnabled();
      settings[key] = false;
      const { notifier } = fixture(() => settings);
      for (const n of notices) notifier.notify(n);
      const total = () =>
        information.mock.calls.length + warning.mock.calls.length + error.mock.calls.length;
      expect(total()).toBe(key === "enabled" ? 0 : 4);
      settings[key] = true;
      notifier.notify(failure);
      expect(total()).toBe(key === "enabled" ? 1 : 5);
    }
  );

  it.each([
    ["SUCCESS", undefined, "Success", information],
    ["UNSTABLE", undefined, "Unstable", warning],
    [undefined, "aborted", "Aborted", warning],
    [undefined, undefined, "Unknown", information]
  ] as const)("preserves result formatting for %s / %s", (result, color, label, display) => {
    fixture().notifier.notify({ ...completion, result, color, target: undefined });
    expect(display.mock.calls).toEqual([[`Job demo #428 completed (${label}) in Production.`]]);
  });

  it("keeps simultaneous notifications independent after another build starts and completes", async () => {
    const f = fixture();
    const first = selection();
    const next = selection();
    error.mockReturnValueOnce(first.promise);
    information.mockReturnValueOnce(next.promise);
    const second = { ...build, number: 429, queueId: 92, url: `${job.url}429/`, result: "SUCCESS" };
    f.notifier.notify(failure);
    f.notifier.notify({
      kind: "recovery",
      ...watchBuildContext(environment, entry, { ...job, lastCompletedBuild: second }, "recovery")
    });
    expect(f.getBuildDetails).not.toHaveBeenCalled();
    f.getBuildDetails.mockResolvedValueOnce(second);
    next.resolve(buttons[0]);
    await settle();
    first.resolve(buttons[1]);
    await settle();
    expect(f.getBuildDetails.mock.calls).toEqual(
      [429, 428].map((n) => [
        expect.objectContaining(environment),
        `${environment.url + job.url + n}/`,
        { statusOnly: true, bypassCache: true }
      ])
    );
    expect(f.showBuildDetails).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        buildNumber: 429,
        queueId: 92,
        buildUrl: `${environment.url + job.url}429/`
      })
    );
    expect(f.previewLog).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        buildUrl: build.url,
        buildNumber: 428,
        queueId: 91,
        requireQueueId: true
      })
    );
    expect(openExternal).not.toHaveBeenCalled();
  });

  it("opens the same build when an input has already resolved", async () => {
    const f = fixture();
    information.mockResolvedValueOnce(buttons[0]).mockResolvedValueOnce(buttons[2]);
    f.notifier.notify(pending);
    f.notifier.notify({ ...pending, inputMessage: undefined });
    await settle();
    expect(f.showBuildDetails).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        buildUrl: build.url,
        completion: { result: "FAILURE" },
        requireQueueId: true
      })
    );
    expect(openExternal).toHaveBeenCalledTimes(1);
    expect(openExternal.mock.calls[0][0].toString()).toBe(build.url);
    expect(information.mock.calls[1][0]).not.toContain("Prompt");
  });

  it("opens diagnostics directly for the saved environment", async () => {
    const f = fixture();
    warning.mockResolvedValueOnce("Test Connection");
    f.notifier.notify(polling);
    await settle();
    expect(f.getEnvironments).toHaveBeenCalledWith(environment.scope);
    expect(f.isCurrentController).toHaveBeenCalledWith(
      environment.scope,
      environment.environmentId,
      environment.url
    );
    expect(f.show).toHaveBeenCalledExactlyOnceWith(expect.objectContaining(environment));
    expect(f.getBuildDetails).not.toHaveBeenCalled();
  });

  it("ignores dismissal and selections after disposal", async () => {
    const f = fixture();
    for (const notice of notices) f.notifier.notify(notice);
    await settle();
    error.mockResolvedValueOnce(buttons[1]);
    f.notifier.notify(failure);
    f.notifier.dispose();
    await settle();
    expect(f.getEnvironments).not.toHaveBeenCalled();
    expect(openExternal).not.toHaveBeenCalled();
  });

  it.each(["removed", "changed", "hidden during verification", "disposed during verification"])(
    "stops if %s",
    async (change) => {
      const f = fixture();
      if (change === "removed") f.getEnvironments.mockResolvedValue([]);
      if (change === "changed") f.isCurrentController.mockReturnValue(false);
      f.getBuildDetails.mockImplementation(async () => {
        if (change.startsWith("disposed")) f.notifier.dispose();
        else f.getEnvironments.mockResolvedValue([]);
        return build;
      });
      error.mockResolvedValueOnce(buttons[2]);
      f.notifier.notify(failure);
      await settle();
      expect(openExternal).not.toHaveBeenCalled();
      expect(f.getBuildDetails).toHaveBeenCalledTimes(change.endsWith("verification") ? 1 : 0);
      expect(warning).toHaveBeenCalledTimes(change.startsWith("disposed") ? 0 : 1);
    }
  );

  it.each([
    { number: 429 },
    { queueId: 92 },
    { queueId: undefined },
    { timestamp: 20000 },
    { building: true },
    { result: "SUCCESS" },
    { url: "https://other/ci/job/demo/428/" },
    { url: "https://host/other/job/demo/428/" },
    { url: "job/other/428/" }
  ])("rejects contradictory status %o", async (changed) => {
    const f = fixture();
    f.getBuildDetails.mockResolvedValue({ ...build, ...changed });
    for (const action of buttons) {
      error.mockResolvedValueOnce(action);
      f.notifier.notify(failure);
    }
    await settle();
    expect(warning).toHaveBeenCalledTimes(3);
    expect(openExternal).not.toHaveBeenCalled();
    expect(f.previewLog).not.toHaveBeenCalled();
    expect(f.showBuildDetails).not.toHaveBeenCalled();
  });

  it("checks a color-only failure against the fresh terminal result", async () => {
    const f = fixture();
    const observation = {
      ...job,
      color: "red",
      lastCompletedBuild: { ...build, result: undefined }
    };
    f.getBuildDetails.mockResolvedValue({ ...build, result: "SUCCESS" });
    warning.mockResolvedValueOnce(buttons[2]);
    f.notifier.notify({
      kind: "completion",
      color: "red",
      ...watchBuildContext(environment, entry, observation, "completion")
    });
    await settle();
    expect(f.getBuildDetails).toHaveBeenCalledOnce();
    expect(openExternal).not.toHaveBeenCalled();
  });
  it.each(["completion", "pendingInput"] as const)(
    "rejects only the other build's queue ID first seen on %s selection",
    async (kind) => {
      const f = fixture();
      const original = { ...build, queueId: undefined };
      const observed =
        kind === "completion"
          ? {
              ...job,
              lastCompletedBuild: original,
              lastBuild: { number: 429, url: "job/demo/429/", building: true, queueId: 17 }
            }
          : {
              ...job,
              lastBuild: { ...original, building: true, result: undefined },
              lastCompletedBuild: {
                number: 427,
                url: "job/demo/427/",
                building: false,
                queueId: 17
              }
            };
      const context = watchBuildContext(environment, entry, observed, kind);
      const notice: WatchNotification =
        kind === "completion"
          ? { ...context, kind, result: "FAILURE" }
          : { ...context, kind, inputCount: 1 };
      const display = kind === "completion" ? warning : information;
      for (const queueId of [17, 18]) {
        f.getBuildDetails.mockResolvedValueOnce({ ...original, queueId });
        display.mockResolvedValueOnce(buttons[0]);
        f.notifier.notify(notice);
        await settle();
      }
      expect(f.getBuildDetails).toHaveBeenCalledTimes(2);
      expect(f.showBuildDetails).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ queueId: 18, requireTimestamp: true, excludedQueueId: 17 })
      );
    }
  );
  it.each([10000, 20000, undefined])(
    "requires a matching timestamp without a captured queue ID (%s)",
    async (timestamp) => {
      const f = fixture();
      const original = { ...build, queueId: undefined };
      f.getBuildDetails.mockResolvedValue({ ...original, timestamp });
      error.mockResolvedValueOnce(buttons[0]);
      f.notifier.notify({
        kind: "failure",
        ...watchBuildContext(
          environment,
          entry,
          { ...job, lastCompletedBuild: original },
          "failure"
        )
      });
      await settle();
      expect(f.showBuildDetails).toHaveBeenCalledTimes(timestamp === 10000 ? 1 : 0);
      if (timestamp === 10000)
        expect(f.showBuildDetails).toHaveBeenCalledWith(
          expect.objectContaining({ timestamp, requireTimestamp: true })
        );
    }
  );

  it.each(["404", "403", "401", "launcher"])(
    "handles %s without leaking error details",
    async (reason) => {
      const f = fixture();
      const problem = new Error(`${reason} Authorization: Bearer sensitive`);
      if (reason === "launcher") f.previewLog.mockRejectedValue(problem);
      else f.getBuildDetails.mockRejectedValue(problem);
      error.mockResolvedValueOnce(buttons[1]);
      f.notifier.notify(failure);
      await settle();
      expect(warning).toHaveBeenCalledTimes(1);
      expect(warning.mock.calls[0][0]).not.toContain("sensitive");
      expect(f.previewLog).toHaveBeenCalledTimes(reason === "launcher" ? 1 : 0);
    }
  );

  it("retains a new timestamp without weakening the original queue requirement", async () => {
    const f = fixture();
    error.mockResolvedValueOnce(buttons[1]);
    f.notifier.notify({
      kind: "failure",
      ...watchBuildContext(
        environment,
        entry,
        { ...job, lastCompletedBuild: { ...build, timestamp: undefined } },
        "failure"
      )
    });
    await settle();
    expect(f.previewLog).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        timestamp: build.timestamp,
        queueId: build.queueId,
        requireQueueId: true,
        reportedJobUrl: "https://host/ci/job/demo/"
      })
    );
  });

  it("omits credentials and authentication headers in display text", () => {
    fixture().notifier.notify({
      ...pending,
      jobLabel: "https://user:secret@ci.example",
      inputMessage: "Authorization: Bearer secret"
    });
    expect(information.mock.calls[0][0]).not.toMatch(/secret|Authorization/);
  });

  it("contains rejected notifications", async () => {
    const f = fixture();
    const log = vi.spyOn(console, "warn").mockImplementation(() => {});
    error.mockRejectedValueOnce(new Error("display failed"));
    f.notifier.notify(failure);
    await settle();
    expect(f.getBuildDetails).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledOnce();
    log.mockRestore();
  });
});

it("keeps action dependencies lazy during poller initialization and notification display", async () => {
  const { createRuntimeProviderCatalog } = await import(
    "../src/extension/providers/RuntimeProviders"
  );
  const { createExtensionContainer } = await import(
    "../src/extension/container/ExtensionContainer"
  );
  const subscriptions: { dispose(): void }[] = [];
  const providers = createRuntimeProviderCatalog({
    context: { subscriptions },
    watchErrorThreshold: 3
  } as unknown as Parameters<typeof createRuntimeProviderCatalog>[0]);
  const unexpected = vi.fn(() => {
    throw new Error("eager action dependency");
  });
  const container = createExtensionContainer((registry) => {
    for (const key of [
      "dataService",
      "environmentStore",
      "pendingInputCoordinator",
      "statusRefreshService",
      "watchStore"
    ] as const)
      registry.register(
        key,
        () => (key === "watchStore" ? { currentWatch: () => entry } : {}) as never
      );
    for (const key of [
      "buildDetailsPanelLauncher",
      "buildLogTailer",
      "environmentDiagnosticsPanelLauncher",
      "testSourceResolver",
      "coverageDecorationService"
    ] as const)
      registry.register(key, unexpected);
    registry.register("followedBuildActions", providers.followedBuildActions);
    registry.register("statusNotifier", providers.statusNotifier);
    registry.register("poller", providers.poller);
  });
  const poller = container.get("poller");
  const notifier = container.get("statusNotifier");
  notifier.notify(failure);
  notifier.notify(polling);
  await settle();
  expect(error).toHaveBeenCalledOnce();
  expect(warning).toHaveBeenCalledOnce();
  expect(subscriptions).toContain(notifier);
  expect(unexpected).not.toHaveBeenCalled();
  poller.dispose();
  notifier.dispose();
});
