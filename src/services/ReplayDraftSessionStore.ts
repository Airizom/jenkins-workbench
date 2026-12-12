import type * as vscode from "vscode";
import type { JenkinsEnvironmentRef } from "../jenkins/JenkinsEnvironmentRef";
import type { JenkinsReplayDefinition, JenkinsReplaySubmissionPayload } from "../jenkins/types";
import { normalizeJenkinsUrlForComparison, resolveBuildMutationTarget } from "../jenkins/urls";
import { isBuildQueueId } from "../shared/build/BuildCompletionEvidence";
import type { ReplayDraftFilesystem } from "./ReplayDraftFilesystem";

export interface ReplayDraftScript {
  uri: vscode.Uri;
  displayName: string;
  postField: string;
  isMainScript: boolean;
  originalContent: string;
  currentContent: string;
}

export interface ReplayDraftSession {
  sessionId: string;
  buildKey: string;
  environment: JenkinsEnvironmentRef;
  buildUrl: string;
  buildNumber?: number;
  queueId?: number;
  // A draft may outlive the panel or be reused from a different entry point.
  completion?: { result?: string };
  label: string;
  scripts: ReplayDraftScript[];
}

export function buildReplaySessionKey(
  environment: JenkinsEnvironmentRef,
  buildUrl: string,
  queueId?: number
): string {
  const url = normalizeJenkinsUrlForComparison(buildUrl, environment.url);
  const number = Number(url.split("/").at(-2));
  const source = url.startsWith(normalizeJenkinsUrlForComparison(environment.url))
    ? "configured"
    : "reported";
  const identity =
    resolveBuildMutationTarget(environment.url, buildUrl, number, source)?.identity ?? url;
  return JSON.stringify([environment.scope, environment.environmentId, identity, queueId]);
}

export class ReplayDraftSessionStore {
  private readonly sessions = new Map<string, ReplayDraftSession>();
  private readonly sessionsByBuildKey = new Map<string, string>();
  private readonly drafts = new Map<string, { sessionId: string; script: ReplayDraftScript }>();
  private nextSessionId = 1;

  constructor(private readonly filesystem: ReplayDraftFilesystem) {}

  dispose(): void {
    for (const sessionId of Array.from(this.sessions.keys())) {
      this.discardSession(sessionId);
    }
  }

  hasDraft(uri: vscode.Uri): boolean {
    return this.drafts.has(getUriKey(uri));
  }

  getSessionForUri(uri: vscode.Uri): ReplayDraftSession | undefined {
    const entry = this.drafts.get(getUriKey(uri));
    return entry ? this.sessions.get(entry.sessionId) : undefined;
  }

  getSession(sessionId: string): ReplayDraftSession | undefined {
    return this.sessions.get(sessionId);
  }

  getSessionForBuild(
    environment: JenkinsEnvironmentRef,
    buildUrl: string,
    queueId?: number
  ): ReplayDraftSession | undefined {
    const sessionId = this.sessionsByBuildKey.get(
      buildReplaySessionKey(environment, buildUrl, queueId)
    );
    return sessionId ? this.sessions.get(sessionId) : undefined;
  }

  hasBoundSession(environment: JenkinsEnvironmentRef, buildUrl: string): boolean {
    const key = buildReplaySessionKey(environment, buildUrl);
    for (const session of this.sessions.values()) {
      if (
        session.queueId !== undefined &&
        buildReplaySessionKey(session.environment, session.buildUrl) === key
      )
        return true;
    }
    return false;
  }

  /** A failed submission leaves this draft open. Move its lookup key when
   * the fresh status response identifies the previously anonymous run. */
  bindQueueId(session: ReplayDraftSession, queueId: number): boolean {
    if (!isBuildQueueId(queueId) || this.sessions.get(session.sessionId) !== session) return false;
    if (isBuildQueueId(session.queueId)) return session.queueId === queueId;
    const next = buildReplaySessionKey(session.environment, session.buildUrl, queueId);
    if (this.sessionsByBuildKey.has(next)) return false;
    this.sessionsByBuildKey.delete(session.buildKey);
    session.queueId = queueId;
    session.buildKey = next;
    this.sessionsByBuildKey.set(next, session.sessionId);
    return true;
  }

  createSession(
    environment: JenkinsEnvironmentRef,
    buildUrl: string,
    label: string,
    definition: JenkinsReplayDefinition,
    buildNumber?: number,
    queueId?: number
  ): ReplayDraftSession {
    const existing = this.getSessionForBuild(environment, buildUrl, queueId);
    if (existing) {
      return existing;
    }

    const sessionId = `replay-${Date.now()}-${this.nextSessionId++}`;
    const buildKey = buildReplaySessionKey(environment, buildUrl, queueId);
    const usedPaths = new Set<string>();
    const scripts: ReplayDraftScript[] = [];

    try {
      scripts.push(
        this.createScriptDraft(
          sessionId,
          "Jenkinsfile",
          "mainScript",
          definition.mainScript,
          true,
          usedPaths
        )
      );
      for (const script of definition.loadedScripts) {
        scripts.push(
          this.createScriptDraft(
            sessionId,
            script.displayName,
            script.postField,
            script.script,
            false,
            usedPaths
          )
        );
      }
    } catch (error) {
      for (const script of scripts) {
        if (this.filesystem.hasDraft(script.uri)) {
          this.filesystem.removeDraft(script.uri);
        }
      }
      throw error;
    }

    const session: ReplayDraftSession = {
      sessionId,
      buildKey,
      environment,
      buildUrl,
      buildNumber,
      queueId,
      label,
      scripts
    };

    this.sessions.set(sessionId, session);
    this.sessionsByBuildKey.set(buildKey, sessionId);
    for (const script of session.scripts) {
      this.drafts.set(getUriKey(script.uri), { sessionId, script });
    }
    return session;
  }

  updateDraftContent(uri: vscode.Uri, content: string): void {
    const entry = this.drafts.get(getUriKey(uri));
    if (!entry) {
      return;
    }
    entry.script.currentContent = content;
  }

  buildSubmissionPayload(session: ReplayDraftSession): JenkinsReplaySubmissionPayload {
    let mainScript: string | undefined;
    const loadedScripts: JenkinsReplaySubmissionPayload["loadedScripts"] = [];

    for (const script of session.scripts) {
      if (script.isMainScript) {
        mainScript = script.currentContent;
        continue;
      }

      loadedScripts.push({
        postField: script.postField,
        script: script.currentContent
      });
    }

    if (mainScript === undefined) {
      throw new Error("Replay session is missing its main Jenkinsfile draft.");
    }

    return {
      mainScript,
      loadedScripts
    };
  }

  restoreFilesystemContents(session: ReplayDraftSession): void {
    for (const script of session.scripts) {
      this.filesystem.updateDraftContent(script.uri, script.currentContent);
    }
  }

  discardSession(sessionId: string): void {
    const session = this.sessions.get(sessionId);
    if (!session) {
      return;
    }

    for (const script of session.scripts) {
      this.drafts.delete(getUriKey(script.uri));
      if (this.filesystem.hasDraft(script.uri)) {
        this.filesystem.removeDraft(script.uri);
      }
    }

    this.sessions.delete(sessionId);
    if (this.sessionsByBuildKey.get(session.buildKey) === sessionId) {
      this.sessionsByBuildKey.delete(session.buildKey);
    }
  }

  private createScriptDraft(
    sessionId: string,
    displayName: string,
    postField: string,
    content: string,
    isMainScript: boolean,
    usedPaths: Set<string>
  ): ReplayDraftScript {
    const path = reserveUniquePath(
      `/${sessionId}/${buildReadablePath(displayName, isMainScript)}`,
      usedPaths
    );
    const uri = this.filesystem.createDraft(path, content);
    return {
      uri,
      displayName,
      postField,
      isMainScript,
      originalContent: content,
      currentContent: content
    };
  }
}

function buildReadablePath(displayName: string, isMainScript: boolean): string {
  if (isMainScript) {
    return "Jenkinsfile";
  }

  const segments = displayName
    .split(/[\\/]+/)
    .map((segment) => sanitizeSegment(segment))
    .filter((segment) => segment.length > 0 && segment !== "." && segment !== "..");
  if (segments.length === 0) {
    return "LoadedScript.groovy";
  }
  return segments.join("/");
}

function sanitizeSegment(segment: string): string {
  return segment.trim().replace(/[<>:"|?*%#]+/g, "_");
}

function reserveUniquePath(path: string, usedPaths: Set<string>): string {
  if (!usedPaths.has(path)) {
    usedPaths.add(path);
    return path;
  }

  const slashIndex = path.lastIndexOf("/");
  const directory = slashIndex >= 0 ? path.slice(0, slashIndex + 1) : "";
  const filename = slashIndex >= 0 ? path.slice(slashIndex + 1) : path;
  const extensionIndex = filename.lastIndexOf(".");
  const basename = extensionIndex >= 0 ? filename.slice(0, extensionIndex) : filename;
  const extension = extensionIndex >= 0 ? filename.slice(extensionIndex) : "";

  let counter = 2;
  while (true) {
    const candidate = `${directory}${basename}-${counter}${extension}`;
    if (!usedPaths.has(candidate)) {
      usedPaths.add(candidate);
      return candidate;
    }
    counter += 1;
  }
}

function getUriKey(uri: vscode.Uri): string {
  return uri.toString();
}
