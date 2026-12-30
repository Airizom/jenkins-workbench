import { expect, it, vi } from "vitest";
import { JenkinsRequestError } from "../src/jenkins/errors";
import { isTerminalClientError } from "../src/services/polling/Polling";

it.each([400, 408, 425, 429, 499, 500])(
  "reads HTTP %i once when classifying terminal errors",
  (status) => {
    const error = new JenkinsRequestError("Request failed");
    const readStatus = vi.fn(() => status);
    Object.defineProperty(error, "statusCode", { get: readStatus });

    expect(isTerminalClientError(error)).toBe(status === 400 || status === 499);
    expect(readStatus).toHaveBeenCalledTimes(1);
  }
);
