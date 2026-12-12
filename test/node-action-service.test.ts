import assert from "node:assert/strict";
import { describe, it, vi } from "vitest";
import * as vscodeStub from "./helpers/vscodeStub";

const inputBoxOptions: Array<Record<string, unknown>> = [];
let inputBoxResult: string | undefined;

vi.doMock("vscode", () => ({
  ...vscodeStub,
  window: {
    showErrorMessage: vi.fn(),
    showInformationMessage: vi.fn(),
    showInputBox: async (options: Record<string, unknown>) => {
      inputBoxOptions.push(options);
      return inputBoxResult;
    }
  }
}));

const { NodeActionService, formatTakeOfflinePrompt } = await import(
  "../src/services/NodeActionService"
);

describe("formatTakeOfflinePrompt", () => {
  it("states the consequence before asking for the optional reason", () => {
    assert.equal(
      formatTakeOfflinePrompt("agent-1"),
      "New builds won't be scheduled on agent-1; running builds continue. Press Enter to confirm. The reason is optional."
    );
  });

  it("mentions busy executors when some are running builds", () => {
    assert.match(formatTakeOfflinePrompt("agent-1", 1), /1 executor is busy right now\./);
    assert.match(formatTakeOfflinePrompt("agent-1", 3), /3 executors are busy right now\./);
    assert.doesNotMatch(formatTakeOfflinePrompt("agent-1", 0), /busy right now/);
  });
});

describe("NodeActionService.promptOfflineReason", () => {
  it("shows the consequence and trims the optional reason", async () => {
    inputBoxOptions.length = 0;
    inputBoxResult = "  kernel upgrade  ";
    const service = new NodeActionService({} as never);

    assert.deepEqual(await service.promptOfflineReason("agent-1", 2), {
      reason: "kernel upgrade"
    });
    assert.equal(inputBoxOptions[0]?.title, "Take agent-1 offline");
    assert.match(String(inputBoxOptions[0]?.prompt), /2 executors are busy right now/);
  });

  it("resolves undefined when cancelled", async () => {
    inputBoxResult = undefined;
    const service = new NodeActionService({} as never);
    assert.equal(await service.promptOfflineReason("agent-1"), undefined);
  });
});

describe("NodeActionService.launchNodeAgent", () => {
  it("checks the selected controller before sending a launch request", async () => {
    const launchNodeAgent = vi
      .fn()
      .mockResolvedValue({ status: "not_launchable", details: { manualLaunchAllowed: true } });
    const service = new NodeActionService({ launchNodeAgent } as never);
    const environment = { scope: "global" as const, environmentId: "ci", url: "https://ci.test/" };
    const target = { environment, nodeUrl: `${environment.url}computer/agent/`, label: "agent" };
    const stale = () => {
      throw new Error("Controller changed");
    };
    assert.equal(await service.launchNodeAgent({ ...target, assertCurrent: stale }), false);
    assert.equal(launchNodeAgent.mock.calls.length, 0);
    assert.equal(await service.launchNodeAgent(target), false);
    assert.deepEqual(launchNodeAgent.mock.calls, [[environment, target.nodeUrl]]);
  });
});
