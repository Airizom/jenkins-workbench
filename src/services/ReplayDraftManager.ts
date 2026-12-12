import type * as vscode from "vscode";
import type { JenkinsEnvironmentRef } from "../jenkins/JenkinsEnvironmentRef";
import type { JenkinsReplayDefinition, JenkinsReplaySubmissionPayload } from "../jenkins/types";
import { ReplayDraftEditorCoordinator } from "./ReplayDraftEditorCoordinator";
import type { ReplayDraftFilesystem } from "./ReplayDraftFilesystem";
import { type ReplayDraftSession, ReplayDraftSessionStore } from "./ReplayDraftSessionStore";

export type { ReplayDraftSession } from "./ReplayDraftSessionStore";

export class ReplayDraftManager implements vscode.Disposable {
  private readonly store: ReplayDraftSessionStore;
  private readonly editorCoordinator: ReplayDraftEditorCoordinator;

  constructor(filesystem: ReplayDraftFilesystem) {
    this.store = new ReplayDraftSessionStore(filesystem);
    this.editorCoordinator = new ReplayDraftEditorCoordinator(this.store);
  }

  dispose(): void {
    this.editorCoordinator.dispose();
    this.store.dispose();
  }

  getSessionForUri(uri: vscode.Uri): ReplayDraftSession | undefined {
    return this.store.getSessionForUri(uri);
  }

  getSessionForBuild(
    environment: JenkinsEnvironmentRef,
    buildUrl: string,
    queueId?: number
  ): ReplayDraftSession | undefined {
    return this.store.getSessionForBuild(environment, buildUrl, queueId);
  }

  hasBoundSession(environment: JenkinsEnvironmentRef, buildUrl: string): boolean {
    return this.store.hasBoundSession(environment, buildUrl);
  }

  getVisibleSessions(): ReplayDraftSession[] {
    return this.editorCoordinator.getVisibleSessions();
  }

  bindQueueId(session: ReplayDraftSession, queueId: number): boolean {
    return this.store.bindQueueId(session, queueId);
  }

  createSession(
    environment: JenkinsEnvironmentRef,
    buildUrl: string,
    label: string,
    definition: JenkinsReplayDefinition,
    buildNumber?: number,
    queueId?: number
  ): ReplayDraftSession {
    return this.store.createSession(environment, buildUrl, label, definition, buildNumber, queueId);
  }

  async openSession(session: ReplayDraftSession, focusUri?: vscode.Uri): Promise<void> {
    await this.editorCoordinator.openSession(session, focusUri);
  }

  buildSubmissionPayload(session: ReplayDraftSession): JenkinsReplaySubmissionPayload {
    return this.store.buildSubmissionPayload(session);
  }

  async discardSession(sessionId: string, options?: { closeTabs?: boolean }): Promise<boolean> {
    return this.editorCoordinator.discardSession(sessionId, options);
  }
}
