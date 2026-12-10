import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import config from "./tailwind.config";
import { cn } from "./src/lib/utils";
import { FONT_SIZE_TOKENS, SHADOW_TOKENS } from "./src/lib/design-tokens";
import {
  GLOBALS_CSS_PATH,
  parseCssTokens,
  readCssTokens,
} from "./tailwind.tokens";

const css = readFileSync(GLOBALS_CSS_PATH, "utf8");
const tokens = readCssTokens();

/** Every custom property declared anywhere in globals.css. */
const declared = new Set(
  Array.from(css.matchAll(/--([a-z0-9-]+)\s*:/g), (m) => m[1])
);

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return sourceFiles(full);
    return /\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name)
      ? [full]
      : [];
  });
}

describe("parseCssTokens", () => {
  it("sorts :root custom properties into colours, font sizes and shadows", () => {
    const parsed = parseCssTokens(`
      :root {
        --card: 0 0% 100%; /* comment } with a brace */
        --route-1: 213 55% 62%;
        --text-2xs: 0.6875rem;
        --shadow-up: 0 -4px 12px hsl(var(--shade) / 0.06);
        --radius: 0.625rem;
      }
      .dark { --card: 20 20% 10%; --extra: 1 2% 3%; }
    `);
    expect(parsed.colors).toEqual({
      card: "hsl(var(--card) / <alpha-value>)",
      "route-1": "hsl(var(--route-1) / <alpha-value>)",
    });
    expect(parsed.fontSize).toEqual({ "2xs": "var(--text-2xs)" });
    expect(parsed.boxShadow).toEqual({ up: "var(--shadow-up)" });
  });

  it("reads a last declaration that has no semicolon", () => {
    expect(
      parseCssTokens(":root { --a: 1 2% 3%; --b: 4 5% 6% }").colors
    ).toHaveProperty(["b"]);
  });

  it("fails loudly when there is no :root block", () => {
    expect(() => parseCssTokens(".dark { --card: 0 0% 0%; }")).toThrow(/:root/);
  });
});

describe("globals.css tokens", () => {
  it("keeps every colour class the components already use", () => {
    for (const name of [
      "background",
      "foreground",
      "primary",
      "primary-foreground",
      "primary-strong",
      "destructive",
      "muted-foreground",
      "input",
      "ring",
      "brand",
      "brand-muted",
      "time-night-text",
      "route-5",
      "booking-pending-border",
      "category-museum-bg",
      "avatar-8-border",
      "cover-8-outer",
      "scrim",
      "scrim-foreground",
      "warning",
    ]) {
      expect(tokens.colors, name).toHaveProperty([name]);
    }
    expect(Object.keys(tokens.fontSize).sort()).toEqual(
      ["2xs", "3xs", "4xs", "md", "xs-plus"].sort()
    );
    expect(tokens.boxShadow).toHaveProperty(["up"]);
  });

  it("defines dark values only for tokens that exist in :root", () => {
    const darkBlock = css.slice(css.indexOf(".dark {"));
    const darkNames = Array.from(
      darkBlock
        .slice(0, darkBlock.indexOf("}"))
        .matchAll(/--([a-z0-9-]+)\s*:/g),
      (m) => m[1]
    );
    for (const name of darkNames) {
      expect(tokens.colors, `--${name} in .dark`).toHaveProperty([name]);
    }
  });

  it("holds colour values only in the :root and .dark blocks", () => {
    const outside = css
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/:root\s*\{[^}]*\}/, "")
      .replace(/\.dark\s*\{[^}]*\}/, "");
    expect(outside).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    expect(outside).not.toMatch(/\b(?:rgba?|hsla?)\(\s*[\d.]/i);
  });

  it("is the only source of every token the code refers to by name", () => {
    const missing: string[] = [];
    for (const file of sourceFiles(path.join(__dirname, "src"))) {
      const text = readFileSync(file, "utf8");
      const refs = [
        ...Array.from(text.matchAll(/var\(--([a-z0-9-]+)\)/g), (m) => m[1]),
        ...Array.from(
          text.matchAll(/tokenColor\(\s*"([a-z0-9-]+)"/g),
          (m) => m[1]
        ),
        ...Array.from(text.matchAll(/\btoken: "([a-z0-9-]+)"/g), (m) => m[1]),
      ];
      for (const name of refs) {
        // --font-* comes from next/font, --radix-* from Radix at runtime.
        if (!declared.has(name) && !/^(font|radix)-/.test(name)) {
          missing.push(`${path.relative(__dirname, file)}: --${name}`);
        }
      }
    }
    expect(missing).toEqual([]);
  });

  it("gives cn() the same font-size and shadow names as globals.css", () => {
    expect([...FONT_SIZE_TOKENS].sort()).toEqual(
      Object.keys(tokens.fontSize).sort()
    );
    expect([...SHADOW_TOKENS].sort()).toEqual(
      Object.keys(tokens.boxShadow).sort()
    );
    for (const size of FONT_SIZE_TOKENS) {
      expect(cn(`text-${size} text-foreground`)).toBe(
        `text-${size} text-foreground`
      );
    }
    expect(cn("shadow-up shadow-brand/30")).toBe("shadow-up shadow-brand/30");
    expect(cn("text-2xs text-sm")).toBe("text-sm");
  });

  it("keeps colour tokens out of the text- and shadow- prefixes", () => {
    const clashing = Object.keys(tokens.colors).filter((name) =>
      /^(text|shadow)-/.test(name)
    );
    expect(clashing).toEqual([]);
  });

  it("defines every token the code builds by name at runtime", () => {
    const built = [
      ...[1, 2, 3, 4, 5].map((n) => `route-${n}`),
      ...[1, 2, 3, 4, 5, 6, 7, 8].flatMap((n) =>
        ["inner", "mid", "outer"].map((ring) => `cover-${n}-${ring}`)
      ),
      ...[1, 2, 3, 4, 5, 6, 7, 8].flatMap((n) =>
        ["bg", "text", "border"].map((part) => `avatar-${n}-${part}`)
      ),
    ];
    for (const name of built) {
      expect(tokens.colors, name).toHaveProperty([name]);
    }
  });

  it("has a token behind every token-family colour class (Tailwind drops typos silently)", () => {
    const families = new Set(
      Object.keys(tokens.colors).map((name) => name.split("-")[0])
    );
    const utility =
      /^(?:bg|text|border(?:-[xytrblse])?|ring|ring-offset|outline|decoration|divide|from|via|to|fill|stroke|placeholder|caret|accent|shadow)-([a-z0-9-]+?)(?:\/\d+)?$/;
    const unknown: string[] = [];
    for (const file of sourceFiles(path.join(__dirname, "src"))) {
      const text = readFileSync(file, "utf8");
      for (const [, body] of text.matchAll(/["'`]([^"'`\n]*)["'`]/g)) {
        for (const raw of body.split(/\s+/)) {
          const cls = raw.split(":").pop()!.replace(/^!?-?/, "");
          const name = utility.exec(cls)?.[1];
          if (!name || !families.has(name.split("-")[0])) continue;
          if (!(name in tokens.colors) && !(name in tokens.fontSize)) {
            unknown.push(`${path.relative(__dirname, file)}: ${raw}`);
          }
        }
      }
    }
    expect(unknown).toEqual([]);
  });
});

describe("tailwind.config.ts", () => {
  it("scans every source folder, so class names in lib/ get generated", () => {
    expect(config.content).toEqual(["./src/**/*.{js,ts,jsx,tsx,mdx}"]);
  });
});
