import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import type { ClientRequest, IncomingMessage } from "node:http";
import * as realHttp from "node:http";
import { PassThrough } from "node:stream";
import { text } from "node:stream/consumers";
import { describe, it, vi } from "vitest";
import { JenkinsMaxBytesError, JenkinsRequestError } from "../src/jenkins/errors";

// `node:http` resolves to an immutable ES module namespace under vitest, so the
// `http.request` monkeypatch below can only work against a mutable copy that the
// module under test also imports.
const http = { ...realHttp };
vi.doMock("node:http", () => http);
const { requestJenkinsStream } = await import("../src/jenkins/request/streamRequest");
const { request } = await import("../src/jenkins/request/standardRequest");

type TestResponse = IncomingMessage & PassThrough;

function createResponse(): TestResponse {
  const response = new PassThrough() as unknown as TestResponse;
  response.headers = { "content-type": "text/plain" };
  response.statusCode = 200;
  response.statusMessage = "OK";
  return response;
}

function createRequest(onEnd: () => void): ClientRequest {
  const request = new EventEmitter() as ClientRequest;
  request.write = (() => true) as ClientRequest["write"];
  request.end = (() => {
    setImmediate(onEnd);
    return request;
  }) as ClientRequest["end"];
  request.destroy = ((error?: Error) => {
    if (error) {
      request.emit("error", error);
    }
    request.emit("close");
    return request;
  }) as ClientRequest["destroy"];
  return request;
}

function mockHttpRequest(
  response: IncomingMessage,
  ...redirectResponses: IncomingMessage[]
): () => void {
  const originalRequest = http.request;
  const responses = [response, ...redirectResponses];
  const fakeRequest = ((...args: unknown[]) => {
    const callback = args.find(
      (arg): arg is (incoming: IncomingMessage) => void => typeof arg === "function"
    );
    const currentResponse = responses.shift() ?? response;
    return createRequest(() => callback?.(currentResponse));
  }) as typeof http.request;

  Object.defineProperty(http, "request", { value: fakeRequest });
  return () => Object.defineProperty(http, "request", { value: originalRequest });
}

it.each(["socket inactivity", "absolute deadline"])("times out on %s", async (trigger) => {
  vi.useFakeTimers();
  const req = createRequest(() => {});
  const destroy = vi.spyOn(req, "destroy");
  const transport = vi.spyOn(http, "request").mockReturnValue(req);
  try {
    const pending = request("http://jenkins.test/", { parseJson: false, timeoutMs: 100 });
    if (trigger === "socket inactivity") {
      req.emit("timeout");
    } else {
      vi.advanceTimersByTime(100);
    }
    await assert.rejects(pending, { code: "ETIMEDOUT" });
    vi.advanceTimersByTime(100);
    assert.equal(destroy.mock.calls.length, 1);
  } finally {
    transport.mockRestore();
    vi.useRealTimers();
  }
});

function waitForStreamError(stream: NodeJS.ReadableStream): Promise<Error> {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      cleanup();
      reject(new Error("Timed out waiting for stream error."));
    }, 1000);
    const onError = (error: Error): void => {
      cleanup();
      resolve(error);
    };
    const onEnd = (): void => {
      cleanup();
      reject(new Error("Stream ended before timeout error."));
    };
    const cleanup = (): void => {
      clearTimeout(timeout);
      stream.off("error", onError);
      stream.off("end", onEnd);
    };
    stream.once("error", onError);
    stream.once("end", onEnd);
  });
}

describe.each(["standard", "streaming"])("%s response byte limit", (mode) => {
  it.each([4, 3])("counts split UTF-8 bytes with maxBytes=%i", async (maxBytes) => {
    const response = createResponse();
    const restore = mockHttpRequest(response);
    try {
      const url = "http://jenkins.test/";
      const body =
        mode === "streaming"
          ? requestJenkinsStream(url, { maxBytes }).then(({ stream }) => text(stream))
          : request<string>(url, { parseJson: false, returnText: true, maxBytes });
      const bytes = Buffer.from("a€");
      response.write(bytes.subarray(0, 2));
      response.end(bytes.subarray(2));
      if (maxBytes === 4) {
        assert.equal(await body, "a€");
      } else {
        await assert.rejects(body, JenkinsMaxBytesError);
      }
    } finally {
      restore();
    }
  });
});

describe("requestJenkinsStream", () => {
  it("rejects and destroys POST redirects that cannot be followed", async () => {
    const response = createResponse();
    response.statusCode = 302;
    response.headers.location = "/final";
    const restoreHttpRequest = mockHttpRequest(response);

    try {
      await assert.rejects(
        requestJenkinsStream("http://jenkins.example/start", { method: "POST" }),
        (error) =>
          error instanceof JenkinsRequestError &&
          error.message === "Jenkins returned a redirect that cannot be followed."
      );
      assert.equal(response.destroyed, true);
    } finally {
      restoreHttpRequest();
      response.destroy();
    }
  });

  it("times out when the response body stalls after successful headers", async () => {
    const response = createResponse();
    const restoreHttpRequest = mockHttpRequest(response);

    try {
      const streamResponse = await requestJenkinsStream("http://jenkins.example/stalled", {
        timeoutMs: 30
      });
      const error = await waitForStreamError(streamResponse.stream);

      assert.ok(error instanceof JenkinsRequestError);
      assert.match(error.message, /timed out after 30ms/i);
    } finally {
      restoreHttpRequest();
      response.destroy();
    }
  });

  it("destroys the source response when the returned stream is closed early", async () => {
    const response = createResponse();
    const restoreHttpRequest = mockHttpRequest(response);

    try {
      const streamResponse = await requestJenkinsStream("http://jenkins.example/stream", {
        timeoutMs: 0
      });
      response.write("first chunk");
      assert.equal(response.destroyed, false);

      (streamResponse.stream as PassThrough).destroy();
      await new Promise((resolve) => setImmediate(resolve));

      assert.equal(response.destroyed, true);
    } finally {
      restoreHttpRequest();
      response.destroy();
    }
  });

  it("does not abort the response when the stream closes after a normal end", async () => {
    const response = createResponse();
    const restoreHttpRequest = mockHttpRequest(response);
    const destroySpy = vi.spyOn(response, "destroy");

    try {
      const streamResponse = await requestJenkinsStream("http://jenkins.example/stream", {
        timeoutMs: 0
      });
      const chunks: Buffer[] = [];
      streamResponse.stream.on("data", (chunk: Buffer) => chunks.push(chunk));
      const streamClosed = new Promise<void>((resolve) => {
        (streamResponse.stream as PassThrough).once("close", () => resolve());
      });

      response.end("complete");
      await streamClosed;

      assert.equal(Buffer.concat(chunks).toString(), "complete");
      // abort() is idempotent, so a later explicit abort only reaches the
      // response if closing the stream did not already abort it.
      const destroyCallsBeforeAbort = destroySpy.mock.calls.length;
      streamResponse.abort();
      assert.equal(destroySpy.mock.calls.length, destroyCallsBeforeAbort + 1);
    } finally {
      destroySpy.mockRestore();
      restoreHttpRequest();
      response.destroy();
    }
  });

  it("rejects oversized error response bodies without collecting them", async () => {
    const response = createResponse();
    response.statusCode = 500;
    response.statusMessage = "Internal Server Error";
    const restoreHttpRequest = mockHttpRequest(response);

    try {
      const rejection = assert.rejects(
        requestJenkinsStream("http://jenkins.example/error", {
          maxBytes: 5
        }),
        (error) => error instanceof JenkinsMaxBytesError && error.maxBytes === 5
      );

      await new Promise((resolve) => setImmediate(resolve));
      response.write("123");
      response.write("456");
      response.emit("error", new Error("late response error"));

      await rejection;
    } finally {
      restoreHttpRequest();
      response.destroy();
    }
  });

  it("collects split multibyte error text at the exact byte limit", async () => {
    const response = createResponse();
    response.statusCode = 500;
    response.statusMessage = "Internal Server Error";
    const restoreHttpRequest = mockHttpRequest(response);

    try {
      const result = requestJenkinsStream("http://jenkins.example/error", {
        maxBytes: 4
      });
      const bytes = Buffer.from("🙂");

      await new Promise((resolve) => setImmediate(resolve));
      response.write(bytes.subarray(0, 2));
      response.end(bytes.subarray(2));

      await assert.rejects(
        result,
        (error) => error instanceof JenkinsRequestError && error.responseText === "🙂"
      );
    } finally {
      restoreHttpRequest();
      response.destroy();
    }
  });

  it("limits error text by received bytes rather than decoded characters", async () => {
    const response = createResponse();
    response.statusCode = 500;
    response.statusMessage = "Internal Server Error";
    response.headers["content-length"] = "1";
    const restoreHttpRequest = mockHttpRequest(response);

    try {
      const result = requestJenkinsStream("http://jenkins.example/error", {
        maxBytes: 2
      });

      await new Promise((resolve) => setImmediate(resolve));
      response.end(Buffer.from([0xff]));

      await assert.rejects(
        result,
        (error) =>
          error instanceof JenkinsRequestError &&
          !(error instanceof JenkinsMaxBytesError) &&
          error.responseText === "�"
      );
    } finally {
      restoreHttpRequest();
      response.destroy();
    }
  });

  it("returns partial error text when the response transport errors", async () => {
    const response = createResponse();
    response.statusCode = 500;
    response.statusMessage = "Internal Server Error";
    const restoreHttpRequest = mockHttpRequest(response);

    try {
      const result = requestJenkinsStream("http://jenkins.example/error", {});

      await new Promise((resolve) => setImmediate(resolve));
      response.write("partial");
      response.emit("error", new Error("connection reset"));

      await assert.rejects(
        result,
        (error) => error instanceof JenkinsRequestError && error.responseText === "partial"
      );
    } finally {
      restoreHttpRequest();
      response.destroy();
    }
  });

  it("reports failed statuses with the same error as standard requests", async () => {
    const captureError = async (
      send: (url: string) => Promise<unknown>
    ): Promise<JenkinsRequestError> => {
      const response = createResponse();
      response.statusCode = 500;
      response.statusMessage = "Internal Server Error";
      const restoreHttpRequest = mockHttpRequest(response);
      try {
        const result = send("http://jenkins.example/error");
        await new Promise((resolve) => setImmediate(resolve));
        response.end("boom");
        const error = await result.then(
          () => assert.fail("Expected request to reject."),
          (rejection: unknown) => rejection
        );
        assert.ok(error instanceof JenkinsRequestError);
        return error;
      } finally {
        restoreHttpRequest();
        response.destroy();
      }
    };

    const streamError = await captureError((url) => requestJenkinsStream(url, {}));
    const standardError = await captureError((url) =>
      request(url, { parseJson: false, returnText: true })
    );

    assert.equal(streamError.message, "Jenkins API request failed (500 Internal Server Error)");
    assert.equal(streamError.message, standardError.message);
    assert.equal(streamError.statusCode, standardError.statusCode);
    assert.equal(streamError.responseText, standardError.responseText);
  });
});

describe.each(["standard", "streaming"])("discarded %s response disposal", (mode) => {
  it.each(["follow", "reject", "cannotFollow"])(
    "destroys the discarded response for %s decisions",
    async (decision) => {
      const response = createResponse();
      response.statusCode = 302;
      response.headers.location = decision === "reject" ? "/login" : "/final";
      const finalResponse = createResponse();
      finalResponse.end("target-ok");
      const restoreHttpRequest = mockHttpRequest(response, finalResponse);

      try {
        const options = {
          method: decision === "cannotFollow" ? ("POST" as const) : ("GET" as const)
        };
        const result =
          mode === "standard"
            ? request("http://jenkins.example/start", {
                ...options,
                parseJson: false,
                returnText: decision === "follow"
              })
            : requestJenkinsStream("http://jenkins.example/start", options).then(({ stream }) =>
                text(stream)
              );

        if (decision === "reject") {
          await assert.rejects(result, /redirected to login/i);
        } else if (decision === "cannotFollow" && mode === "streaming") {
          await assert.rejects(result, /redirect that cannot be followed/i);
        } else {
          assert.equal(await result, decision === "follow" ? "target-ok" : undefined);
        }
        assert.equal(response.destroyed, true);
      } finally {
        restoreHttpRequest();
        response.destroy();
        finalResponse.destroy();
      }
    }
  );
});
