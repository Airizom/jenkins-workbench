// The minimum supported extension host predates AbortSignal.any.
export function forwardAbort(parent: AbortSignal | undefined, child: AbortController) {
  const abort = () => child.abort(parent?.reason);
  if (parent?.aborted) abort();
  else parent?.addEventListener("abort", abort, { once: true });
  return () => parent?.removeEventListener("abort", abort);
}
