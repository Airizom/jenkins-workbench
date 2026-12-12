import { AsyncLocalStorage } from "node:async_hooks";

// Clients and their credentials are shared with other commands. Suppress
// browser prompts only for requests descended from this read operation.
let silent: AsyncLocalStorage<true> | undefined;

export function withoutBrowserSignIn<T>(read: () => Promise<T>): Promise<T> {
  silent ??= new AsyncLocalStorage<true>();
  return silent.run(true, read);
}

export function browserSignInAllowed(): boolean {
  return !silent?.getStore();
}
