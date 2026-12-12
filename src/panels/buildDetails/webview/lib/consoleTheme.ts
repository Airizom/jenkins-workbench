import {
  cssColor,
  type Rgb,
  readableText,
  type ThemeColorReader,
  watchThemeColors
} from "../../../shared/webview/lib/themeColors";

const ANSI_COLORS = ["Black", "Red", "Green", "Yellow", "Blue", "Magenta", "Cyan", "White"];
const ANSI_KEYS = ["", "Bright"].flatMap((brightness) =>
  ANSI_COLORS.map((color) => `--vscode-terminal-ansi${brightness}${color}`)
);
const MATCH_KEYS = ["--vscode-editor-findMatch", "--vscode-editor-findMatchHighlight"];

// Read the VS Code inputs directly. The shared palette may still be updating
// the default terminal foreground for this theme change.
function terminalForeground(read: ThemeColorReader, background: Rgb): Rgb {
  return read("--vscode-terminal-foreground", background, read("--canvas-foreground", background));
}

/**
 * Scope the corrected foreground palette to each painted background. A foreground
 * span inside a background span then picks up that background's palette by CSS
 * inheritance. Cost depends on the 16 ANSI colors, independent of the log size.
 */
function palette(read: ThemeColorReader, background: Rgb): string {
  const normal = terminalForeground(read, background);
  const link = read("--vscode-textLink-foreground", background, normal);
  const hover = read("--vscode-textLink-activeForeground", background, link);
  const colors = ANSI_KEYS.map((key) => read(key, background, normal));
  const ink = (color: Rgb) => cssColor(readableText(color, background));
  return [
    `background-color:${cssColor(background)}`,
    `color:${ink(normal)}`,
    `--console-link:${ink(link)}`,
    `--console-link-hover:${ink(hover)}`,
    ...colors.map((color, i) => `--ansi-${i}:${ink(color)}`)
  ].join(";");
}

export function installConsoleTheme(): void {
  const sheet = document.createElement("style");
  document.head.append(sheet);
  watchThemeColors(
    [
      "--background",
      "--terminal-bg",
      "--canvas-foreground",
      "--vscode-terminal-foreground",
      "--vscode-textLink-foreground",
      "--vscode-textLink-activeForeground",
      ...ANSI_KEYS,
      ...MATCH_KEYS.flatMap((key) => [`${key}Background`, `${key}Foreground`])
    ],
    (read) => {
      const terminal = read("--terminal-bg", read("--background", [0, 0, 0]));
      const rules = [`.console-output{${palette(read, terminal)}}`];
      ANSI_KEYS.forEach((key, i) => {
        rules.push(`.console-ansi-bg-${i}{${palette(read, read(key, terminal))}}`);
      });
      ANSI_KEYS.forEach((_, i) => {
        rules.push(`.console-ansi-fg-${i}{color:var(--ansi-${i})}`);
      });
      // Flatten translucent find colors over the terminal. A match may cross
      // several ANSI spans, each with a different foreground and background.
      MATCH_KEYS.forEach((key, i) => {
        const background = read(`${key}Background`, terminal);
        const foreground = read(
          `${key}Foreground`,
          background,
          terminalForeground(read, background)
        );
        const selector =
          i === 0 ? ".console-match--active" : ".console-match:not(.console-match--active)";
        const outline = background.every((channel, index) => channel === terminal[index])
          ? "--match-outline:currentColor;"
          : "";
        rules.push(
          `${selector}{${outline}background-color:${cssColor(background)};color:${cssColor(readableText(foreground, background))}}`
        );
      });
      sheet.textContent = rules.join("\n");
    }
  );
}
