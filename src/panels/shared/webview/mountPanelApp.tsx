import { type ComponentType, createElement } from "react";
import { createRoot } from "react-dom/client";
import { installPanelColors } from "./lib/themeColors";
import { getVsCodeApi } from "./lib/vscodeApi";

export function mountPanelApp(App: ComponentType): void;
export function mountPanelApp<P extends object>(App: ComponentType<P>, props: P): void;
export function mountPanelApp<P extends object>(App: ComponentType<P>, props?: P): void {
  const rootElement = document.getElementById("root");
  if (!rootElement) {
    return;
  }

  getVsCodeApi();
  installPanelColors();

  const root = createRoot(rootElement);
  root.render(
    props === undefined
      ? createElement(App as ComponentType<Record<string, never>>)
      : createElement(App, props)
  );
}
