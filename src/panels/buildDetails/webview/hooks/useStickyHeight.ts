import { useLayoutEffect, useRef } from "react";

/** Keep docking offsets and the document's focus scroll padding in sync. */
export function useStickyHeight<T extends HTMLElement>(
  variable: string,
  active = true,
  maxViewportFraction?: number
) {
  const ref = useRef<T>(null);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!active || !element) return;
    const style = document.documentElement.style;
    const publish = () => {
      const height = element.offsetHeight;
      // An expanded description can be taller than the editor. Let the hero
      // scroll away and dock the tabs at the top in the same layout pass.
      const undocked =
        maxViewportFraction !== undefined && height > window.innerHeight * maxViewportFraction;
      element.toggleAttribute("data-undocked", undocked);
      style.setProperty(variable, `${undocked ? 0 : height}px`);
    };
    publish();
    const observer = new ResizeObserver(publish);
    observer.observe(element);
    if (maxViewportFraction !== undefined) window.addEventListener("resize", publish);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", publish);
      element.removeAttribute("data-undocked");
      style.removeProperty(variable);
    };
  }, [variable, active, maxViewportFraction]);
  return ref;
}
