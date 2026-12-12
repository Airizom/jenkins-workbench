import assert from "node:assert/strict";
import { describe, it, vi } from "vitest";
import type { CurrentBranchState } from "../src/currentBranch/CurrentBranchTypes";
import { createThemeVscodeMock } from "./helpers/vscodeMocks";

vi.doMock("vscode", () => createThemeVscodeMock());
const { CurrentBranchCommandMapper } = await import(
  "../src/currentBranch/CurrentBranchCommandMapper"
);

describe("CurrentBranchCommandMapper.getActionUnavailableMessage", () => {
  it("explains that actions are unavailable while the current context is resolving", () => {
    const mapper = new CurrentBranchCommandMapper();
    const state: CurrentBranchState = { kind: "resolving" };
    const message = {
      severity: "info",
      message: "Resolving Jenkins status for the current repository and checkout."
    };

    assert.deepEqual(mapper.mapStateToResolution(state), { kind: "message", ...message });
    for (const action of ["triggerBuild", "openLatestBuild", "openLastFailedBuild"] as const) {
      assert.deepEqual(mapper.getActionUnavailableMessage(state, action), message);
    }
  });

  it("explains a missing branch job instead of silently doing nothing", () => {
    const mapper = new CurrentBranchCommandMapper();

    const message = mapper.getActionUnavailableMessage(createBranchMissingState(), "triggerBuild");

    assert.deepEqual(message, {
      severity: "info",
      message: 'No Jenkins job found for branch "feature/deploy" under main.'
    });
  });

  it("retains the latest build identity for Build Details", () => {
    const state = createMatchedState();
    if (state.kind !== "matched") throw new Error("Expected matched branch");
    const target = new CurrentBranchCommandMapper().getLatestBuildTarget({
      ...state,
      lastBuild: {
        number: 12,
        queueId: 54,
        result: "SUCCESS",
        building: false,
        url: "https://jenkins.example/job/app/12/"
      }
    });
    assert.deepEqual(target?.selectedRun, {
      buildNumber: 12,
      queueId: 54,
      completion: { result: "SUCCESS" }
    });
  });

  it("reports when a matched job has no builds to open", () => {
    const mapper = new CurrentBranchCommandMapper();
    const matched = createMatchedState();

    assert.deepEqual(mapper.getActionUnavailableMessage(matched, "openLatestBuild"), {
      severity: "info",
      message: 'No builds were found for "feature/deploy" yet.'
    });
    assert.equal(mapper.getActionUnavailableMessage(matched, "triggerBuild"), undefined);
    assert.equal(mapper.getActionUnavailableMessage(matched, "openLastFailedBuild"), undefined);
  });

  it("stays silent only for states whose resolution already carries a message", () => {
    const mapper = new CurrentBranchCommandMapper();
    const unlinked: CurrentBranchState = { kind: "unlinked" };

    assert.equal(mapper.getActionUnavailableMessage(unlinked, "triggerBuild"), undefined);
    assert.equal(
      mapper.getActionUnavailableMessage(createRequestFailedState(), "triggerBuild"),
      undefined
    );

    const resolution = mapper.mapStateToResolution(unlinked);
    assert.equal(resolution.kind, "resolved");
    assert.equal(resolution.message?.message, "The active repository is not linked to Jenkins.");
  });

  it("describes every remaining non-actionable state", () => {
    const mapper = new CurrentBranchCommandMapper();

    for (const kind of ["noGit", "noRepository", "ambiguousRepository"] as const) {
      const message = mapper.getActionUnavailableMessage({ kind }, "triggerBuild");
      assert.equal(message?.severity, "info");
      assert.ok(message?.message && message.message.length > 0, `expected a message for ${kind}`);
    }

    const detached = mapper.getActionUnavailableMessage(createDetachedHeadState(), "triggerBuild");
    assert.deepEqual(detached, {
      severity: "info",
      message: "Check out a branch to use current-branch Jenkins actions."
    });
  });
});

function createRepositoryInfo(): Extract<
  CurrentBranchState,
  { kind: "branchMissing" }
>["repository"] {
  return {
    repositoryUriString: "file:///workspace/app",
    repositoryLabel: "app",
    repositoryPath: "/workspace/app"
  };
}

function createLink(): Extract<CurrentBranchState, { kind: "branchMissing" }>["link"] {
  return {
    repositoryUri: "file:///workspace/app",
    environment: { scope: "workspace", environmentId: "env-1" },
    multibranchFolderUrl: "job/main/",
    multibranchLabel: "main"
  };
}

function createEnvironment(): Extract<
  CurrentBranchState,
  { kind: "branchMissing" }
>["environment"] {
  return {
    scope: "workspace",
    environmentId: "env-1",
    url: "https://jenkins.example/"
  };
}

function createBranchMissingState(): CurrentBranchState {
  return {
    kind: "branchMissing",
    repository: createRepositoryInfo(),
    branchName: "feature/deploy",
    link: createLink(),
    environment: createEnvironment()
  };
}

function createMatchedState(): CurrentBranchState {
  return {
    kind: "matched",
    repository: createRepositoryInfo(),
    branchName: "feature/deploy",
    link: createLink(),
    environment: createEnvironment(),
    resolvedTargetKind: "branch",
    jobName: "feature/deploy",
    jobUrl: "job/main/job/feature%2Fdeploy/"
  };
}

function createDetachedHeadState(): CurrentBranchState {
  return {
    kind: "detachedHead",
    repository: createRepositoryInfo(),
    link: createLink(),
    environment: createEnvironment()
  };
}

function createRequestFailedState(): CurrentBranchState {
  return {
    kind: "requestFailed",
    repository: createRepositoryInfo(),
    branchName: "feature/deploy",
    message: "Jenkins unavailable"
  };
}
