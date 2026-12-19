import { QueuedBuildWaiter } from "../src/services/QueuedBuildWaiter";
import type * as vscode from "vscode";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BuildCommandRefreshHost } from "../src/commands/build/BuildCommandTypes";
import type { JenkinsEnvironmentRef } from "../src/jenkins/JenkinsEnvironmentRef";
import type { JenkinsReplayResult } from "../src/jenkins/types";
import type {
  TriggeredBuildLocation,
  TriggeredBuildOrigin
} from "../src/services/buildFollow/BuildFollowTypes";
import type { AnnounceAndFollowOptions } from "../src/services/buildFollow/BuildFollowUpService";
import { TriggeredBuildLocator } from "../src/services/buildFollow/TriggeredBuildLocator";
import type { ReplayDraftSession } from "../src/services/ReplayDraftManager";
import type { BuildTreeItem } from "../src/tree/TreeItems";
import * as vscodeStub from "./helpers/vscodeStub";

const showInformationMessage = vi.fn(
  async (_message: string): Promise<string | undefined> => undefined
);
const showErrorMessage = vi.fn(async (_message: string) => undefined);
const showWarningMessage = vi.fn(async (_message: string) => undefined);
const callOrder: string[] = [];
const promptRebuildParameterChanges = vi.fn(
  async (_options: unknown): Promise<unknown> => ({ fields: [], files: [] })
);

vi.doMock("vscode", () => ({
  ...vscodeStub,
  ProgressLocation: { Notification: 15 },
  window: {
    showInformationMessage,
    showErrorMessage,
    showWarningMessage,
    activeTextEditor: undefined,
    withProgress: async (_options: unknown, task: () => Promise<unknown>) => {
      callOrder.push("withProgress:start");
      const result = await task();
      callOrder.push("withProgress:end");
      return result;
    }
  }
}));
vi.doMock("../src/ui/buildParameterPrompts/RebuildParameterEditor", () => ({
  promptRebuildParameterChanges
}));

const { triggerBuild, triggerBuildForTarget } = await import(
  "../src/commands/build/BuildTriggerHandlers"
);
const {
  rebuildBuild,
  rebuildBuildWithChanges,
  quickReplayBuild,
  replayBuild,
  rebuildBuildForTarget,
  rebuildBuildWithChangesForTarget,
  quickReplayBuildForTarget
} = await import("../src/commands/build/BuildLifecycleHandlers");
const { ReplayBuildWorkflow } = await import("../src/commands/build/ReplayBuildWorkflow");
const { CurrentBranchActionExecutor } = await import(
  "../src/currentBranch/CurrentBranchActionExecutor"
);
const { BuildFollowUpService } = await import("../src/services/buildFollow/BuildFollowUpService");

const environment: JenkinsEnvironmentRef = {
  environmentId: "env-1",
  scope: "workspace",
  url: "https://jenkins.example/"
};
const jobUrl = "https://jenkins.example/job/folder/job/demo/";
const sourceBuildUrl = `${jobUrl}12/`;
const queueLocation = "https://jenkins.example/queue/item/42/";

const services: Array<{ dispose(): void }> = [];

function createFollowUp(options?: { enabled?: boolean }) {
  const enabled = options?.enabled ?? true;
  const getNextBuildNumber = vi.fn(async () => {
    callOrder.push("getNextBuildNumber");
    return 13;
  });
  // Never settles, so the service doesn't refresh on its own; afterEach disposes it.
  const locate = vi.fn(
    (_origin: TriggeredBuildOrigin, _token?: unknown) =>
      new Promise<TriggeredBuildLocation>(() => undefined)
  );
  const awaitQueuedBuildStart = vi.fn(
    async (_environment: JenkinsEnvironmentRef, _location?: string, _submittedJobUrl?: string) =>
      undefined
  );
  const follow = vi.fn(async () => "following" as const);
  const service = new BuildFollowUpService({
    dataService: { getNextBuildNumber },
    locator: { locate },
    queuedBuildWaiter: { awaitQueuedBuildStart },
    actions: { showBuildDetails: vi.fn(), previewLog: vi.fn() },
    completionTracker: {
      onDidNotifyCompletion: () => ({ dispose() {} }),
      observeBuildIdentity: () => undefined,
      watchQueueCancellation: () => ({ claim: () => true, dispose() {} }),
      beginSubmittedQueueDiscovery: () => ({ finish() {} }),
      followStartedBuild: follow
    },
    isEnabled: () => enabled
  });
  services.push(service);
  // Pass-through spies: record calls while keeping the real behavior.
  const prepare = vi.spyOn(service, "prepare");
  const announceAndFollow = vi.spyOn(service, "announceAndFollow");
  return {
    service,
    follow,
    getNextBuildNumber,
    locate,
    awaitQueuedBuildStart,
    prepare,
    announceAndFollow
  };
}

function createRefreshHost() {
  return {
    fullEnvironmentRefresh: vi.fn((_request: { environmentId: string }) => ({ executed: true }))
  } as unknown as BuildCommandRefreshHost & {
    fullEnvironmentRefresh: ReturnType<typeof vi.fn>;
  };
}

function lastAnnounceOptions(
  announceAndFollow: ReturnType<typeof createFollowUp>["announceAndFollow"]
): AnnounceAndFollowOptions {
  const call = announceAndFollow.mock.calls.at(-1);
  if (!call) {
    throw new Error("announceAndFollow was not called");
  }
  return call[1];
}

async function flush(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

beforeEach(() => {
  vi.clearAllMocks();
  callOrder.length = 0;
});

afterEach(() => {
  for (const service of services.splice(0)) {
    service.dispose();
  }
  vi.restoreAllMocks();
});

describe("triggerBuildForTarget", () => {
  const target = { environment, jobUrl, label: "folder/demo" };
  const queueRequest = { kind: "queue", environment, jobUrl, label: "folder/demo" };

  function createDataService(result: { queueLocation?: string }) {
    return {
      getJobParameters: vi.fn(async () => []),
      triggerBuild: vi.fn(async () => {
        callOrder.push("triggerBuild");
        return result;
      }),
      triggerBuildWithParameters: vi.fn(async () => result)
    };
  }

  it.each([
    [true, "it is disabled"],
    [false, "Jenkins marked it as unavailable for builds"]
  ] as const)(
    "rejects unavailable tree targets before fetching parameters or preparing follow-up (%s)",
    async (isDisabled, reason) => {
      const followUp = createFollowUp();
      const data = createDataService({});
      await triggerBuild(data as never, {} as never, followUp.service, createRefreshHost(), {
        ...target,
        isDisabled,
        canTrigger: false
      } as never);
      expect(showWarningMessage).toHaveBeenCalledWith(
        `Cannot trigger folder/demo because ${reason}.`
      );
      expect(data.getJobParameters).not.toHaveBeenCalled();
      expect(followUp.prepare).not.toHaveBeenCalled();
      expect(data.triggerBuild).not.toHaveBeenCalled();
    }
  );

  it("announces the wait and follows the queue origin when following is on", async () => {
    const followUp = createFollowUp();
    const dataService = createDataService({ queueLocation });
    const refreshHost = createRefreshHost();
    const onQueuedBuildWaitSettled = vi.fn(async () => undefined);

    await triggerBuildForTarget(
      dataService as never,
      {} as never,
      followUp.service,
      refreshHost,
      target,
      { onQueuedBuildWaitSettled }
    );

    expect(dataService.triggerBuild).toHaveBeenCalledWith(environment, jobUrl);
    expect(followUp.prepare).toHaveBeenCalledWith(queueRequest);
    expect(followUp.prepare.mock.invocationCallOrder[0]).toBeLessThan(
      dataService.triggerBuild.mock.invocationCallOrder[0] ?? 0
    );
    expect(followUp.getNextBuildNumber).not.toHaveBeenCalled();
    expect(followUp.announceAndFollow).toHaveBeenCalledWith(
      { request: queueRequest },
      {
        location: queueLocation,
        requestedMessage: "Triggered build for folder/demo",
        plainMessage: `Triggered build for folder/demo. Queued at ${queueLocation}`,
        refresh: expect.any(Function),
        onSettled: onQueuedBuildWaitSettled
      }
    );
    expect(showInformationMessage).toHaveBeenCalledWith(
      "Triggered build for folder/demo. Waiting for it to start…"
    );
    expect(followUp.locate).toHaveBeenCalledWith(
      { ...queueRequest, queueLocation },
      expect.anything()
    );
    expect(refreshHost.fullEnvironmentRefresh).not.toHaveBeenCalled();
    lastAnnounceOptions(followUp.announceAndFollow).refresh();
    expect(refreshHost.fullEnvironmentRefresh).toHaveBeenCalledWith({ environmentId: "env-1" });
  });

  it("keeps the queued-at message and waits on the queue when following is off", async () => {
    const followUp = createFollowUp({ enabled: false });
    const dataService = createDataService({ queueLocation });
    const refreshHost = createRefreshHost();

    await triggerBuildForTarget(
      dataService as never,
      {} as never,
      followUp.service,
      refreshHost,
      target
    );
    await flush();

    expect(showInformationMessage).toHaveBeenCalledWith(
      `Triggered build for folder/demo. Queued at ${queueLocation}`
    );
    expect(lastAnnounceOptions(followUp.announceAndFollow).onSettled).toBeUndefined();
    expect(followUp.locate).not.toHaveBeenCalled();
    expect(followUp.awaitQueuedBuildStart).toHaveBeenCalledWith(environment, queueLocation, jobUrl);
    expect(refreshHost.fullEnvironmentRefresh).toHaveBeenCalledWith({ environmentId: "env-1" });
  });

  it("keeps the plain message when Jenkins returned no queue location", async () => {
    const followUp = createFollowUp();
    const dataService = createDataService({});
    const refreshHost = createRefreshHost();

    await triggerBuildForTarget(
      dataService as never,
      {} as never,
      followUp.service,
      refreshHost,
      target
    );
    await flush();

    expect(lastAnnounceOptions(followUp.announceAndFollow)).toMatchObject({
      location: undefined,
      plainMessage: undefined
    });
    expect(showInformationMessage).toHaveBeenCalledWith("Triggered build for folder/demo.");
    expect(followUp.locate).not.toHaveBeenCalled();
    expect(followUp.awaitQueuedBuildStart).toHaveBeenCalledWith(environment, undefined, jobUrl);
    expect(refreshHost.fullEnvironmentRefresh).toHaveBeenCalledTimes(1);
  });

  it("shows an error and does not follow when the trigger fails", async () => {
    const followUp = createFollowUp();
    const dataService = createDataService({ queueLocation });
    dataService.triggerBuild.mockRejectedValue(new Error("denied"));
    const refreshHost = createRefreshHost();

    await triggerBuildForTarget(
      dataService as never,
      {} as never,
      followUp.service,
      refreshHost,
      target
    );

    expect(showErrorMessage).toHaveBeenCalledWith(
      "Failed to trigger build for folder/demo: denied"
    );
    expect(showInformationMessage).not.toHaveBeenCalled();
    expect(followUp.announceAndFollow).not.toHaveBeenCalled();
    expect(followUp.locate).not.toHaveBeenCalled();
    expect(refreshHost.fullEnvironmentRefresh).not.toHaveBeenCalled();
  });
});

describe.each([
  {
    name: "rebuildBuild",
    run: rebuildBuild,
    method: "rebuildBuild" as const,
    cause: "rebuild" as const,
    requested: "Rebuild requested for #12",
    failure: "Failed to rebuild #12"
  },
  {
    name: "quickReplayBuild",
    run: quickReplayBuild,
    method: "quickReplayBuild" as const,
    cause: "replay" as const,
    requested: "Replay requested for #12",
    failure: "Failed to replay build #12"
  }
])("$name", ({ run, method, cause, requested, failure }) => {
  const request = {
    kind: "cause",
    environment,
    sourceBuildUrl,
    sourceBuildNumber: 12,
    cause,
    jobLabel: "folder/demo"
  };
  const causeOrigin = {
    kind: "cause",
    environment,
    jobUrl,
    label: "folder/demo",
    firstCandidateNumber: 13,
    sourceBuildNumber: 12,
    cause
  };

  function createBuildItem(): BuildTreeItem {
    return {
      environment,
      buildUrl: sourceBuildUrl,
      buildNumber: 12,
      label: "#12",
      jobNameHint: "folder/demo"
    } as unknown as BuildTreeItem;
  }

  function createDataService() {
    const action = vi.fn(async (_environment: JenkinsEnvironmentRef, _buildUrl: string) => {
      callOrder.push("action");
    });
    return { action, dataService: { [method]: action } };
  }

  it("resolves path-relative tree endpoints before submission", async () => {
    const item = createBuildItem();
    const { action, dataService } = createDataService();
    const followUp = createFollowUp();
    await run(dataService as never, followUp.service, createRefreshHost(), {
      ...item,
      buildUrl: "job/team/job/app/12/"
    } as BuildTreeItem);
    expect(action).toHaveBeenCalledWith(
      environment,
      new URL("job/team/job/app/12/", environment.url).href
    );
  });

  it("prepares the origin before submitting and follows it", async () => {
    const followUp = createFollowUp();
    const { action, dataService } = createDataService();
    const refreshHost = createRefreshHost();

    await run(dataService as never, followUp.service, refreshHost, createBuildItem());

    expect(followUp.prepare).toHaveBeenCalledWith(request);
    expect(action).toHaveBeenCalledWith(environment, sourceBuildUrl);
    expect(callOrder).toEqual(["getNextBuildNumber", "action"]);
    expect(followUp.announceAndFollow).toHaveBeenCalledWith(
      { request, causeOrigin },
      { requestedMessage: requested, refresh: expect.any(Function) }
    );
    expect(showInformationMessage).toHaveBeenCalledWith(`${requested}. Waiting for it to start…`);
    expect(followUp.locate).toHaveBeenCalledWith(causeOrigin, expect.anything());
    expect(refreshHost.fullEnvironmentRefresh).not.toHaveBeenCalled();
    lastAnnounceOptions(followUp.announceAndFollow).refresh();
    expect(refreshHost.fullEnvironmentRefresh).toHaveBeenCalledWith({ environmentId: "env-1" });
  });

  it.each([
    {
      envUrl: "https://ci/job/",
      posted: "https://ci/job/custom-runs/job/app/",
      expected: "https://ci/job/custom-runs/job/app/"
    },
    {
      envUrl: "https://ci/job/",
      posted: "https://ci/job/view/team/job/app/",
      expected: "https://ci/job/view/team/job/app/"
    },
    {
      envUrl: "https://public/jenkins/",
      posted: "https://internal/ci/view/team/job/app/",
      expected: "https://public/jenkins/job/app/"
    }
  ])(
    "reads and follows the job of the exact action submitted to $posted",
    async ({ envUrl, posted, expected }) => {
      const env = { ...environment, url: envUrl };
      const item = {
        ...createBuildItem(),
        environment: env,
        buildUrl: `${posted}12/`
      } as BuildTreeItem;
      const followUp = createFollowUp();
      const { action, dataService } = createDataService();
      const observedCause =
        cause === "rebuild"
          ? { _class: "RebuildCause", upstreamBuild: 12 }
          : { _class: "ReplayCause", shortDescription: "Replayed #12" };
      const getBuildDetails = vi
        .fn()
        .mockResolvedValue({ number: 13, actions: [{ causes: [observedCause] }] });
      const locator = new TriggeredBuildLocator({ getBuildDetails }, { awaitQueuedBuild: vi.fn() });
      followUp.locate.mockImplementation((origin) => locator.locate(origin));
      showInformationMessage
        .mockImplementationOnce(async () => undefined)
        .mockResolvedValueOnce("Notify When Finished");
      await run(dataService as never, followUp.service, createRefreshHost(), item);
      await flush();
      expect(action).toHaveBeenCalledWith(env, `${posted}12/`);
      expect(followUp.getNextBuildNumber).toHaveBeenCalledWith(env, expected);
      expect(getBuildDetails).toHaveBeenCalledWith(env, `${expected}13/`, expect.anything());
      expect(followUp.follow).toHaveBeenCalledWith(
        expect.objectContaining({ environment: env, buildUrl: `${expected}13/`, buildNumber: 13 }),
        "configured",
        undefined,
        undefined
      );
    }
  );

  it("keeps the plain message and refreshes immediately when following is off", async () => {
    const followUp = createFollowUp({ enabled: false });
    const { action, dataService } = createDataService();
    const refreshHost = createRefreshHost();

    await run(dataService as never, followUp.service, refreshHost, createBuildItem());

    expect(followUp.prepare.mock.invocationCallOrder[0]).toBeLessThan(
      action.mock.invocationCallOrder[0] ?? 0
    );
    await expect(followUp.prepare.mock.results[0]?.value).resolves.toEqual({ request });
    expect(followUp.getNextBuildNumber).not.toHaveBeenCalled();
    expect(showInformationMessage).toHaveBeenCalledWith(`${requested}.`);
    expect(refreshHost.fullEnvironmentRefresh).toHaveBeenCalledWith({ environmentId: "env-1" });
    expect(followUp.awaitQueuedBuildStart).not.toHaveBeenCalled();
    expect(followUp.locate).not.toHaveBeenCalled();
  });

  it("still submits when the next build number can't be read", async () => {
    const followUp = createFollowUp();
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    followUp.getNextBuildNumber.mockRejectedValue(new Error("forbidden"));
    const { action, dataService } = createDataService();
    const refreshHost = createRefreshHost();

    await run(dataService as never, followUp.service, refreshHost, createBuildItem());

    expect(action).toHaveBeenCalled();
    expect(followUp.announceAndFollow).toHaveBeenCalledWith({ request }, expect.anything());
    expect(showInformationMessage).toHaveBeenCalledWith(`${requested}.`);
    expect(refreshHost.fullEnvironmentRefresh).toHaveBeenCalledTimes(1);
    expect(followUp.locate).not.toHaveBeenCalled();
  });

  it("shows an error and does not follow when the action fails", async () => {
    const followUp = createFollowUp();
    const { action, dataService } = createDataService();
    action.mockRejectedValue(new Error("nope"));
    const refreshHost = createRefreshHost();

    await run(dataService as never, followUp.service, refreshHost, createBuildItem());

    expect(followUp.prepare).toHaveBeenCalledWith(request);
    expect(showErrorMessage).toHaveBeenCalledWith(`${failure}: nope`);
    expect(showInformationMessage).not.toHaveBeenCalled();
    expect(followUp.announceAndFollow).not.toHaveBeenCalled();
    expect(followUp.locate).not.toHaveBeenCalled();
    expect(refreshHost.fullEnvironmentRefresh).not.toHaveBeenCalled();
  });
});

const panelTarget = {
  environment,
  buildUrl: sourceBuildUrl,
  buildNumber: 12,
  sourceUrlKind: "configured" as const,
  jobUrl,
  label: "folder/demo #12",
  jobNameHint: "folder/demo",
  isBuilding: false
};

describe.each([
  { method: "rebuildBuild", run: rebuildBuildForTarget, cause: "rebuild" },
  { method: "quickReplayBuild", run: quickReplayBuildForTarget, cause: "replay" }
])("Build Details $method", ({ method, run, cause }) => {
  it("drops work invalidated while preparing the source job", async () => {
    const follow = createFollowUp();
    let current = true;
    follow.getNextBuildNumber.mockImplementation(async () => {
      current = false;
      return 13;
    });
    const submit = vi.fn();
    await run(
      { [method]: submit, getBuildDetails: vi.fn(async () => ({ number: 12 })) } as never,
      follow.service,
      createRefreshHost(),
      panelTarget,
      () => current
    );
    expect(follow.prepare).toHaveBeenCalledTimes(1);
    expect(submit).not.toHaveBeenCalled();
    expect(follow.announceAndFollow).not.toHaveBeenCalled();
  });
  it("checks for number reuse after preparation before sending a request", async () => {
    const follow = createFollowUp();
    const submit = vi.fn();
    const getBuildDetails = vi.fn(async () => ({ number: 12, queueId: 55 }));
    await run(
      { [method]: submit, getBuildDetails } as never,
      follow.service,
      createRefreshHost(),
      { ...panelTarget, queueId: 54 },
      () => true
    );
    expect(getBuildDetails).toHaveBeenCalledWith(environment, sourceBuildUrl, {
      statusOnly: true,
      bypassCache: true
    });
    expect(submit).not.toHaveBeenCalled();
    expect(follow.announceAndFollow).not.toHaveBeenCalled();
  });
  it("keeps the original follow-up when navigation occurs after submission", async () => {
    const follow = createFollowUp();
    let current = true;
    const submit = vi.fn(async () => {
      current = false;
    });
    await run(
      { [method]: submit, getBuildDetails: vi.fn(async () => ({ number: 12 })) } as never,
      follow.service,
      createRefreshHost(),
      panelTarget,
      () => current
    );
    expect(follow.prepare).toHaveBeenCalledWith(
      expect.objectContaining({
        sourceBuildUrl,
        sourceBuildNumber: 12,
        sourceUrlKind: "configured",
        cause
      })
    );
    expect(submit).toHaveBeenCalledWith(environment, sourceBuildUrl, expect.any(Function));
    expect(follow.announceAndFollow).toHaveBeenCalledTimes(1);
    expect(follow.prepare.mock.invocationCallOrder[0]).toBeLessThan(
      submit.mock.invocationCallOrder[0]
    );
    expect(submit.mock.invocationCallOrder[0]).toBeLessThan(
      follow.announceAndFollow.mock.invocationCallOrder[0]
    );
  });
});

it("skips stale replay drafts and permits the same build to be opened from the tree", async () => {
  const follow = createFollowUp();
  let current = true;
  const getReplayDefinition = vi.fn(async () => {
    current = false;
    return { mainScript: "node {}", loadedScripts: [] };
  });
  const drafts = {
    hasBoundSession: () => false,
    getSessionForBuild: vi.fn(),
    createSession: vi.fn(() => ({ sessionId: "draft" })),
    openSession: vi.fn()
  };
  const workflow = new ReplayBuildWorkflow(
    { getReplayDefinition } as never,
    drafts as never,
    follow.service
  );
  await workflow.openReplay(panelTarget, () => current);
  expect(drafts.createSession).not.toHaveBeenCalled();
  expect(showInformationMessage).not.toHaveBeenCalled();
  await replayBuild(workflow, panelTarget as unknown as BuildTreeItem);
  expect(drafts.openSession).toHaveBeenCalledExactlyOnceWith({
    sessionId: "draft",
    completion: { result: undefined }
  });
  expect(follow.prepare).not.toHaveBeenCalled();
});

describe("rebuildBuildWithChanges", () => {
  const queueRequest = { kind: "queue", environment, jobUrl, label: "folder/demo" };
  const payload = { fields: [{ name: "VERSION", value: "2.3.1" }], files: [] };

  function createBuildItem(): BuildTreeItem {
    return {
      environment,
      buildUrl: sourceBuildUrl,
      buildNumber: 12,
      label: "#12",
      jobNameHint: "folder/demo"
    } as unknown as BuildTreeItem;
  }

  function createDataService(options?: { parameters?: unknown[]; queueId?: number }) {
    return {
      getJobParameters: vi.fn(
        async () => options?.parameters ?? [{ name: "VERSION", kind: "string" }]
      ),
      getBuildDetails: vi.fn(async () => ({
        number: 12,
        url: sourceBuildUrl,
        queueId: options?.queueId,
        actions: [{ parameters: [{ name: "VERSION", value: "2.3.0" }] }]
      })),
      triggerBuildWithParameters: vi.fn(async () => {
        callOrder.push("triggerBuildWithParameters");
        return { queueLocation };
      }),
      rebuildBuild: vi.fn(async () => undefined)
    };
  }

  it("prepares the queue origin, submits the edited values, and follows the queue item", async () => {
    promptRebuildParameterChanges.mockResolvedValueOnce(payload);
    const followUp = createFollowUp();
    const dataService = createDataService();
    const refreshHost = createRefreshHost();

    await rebuildBuildWithChanges(
      dataService as never,
      followUp.service,
      refreshHost,
      createBuildItem()
    );

    expect(dataService.getBuildDetails).toHaveBeenCalledWith(environment, sourceBuildUrl, {
      includeParameters: true,
      bypassCache: true
    });
    expect(promptRebuildParameterChanges).toHaveBeenCalledWith(
      expect.objectContaining({
        jobUrl,
        jobLabel: "folder/demo",
        sourceLabel: "#12",
        sourceBuildNumber: 12,
        droppedNames: [],
        entries: [expect.objectContaining({ status: "source", value: "2.3.0" })]
      })
    );
    expect(followUp.prepare).toHaveBeenCalledWith(queueRequest);
    expect(followUp.prepare.mock.invocationCallOrder[0]).toBeLessThan(
      dataService.triggerBuildWithParameters.mock.invocationCallOrder[0] ?? 0
    );
    expect(dataService.triggerBuildWithParameters).toHaveBeenCalledWith(
      environment,
      jobUrl,
      payload,
      { allowEmptyParams: true }
    );
    expect(followUp.announceAndFollow).toHaveBeenCalledWith(
      { request: queueRequest },
      {
        location: queueLocation,
        requestedMessage: "Rebuild with changes requested for #12",
        plainMessage: `Rebuild with changes requested for #12. Queued at ${queueLocation}`,
        refresh: expect.any(Function)
      }
    );
    expect(showInformationMessage).toHaveBeenCalledWith(
      "Rebuild with changes requested for #12. Waiting for it to start…"
    );
    lastAnnounceOptions(followUp.announceAndFollow).refresh();
    expect(refreshHost.fullEnvironmentRefresh).toHaveBeenCalledWith({ environmentId: "env-1" });
  });

  it.each([
    {
      environmentUrl: "https://ci/job/",
      submitted: "https://ci/job/custom-runs/job/app/",
      followed: "https://ci/job/custom-runs/job/app/"
    },
    {
      environmentUrl: "https://public/jenkins/",
      submitted: "https://internal/ci/view/team/job/app/",
      followed: "https://public/jenkins/job/app/"
    }
  ])(
    "follows the exact queued build for a submission to $submitted",
    async ({ environmentUrl, submitted, followed }) => {
      const env = { ...environment, url: environmentUrl };
      const selected = createBuildItem();
      const item = { ...selected, environment: env, buildUrl: `${submitted}12/` } as BuildTreeItem;
      const followUp = createFollowUp();
      const locator = new TriggeredBuildLocator(
        { getBuildDetails: vi.fn() },
        new QueuedBuildWaiter({
          getQueueItem: vi.fn().mockResolvedValue({ id: 42, executable: { number: 17 } })
        })
      );
      followUp.locate.mockImplementation((origin) => locator.locate(origin));
      showInformationMessage
        .mockImplementationOnce(async () => undefined)
        .mockResolvedValueOnce("Notify When Finished");
      const dataService = createDataService();
      await rebuildBuildWithChanges(
        dataService as never,
        followUp.service,
        createRefreshHost(),
        item
      );
      await flush();
      expect(dataService.triggerBuildWithParameters).toHaveBeenCalledWith(
        env,
        submitted,
        expect.anything(),
        { allowEmptyParams: true }
      );
      expect(followUp.follow).toHaveBeenCalledWith(
        expect.objectContaining({ environment: env, buildUrl: `${followed}17/`, buildNumber: 17 }),
        "configured",
        undefined,
        undefined
      );
    }
  );

  it("uses the same parameter editor and cancels if navigation occurs during editing", async () => {
    const follow = createFollowUp();
    const data = createDataService();
    let current = true;
    promptRebuildParameterChanges.mockImplementationOnce(async () => {
      current = false;
      return payload;
    });
    await rebuildBuildWithChangesForTarget(
      data as never,
      follow.service,
      createRefreshHost(),
      panelTarget,
      () => current
    );
    expect(promptRebuildParameterChanges).toHaveBeenCalledWith(
      expect.objectContaining({ jobUrl, sourceBuildNumber: 12 })
    );
    expect(follow.prepare).not.toHaveBeenCalled();
    expect(data.triggerBuildWithParameters).not.toHaveBeenCalled();
  });

  it.each([{ result: "FAILURE", building: false }, { building: true }])(
    "rejects contradictory parameters %o before prompting",
    async (observation) => {
      const follow = createFollowUp();
      const data = createDataService();
      const observed = { ...(await data.getBuildDetails()), ...observation };
      data.getBuildDetails.mockResolvedValueOnce(observed);
      await rebuildBuildWithChangesForTarget(
        data as never,
        follow.service,
        createRefreshHost(),
        { ...panelTarget, result: "SUCCESS" },
        () => true
      );
      expect(promptRebuildParameterChanges).not.toHaveBeenCalled();
      expect(data.triggerBuildWithParameters).not.toHaveBeenCalled();
      expect(follow.prepare).not.toHaveBeenCalled();
    }
  );
  it("carries the seeded completed result through submission", async () => {
    const follow = createFollowUp();
    const data = createDataService();
    const initial = { ...(await data.getBuildDetails()), building: false, result: "SUCCESS" };
    const observed = { ...initial, result: "FAILURE" };
    data.getBuildDetails.mockResolvedValueOnce(initial).mockResolvedValueOnce(observed);
    promptRebuildParameterChanges.mockResolvedValueOnce(payload);
    await rebuildBuildWithChangesForTarget(
      data as never,
      follow.service,
      createRefreshHost(),
      panelTarget,
      () => true
    );
    expect(promptRebuildParameterChanges).toHaveBeenCalledOnce();
    expect(data.triggerBuildWithParameters).not.toHaveBeenCalled();
    expect(follow.announceAndFollow).not.toHaveBeenCalled();
  });

  it("pins a queue first seen when seeding parameters through the editor", async () => {
    const follow = createFollowUp();
    const data = createDataService({ queueId: 55 });
    data.getBuildDetails.mockResolvedValueOnce({ ...(await data.getBuildDetails()), queueId: 54 });
    promptRebuildParameterChanges.mockResolvedValueOnce(payload);
    await rebuildBuildWithChangesForTarget(
      data as never,
      follow.service,
      createRefreshHost(),
      panelTarget,
      () => true
    );
    expect(follow.prepare).toHaveBeenCalledOnce();
    expect(data.triggerBuildWithParameters).not.toHaveBeenCalled();
    expect(follow.announceAndFollow).not.toHaveBeenCalled();
  });

  it("does not seed a rebuild from a different run at the same numbered URL", async () => {
    const follow = createFollowUp();
    const data = createDataService({ queueId: 55 });
    await rebuildBuildWithChangesForTarget(data as never, follow.service, createRefreshHost(), {
      ...panelTarget,
      queueId: 54
    });
    expect(promptRebuildParameterChanges).not.toHaveBeenCalled();
    expect(follow.prepare).not.toHaveBeenCalled();
    expect(showErrorMessage).toHaveBeenCalledWith(expect.stringContaining("different build"));
  });

  it("submits nothing when the editor is cancelled", async () => {
    promptRebuildParameterChanges.mockResolvedValueOnce(undefined);
    const followUp = createFollowUp();
    const dataService = createDataService();

    await rebuildBuildWithChanges(
      dataService as never,
      followUp.service,
      createRefreshHost(),
      createBuildItem()
    );

    expect(followUp.prepare).not.toHaveBeenCalled();
    expect(dataService.triggerBuildWithParameters).not.toHaveBeenCalled();
    expect(showErrorMessage).not.toHaveBeenCalled();
  });

  it("offers Rebuild when the job has no parameters", async () => {
    showInformationMessage.mockResolvedValueOnce("Rebuild" as never);
    const followUp = createFollowUp();
    const dataService = createDataService({ parameters: [] });
    const item = createBuildItem();

    await rebuildBuildWithChanges(
      dataService as never,
      followUp.service,
      createRefreshHost(),
      item
    );

    expect(showInformationMessage).toHaveBeenCalledWith(
      "folder/demo has no parameters. Use Rebuild instead.",
      "Rebuild"
    );
    expect(promptRebuildParameterChanges).not.toHaveBeenCalled();
    expect(dataService.rebuildBuild).toHaveBeenCalledWith(environment, sourceBuildUrl);
    expect(followUp.prepare).toHaveBeenCalledTimes(1);
    expect(followUp.prepare).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "cause", cause: "rebuild" })
    );
    expect(dataService.triggerBuildWithParameters).not.toHaveBeenCalled();
  });

  it("shows an error and does not follow when the trigger fails", async () => {
    const followUp = createFollowUp();
    const dataService = createDataService();
    dataService.triggerBuildWithParameters.mockRejectedValue(new Error("denied"));
    const refreshHost = createRefreshHost();

    await rebuildBuildWithChanges(
      dataService as never,
      followUp.service,
      refreshHost,
      createBuildItem()
    );

    expect(showErrorMessage).toHaveBeenCalledWith("Failed to rebuild #12 with changes: denied");
    expect(followUp.announceAndFollow).not.toHaveBeenCalled();
    expect(refreshHost.fullEnvironmentRefresh).not.toHaveBeenCalled();
  });
});

describe("ReplayBuildWorkflow.runDraft", () => {
  const session: ReplayDraftSession = {
    sessionId: "session-1",
    queueId: 54,
    buildKey: "key",
    environment,
    buildUrl: sourceBuildUrl,
    buildNumber: 12,
    label: "folder/demo #12",
    scripts: []
  };
  const draftUri = vscodeStub.Uri.file("/drafts/Jenkinsfile") as unknown as vscode.Uri;
  const request = {
    kind: "cause",
    environment,
    sourceBuildUrl,
    sourceBuildNumber: 12,
    cause: "replay",
    mayReturnQueueItem: true
  };

  function createWorkflow(result: JenkinsReplayResult, options?: { enabled?: boolean }) {
    const followUp = createFollowUp(options);
    const runReplay = vi.fn(async () => {
      callOrder.push("runReplay");
      return result;
    });
    const draftManager = {
      getSessionForUri: vi.fn(() => session),
      buildSubmissionPayload: vi.fn(() => ({ mainScript: "node {}", loadedScripts: [] })),
      discardSession: vi.fn(async () => true)
    };
    const refreshHost = createRefreshHost();
    const getBuildDetails = vi.fn(async () => ({ number: 12, queueId: 54 }));
    const currentController = vi.fn(() => true);
    const workflow = new ReplayBuildWorkflow(
      { runReplay, getBuildDetails } as never,
      draftManager as never,
      followUp.service,
      currentController
    );
    return {
      workflow,
      followUp,
      runReplay,
      draftManager,
      refreshHost,
      getBuildDetails,
      currentController
    };
  }

  it.each([54, 55, undefined])(
    "resolves anonymous replay selections after a failed submission before reopening queue %s",
    async (queueId) => {
      const draft: ReplayDraftSession = { ...session, queueId: undefined };
      const manager = {
        hasBoundSession: () => draft.queueId !== undefined,
        getSessionForBuild: vi.fn((_env, _url, id?: number) =>
          draft.queueId === id ? draft : undefined
        ),
        createSession: vi.fn((_env, _url, _label, _definition, _number, id?: number) => ({
          ...session,
          sessionId: "other",
          queueId: id
        })),
        openSession: vi.fn(),
        bindQueueId: vi.fn((current: ReplayDraftSession, id: number) => {
          current.queueId = id;
          return true;
        }),
        getSessionForUri: vi.fn(() => draft),
        buildSubmissionPayload: vi.fn(() => ({ mainScript: "unsaved edits", loadedScripts: [] })),
        discardSession: vi.fn()
      };
      const data = {
        getReplayDefinition: vi.fn(async () => ({ mainScript: "original", loadedScripts: [] })),
        getBuildDetails: vi
          .fn()
          .mockResolvedValueOnce({ number: 12, queueId: 54 })
          .mockResolvedValue({ number: 12, queueId }),
        runReplay: vi.fn().mockRejectedValue(new Error("denied"))
      };
      const workflow = new ReplayBuildWorkflow(
        data as never,
        manager as never,
        createFollowUp().service
      );
      await workflow.runDraft(createRefreshHost(), draftUri);
      expect(draft.queueId).toBe(54);
      await workflow.openReplay(panelTarget);
      expect(data.getBuildDetails).toHaveBeenCalledTimes(2);
      expect(manager.createSession).toHaveBeenCalledTimes(queueId === 55 ? 1 : 0);
      if (queueId === 54) expect(manager.openSession).toHaveBeenCalledExactlyOnceWith(draft);
      if (queueId === 55)
        expect(manager.openSession).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({ queueId: 55 })
        );
      if (queueId === undefined) expect(manager.openSession).not.toHaveBeenCalled();
    }
  );
  it("submits a draft only once during overlapping requests", async () => {
    const { workflow, refreshHost, followUp, runReplay } = createWorkflow({});
    await Promise.all([
      workflow.runDraft(refreshHost, draftUri),
      workflow.runDraft(refreshHost, draftUri)
    ]);
    expect(runReplay).toHaveBeenCalledOnce();
    expect(followUp.prepare).toHaveBeenCalledOnce();
    expect(followUp.announceAndFollow).toHaveBeenCalledOnce();
  });
  it.each(["definition", "editor", "reuse"])(
    "retains a queue learned during replay %s",
    async (stage) => {
      const active = Object.assign(() => true, {
        evidence: { ...panelTarget, queueId: stage === "reuse" ? 54 : undefined }
      });
      const draft: ReplayDraftSession = { ...session, queueId: undefined };
      let exists = stage === "reuse";
      const manager = {
        hasBoundSession: () => false,
        getSessionForBuild: vi.fn((_env, _url, id?: number) =>
          exists && draft.queueId === id ? draft : undefined
        ),
        createSession: vi.fn((_env, _url, _label, _definition, _number, queueId?: number) => {
          exists = true;
          draft.queueId = queueId;
          return draft;
        }),
        openSession: vi.fn(async () => {
          if (stage === "editor") active.evidence.queueId = 54;
        }),
        bindQueueId: vi.fn((current: ReplayDraftSession, id: number) => {
          current.queueId = id;
          return true;
        }),
        getSessionForUri: vi.fn(() => draft),
        buildSubmissionPayload: vi.fn(() => ({ mainScript: "node {}", loadedScripts: [] })),
        discardSession: vi.fn()
      };
      const data = {
        getReplayDefinition: vi.fn(async () => {
          if (stage === "definition") active.evidence.queueId = 54;
          return {};
        }),
        getBuildDetails: vi.fn(async () => ({ number: 12, queueId: 55 })),
        runReplay: vi.fn()
      };
      const workflow = new ReplayBuildWorkflow(
        data as never,
        manager as never,
        createFollowUp().service
      );
      await workflow.openReplay(panelTarget, active);
      expect(draft.queueId).toBe(54);
      await workflow.openReplay({ ...panelTarget, queueId: 54 });
      expect(manager.createSession).toHaveBeenCalledTimes(stage === "reuse" ? 0 : 1);
      await workflow.runDraft(createRefreshHost(), draftUri);
      expect(data.runReplay).not.toHaveBeenCalled();
    }
  );
  it.each([{ building: true }, { building: false, result: "FAILURE" }])(
    "keeps completed source evidence when a queue-less draft would replay %o",
    async (observed) => {
      const draft: ReplayDraftSession = { ...session, queueId: undefined };
      const manager = {
        hasBoundSession: () => false,
        getSessionForBuild: vi
          .fn()
          .mockReturnValueOnce(undefined)
          .mockReturnValueOnce(undefined)
          .mockReturnValue(draft),
        createSession: vi.fn(() => draft),
        openSession: vi.fn(),
        getSessionForUri: vi.fn(() => draft),
        buildSubmissionPayload: vi.fn(() => ({ mainScript: "node {}", loadedScripts: [] })),
        discardSession: vi.fn()
      };
      const data = {
        getReplayDefinition: vi.fn(async () => ({ mainScript: "node {}", loadedScripts: [] })),
        getBuildDetails: vi.fn(async () => ({ number: 12, ...observed })),
        runReplay: vi.fn()
      };
      const follow = createFollowUp();
      const workflow = new ReplayBuildWorkflow(data as never, manager as never, follow.service);
      await workflow.openReplay({ ...panelTarget, result: "SUCCESS" }, () => true);
      expect(manager.createSession).toHaveBeenCalledOnce();
      expect(draft.completion).toEqual({ result: "SUCCESS" });
      await workflow.openReplay(panelTarget);
      await workflow.runDraft(createRefreshHost(), draftUri);
      expect(data.getBuildDetails).toHaveBeenCalledOnce();
      expect(data.runReplay).not.toHaveBeenCalled();
      expect(manager.discardSession).not.toHaveBeenCalled();
      expect(follow.announceAndFollow).not.toHaveBeenCalled();
    }
  );

  it.each(["controller", "queue", "number"])(
    "retains drafts and refuses stale %s at submission",
    async (reason) => {
      const {
        workflow,
        refreshHost,
        getBuildDetails,
        currentController,
        runReplay,
        draftManager,
        followUp
      } = createWorkflow({});
      if (reason === "controller") currentController.mockReturnValue(false);
      else
        getBuildDetails.mockResolvedValue({
          number: reason === "number" ? 13 : 12,
          queueId: reason === "queue" ? 55 : 54
        });
      await workflow.runDraft(refreshHost, draftUri);
      expect(runReplay).not.toHaveBeenCalled();
      expect(draftManager.discardSession).not.toHaveBeenCalled();
      expect(followUp.announceAndFollow).not.toHaveBeenCalled();
    }
  );

  it("prepares the cause origin inside the progress before running the replay", async () => {
    const { workflow, followUp, runReplay, refreshHost } = createWorkflow({ queueLocation });

    await workflow.runDraft(refreshHost, draftUri);

    expect(followUp.prepare).toHaveBeenCalledWith(request);
    expect(runReplay).toHaveBeenCalledWith(
      environment,
      sourceBuildUrl,
      {
        mainScript: "node {}",
        loadedScripts: []
      },
      expect.any(Function)
    );
    expect(callOrder).toEqual([
      "withProgress:start",
      "getNextBuildNumber",
      "runReplay",
      "withProgress:end"
    ]);
  });

  it("follows the queue item when Jenkins returned one", async () => {
    const { workflow, followUp, refreshHost } = createWorkflow({ queueLocation });

    await workflow.runDraft(refreshHost, draftUri);

    expect(followUp.announceAndFollow).toHaveBeenCalledWith(expect.objectContaining({ request }), {
      location: queueLocation,
      requestedMessage: "Replay requested for folder/demo #12",
      plainMessage: `Replay started for folder/demo #12. Location: ${queueLocation}`,
      refresh: expect.any(Function)
    });
    expect(showInformationMessage).toHaveBeenCalledWith(
      "Replay requested for folder/demo #12. Waiting for it to start…"
    );
    expect(followUp.locate).toHaveBeenCalledWith(
      { kind: "queue", environment, jobUrl, label: "folder/demo", queueLocation },
      expect.anything()
    );
    expect(refreshHost.fullEnvironmentRefresh).not.toHaveBeenCalled();
    lastAnnounceOptions(followUp.announceAndFollow).refresh();
    expect(refreshHost.fullEnvironmentRefresh).toHaveBeenCalledWith({ environmentId: "env-1" });
  });

  it("follows the prepared cause origin when Jenkins returned no queue item", async () => {
    const { workflow, followUp, refreshHost } = createWorkflow({});

    await workflow.runDraft(refreshHost, draftUri);

    expect(showInformationMessage).toHaveBeenCalledWith(
      "Replay requested for folder/demo #12. Waiting for it to start…"
    );
    expect(followUp.locate).toHaveBeenCalledWith(
      {
        kind: "cause",
        environment,
        jobUrl,
        label: "folder/demo",
        firstCandidateNumber: 13,
        sourceBuildNumber: 12,
        cause: "replay"
      },
      expect.anything()
    );
    expect(followUp.awaitQueuedBuildStart).not.toHaveBeenCalled();
  });

  it("keeps the replay-started messages and waits on the location when following is off", async () => {
    const withLocation = createWorkflow({ queueLocation }, { enabled: false });
    await withLocation.workflow.runDraft(withLocation.refreshHost, draftUri);
    await flush();
    expect(showInformationMessage).toHaveBeenLastCalledWith(
      `Replay started for folder/demo #12. Location: ${queueLocation}`
    );
    expect(withLocation.followUp.getNextBuildNumber).not.toHaveBeenCalled();
    expect(withLocation.followUp.locate).not.toHaveBeenCalled();
    expect(withLocation.followUp.awaitQueuedBuildStart).toHaveBeenCalledWith(
      environment,
      queueLocation,
      jobUrl
    );
    expect(withLocation.refreshHost.fullEnvironmentRefresh).toHaveBeenCalledWith({
      environmentId: "env-1"
    });

    const withoutLocation = createWorkflow({}, { enabled: false });
    await withoutLocation.workflow.runDraft(withoutLocation.refreshHost, draftUri);
    await flush();
    expect(showInformationMessage).toHaveBeenLastCalledWith("Replay started for folder/demo #12.");
    expect(withoutLocation.followUp.awaitQueuedBuildStart).toHaveBeenCalledWith(
      environment,
      undefined,
      undefined
    );
    expect(withoutLocation.refreshHost.fullEnvironmentRefresh).toHaveBeenCalledTimes(1);
  });

  it("shows an error and does not follow when the replay fails", async () => {
    const { workflow, followUp, runReplay, draftManager, refreshHost } = createWorkflow({});
    runReplay.mockRejectedValue(new Error("bad script"));

    await workflow.runDraft(refreshHost, draftUri);

    expect(showErrorMessage).toHaveBeenCalledWith(
      "Failed to run replay for folder/demo #12: bad script"
    );
    expect(draftManager.discardSession).not.toHaveBeenCalled();
    expect(followUp.announceAndFollow).not.toHaveBeenCalled();
    expect(followUp.locate).not.toHaveBeenCalled();
    expect(refreshHost.fullEnvironmentRefresh).not.toHaveBeenCalled();
  });
});

describe("CurrentBranchActionExecutor.triggerBuild", () => {
  it("passes its follow-up service through to the trigger", async () => {
    const followUp = createFollowUp();
    const dataService = {
      getJobParameters: vi.fn(async () => []),
      triggerBuild: vi.fn(async () => ({ queueLocation }))
    };
    const refreshHost = createRefreshHost();
    const executor = new CurrentBranchActionExecutor(
      dataService as never,
      {} as never,
      followUp.service,
      {} as never,
      refreshHost
    );
    const onQueuedBuildWaitSettled = vi.fn(async () => undefined);

    await executor.triggerBuild(
      { environment, jobUrl, label: "folder/demo" },
      { onQueuedBuildWaitSettled }
    );

    expect(dataService.triggerBuild).toHaveBeenCalledWith(environment, jobUrl);
    expect(followUp.prepare).toHaveBeenCalledWith({
      kind: "queue",
      environment,
      jobUrl,
      label: "folder/demo"
    });
    expect(followUp.announceAndFollow).toHaveBeenCalledWith(
      { request: { kind: "queue", environment, jobUrl, label: "folder/demo" } },
      expect.objectContaining({ location: queueLocation, onSettled: onQueuedBuildWaitSettled })
    );
    expect(followUp.locate).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "queue", queueLocation }),
      expect.anything()
    );
  });
});
