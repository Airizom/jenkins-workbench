import * as React from "react";

const { useCallback, useMemo, useSyncExternalStore } = React;

/** Live `matchMedia` result; false where media queries are unavailable (tests, SSR). */
export function useMediaQuery(query: string): boolean {
  const list = useMemo(
    () => (typeof window === "undefined" ? undefined : window.matchMedia?.(query)),
    [query]
  );
  const subscribe = useCallback(
    (onChange: () => void) => {
      if (!list) {
        return () => undefined;
      }
      // eslint-disable-next-line react-doctor/effect-needs-cleanup -- useSyncExternalStore calls the unsubscribe function returned below.
      list.addEventListener("change", onChange);
      return () => list.removeEventListener("change", onChange);
    },
    [list]
  );
  return useSyncExternalStore(
    subscribe,
    () => list?.matches ?? false,
    () => false
  );
}
