import * as vscode from "vscode";
import type { JenkinsDataService } from "../../jenkins/JenkinsDataService";
import type { BuildFollowUpService } from "../../services/buildFollow/BuildFollowUpService";
import type { ReplayDraftManager, ReplayDraftSession } from "../../services/ReplayDraftManager";
import { buildReplaySessionKey } from "../../services/ReplayDraftSessionStore";
import {
  type BuildActionGuard,
  buildResultsCompatible
} from "../../shared/build/BuildCompletionEvidence";
import { formatActionError } from "../CommandUtils";
import { type BuildActionTarget, verifyBuildSource } from "./BuildCommandTargets";
import type { BuildCommandRefreshHost } from "./BuildCommandTypes";

export type ReplayBuildTarget = Pick<
  BuildActionTarget,
  "environment" | "buildUrl" | "buildNumber" | "label" | "queueId" | "result" | "isBuilding"
>;

export class ReplayBuildWorkflow {
  private readonly submitting = new Set<string>();
  private readonly pendingOpenSessions = new Map<string, Promise<ReplayDraftSession | undefined>>();

  constructor(
    private readonly dataService: JenkinsDataService,
    private readonly draftManager: ReplayDraftManager,
    private readonly buildFollowUp: BuildFollowUpService,
    private readonly currentController: (
      environment: ReplayDraftSession["environment"]
    ) => boolean = () => true
  ) {}

  async openReplay(
    target: ReplayBuildTarget,
    isCurrent: BuildActionGuard = () => true
  ): Promise<void> {
    if (!isCurrent()) return;
    const buildKey = buildReplaySessionKey(
      target.environment,
      target.buildUrl,
      isCurrent.evidence?.queueId ?? target.queueId
    );
    const pending = this.pendingOpenSessions.get(buildKey);
    if (pending) {
      const opened = await pending;
      if (!isCurrent()) return;
      // A pending panel request may have been abandoned by navigation.
      if (!opened) return this.openReplay(target, isCurrent);
      if (!this.recordSource(opened, target, isCurrent)) return;
      this.showReplayOpenedMessage(target.label);
      return;
    }

    const openPromise = this.openReplaySession(target, isCurrent);
    this.pendingOpenSessions.set(buildKey, openPromise);
    try {
      if (!(await openPromise)) return;
    } catch (error) {
      void vscode.window.showErrorMessage(
        `Unable to open replay drafts for ${target.label}: ${formatActionError(error)}`
      );
      return;
    } finally {
      if (this.pendingOpenSessions.get(buildKey) === openPromise) {
        this.pendingOpenSessions.delete(buildKey);
      }
    }

    this.showReplayOpenedMessage(target.label);
  }

  async runDraft(refreshHost: BuildCommandRefreshHost, uri?: vscode.Uri): Promise<void> {
    const session = await this.resolveSessionForRun(
      uri ?? vscode.window.activeTextEditor?.document.uri
    );
    if (!session || this.submitting.has(session.sessionId)) return;
    this.submitting.add(session.sessionId);
    try {
      const active = () => this.currentController(session.environment);
      if (!active())
        throw new Error("The Jenkins environment changed. Reopen the build to replay.");
      const payload = this.draftManager.buildSubmissionPayload(session);
      const { prepared, result } = await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: `Running replay for ${session.label}...`,
          cancellable: false
        },
        async () => {
          // Read the next build number before submitting so the new build can be told apart.
          const prepared = await this.buildFollowUp.prepare({
            kind: "cause",
            environment: session.environment,
            sourceBuildUrl: session.buildUrl,
            sourceBuildNumber: session.buildNumber,
            cause: "replay",
            mayReturnQueueItem: true
          });
          // A draft can stay open across panel navigation and controller edits.
          // Use its own numbered run and a fresh, small status projection.
          if (!active())
            throw new Error("The Jenkins environment changed. Reopen the build to replay.");
          const verified =
            session.buildNumber !== undefined &&
            (await verifyBuildSource(
              this.dataService,
              {
                environment: session.environment,
                buildUrl: session.buildUrl,
                buildNumber: session.buildNumber,
                queueId: session.queueId,
                isBuilding: session.completion ? false : undefined,
                result: session.completion?.result
              },
              active
            ));
          if (!verified) throw new Error("The source build changed. Reopen the build to replay.");
          // If submission fails, retain the identity for a retry of this draft.
          if (
            verified.queueId !== undefined &&
            session.queueId !== verified.queueId &&
            !this.draftManager.bindQueueId(session, verified.queueId)
          )
            throw new Error(
              "The replay draft closed or another draft is open for this run. Reopen the intended draft."
            );
          if (verified.isBuilding === false) session.completion = { result: verified.result };
          const result = await this.dataService.runReplay(
            session.environment,
            session.buildUrl,
            payload,
            active
          );
          return { prepared, result };
        }
      );

      const closeSucceeded = await this.draftManager.discardSession(session.sessionId, {
        closeTabs: true
      });
      if (!closeSucceeded) {
        console.warn(`Replay draft tabs for ${session.label} could not be closed cleanly.`);
      }

      const location = result.location ?? result.queueLocation ?? result.buildLocation;
      this.buildFollowUp.announceAndFollow(prepared, {
        location,
        requestedMessage: `Replay requested for ${session.label}`,
        plainMessage: location
          ? `Replay started for ${session.label}. Location: ${location}`
          : `Replay started for ${session.label}.`,
        refresh: () =>
          refreshHost.fullEnvironmentRefresh({ environmentId: session.environment.environmentId })
      });
    } catch (error) {
      void vscode.window.showErrorMessage(
        `Failed to run replay for ${session.label}: ${formatActionError(error)}`
      );
    } finally {
      this.submitting.delete(session.sessionId);
    }
  }

  private async resolveSessionForRun(
    uri: vscode.Uri | undefined
  ): Promise<ReplayDraftSession | null> {
    if (uri) {
      const direct = this.draftManager.getSessionForUri(uri);
      if (direct) {
        return direct;
      }
    }

    const visibleSessions = this.draftManager.getVisibleSessions();
    if (visibleSessions.length === 1) {
      return visibleSessions[0] ?? null;
    }

    if (visibleSessions.length > 1) {
      const selection = await vscode.window.showQuickPick(
        visibleSessions.map((session) => ({
          label: session.label,
          description: session.buildUrl,
          session
        })),
        {
          placeHolder: "Select which replay draft session to run"
        }
      );
      return selection?.session ?? null;
    }

    void vscode.window.showInformationMessage("Open a replay draft to run it.");
    return null;
  }

  // A retained draft may have learned its queue on a failed submission.
  // Resolve only ambiguous reopens, preserving the existing fast path.
  private needsQueueLookup(target: ReplayBuildTarget, active: BuildActionGuard) {
    return (
      target.queueId === undefined &&
      active.evidence?.queueId === undefined &&
      this.draftManager.hasBoundSession(target.environment, target.buildUrl)
    );
  }

  private async resolveQueuedSource(target: ReplayBuildTarget, active: BuildActionGuard) {
    const verified = await verifyBuildSource(this.dataService, target, active);
    if (!verified || !active()) return;
    const queueId = active.evidence?.queueId ?? verified.queueId;
    if (queueId === undefined)
      throw new Error(
        "Jenkins could not identify the run. Use the open draft or close it before trying again."
      );
    return { ...verified, queueId };
  }

  private findSession(target: ReplayBuildTarget, active: BuildActionGuard) {
    const { environment, buildUrl } = target;
    const queueId = active.evidence?.queueId ?? target.queueId;
    return (
      this.draftManager.getSessionForBuild(environment, buildUrl, queueId) ??
      (queueId === undefined
        ? undefined
        : this.draftManager.getSessionForBuild(environment, buildUrl))
    );
  }

  private recordSource(
    session: ReplayDraftSession,
    selection: ReplayBuildTarget,
    active: BuildActionGuard
  ): boolean {
    const target = active.evidence ?? selection;
    if (
      (session.completion &&
        (target.isBuilding === true ||
          !buildResultsCompatible(session.completion.result, target.result))) ||
      (target.queueId !== undefined &&
        session.queueId !== target.queueId &&
        (session.queueId !== undefined || !this.draftManager.bindQueueId(session, target.queueId)))
    ) {
      void vscode.window.showWarningMessage(
        "The open replay draft belongs to a different run. Close it before opening this build."
      );
      return false;
    }
    if (target.isBuilding === false)
      session.completion = { result: target.result ?? session.completion?.result };
    return true;
  }

  private async openReplaySession(
    selection: ReplayBuildTarget,
    isCurrent: BuildActionGuard
  ): Promise<ReplayDraftSession | undefined> {
    const target = this.needsQueueLookup(selection, isCurrent)
      ? await this.resolveQueuedSource(selection, isCurrent)
      : selection;
    if (!target || !isCurrent()) return;
    const existing = this.findSession(target, isCurrent);
    if (existing) return this.revealSession(existing, target, isCurrent);
    const definition = await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: `Loading replay for ${target.label}...`,
        cancellable: false
      },
      () => this.dataService.getReplayDefinition(target.environment, target.buildUrl)
    );
    if (!isCurrent()) return;
    // Another entry point may have opened a draft while the definition loaded.
    const source = this.needsQueueLookup(target, isCurrent)
      ? await this.resolveQueuedSource(target, isCurrent)
      : target;
    if (!source || !isCurrent()) return;
    const session =
      this.findSession(source, isCurrent) ??
      this.draftManager.createSession(
        source.environment,
        source.buildUrl,
        source.label,
        definition,
        source.buildNumber,
        isCurrent.evidence?.queueId ?? source.queueId
      );
    return this.revealSession(session, source, isCurrent);
  }

  private async revealSession(
    session: ReplayDraftSession,
    target: ReplayBuildTarget,
    isCurrent: BuildActionGuard
  ) {
    if (!this.recordSource(session, target, isCurrent)) return;
    await this.draftManager.openSession(session);
    if (!isCurrent() || !this.recordSource(session, target, isCurrent)) return;
    return session;
  }

  private showReplayOpenedMessage(label: string): void {
    void vscode.window.showInformationMessage(`Opened replay drafts for ${label}.`);
  }
}
