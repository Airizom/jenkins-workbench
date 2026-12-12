import * as vscode from "vscode";
import {
  CancellationError,
  IncompleteBuildHistoryError,
  JenkinsActionError,
  JenkinsRequestError
} from "../jenkins/errors";

export interface Choice<T> extends vscode.QuickPickItem {
  value?: T;
  /** Stable across incremental updates and Back navigation. */
  id?: string;
}

type Load<T> = (
  signal: AbortSignal,
  publish: (items: Choice<T>[]) => void,
  refresh: boolean
) => Promise<Choice<T>[]>;
const BACK = Symbol("back");
const CANCEL = Symbol("cancel");
const REFRESH = Symbol("refresh");

interface Step {
  key: string;
  result?: unknown;
  resolved?: { text: string; value: unknown };
  text?: string;
  active?: string;
  checked?: Set<string>;
}

function identity(item: vscode.QuickPickItem & { id?: string }) {
  return item.id ?? JSON.stringify([item.label, item.description, item.detail]);
}

function unchangedItems<T>(previous: readonly Choice<T>[], items: Choice<T>[]) {
  return (
    previous.length > 0 &&
    items.length === previous.length &&
    items.every((item, index) => previous[index] === item)
  );
}

function pickerFocus<T>(picker: vscode.QuickPick<Choice<T>>) {
  const active = picker.activeItems[0] && identity(picker.activeItems[0]);
  const atDefault =
    active &&
    active ===
      identity(picker.items.find((row) => row.value !== undefined) ?? picker.activeItems[0]);
  return { active, atDefault };
}

export function selectionError(error: unknown): string {
  if (error instanceof IncompleteBuildHistoryError) return error.message;
  if (error instanceof JenkinsRequestError || error instanceof JenkinsActionError) {
    if (error.statusCode === 403) return "Jenkins denied permission to access this target.";
    if (error.statusCode === 401) return "Authentication required. Run Sign In to Environment.";
    if (error.statusCode === 404) return "The Jenkins target is missing or inaccessible.";
    if (error instanceof JenkinsRequestError)
      return "Jenkins request failed. Check Test Connection.";
  }
  return error instanceof Error
    ? error.message.replace(/https?:\/\/\S+/gi, "[Jenkins URL]")
    : "Jenkins request failed. Check Test Connection.";
}

/**
 * Re-enter a selection callback on Back, replaying only previously accepted answers.
 * The callback must only select/read. Execute the action after run() returns.
 */
export class PickerFlow {
  private readonly controller = new AbortController();
  readonly signal = this.controller.signal;
  private readonly steps: Step[] = [];
  private cursor = 0;

  constructor(public title: string) {}

  dispose() {
    this.controller.abort();
  }
  cancel(): never {
    throw CANCEL;
  }

  async run<T>(select: (flow: PickerFlow) => Promise<T | undefined>): Promise<T | undefined> {
    const title = this.title;
    while (!this.signal.aborted) {
      this.cursor = 0;
      this.title = title;
      try {
        const result = await select(this);
        return this.signal.aborted ? undefined : result;
      } catch (error) {
        if (error === BACK && this.cursor > 1) {
          this.steps.length = this.cursor - 1;
          this.steps[this.cursor - 2].result = undefined;
          continue;
        }
        if (
          this.signal.aborted ||
          error === CANCEL ||
          error === BACK ||
          error instanceof CancellationError ||
          error instanceof vscode.CancellationError
        )
          return;
        throw error;
      }
    }
    return undefined;
  }

  pick<T>(
    key: string,
    placeholder: string,
    load: Load<T>,
    empty?: string,
    page?: { continueFilter: boolean }
  ): Promise<T> {
    return this.choose(key, placeholder, load, false, empty, page).then((items) => items[0]);
  }

  many<T>(key: string, placeholder: string, load: Load<T>, empty?: string): Promise<T[]> {
    return this.choose(key, placeholder, load, true, empty);
  }

  private step(key: string): Step {
    if (this.signal.aborted) this.cancel();
    const index = this.cursor++;
    if (this.steps[index]?.key !== key) {
      this.steps.length = index;
      this.steps.push({ key });
    }
    return this.steps[index];
  }

  private async choose<T>(
    key: string,
    placeholder: string,
    load: Load<T>,
    many: boolean,
    empty = "No eligible targets were found.",
    page?: { continueFilter: boolean }
  ): Promise<T[]> {
    const step = this.step(key);
    if (step.result !== undefined) return step.result as T[];
    let refreshing = false;
    while (!this.signal.aborted) {
      const picker = vscode.window.createQuickPick<Choice<T>>();
      picker.placeholder = placeholder;
      picker.matchOnDescription = true;
      picker.matchOnDetail = true;
      picker.canSelectMany = many;
      picker.busy = true;
      picker.value =
        step.text ?? (page?.continueFilter ? this.steps[this.cursor - 2]?.text : undefined) ?? "";
      const refresh: Choice<T> = { label: "$(refresh) Refresh", alwaysShow: true };
      const result = await this.show<T[] | typeof REFRESH>(picker, (accept, fail, signal) => {
        let pendingActive = step.active;
        const pendingChecks = new Set(step.checked);
        const publish = (items: Choice<T>[]) => {
          if (signal.aborted) return;
          if (unchangedItems(picker.items, items)) return;
          // A saved row can belong to a slower controller. Keep pending identities
          // until they arrive, without re-checking a row the user has unchecked.
          const { active, atDefault } = pickerFocus(picker);
          if (active && !atDefault) pendingActive = undefined;
          const checked = new Set(picker.selectedItems.map(identity));
          picker.items = items;
          const restored = pendingActive && items.find((row) => identity(row) === pendingActive);
          if (restored && !(page && picker.busy)) pendingActive = undefined;
          // Let the first suggested build replace the initial manual entry
          // when the page arrives, unless the user moved to a different row.
          const focusDefault = page && (!active || atDefault);
          const focus =
            restored ||
            (focusDefault
              ? !picker.value && items.find((item) => item.value !== undefined)
              : active && items.find((item) => identity(item) === active));
          if (focus) picker.activeItems = [focus];
          if (many)
            picker.selectedItems = items.filter((item) => {
              const key = identity(item);
              return pendingChecks.delete(key) || checked.has(key);
            });
        };
        const retry = (message: string) => {
          picker.placeholder = message;
          refresh.detail = message;
          publish([refresh]);
        };
        void Promise.resolve()
          .then(() => (signal.aborted ? [] : load(signal, publish, refreshing)))
          .then((items) => {
            if (signal.aborted) return;
            picker.busy = false;
            if (!items.length) retry(empty);
            else if (!items.some((item) => item.value !== undefined)) publish([...items, refresh]);
            else publish(items);
          })
          .catch((error) => {
            if (signal.aborted) return;
            picker.busy = false;
            if (
              error === CANCEL ||
              error === BACK ||
              error instanceof CancellationError ||
              error instanceof vscode.CancellationError
            )
              fail(CANCEL);
            else retry(selectionError(error));
          });
        return picker.onDidAccept(() => {
          const selected = picker.selectedItems;
          if (
            selected.includes(refresh) ||
            (!selected.length && picker.activeItems[0] === refresh)
          ) {
            accept(REFRESH);
            return;
          }
          const values = selected.flatMap((item) => (item.value === undefined ? [] : [item.value]));
          if (!values.length) return;
          step.text = picker.value;
          step.active = identity(picker.activeItems[0] ?? selected[0]);
          step.checked = new Set(selected.map(identity));
          accept(values);
        });
      });
      if (result === REFRESH) {
        refreshing = true;
        continue;
      }
      step.result = result;
      return result;
    }
    return this.cancel();
  }

  input(
    key: string,
    prompt: string,
    validate?: (value: string) => string | undefined,
    value?: string
  ): Promise<string>;
  input<T>(
    key: string,
    prompt: string,
    validate: ((value: string) => string | undefined) | undefined,
    value: string | undefined,
    resolve: (value: string, signal: AbortSignal) => Promise<T>
  ): Promise<T>;
  async input<T>(
    key: string,
    prompt: string,
    validate?: (value: string) => string | undefined,
    value?: string,
    resolve?: (value: string, signal: AbortSignal) => Promise<T>
  ): Promise<string | T> {
    const step = this.step(key);
    if (step.result !== undefined) return step.result as string | T;
    const box = vscode.window.createInputBox();
    box.prompt = prompt;
    box.value = step.resolved?.text ?? value ?? "";
    const result = await this.show<string | T>(box, (accept, fail, signal) => {
      const change = box.onDidChangeValue((value) => {
        box.validationMessage = validate?.(value);
      });
      const submit = box.onDidAccept(async () => {
        if (box.busy) return;
        const text = box.value;
        box.validationMessage = validate?.(text);
        if (box.validationMessage) return;
        if (!resolve) return accept(text);
        // Back can revisit the input itself. Re-accepting an unchanged permalink
        // must keep the original numbered run and its verification evidence.
        if (step.resolved?.text === text) return accept(step.resolved.value as T);
        box.busy = true;
        try {
          const resolved = await resolve(text, signal);
          if (signal.aborted || box.value !== text) return;
          step.resolved = { text, value: resolved };
          accept(resolved);
        } catch (error) {
          if (signal.aborted) return;
          if (
            error === CANCEL ||
            error === BACK ||
            error instanceof CancellationError ||
            error instanceof vscode.CancellationError
          )
            fail(CANCEL);
          else if (box.value === text) box.validationMessage = selectionError(error);
        } finally {
          if (!signal.aborted) box.busy = false;
        }
      });
      return vscode.Disposable.from(change, submit);
    });
    step.result = result;
    return result;
  }

  private show<T>(
    input: vscode.QuickInput & Pick<vscode.InputBox, "buttons" | "onDidTriggerButton">,
    bind: (
      accept: (value: T) => void,
      fail: (reason: unknown) => void,
      signal: AbortSignal
    ) => vscode.Disposable
  ): Promise<T> {
    const lifetime = new AbortController();
    input.title = this.title;
    if (this.cursor > 1) input.buttons = [vscode.QuickInputButtons.Back];
    const subscriptions: vscode.Disposable[] = [];
    const result = new Promise<T>((resolve, reject) => {
      const cancel = () => reject(CANCEL);
      this.signal.addEventListener("abort", cancel, { once: true });
      subscriptions.push(
        { dispose: () => this.signal.removeEventListener("abort", cancel) },
        input.onDidHide(cancel),
        input.onDidTriggerButton((button) => {
          if (button === vscode.QuickInputButtons.Back) reject(BACK);
        }),
        bind(resolve, reject, lifetime.signal)
      );
      input.show();
    });
    return result.finally(() => {
      lifetime.abort();
      for (const sub of subscriptions) sub.dispose();
      input.hide();
      input.dispose();
    });
  }
}
