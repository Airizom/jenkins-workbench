export type Rgb = readonly [number, number, number];

export function mix(background: Rgb, foreground: Rgb, opacity: number): Rgb {
  const channel = (i: number) =>
    Math.round(background[i] + (foreground[i] - background[i]) * opacity);
  return [channel(0), channel(1), channel(2)];
}

function luminance(color: Rgb): number {
  const linear = color.map((channel) => {
    const value = channel / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
}

export function contrastRatio(a: Rgb, b: Rgb): number {
  const x = luminance(a) + 0.05;
  const y = luminance(b) + 0.05;
  return Math.max(x, y) / Math.min(x, y);
}

/** Preserve the theme hue, moving only as far toward black or white as needed. */
export function readableText(text: Rgb, background: Rgb): Rgb {
  if (contrastRatio(text, background) >= 4.5) return text;
  // Leave a little headroom for rounding when Chromium composites nested tints.
  const black: Rgb = [0, 0, 0];
  const white: Rgb = [255, 255, 255];
  const end = contrastRatio(black, background) > contrastRatio(white, background) ? black : white;
  let low = 0;
  let high = 1;
  for (let i = 0; i < 8; i++) {
    const middle = (low + high) / 2;
    if (contrastRatio(mix(text, end, middle), background) >= 4.6) high = middle;
    else low = middle;
  }
  return mix(text, end, high);
}

export function cssColor(color: Rgb): string {
  return `rgb(${color.join(" ")})`;
}

export type ThemeColorReader = (name: string, backdrop: Rgb, fallback?: Rgb) => Rgb;

/**
 * A webview lives for one document. VS Code updates the root inline variables
 * even for color customizations that leave the theme kind unchanged. Cache the
 * inputs so sticky header measurements on the root don't rebuild the palette.
 */
export function watchThemeColors(
  names: readonly string[],
  apply: (read: ThemeColorReader) => void
): void {
  const canvas = document.createElement("canvas");
  canvas.width = names.length;
  canvas.height = 1;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) return;
  let previous: string[] = [];
  const update = () => {
    const style = getComputedStyle(document.body);
    const values = names.map((name) => style.getPropertyValue(name).trim());
    if (values.every((value, index) => value === previous[index])) return;
    previous = values;
    // Let Chromium parse CSS colors. Read the palette in a single batch,
    // then composite translucent colors on their actual backdrops.
    context.clearRect(0, 0, names.length, 1);
    values.forEach((value, index) => {
      if (!value) return;
      context.fillStyle = value;
      context.fillRect(index, 0, 1, 1);
    });
    const pixels = context.getImageData(0, 0, names.length, 1).data;
    apply((name, backdrop, fallback = backdrop) => {
      const index = names.indexOf(name);
      if (!values[index]) return fallback;
      const start = index * 4;
      return mix(
        backdrop,
        [pixels[start], pixels[start + 1], pixels[start + 2]],
        pixels[start + 3] / 255
      );
    });
  };
  update();
  const observer = new MutationObserver(update);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["style"] });
  observer.observe(document.body, { attributes: true, attributeFilter: ["class"] });
}

const statusTones = ["success", "warning", "failure", "info"];
// These controls have their own background and optional foreground in VS Code.
const pairs = [
  ["--primary-foreground", "--vscode-button-foreground", "--primary"],
  ["--primary-hover-foreground", "--vscode-button-foreground", "--primary-hover"],
  ["--secondary-foreground", "--vscode-button-secondaryForeground", "--secondary"],
  ["--secondary-hover-foreground", "--vscode-button-secondaryForeground", "--secondary-hover"],
  ["--list-active-foreground", "--vscode-list-activeSelectionForeground", "--list-active"],
  ["--inputErrorFg", "--vscode-inputValidation-errorForeground", "--inputErrorBg"],
  ["--inputWarningFg", "--vscode-inputValidation-warningForeground", "--inputWarningBg"],
  ["--inputInfoFg", "--vscode-inputValidation-infoForeground", "--inputInfoBg"]
];

export function installPanelColors(): void {
  watchThemeColors(
    [
      "--background",
      "--canvas-foreground",
      "--surface",
      "--terminal-bg",
      "--vscode-terminal-foreground",
      "--accent-soft",
      "--muted-strong",
      "--vscode-descriptionForeground",
      "--vscode-textLink-foreground",
      "--vscode-textLink-activeForeground",
      ...statusTones.map((tone) => `--${tone}`),
      ...pairs.flatMap(([, text, fill]) => [text, fill])
    ],
    (read) => {
      const background = read("--background", [255, 255, 255]);
      const foreground = read("--canvas-foreground", background);
      const card = read("--surface", background);
      const selected = read("--accent-soft", card);
      const muted = read("--muted-strong", card);
      // A selected row inside a card can contain another tinted badge.
      const badge = read("--muted-strong", selected);
      const setText = (key: string, text: Rgb, surface: Rgb) => {
        document.body.style.setProperty(key, cssColor(readableText(text, surface)));
      };
      // A custom toolbar fill can have the opposite polarity to the editor.
      // Never sacrifice default text contrast to accommodate a nested tint.
      const setPanelText = (key: string, text: Rgb, surface: Rgb) => {
        const candidate = readableText(text, surface);
        setText(key, contrastRatio(candidate, card) >= 4.5 ? candidate : text, card);
      };
      setPanelText("--foreground", foreground, badge);
      const terminal = read("--terminal-bg", background);
      const terminalInk = read("--vscode-terminal-foreground", terminal, foreground);
      setText("--terminal-foreground", terminalInk, terminal);
      setText(
        "--muted-foreground",
        read("--vscode-descriptionForeground", muted, foreground),
        muted
      );
      const link = read("--vscode-textLink-foreground", card, foreground);
      setText("--link", link, muted);
      setText("--link-hover", read("--vscode-textLink-activeForeground", card, link), muted);
      for (const [key, text, fill] of pairs) {
        const surface = read(fill, card);
        setText(key, read(text, surface, foreground), surface);
      }
      for (const tone of statusTones) {
        const accent = read(`--${tone}`, foreground);
        const surface = mix(selected, accent, tone === "warning" ? 0.2 : 0.1);
        setPanelText(`--${tone}-foreground`, mix(foreground, accent, 0.4), surface);
      }
    }
  );
}
