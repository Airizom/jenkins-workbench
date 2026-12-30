import assert from "node:assert/strict";
import { describe, it, vi } from "vitest";
import type * as vscode from "vscode";
import type { JenkinsEnvironmentRef } from "../src/jenkins/JenkinsEnvironmentRef";
import { createEventEmitterVscodeMock } from "./helpers/vscodeMocks";

class TestUri {
  readonly fsPath: string;

  private constructor(
    readonly scheme: string,
    readonly path: string
  ) {
    this.fsPath = path;
  }

  static from(value: { scheme: string; path: string }): TestUri {
    return new TestUri(value.scheme, value.path);
  }

  toString(): string {
    return `${this.scheme}:${this.path}`;
  }
}

const { EventEmitter } = createEventEmitterVscodeMock();
type DocumentStub = { uri: TestUri | vscode.Uri; getText(): string };
const opened = new EventEmitter<DocumentStub>();
const changed = new EventEmitter<{ document: DocumentStub }>();
const vscodeMock = {
  EventEmitter,
  workspace: {
    onDidOpenTextDocument: opened.event,
    onDidChangeTextDocument: changed.event,
    onDidCloseTextDocument: new EventEmitter().event
  },
  Disposable: class {
    constructor(readonly dispose: () => void) {}
  },
  FileSystemError: {
    FileNotFound: (uri: TestUri) => new Error(`File not found: ${uri.toString()}`),
    NoPermissions: (message: string) => new Error(message)
  },
  FileType: {
    File: 1
  },
  Uri: TestUri
};

vi.doMock("vscode", () => vscodeMock);
const { ReplayDraftEditorCoordinator } = await import(
  "../src/services/ReplayDraftEditorCoordinator"
);
const { ReplayDraftFilesystem } = await import("../src/services/ReplayDraftFilesystem");
const { ReplayDraftSessionStore } = await import("../src/services/ReplayDraftSessionStore");

const environment: JenkinsEnvironmentRef = {
  environmentId: "env-1",
  scope: "workspace",
  url: "https://jenkins.example/"
};

const definition = {
  mainScript: "pipeline { agent any }",
  loadedScripts: []
};

it("reads document text only for registered replay drafts on open and change", () => {
  const store = new ReplayDraftSessionStore(new ReplayDraftFilesystem());
  const coordinator = new ReplayDraftEditorCoordinator(store);
  try {
    const document = {
      uri: TestUri.from({ scheme: "file", path: "/ordinary" }),
      getText: vi.fn(() => "")
    };
    opened.fire(document);
    changed.fire({ document });
    assert.equal(document.getText.mock.calls.length, 0);

    const session = store.createSession(
      environment,
      "https://jenkins.example/job/a/1/",
      "a",
      definition
    );
    const script = session.scripts[0];
    opened.fire({ uri: script.uri, getText: () => "opened" });
    assert.equal(script.currentContent, "opened");
    changed.fire({ document: { uri: script.uri, getText: () => "edited" } });
    assert.equal(script.currentContent, "edited");
  } finally {
    coordinator.dispose();
    store.dispose();
  }
});

describe("ReplayDraftSessionStore", () => {
  it("removes drafts created before session creation fails", () => {
    class FailingReplayDraftFilesystem extends ReplayDraftFilesystem {
      readonly createdUris: vscode.Uri[] = [];

      override createDraft(path: string, content: string): vscode.Uri {
        if (this.createdUris.length === 1) {
          throw new Error("draft creation failed");
        }
        const uri = super.createDraft(path, content);
        this.createdUris.push(uri);
        return uri;
      }
    }

    const filesystem = new FailingReplayDraftFilesystem();
    const store = new ReplayDraftSessionStore(filesystem);

    assert.throws(
      () =>
        store.createSession(environment, "https://jenkins.example/job/demo/1/", "demo #1", {
          ...definition,
          loadedScripts: [
            { displayName: "vars/helper.groovy", postField: "loadedScript", script: "return 1" }
          ]
        }),
      /draft creation failed/
    );

    assert.equal(filesystem.hasDraft(filesystem.createdUris[0]), false);
    assert.equal(store.hasDraft(filesystem.createdUris[0]), false);
  });

  it("keeps loaded-script drafts under the session directory despite dot segments", () => {
    const filesystem = new ReplayDraftFilesystem();
    const store = new ReplayDraftSessionStore(filesystem);
    const session = store.createSession(
      environment,
      "https://jenkins.example/job/demo/1/",
      "demo #1",
      {
        ...definition,
        loadedScripts: [
          { displayName: "../../x.groovy", postField: "loadedScript0", script: "return 1" },
          { displayName: "./vars/../helper.groovy", postField: "loadedScript1", script: "" },
          { displayName: "..", postField: "loadedScript2", script: "" }
        ]
      }
    );

    const paths = session.scripts.map((script) => script.uri.path);
    assert.deepEqual(paths.slice(1), [
      `/${session.sessionId}/x.groovy`,
      `/${session.sessionId}/vars/helper.groovy`,
      `/${session.sessionId}/LoadedScript.groovy`
    ]);
    for (const path of paths) {
      assert.ok(path.startsWith(`/${session.sessionId}/`));
      assert.ok(!path.split("/").some((segment) => segment === "." || segment === ".."));
    }
  });

  it("removes all session drafts when disposed", () => {
    const filesystem = new ReplayDraftFilesystem();
    const store = new ReplayDraftSessionStore(filesystem);
    const first = store.createSession(
      environment,
      "https://jenkins.example/job/demo/1/",
      "demo #1",
      definition
    );
    const second = store.createSession(
      environment,
      "https://jenkins.example/job/demo/2/",
      "demo #2",
      definition
    );

    store.dispose();

    for (const session of [first, second]) {
      assert.equal(store.getSession(session.sessionId), undefined);
      for (const script of session.scripts) {
        assert.equal(filesystem.hasDraft(script.uri), false);
        assert.equal(store.hasDraft(script.uri), false);
      }
    }
  });

  it("reindexes a retained draft when submission first identifies the queue", () => {
    const store = new ReplayDraftSessionStore(new ReplayDraftFilesystem());
    const url = "https://jenkins.example/job/demo/12/";
    const draft = store.createSession(environment, url, "#12", definition, 12);
    store.updateDraftContent(draft.scripts[0].uri, "unsaved changes");
    assert.equal(store.hasBoundSession(environment, url), false);
    assert.equal(store.bindQueueId(draft, 54), true);
    assert.equal(store.hasBoundSession(environment, url), true);
    assert.equal(store.hasBoundSession(environment, url.replace("/12/", "/13/")), false);
    assert.equal(store.getSessionForBuild(environment, url), undefined);
    const reopened = store.createSession(environment, url, "#12", definition, 12, 54);
    assert.equal(reopened, draft);
    assert.equal(store.buildSubmissionPayload(reopened).mainScript, "unsaved changes");
    assert.equal(store.bindQueueId(draft, 55), false);
    const other = store.createSession(environment, url, "#12", definition, 12, 55);
    assert.notEqual(other, draft);
    store.discardSession(draft.sessionId);
    assert.equal(store.getSessionForBuild(environment, url, 54), undefined);
    assert.equal(store.getSessionForBuild(environment, url, 55), other);
  });

  it("shares verified view aliases without conflating plugin paths or conflicting queues", () => {
    const store = new ReplayDraftSessionStore(new ReplayDraftFilesystem());
    const original = store.createSession(
      environment,
      "https://jenkins.example/job/demo/1/",
      "demo #1",
      definition,
      1,
      10
    );
    assert.equal(
      store.getSessionForBuild(environment, "https://jenkins.example/view/All/job/demo/1/", 10),
      original
    );
    assert.equal(
      store.getSessionForBuild(environment, "https://jenkins.example/job/demo/1/", 11),
      undefined
    );
    assert.equal(
      store.getSessionForBuild(
        environment,
        "https://jenkins.example/plugin/example/job/demo/1/",
        10
      ),
      undefined
    );
  });

  it("reuses the existing build session and its drafts until discarded", () => {
    const filesystem = new ReplayDraftFilesystem();
    const store = new ReplayDraftSessionStore(filesystem);
    const buildUrl = "https://jenkins.example/job/demo/1/";
    const first = store.createSession(environment, buildUrl, "demo #1", definition);
    const mainScript = first.scripts[0];
    store.updateDraftContent(mainScript.uri, "edited pipeline");
    const second = store.createSession(environment, buildUrl, "demo #1", {
      ...definition,
      mainScript: "new pipeline"
    });

    assert.equal(second, first);
    assert.equal(store.getSessionForBuild(environment, buildUrl), first);
    assert.equal(store.getSessionForUri(mainScript.uri), first);
    assert.equal(store.buildSubmissionPayload(second).mainScript, "edited pipeline");
    assert.equal(filesystem.hasDraft(mainScript.uri), true);

    store.discardSession(second.sessionId);

    assert.equal(store.getSessionForBuild(environment, buildUrl), undefined);
    assert.equal(store.getSession(first.sessionId), undefined);
    assert.equal(store.hasDraft(mainScript.uri), false);
    assert.equal(filesystem.hasDraft(mainScript.uri), false);
  });
});
