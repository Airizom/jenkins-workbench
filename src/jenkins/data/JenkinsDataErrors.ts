import {
  BuildActionError,
  CancellationError,
  JenkinsActionError,
  JenkinsDuplicateItemError,
  JenkinsRequestError,
  JobManagementActionError
} from "../errors";

type ActionErrorConstructor<T extends JenkinsActionError> = new (
  message: string,
  code: JenkinsActionError["code"],
  statusCode?: number
) => T;

const toActionError = <T extends JenkinsActionError>(
  error: unknown,
  ErrorType: ActionErrorConstructor<T>
): T => {
  if (error instanceof ErrorType) {
    return error;
  }

  if (error instanceof JenkinsDuplicateItemError) {
    return new ErrorType(error.message, "duplicate_item", error.statusCode);
  }

  if (error instanceof JenkinsRequestError) {
    if (error.statusCode === 403) {
      return new ErrorType(
        "Jenkins rejected the request (403). Check permissions or credentials.",
        "forbidden",
        error.statusCode
      );
    }
    if (error.statusCode === 404) {
      return new ErrorType(
        "The Jenkins endpoint was not found (404). The required plugin may be missing.",
        "not_found",
        error.statusCode
      );
    }
    if (error.statusCode && error.statusCode >= 300 && error.statusCode < 400) {
      if (error.message.toLowerCase().includes("redirected to login")) {
        return new ErrorType(
          "Jenkins redirected to login. Check credentials or CSRF settings.",
          "auth",
          error.statusCode
        );
      }
      return new ErrorType(error.message, "redirect", error.statusCode);
    }
    return new ErrorType(error.message, "unknown", error.statusCode);
  }

  return new ErrorType(error instanceof Error ? error.message : "Unexpected error.", "unknown");
};

export const toBuildActionError = (error: unknown): BuildActionError =>
  toActionError(error, BuildActionError);

function parameterFailureMessage(subject: string, status?: number) {
  const http =
    status !== undefined && Number.isInteger(status) && status >= 100 && status <= 599
      ? ` (HTTP ${status})`
      : "";
  const hint = status === 401 || status === 403 ? " Check permissions or credentials." : "";
  return `Unable to read ${subject}${http}.${hint}`;
}

// Preserve tree recovery signals without carrying response text or arbitrary headers.
export function parameterListError(error: unknown, signal?: AbortSignal) {
  signal?.throwIfAborted();
  if (error instanceof CancellationError) return error;
  const request = error instanceof JenkinsRequestError ? error : undefined;
  const anonymous = request?.responseHeaders?.["x-you-are-authenticated-as"] === "anonymous";
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return new JenkinsRequestError(
    parameterFailureMessage("builds with parameters", request?.statusCode),
    request?.statusCode,
    undefined,
    anonymous ? { "x-you-are-authenticated-as": "anonymous" } : undefined,
    code &&
      [
        "ECONNREFUSED",
        "EAI_AGAIN",
        "ENOTFOUND",
        "EHOSTUNREACH",
        "ENETUNREACH",
        "ETIMEDOUT"
      ].includes(code)
      ? code
      : undefined
  );
}

// JSON parse failures can contain excerpts of parameter values.
export function parameterReadError(error: unknown, signal?: AbortSignal) {
  signal?.throwIfAborted();
  if (error instanceof CancellationError) return error;
  const failure = toBuildActionError(error);
  return new BuildActionError(
    parameterFailureMessage("build parameters", failure.statusCode),
    failure.code,
    failure.statusCode
  );
}

export async function callOptionalBuildEndpoint<T>(
  operation: () => Promise<T>
): Promise<T | undefined> {
  try {
    return await operation();
  } catch (error) {
    if (error instanceof JenkinsRequestError && error.statusCode === 404) {
      return undefined;
    }
    throw toBuildActionError(error);
  }
}

export const toJobManagementActionError = (error: unknown): JobManagementActionError =>
  toActionError(error, JobManagementActionError);

export const toJenkinsActionError = (error: unknown): JenkinsActionError =>
  toActionError(error, JenkinsActionError);
