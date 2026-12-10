/**
 * Design tokens, read straight out of `src/app/globals.css`.
 *
 * globals.css is the only place a colour, font size or shadow is defined.
 * tailwind.config.ts gets its colour, font-size and shadow names from here,
 * so a token added to the `:root` block becomes a class (`bg-<name>`,
 * `text-<name>`, `shadow-<name>`) without a second list to keep in step.
 *
 * Rules for a `:root` custom property:
 * - an HSL triplet (`210 40% 96.1%`) is a colour: `bg-x`, `text-x`, `border-x`…,
 *   with opacity modifiers (`bg-x/50`);
 * - `--text-<name>` with any other value is a font size: `text-<name>`;
 * - `--shadow-<name>` with any other value is a box shadow: `shadow-<name>`.
 * Anything else (radius, safe-area insets) is left to tailwind.config.ts.
 *
 * Restart the dev server after adding a token: Tailwind reloads its config
 * when tailwind.config.ts changes, not when globals.css does.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const HSL_TRIPLET = /^\d+(?:\.\d+)?\s+\d+(?:\.\d+)?%\s+\d+(?:\.\d+)?%$/;
const CUSTOM_PROPERTY = /--([a-z0-9-]+)\s*:\s*([^;}]+)(?:;|$)/g;

export interface CssTokens {
  colors: Record<string, string>;
  fontSize: Record<string, string>;
  boxShadow: Record<string, string>;
}

/** Reads the tokens declared in the first `:root { … }` block of `css`. */
export function parseCssTokens(css: string): CssTokens {
  const source = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const start = source.indexOf(":root {");
  if (start === -1) {
    throw new Error("tailwind.tokens: no `:root {` block in globals.css");
  }
  const end = source.indexOf("}", start);
  const block = source.slice(start, end);

  const tokens: CssTokens = { colors: {}, fontSize: {}, boxShadow: {} };
  for (const [, name, rawValue] of block.matchAll(CUSTOM_PROPERTY)) {
    const value = rawValue.trim();
    if (HSL_TRIPLET.test(value)) {
      tokens.colors[name] = `hsl(var(--${name}) / <alpha-value>)`;
    } else if (name.startsWith("text-")) {
      tokens.fontSize[name.slice("text-".length)] = `var(--${name})`;
    } else if (name.startsWith("shadow-")) {
      tokens.boxShadow[name.slice("shadow-".length)] = `var(--${name})`;
    }
  }
  return tokens;
}

const baseDir = typeof __dirname === "string" ? __dirname : process.cwd();

export const GLOBALS_CSS_PATH = path.join(baseDir, "src", "app", "globals.css");

/** The tokens of the app's globals.css. */
export function readCssTokens(): CssTokens {
  return parseCssTokens(readFileSync(GLOBALS_CSS_PATH, "utf8"));
}
