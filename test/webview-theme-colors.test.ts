import assert from "node:assert/strict";
import { describe, it } from "vitest";
import {
  contrastRatio,
  mix,
  type Rgb,
  readableText
} from "../src/panels/shared/webview/lib/themeColors";

describe("webview color contrast", () => {
  it("preserves readable theme colors and uses WCAG relative luminance", () => {
    const text: Rgb = [115, 201, 145];
    assert.equal(contrastRatio([0, 0, 0], [255, 255, 255]), 21);
    assert.equal(contrastRatio(text, text), 1);
    assert.deepEqual(readableText(text, [31, 31, 31]), text);
  });

  it("composites translucent search tints over the terminal", () => {
    assert.deepEqual(mix([31, 31, 31], [234, 92, 0], 0.33), [98, 51, 21]);
  });

  it("keeps ANSI colors, search hits and small status labels legible", () => {
    const samples: Rgb[] = [
      [0, 0, 0],
      [255, 255, 255],
      [31, 31, 31],
      [204, 204, 204],
      [158, 106, 3],
      [115, 201, 145],
      [191, 136, 3],
      [248, 81, 73],
      [113, 113, 113],
      [192, 192, 192],
      [117, 117, 117],
      [118, 118, 118],
      [119, 119, 119]
    ];
    for (const background of samples) {
      for (const text of samples) {
        const actual = readableText(text, background);
        assert.ok(contrastRatio(actual, background) >= 4.5, `${text} on ${background}`);
        if (contrastRatio(text, background) >= 4.5) assert.deepEqual(actual, text);
      }
    }
  });
});
