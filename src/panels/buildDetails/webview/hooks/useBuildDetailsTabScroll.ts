import { useLayoutEffect, useRef } from "react";
import type { BuildDetailsTab } from "../../shared/BuildDetailsPanelWebviewState";

/**
 * All panels share the document scroller. Record positions while each panel
 * is visible, before a shorter sibling can clamp the outgoing scroll offset.
 * Nested scrollers (in particular the live console) own their own positions.
 */
export function useBuildDetailsTabScroll(tab: BuildDetailsTab, buildUrl?: string): void {
  const positions = useRef(new Map<BuildDetailsTab, number>());
  const previousBuild = useRef(buildUrl);

  useLayoutEffect(() => {
    if (previousBuild.current !== buildUrl) {
      positions.current.clear();
      previousBuild.current = buildUrl;
    }
    // Radix mounts non-persistent content (Overview and Inputs) in a
    // follow-up layout pass. Wait for it before clamping to the document.
    let active = true;
    queueMicrotask(() => {
      if (active) window.scrollTo({ top: positions.current.get(tab) ?? 0, behavior: "instant" });
    });
    const remember = () => positions.current.set(tab, window.scrollY);
    window.addEventListener("scroll", remember, { passive: true });
    return () => {
      active = false;
      window.removeEventListener("scroll", remember);
    };
  }, [tab, buildUrl]);
}
