import assert from "node:assert/strict";
import type * as vscode from "vscode";
import { describe, it, vi } from "vitest";
import type { JenkinsEnvironmentRef } from "../src/jenkins/JenkinsEnvironmentRef";
import type { JenkinsfileMatcher } from "../src/validation/JenkinsfileMatcher";

const activeEditorListeners: Array<(editor?: vscode.TextEditor) => void> = [];
let activeTextEditor: vscode.TextEditor | undefined;
const statusBarItem = {
  text: "",
  backgroundColor: undefined as unknown,
  tooltip: undefined as unknown,
  command: undefined as unknown,
  show: vi.fn(),
  hide: vi.fn(),
  dispose: vi.fn()
};

vi.doMock("vscode", () => ({
  StatusBarAlignment: { Right: 1 },
  ThemeColor: class {
    constructor(readonly id: string) {}
  },
  window: {
    get activeTextEditor() {
      return activeTextEditor;
    },
    createStatusBarItem: () => statusBarItem,
    onDidChangeActiveTextEditor: (listener: (editor?: vscode.TextEditor) => void) => {
      activeEditorListeners.push(listener);
      return { dispose: () => undefined };
    }
  }
}));

// Sequential on purpose: concurrent dynamic imports can race `vi.doMock("vscode")`, so a module
// may load the default stub (no `window`) and fail intermittently under load.
const { JenkinsfileValidationStateStore } = await import(
  "../src/validation/JenkinsfileValidationStateStore"
);
const { JenkinsfileValidationStatusBar } = await import(
  "../src/validation/JenkinsfileValidationStatusBar"
);

const environment: JenkinsEnvironmentRef = {
  environmentId: "env-1",
  scope: "global",
  url: "https://jenkins.example/"
};

describe("JenkinsfileValidationStatusBar", () => {
  it("renders persistent states from the canonical store and keeps validating transient", () => {
    const firstDocument = createDocument("file:///workspace/Jenkinsfile");
    const secondDocument = createDocument("file:///workspace/Jenkinsfile.other");
    const stateStore = new JenkinsfileValidationStateStore();
    stateStore.setResultState(firstDocument, 0, environment);
    stateStore.setRequestFailedState(secondDocument, "Jenkins is unavailable", environment);
    activeTextEditor = { document: firstDocument } as vscode.TextEditor;

    const matcher = { matches: () => true } as unknown as JenkinsfileMatcher;
    const statusBar = new JenkinsfileValidationStatusBar(matcher, stateStore);

    assert.equal(statusBarItem.text, "$(check) Valid");

    activeTextEditor = { document: secondDocument } as vscode.TextEditor;
    activeEditorListeners[0](activeTextEditor);
    assert.equal(statusBarItem.text, "$(warning) Validation unavailable");
    assert.equal(backgroundColorId(), "statusBarItem.warningBackground");

    statusBar.setValidating(secondDocument, environment);
    assert.equal(statusBarItem.text, "$(sync~spin) Validating...");

    stateStore.setResultState(secondDocument, 2, environment, true);
    statusBar.refresh(secondDocument);
    assert.equal(statusBarItem.text, "$(error) Errors: 2 (stale)");
    assert.equal(backgroundColorId(), undefined);

    stateStore.setResultState(secondDocument, 2, environment);
    statusBar.refresh(secondDocument);
    assert.equal(statusBarItem.text, "$(error) Errors: 2");
    assert.equal(backgroundColorId(), "statusBarItem.errorBackground");

    statusBar.dispose();
  });

  it("matches and keys an editor once and rechecks eligibility on refresh", () => {
    activeTextEditor = undefined;
    const document = createDocument("file:///workspace/Jenkinsfile");
    const key = vi.spyOn(document.uri, "toString");
    const matches = vi.fn((candidate: vscode.TextDocument) => candidate === document);
    const statusBar = new JenkinsfileValidationStatusBar(
      { matches } as unknown as JenkinsfileMatcher,
      { getValidationState: () => ({ kind: "no-environment" }) }
    );
    statusBarItem.show.mockClear();
    statusBarItem.hide.mockClear();

    const editor = { document } as vscode.TextEditor;
    statusBar.handleActiveEditorChange(editor);
    assert.equal(matches.mock.calls.length, 1);
    assert.equal(key.mock.calls.length, 1);
    assert.equal(statusBarItem.show.mock.calls.length, 1);

    const other = createDocument("file:///workspace/README.md");
    statusBar.handleActiveEditorChange({ document: other } as vscode.TextEditor);
    assert.equal(statusBarItem.hide.mock.calls.length, 1);
    statusBar.handleActiveEditorChange(editor);
    assert.equal(statusBarItem.show.mock.calls.length, 2);

    matches.mockReturnValue(false);
    statusBar.refresh(document);
    assert.equal(statusBarItem.hide.mock.calls.length, 2);
    statusBar.dispose();
  });
});

function backgroundColorId(): string | undefined {
  return (statusBarItem.backgroundColor as { id: string } | undefined)?.id;
}

function createDocument(uri: string): vscode.TextDocument {
  return {
    uri: {
      toString: () => uri
    }
  } as vscode.TextDocument;
}
