// Webview variables captured from VS Code 1.150.0. Columns are Dark Modern,
// Light Modern, Default High Contrast and Default High Contrast Light.
// Keep absent tokens absent so the preview exercises the same CSS fallbacks.
type Color = string | null;
const colors: Record<string, [Color, Color, Color, Color]> = {
  "badge-background": ["#616161", "#cccccc", "#000000", "#0f4a85"],
  "badge-foreground": ["#f8f8f8", "#3b3b3b", "#ffffff", "#ffffff"],
  "button-background": ["#0078d4", "#005fb8", "#000000", "#0f4a85"],
  "button-border": ["rgba(255, 255, 255, 0.1)", "rgba(0, 0, 0, 0.1)", "#6fc3df", "#0f4a85"],
  "button-foreground": ["#ffffff", "#ffffff", "#ffffff", "#ffffff"],
  "button-hoverBackground": ["#026ec1", "#0258a8", "#000000", "#0f4a85"],
  "button-secondaryBackground": ["rgba(0, 0, 0, 0)", "#e5e5e5", null, "#ffffff"],
  "button-secondaryBorder": [
    "rgba(204, 204, 204, 0.15)",
    "rgba(59, 59, 59, 0.15)",
    "#6fc3df",
    "#0f4a85"
  ],
  "button-secondaryForeground": ["#cccccc", "#3b3b3b", "#ffffff", "#292929"],
  "button-secondaryHoverBackground": ["#2b2b2b", "#cccccc", null, null],
  "charts-blue": ["#59a4f9", "#0063d3", "#59a4f9", "#0063d3"],
  "charts-green": ["#89d185", "#388a34", "#89d185", "#374e06"],
  "charts-red": ["#f14c4c", "#e51400", "#f48771", "#b5200d"],
  "charts-yellow": ["#cca700", "#bf8803", "#ffd370", "#895503"],
  "checkbox-background": ["#313131", "#f8f8f8", "#000000", "#ffffff"],
  "checkbox-border": ["#3c3c3c", "#cecece", "#6fc3df", "#0f4a85"],
  "checkbox-foreground": ["#cccccc", "#3b3b3b", "#ffffff", "#292929"],
  contrastActiveBorder: [null, null, "#f38518", "#006bbd"],
  contrastBorder: [null, null, "#6fc3df", "#0f4a85"],
  descriptionForeground: [
    "#9d9d9d",
    "#3b3b3b",
    "rgba(255, 255, 255, 0.7)",
    "rgba(41, 41, 41, 0.7)"
  ],
  "dropdown-background": ["#313131", "#ffffff", "#000000", "#ffffff"],
  "dropdown-border": ["#3c3c3c", "#cecece", "#6fc3df", "#0f4a85"],
  "dropdown-foreground": ["#cccccc", "#3b3b3b", "#ffffff", "#292929"],
  "dropdown-listBackground": ["#1f1f1f", "#ffffff", "#000000", "#ffffff"],
  "editor-background": ["#1f1f1f", "#ffffff", "#000000", "#ffffff"],
  "editor-findMatchBackground": ["#9e6a03", "#a8ac94", null, null],
  "editor-findMatchBorder": [null, null, "#f38518", "#006bbd"],
  "editor-findMatchHighlightBackground": [
    "rgba(234, 92, 0, 0.33)",
    "rgba(234, 92, 0, 0.33)",
    null,
    null
  ],
  "editor-findMatchHighlightBorder": [null, null, "#f38518", "#006bbd"],
  "editor-foreground": ["#cccccc", "#3b3b3b", "#ffffff", "#292929"],
  "editor-selectionBackground": ["#264f78", "#add6ff", "#ffffff", "#0f4a85"],
  "editor-selectionForeground": [null, null, "#000000", "#ffffff"],
  "editorHoverWidget-background": ["#202020", "#f8f8f8", "#0c141f", "#ffffff"],
  "editorHoverWidget-border": [
    "rgba(204, 204, 204, 0.2)",
    "rgba(59, 59, 59, 0.2)",
    "#6fc3df",
    "#0f4a85"
  ],
  "editorHoverWidget-foreground": ["#cccccc", "#3b3b3b", "#ffffff", "#292929"],
  "editorWarning-foreground": ["#cca700", "#bf8803", "#ffd370", "#895503"],
  "editorWidget-background": ["#202020", "#f8f8f8", "#0c141f", "#ffffff"],
  "editorWidget-border": [
    "rgba(204, 204, 204, 0.2)",
    "rgba(59, 59, 59, 0.2)",
    "#6fc3df",
    "#0f4a85"
  ],
  "editorWidget-foreground": ["#cccccc", "#3b3b3b", "#ffffff", "#292929"],
  focusBorder: ["#0078d4", "#005fb8", "#f38518", "#006bbd"],
  foreground: ["#cccccc", "#3b3b3b", "#ffffff", "#292929"],
  "gitDecoration-addedResourceForeground": ["#81b88b", "#587c0c", "#a1e3ad", "#374e06"],
  "gitDecoration-deletedResourceForeground": ["#c74e39", "#ad0707", "#c74e39", "#ad0707"],
  "gitDecoration-modifiedResourceForeground": ["#e2c08d", "#895503", "#e2c08d", "#895503"],
  "input-background": ["#313131", "#ffffff", "#000000", "#ffffff"],
  "input-border": ["#3c3c3c", "#cecece", "#6fc3df", "#0f4a85"],
  "input-foreground": ["#cccccc", "#3b3b3b", "#ffffff", "#292929"],
  "input-placeholderForeground": [
    "#989898",
    "#767676",
    "rgba(255, 255, 255, 0.7)",
    "rgba(41, 41, 41, 0.7)"
  ],
  "inputValidation-errorBackground": ["#5a1d1d", "#f2dede", "#000000", "#ffffff"],
  "inputValidation-errorBorder": ["#be1100", "#be1100", "#6fc3df", "#0f4a85"],
  "inputValidation-errorForeground": [null, null, null, "#292929"],
  "inputValidation-infoBackground": ["#063b49", "#d6ecf2", "#000000", "#ffffff"],
  "inputValidation-infoBorder": ["#007acc", "#007acc", "#6fc3df", "#0f4a85"],
  "inputValidation-infoForeground": [null, null, null, "#292929"],
  "inputValidation-warningBackground": ["#352a05", "#f6f5d2", "#000000", "#ffffff"],
  "inputValidation-warningBorder": ["#b89500", "#b89500", "#6fc3df", "#0f4a85"],
  "inputValidation-warningForeground": [null, null, null, "#292929"],
  "jenkinsWorkbench-status.failure": ["#f88070", "#b01011", "#f48771", "#b5200d"],
  "jenkinsWorkbench-status.running": ["#59a4f9", "#0063d3", "#59a4f9", "#0063d3"],
  "jenkinsWorkbench-status.success": ["#73c991", "#73c991", "#73c991", "#007100"],
  "jenkinsWorkbench-status.warning": ["#cca700", "#bf8803", "#ffd370", "#895503"],
  "list-activeSelectionBackground": ["#04395e", "#e8e8e8", null, "rgba(15, 74, 133, 0.1)"],
  "list-activeSelectionForeground": ["#ffffff", "#000000", null, null],
  "list-hoverBackground": [
    "#2a2d2e",
    "#f2f2f2",
    "rgba(255, 255, 255, 0.1)",
    "rgba(15, 74, 133, 0.1)"
  ],
  "panel-border": ["#2b2b2b", "#e5e5e5", "#6fc3df", "#0f4a85"],
  "progressBar-background": ["#0078d4", "#005fb8", "#6fc3df", "#0f4a85"],
  "scrollbarSlider-background": [
    "rgba(121, 121, 121, 0.4)",
    "rgba(100, 100, 100, 0.4)",
    "rgba(111, 195, 223, 0.6)",
    "rgba(15, 74, 133, 0.4)"
  ],
  "terminal-ansiBlack": ["#000000", "#000000", "#000000", "#292929"],
  "terminal-ansiBlue": ["#2472c8", "#0451a5", "#0000ee", "#0451a5"],
  "terminal-ansiBrightBlack": ["#666666", "#666666", "#7f7f7f", "#666666"],
  "terminal-ansiBrightBlue": ["#3b8eea", "#3b8eea", "#5c5cff", "#0451a5"],
  "terminal-ansiBrightCyan": ["#29b8db", "#29b8db", "#00ffff", "#0598bc"],
  "terminal-ansiBrightGreen": ["#23d18b", "#14ce14", "#00ff00", "#00bc00"],
  "terminal-ansiBrightMagenta": ["#d670d6", "#d670d6", "#ff00ff", "#bc05bc"],
  "terminal-ansiBrightRed": ["#f14c4c", "#f14c4c", "#ff0000", "#cd3131"],
  "terminal-ansiBrightWhite": ["#e5e5e5", "#a5a5a5", "#ffffff", "#a5a5a5"],
  "terminal-ansiBrightYellow": ["#f5f543", "#b5ba00", "#ffff00", "#b5ba00"],
  "terminal-ansiCyan": ["#11a8cd", "#0598bc", "#00cdcd", "#0598bc"],
  "terminal-ansiGreen": ["#0dbc79", "#107c10", "#00cd00", "#136c13"],
  "terminal-ansiMagenta": ["#bc3fbc", "#bc05bc", "#cd00cd", "#bc05bc"],
  "terminal-ansiRed": ["#cd3131", "#cd3131", "#cd0000", "#cd3131"],
  "terminal-ansiWhite": ["#e5e5e5", "#555555", "#e5e5e5", "#555555"],
  "terminal-ansiYellow": ["#e5e510", "#949800", "#cdcd00", "#949800"],
  "terminal-foreground": ["#cccccc", "#3b3b3b", "#ffffff", "#292929"],
  "testing-iconFailed": ["#f88070", "#b01011", null, null],
  "testing-iconPassed": ["#73c991", "#73c991", "#73c991", "#007100"],
  "textBlockQuote-background": ["#2b2b2b", "#f8f8f8", null, "#f2f2f2"],
  "textLink-activeForeground": ["#4daafc", "#005fb8", "#21a6ff", "#0f4a85"],
  "textLink-foreground": ["#4daafc", "#005fb8", "#21a6ff", "#0f4a85"],
  "toolbar-hoverBackground": ["rgba(90, 93, 94, 0.31)", "rgba(184, 184, 184, 0.31)", null, null],
  "widget-border": ["#313131", "#e5e5e5", "#6fc3df", "#0f4a85"],
  "widget-shadow": ["rgba(0, 0, 0, 0.36)", "rgba(0, 0, 0, 0.16)", null, null]
};

function theme(column: number, ...bodyClasses: string[]) {
  const vars: Record<string, string> = {
    "--vscode-font-family":
      '-apple-system, BlinkMacSystemFont, "Segoe WPC", "Segoe UI", sans-serif',
    "--vscode-font-size": "13px",
    "--vscode-editor-font-family": 'Menlo, Monaco, "Courier New", monospace',
    "--vscode-editor-font-size": "12px"
  };
  for (const [key, values] of Object.entries(colors)) {
    const value = values[column];
    if (value) vars[`--vscode-${key}`] = value;
  }
  return { bodyClasses, vars };
}

export const previewThemes = {
  dark: theme(0, "vscode-dark"),
  light: theme(1, "vscode-light"),
  hc: theme(2, "vscode-high-contrast"),
  "hc-light": theme(3, "vscode-high-contrast", "vscode-high-contrast-light")
};
export type PreviewThemeName = keyof typeof previewThemes;
