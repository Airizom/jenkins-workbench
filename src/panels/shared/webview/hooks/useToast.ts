import * as React from "react";

export type ToastVariant = "default" | "success" | "destructive";

export interface ToastOptions {
  title?: string;
  description?: string;
  variant?: ToastVariant;
  durationMs?: number;
}

export interface ToastState extends ToastOptions {
  id: string;
  open: boolean;
}

type Listener = () => void;

const TOAST_REMOVE_DELAY_MS = 300;

let currentToasts: ToastState[] = [];
const listeners = new Set<Listener>();
const timeouts = new Map<string, ReturnType<typeof setTimeout>>();

function emit(): void {
  for (const listener of listeners) {
    listener();
  }
}

function subscribe(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function getSnapshot(): ToastState[] {
  return currentToasts;
}

function generateId(): string {
  return `${Date.now().toString(16)}-${Math.random().toString(16).slice(2)}`;
}

function clearDismissTimeout(id: string): void {
  const existing = timeouts.get(id);
  if (existing !== undefined) {
    clearTimeout(existing);
    timeouts.delete(id);
  }
}

function scheduleToastTimer(id: string, delayMs: number, callback: (id: string) => void): void {
  clearDismissTimeout(id);
  const timeout = setTimeout(() => {
    timeouts.delete(id);
    callback(id);
  }, delayMs);
  timeouts.set(id, timeout);
}

export function toast(options: ToastOptions): { id: string; dismiss: () => void } {
  const id = generateId();
  const durationMs = options.durationMs ?? 3000;

  const next: ToastState = {
    id,
    open: true,
    title: options.title,
    description: options.description,
    variant: options.variant ?? "default",
    durationMs
  };

  const cappedToasts = [next, ...currentToasts];
  const evicted = cappedToasts.length > 5 ? cappedToasts.pop() : undefined;
  if (evicted) {
    clearDismissTimeout(evicted.id);
  }
  currentToasts = cappedToasts;
  emit();
  scheduleToastTimer(id, durationMs, dismissToast);

  return { id, dismiss: () => dismissToast(id) };
}

function dismissToast(id: string): void {
  currentToasts = currentToasts.map((toastState) =>
    toastState.id === id ? { ...toastState, open: false } : toastState
  );
  scheduleToastTimer(id, TOAST_REMOVE_DELAY_MS, removeToast);
  emit();
}

function removeToast(id: string): void {
  currentToasts = currentToasts.filter((toastState) => toastState.id !== id);
  emit();
}
export function useToast(): {
  toasts: ToastState[];
  toast: typeof toast;
  dismissToast: typeof dismissToast;
} {
  const toasts = React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

  return { toasts, toast, dismissToast };
}
