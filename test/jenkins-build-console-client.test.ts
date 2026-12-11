import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { describe, it, vi } from "vitest";
import { JenkinsBuildConsoleClient } from "../src/jenkins/client/JenkinsBuildConsoleClient";
import { JenkinsRequestError } from "../src/jenkins/errors";
import { createJenkinsClientContext } from "./helpers/jenkinsClientContext";

function streamResponse(text: string) {
  const bytes = Buffer.from(text);
  const stream = Readable.from([bytes.subarray(0, -1), bytes.subarray(-1)]);
  return { stream, headers: {}, abort: () => stream.destroy() };
}

describe("JenkinsBuildConsoleClient", () => {
  it.each(["é", "😀"])(
    "advances a one-byte progressive read past an initial %s",
    async (character) => {
      const body = Buffer.from(`${character}abcde`);
      const client = new JenkinsBuildConsoleClient(
        createJenkinsClientContext({
          requestStream: async (url) => {
            const start = Number(new URL(url).searchParams.get("start"));
            const remaining = body.subarray(start);
            const stream = Readable.from([remaining]);
            return {
              stream,
              headers: {
                "content-length": String(remaining.length),
                "x-text-size": String(body.length),
                "x-more-data": "false"
              },
              abort: () => stream.destroy()
            };
          }
        })
      );

      let start = 0;
      let text = "";
      let moreData = true;
      while (moreData) {
        const result = await client.getConsoleTextProgressive(
          "https://jenkins.example.com/job/test/1/",
          start,
          1
        );
        assert.ok(result.textSize > start);
        text += result.text;
        start = result.textSize;
        moreData = result.moreData;
      }

      assert.equal(text, `${character}abcde`);
      assert.equal(start, body.length);
    }
  );

  it("reports a head read as truncated when Content-Length exceeds the byte budget", async () => {
    const client = new JenkinsBuildConsoleClient(
      createJenkinsClientContext({
        requestStream: async () => {
          const stream = Readable.from([Buffer.from("abcdef")]);
          return {
            stream,
            headers: { "content-length": "100" },
            abort: () => stream.destroy()
          };
        }
      })
    );

    const result = await client.getConsoleTextHead("https://jenkins.example.com/job/test/1/", 10);

    assert.deepEqual(result, { text: "abcdef", truncated: true, bytesRead: 6 });
  });

  it.each([undefined, 0, -1])(
    "gets the complete console text once for limit %s",
    async (maxChars) => {
      const requestText = vi.fn(async () => "é😀");
      const requestHeaders = vi.fn(async () => ({}));
      const client = new JenkinsBuildConsoleClient(
        createJenkinsClientContext({ requestHeaders, requestText })
      );

      const result = await client.getConsoleText(
        "https://jenkins.example.com/job/test/1/",
        maxChars
      );

      assert.deepEqual(result, { text: "é😀", truncated: false, bytesRead: 6 });
      assert.deepEqual(requestText.mock.calls, [
        ["https://jenkins.example.com/job/test/1/consoleText"]
      ]);
      assert.equal(requestHeaders.mock.calls.length, 0);
    }
  );

  it.each([1, 7, 50, 1024])("retains the same Unicode suffix with %i-byte chunks", async (size) => {
    const input = "123é😀界".repeat(50);
    const bytes = Buffer.from(input);
    const stream = Readable.from(
      Array.from({ length: Math.ceil(bytes.length / size) }, (_, i) =>
        bytes.subarray(i * size, (i + 1) * size)
      )
    );
    const client = new JenkinsBuildConsoleClient(
      createJenkinsClientContext({
        requestHeaders: async () => ({}),
        requestStream: async () => ({ stream, headers: {}, abort: () => stream.destroy() })
      })
    );
    const result = await client.getConsoleTextTail("https://jenkins.example/job/a/1/", 17);
    assert.equal(result.text, Array.from(input).slice(-17).join(""));
    assert.equal(result.nextStart, bytes.length);
    assert.equal(result.bytesRead, Buffer.byteLength(result.text));
  });

  it("bounds an ignored offset and preserves the server cursor and split emoji", async () => {
    const client = new JenkinsBuildConsoleClient(
      createJenkinsClientContext({
        requestHeaders: async () => ({ "x-text-size": "1000" }),
        requestStream: async () => ({
          ...streamResponse(`${"a".repeat(1000)}é😀`),
          headers: { "x-text-size": "1006" }
        })
      })
    );
    assert.deepEqual(await client.getConsoleTextTail("https://jenkins.example/job/a/1/", 2), {
      text: "é😀",
      nextStart: 1006,
      truncated: true,
      progressiveSupported: true,
      bytesRead: 6
    });
  });

  it.each([404, 405])("falls back when progressive HEAD returns %s", async (statusCode) => {
    const requestStream = vi.fn(async () => streamResponse("complete console text"));
    const client = new JenkinsBuildConsoleClient(
      createJenkinsClientContext({
        requestHeaders: async () => {
          throw new JenkinsRequestError("Progressive HEAD unsupported", statusCode);
        },
        requestStream
      })
    );

    const result = await client.getConsoleTextTail("https://jenkins.example.com/job/test/1/", 4);

    assert.equal(result.text, "text");
    assert.equal(result.progressiveSupported, false);
    assert.equal(requestStream.mock.calls.length, 1);
  });

  it("uses UTF-8 offsets and code-point boundaries in the console text fallback", async () => {
    const client = new JenkinsBuildConsoleClient(
      createJenkinsClientContext({
        requestHeaders: async () => {
          throw new JenkinsRequestError("Progressive HEAD unsupported", 405);
        },
        requestStream: async () => streamResponse("é😀")
      })
    );

    const result = await client.getConsoleTextTail("https://jenkins.example.com/job/test/1/", 1);

    assert.equal(result.text, "😀");
    assert.equal(result.nextStart, 6);
    assert.equal(result.bytesRead, 4);
    assert.equal(result.truncated, true);
    assert.equal(result.progressiveSupported, false);
  });

  it("uses a UTF-8 offset when a non-positive tail limit returns the complete log", async () => {
    const client = new JenkinsBuildConsoleClient(
      createJenkinsClientContext({
        requestText: async () => "é😀"
      })
    );

    const result = await client.getConsoleTextTail("https://jenkins.example.com/job/test/1/", 0);

    assert.equal(result.text, "é😀");
    assert.equal(result.nextStart, 6);
    assert.equal(result.bytesRead, 6);
    assert.equal(result.truncated, false);
    assert.equal(result.progressiveSupported, false);
  });

  it.each([
    ["timeout", new Error("Request timed out")],
    ["authentication failure", new JenkinsRequestError("Unauthorized", 401)],
    ["server failure", new JenkinsRequestError("Internal Server Error", 500)]
  ])("propagates a %s without downloading the complete log", async (_name, error) => {
    const requestStream = vi.fn(async () => streamResponse("complete console text"));
    const client = new JenkinsBuildConsoleClient(
      createJenkinsClientContext({
        requestHeaders: async () => {
          throw error;
        },
        requestStream
      })
    );

    await assert.rejects(
      client.getConsoleTextTail("https://jenkins.example.com/job/test/1/", 4),
      (thrown) => thrown === error
    );
    assert.equal(requestStream.mock.calls.length, 0);
  });
});
