import * as vscode from "vscode";
import { formatActionError } from "../formatters/ErrorFormatters";
import { CancellationError } from "../jenkins/errors";

/** Runs `action`, showing an error toast on failure. Resolves to `false` when it threw. */
export async function withActionErrorMessage(
  messagePrefix: string,
  action: () => Promise<void>
): Promise<boolean> {
  try {
    await action();
    return true;
  } catch (error) {
    if (error instanceof CancellationError) return false;
    void vscode.window.showErrorMessage(`${messagePrefix}: ${formatActionError(error)}`);
    return false;
  }
}
