import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}
function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}

const config = path.resolve(__dirname, "../../../config");
const tokens = JSON.parse(readFileSync(path.join(config, "tokens.json"), "utf8")) as { color: Record<"light" | "dark", Record<string, string>> };
const css = readFileSync(path.join(config, "tailwind-preset.css"), "utf8");

describe("The scrollbar", () => {
  for (const mode of ["light", "dark"] as const) {
    it(`${mode}: the thumb is at least 3:1 on every surface that scrolls, and stronger under the pointer`, () => {
      const { scrollbar, "scrollbar-hover": hover, ...color } = tokens.color[mode];
      for (const surface of ["background", "surface", "surface-sunken"]) {
        expect(contrast(scrollbar!, color[surface]!), surface).toBeGreaterThanOrEqual(3);
        expect(contrast(hover!, color[surface]!), surface).toBeGreaterThan(contrast(scrollbar!, color[surface]!));
      }
      expect(css).toContain(`--color-scrollbar: ${scrollbar!.toLowerCase()};`);
    });
  }
});
