import { readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";

const { contributes } = JSON.parse(readFileSync("package.json", "utf8")) as {
  contributes: {
    commands: { command: string; title: string }[];
    menus: { commandPalette: { command: string; when?: string }[] };
  };
};

// Independent commands may prompt for their own inputs, e.g. Add Environment.
const independent = `
openJobHistory findBuildByGitCommit openCurrentCommitBuild watchCurrentCommit manageCommitWatches
addEnvironment editEnvironment testConnection removeEnvironment signInWithBrowserSso
signInToEnvironment openEnvironmentDeclaration showHiddenEnvironments exportEnvironments
importEnvironments shareEnvironmentInSettings goToJob filterJobsAll filterJobsFailing
filterJobsRunning filterJobs showNodeCapacity createNode showFollowedBuilds openBuild refresh
linkCurrentRepository unlinkCurrentRepository currentBranchActions openCurrentBranchInJenkins
triggerCurrentBranchBuild newItem jenkinsfile.selectValidationEnvironment
jenkinsfile.clearDiagnostics jenkinsfile.showValidationOutput configureBuildDiagnostics
refreshBuildDiagnostics showBuildDiagnosticOutput
`
  .trim()
  .split(/\s+/);

const targeted = `
triggerBuild abortBuild terminateBuild killBuild approveInput rejectInput cancelQueueItem
replayBuild replayWithLocalJenkinsfile quickReplayBuild deleteBuild keepBuildForever
stopKeepingBuild editBuildDescription editBuildDisplayName rebuildBuild rebuildBuildWithChanges
openInJenkins compareWithBuild showBuildDetails showNodeDetails takeNodeOffline bringNodeOnline
launchNodeAgent editNodeLabels disconnectNodeAgent showNodeAgentLog copyNode deleteNode
previewBuildLog followBuild followQueueItem stopFollowing openLastFailedBuild copyJenkinsLink
copyWorkbenchLink viewJobConfig updateJobConfig previewArtifact downloadArtifact
downloadAllArtifacts previewWorkspaceFile filterBranches viewMultibranchScanLog scanMultibranch
clearBranchFilter configureWatchNotifications watchJob unwatchJob pinJob unpinJob removeMissingPins linkRepositoryHere
enableJob disableJob renameJob deleteJob copyJob
`
  .trim()
  .split(/\s+/);

const hidden = [
  "abortBuild.single",
  "cancelQueueItem.single",
  "pinJob.single",
  "unpinJob.single",
  "hideEnvironment",
  "filterJobsActive",
  "loadMoreBuilds",
  "openBuildByNumber"
];
const contextual = {
  compareSelectedBuilds:
    "jenkinsWorkbench.bulkSelection.compare && focusedView == jenkinsWorkbench.tree",
  runReplayDraft: "resourceScheme == jenkins-replay",
  submitBuildDescription: "resourceScheme == jenkins-build-description",
  submitJobConfig: "resourceScheme == jenkins-config",
  "jenkinsfile.validateActive": "jenkinsWorkbench.jenkinsfileActive"
};

describe("Jenkins command inventory", () => {
  const id = (name: string) => `jenkinsWorkbench.${name}`;
  const conditions = new Map(
    contributes.menus.commandPalette.map((item) => [item.command, item.when])
  );
  it("classifies each contributed command exactly once", () => {
    expect(targeted).toHaveLength(58);
    const inventory = [...independent, ...targeted, ...hidden, ...Object.keys(contextual)].map(id);
    expect(inventory.sort()).toEqual(contributes.commands.map((item) => item.command).sort());
  });
  it("keeps standalone workflows visible with the sidebar closed", () => {
    for (const name of [...targeted, ...independent])
      expect(conditions.get(id(name)), name).toBeUndefined();
  });
  it("keeps aliases hidden, editor commands scoped and titles unique", () => {
    for (const name of hidden) expect(conditions.get(id(name)), name).toBe("false");
    for (const [name, condition] of Object.entries(contextual))
      expect(conditions.get(id(name)), name).toBe(condition);
    const titles = contributes.commands
      .filter(({ command }) => conditions.get(command) !== "false")
      .map((item) => item.title);
    expect(new Set(titles).size).toEqual(titles.length);
  });
});
