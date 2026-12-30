import assert from "node:assert/strict";
import { describe, it } from "vitest";
import type { JenkinsEnvironmentRef } from "../src/jenkins/JenkinsEnvironmentRef";
import type { JenkinsConsoleTextTail, JenkinsProgressiveConsoleHtml } from "../src/jenkins/types";
import {
  type ConsoleTextByteRange,
  HtmlConsoleStream,
  type HtmlConsoleStreamDataService
} from "../src/panels/buildDetails/HtmlConsoleStream";

const environment: JenkinsEnvironmentRef = {
  environmentId: "env-1",
  scope: "global",
  url: "https://jenkins.example/"
};

describe("HtmlConsoleStream", () => {
  it("continues at the server cursor after a full window and retains the annotator", async () => {
    const starts: number[] = [];
    const stream = new HtmlConsoleStream({
      environment,
      buildUrl: "https://jenkins.example/job/a/1/",
      maxConsoleChars: 10,
      dataService: {
        async getConsoleHtmlProgressive(_env, _url, start, annotator) {
          if (starts.length) assert.equal(annotator, "cursor");
          starts.push(start);
          return {
            html: starts.length === 1 ? "<b>abcdefghij</b>" : "x",
            textSize: 99 + starts.length,
            textSizeKnown: true,
            moreData: true,
            annotator: "cursor"
          };
        }
      },
      callbacks: {
        onConsoleHtmlAppend: () => {},
        onConsoleHtmlSet: () => assert.fail("unexpected reset")
      }
    });
    await stream.tryInitialize({
      text: "abcdefghij",
      truncated: true,
      bytesRead: 10,
      nextStart: 100,
      progressiveSupported: true
    });
    for (let i = 0; i < 5; ++i) stream.applyResult(await stream.fetchNext());
    assert.deepEqual(starts, [90, 100, 101, 102, 103, 104]);
  });

  it("tracks markup length without retaining appended HTML", async () => {
    const snapshot: JenkinsProgressiveConsoleHtml = {
      html: "<i>seed</i>",
      textSize: 4,
      textSizeKnown: true,
      moreData: true
    };
    const dataService: HtmlConsoleStreamDataService = {
      getConsoleHtmlProgressive: async () => snapshot
    };
    const appended: Array<{
      html: string;
      textRange: ConsoleTextByteRange;
      appendedTextRange: ConsoleTextByteRange;
    }> = [];
    const sets: Array<{
      html: string;
      truncated: boolean;
      textRange: ConsoleTextByteRange;
    }> = [];
    const stream = new HtmlConsoleStream({
      dataService,
      environment,
      buildUrl: "https://jenkins.example/job/example/1/",
      maxConsoleChars: 10,
      callbacks: {
        onConsoleHtmlAppend: (html, textRange, appendedTextRange) =>
          appended.push({ html, textRange, appendedTextRange }),
        onConsoleHtmlSet: (payload) => sets.push(payload)
      }
    });
    const state = stream as unknown as {
      consoleHtmlBuffer?: string;
      consoleHtmlBufferLength: number;
      snapshotLength: number;
    };

    assert.deepEqual(await stream.tryInitialize(undefined), {
      html: snapshot.html,
      truncated: false
    });
    assert.equal(state.consoleHtmlBuffer, undefined);
    assert.equal(state.consoleHtmlBufferLength, snapshot.html.length);

    const appendedHtml = "<b>x</b>";
    stream.applyResult({
      html: appendedHtml,
      textSize: 5,
      textSizeKnown: true,
      moreData: true
    });
    assert.deepEqual(appended, [
      {
        html: appendedHtml,
        textRange: { start: 0, end: 5 },
        appendedTextRange: { start: 4, end: 5 }
      }
    ]);
    assert.equal(state.consoleHtmlBufferLength, snapshot.html.length + appendedHtml.length);

    stream.applyResult({ html: "", textSize: 15, textSizeKnown: true, moreData: true });
    assert.equal(state.consoleHtmlBufferLength, 0);
    assert.equal(stream.shouldContinuePolling(), true);

    stream.applyResult({ html: "", textSize: 5, textSizeKnown: true, moreData: true });
    assert.equal(stream.shouldContinuePolling(), true);
    assert.equal(sets.length, 0);

    const resetHtml = "<i>tail</i>";
    stream.applyResult({
      html: resetHtml,
      textSize: 15,
      textSizeKnown: true,
      moreData: false
    });
    assert.deepEqual(sets, [
      { html: resetHtml, truncated: true, textRange: { start: 5, end: 15 } }
    ]);
    assert.equal(state.consoleHtmlBufferLength, resetHtml.length);
    assert.equal(stream.shouldContinuePolling(), false);

    stream.applyResult({ html: "", textSize: 26, textSizeKnown: true, moreData: true });
    stream.applyResult({ html: "", textSize: 26, textSizeKnown: true, moreData: false });
    assert.deepEqual(sets.at(-1), {
      html: "",
      truncated: true,
      textRange: { start: 16, end: 26 }
    });
    assert.equal(state.consoleHtmlBufferLength, 0);
    assert.equal(state.snapshotLength, 0);
    assert.equal(stream.shouldContinuePolling(), false);
  });

  it("uses UTF-8 bytes to align the initial HTML window with the text tail", async () => {
    let requestedStart = -1;
    const dataService: HtmlConsoleStreamDataService = {
      getConsoleHtmlProgressive: async (_environment, _buildUrl, start) => {
        requestedStart = start;
        return {
          html: "<span>éx</span>",
          textSize: 10,
          textSizeKnown: true,
          moreData: false
        };
      }
    };
    const stream = new HtmlConsoleStream({
      dataService,
      environment,
      buildUrl: "https://jenkins.example/job/example/1/",
      maxConsoleChars: 10,
      callbacks: {
        onConsoleHtmlAppend: () => undefined,
        onConsoleHtmlSet: () => undefined
      }
    });
    const textTail: JenkinsConsoleTextTail = {
      text: "éx",
      truncated: true,
      bytesRead: 3,
      nextStart: 10,
      progressiveSupported: true
    };

    await stream.tryInitialize(textTail);

    assert.equal(requestedStart, 7);
    assert.deepEqual(stream.getTextByteRange(), { start: 7, end: 10 });
  });
});
