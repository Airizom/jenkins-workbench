import { useLayoutEffect, useRef } from "react";

/** Keep docking offsets and the document's focus scroll padding in sync. */
export function useStickyHeight<T extends HTMLElement>(variable: string, active = true) {
  const ref = useRef<T>(null);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!active || !element) return;
    const style = document.documentElement.style;
    const publish = () => style.setProperty(variable, `${element.offsetHeight}px`);
    publish();
    const observer = new ResizeObserver(publish);
    observer.observe(element);
    return () => {
      observer.disconnect();
      style.removeProperty(variable);
    };
  }, [variable, active]);
  return ref;
}
