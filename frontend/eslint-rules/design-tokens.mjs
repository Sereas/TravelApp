/**
 * ESLint rule `design-tokens/no-hardcoded-values`.
 *
 * Colours, font sizes, font families, corner radii and shadows are defined
 * once, as tokens in src/app/globals.css (see DESIGN.md → "Tokens: one
 * source"). Components refer to them by name, never by value. This rule
 * reports the ways a value gets typed into a component instead:
 *
 * - colour literals in any string: `#a1b2c3`, `rgb(…)`, `hsl(12 30% 40%)`
 *   (`hsl(var(--token))` is fine: that is a token reference);
 * - Tailwind palette and white/black classes: `bg-slate-100`, `text-white`;
 * - Tailwind arbitrary values for these properties: `text-[11px]`,
 *   `bg-[#fff]`, `rounded-[5px]`, `shadow-[0_1px_2px_…]`, `font-[…]`;
 * - inline-style values for them: `color: "white"`, `fontSize: 12`,
 *   `borderRadius: "8px"`, and the same inside CSS text (`font-size:11px`).
 *
 * Fix: use a token class (`bg-card`, `text-2xs`, `shadow-up`), or in a style
 * prop `tokenColor("name")` from `@/lib/design-tokens`. If no token fits, add
 * one to the `:root` block of globals.css; Tailwind picks it up from there.
 * A value that must stay literal (a third-party brand mark) goes in its own
 * file with an eslint-disable comment that says why.
 */

const PALETTE =
  "slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose";

// Tailwind utilities that take a colour.
const COLOR_UTILITY =
  "bg|text|border(?:-[xytrblse])?|ring|ring-offset|outline|decoration|divide|from|via|to|fill|stroke|placeholder|caret|accent|shadow";

const PALETTE_CLASS = new RegExp(
  `^(?:${COLOR_UTILITY})-(?:(?:${PALETTE})-\\d{2,3}|white|black)(?:\\/(?:\\d+|\\[[\\d.]+\\]))?$`
);
// Arbitrary values that are always design values for these utilities.
const ARBITRARY_DESIGN =
  /^(?:text|font|rounded(?:-[a-z]{1,2})?|shadow|drop-shadow)-\[/;
// Arbitrary colours for the other colour utilities.
const ARBITRARY_COLOR = new RegExp(
  `^(?:${COLOR_UTILITY})-\\[(?:#|rgb|hsl|oklch|oklab|lab\\(|lch\\(|color:|white|black)`
);

// `text-[var(--x)]`, `rounded-[length:var(--x)]`: a token reference, allowed.
const ARBITRARY_TOKEN_REF = /-\[(?:[a-z-]+:)?var\(--[a-z0-9-]+\)\]$/;

const HEX_COLOR = /(?:^|[^\w&/])#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})\b/i;
const FUNCTION_COLOR = /\b(?:rgba?|hsla?|oklch|oklab|lab|lch|hwb)\(\s*[\d.]/i;
const CSS_TEXT_VALUE =
  /(?:^|[;{\s"'`])(?:font-size|font-family|border-radius)\s*:\s*(?!var\(|inherit|calc\(var)/i;

const NAMED_COLORS = new Set([
  "white",
  "black",
  "red",
  "green",
  "blue",
  "gray",
  "grey",
  "orange",
  "yellow",
  "purple",
  "pink",
  "brown",
]);

const STYLE_COLOR_KEYS = new Set([
  "color",
  "background",
  "backgroundColor",
  "border",
  "borderColor",
  "borderTopColor",
  "borderBottomColor",
  "borderLeftColor",
  "borderRightColor",
  "outline",
  "outlineColor",
  "fill",
  "stroke",
  "stopColor",
  "boxShadow",
  "textShadow",
  "filter",
  "caretColor",
  "accentColor",
]);
// Style keys whose literal value is always a design value.
const STYLE_DESIGN_KEYS = new Set(["fontSize", "fontFamily", "borderRadius"]);
const SVG_COLOR_ATTRIBUTES = new Set(["fill", "stroke", "color", "stopColor"]);

const HOW_TO_FIX =
  "Use a token (class name, or tokenColor() from @/lib/design-tokens); add one to the :root block of src/app/globals.css if none fits.";

/** `md:hover:text-[length:12px]` → `text-[length:12px]`: drops variants, keeps colons inside brackets. */
function stripVariants(raw) {
  let depth = 0;
  let start = 0;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === "[") depth++;
    else if (ch === "]") depth = Math.max(0, depth - 1);
    else if (ch === ":" && depth === 0) start = i + 1;
  }
  return raw.slice(start);
}

function classOffenders(text) {
  const found = [];
  for (const raw of text.split(/\s+/)) {
    if (!raw) continue;
    const utility = stripVariants(raw).replace(/^!?-?/, "");
    if (
      PALETTE_CLASS.test(utility) ||
      (ARBITRARY_DESIGN.test(utility) && !ARBITRARY_TOKEN_REF.test(utility)) ||
      ARBITRARY_COLOR.test(utility)
    ) {
      found.push(raw);
    }
  }
  return found;
}

function stringOffence(text) {
  const classes = classOffenders(text);
  if (classes.length > 0) {
    return `Tailwind class ${classes.map((c) => `"${c}"`).join(", ")} hard-codes a design value.`;
  }
  if (HEX_COLOR.test(text) || FUNCTION_COLOR.test(text)) {
    return "Colour literal in code.";
  }
  if (CSS_TEXT_VALUE.test(text)) {
    return "Font or radius value in CSS text.";
  }
  return null;
}

function staticString(node) {
  if (!node) return null;
  if (node.type === "Literal" && typeof node.value === "string") {
    return node.value;
  }
  if (node.type === "TemplateLiteral" && node.expressions.length === 0) {
    return node.quasis[0].value.cooked ?? "";
  }
  return null;
}

function propertyName(node) {
  if (node.key.type === "Identifier") return node.key.name;
  if (node.key.type === "Literal") return String(node.key.value);
  return null;
}

/** @type {import("eslint").Rule.RuleModule} */
const noHardcodedValues = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Colours, font sizes, font families, radii and shadows must come from the design tokens in globals.css.",
    },
    schema: [],
    messages: {
      hardcoded: "{{problem}} " + HOW_TO_FIX,
    },
  },
  create(context) {
    const report = (node, problem) =>
      context.report({ node, messageId: "hardcoded", data: { problem } });

    return {
      Literal(node) {
        if (typeof node.value !== "string") return;
        const problem = stringOffence(node.value);
        if (problem) report(node, problem);
      },
      TemplateElement(node) {
        const problem = stringOffence(node.value.cooked ?? node.value.raw);
        if (problem) report(node, problem);
      },
      Property(node) {
        const key = propertyName(node);
        if (!key) return;
        const value = node.value;
        if (STYLE_DESIGN_KEYS.has(key)) {
          const literalNumber =
            value.type === "Literal" && typeof value.value === "number";
          const text = staticString(value);
          if (
            literalNumber ||
            (text !== null && !/^(?:var\(|calc\(var\(|inherit$)/.test(text))
          ) {
            report(value, `Literal \`${key}\` value.`);
          }
          return;
        }
        if (STYLE_COLOR_KEYS.has(key)) {
          const text = staticString(value);
          if (text !== null && NAMED_COLORS.has(text.trim().toLowerCase())) {
            report(value, `Named colour "${text}" for \`${key}\`.`);
          }
        }
      },
      JSXAttribute(node) {
        if (node.name.type !== "JSXIdentifier") return;
        if (!SVG_COLOR_ATTRIBUTES.has(node.name.name)) return;
        const text = staticString(node.value);
        if (text !== null && NAMED_COLORS.has(text.trim().toLowerCase())) {
          report(node, `Named colour "${text}" in \`${node.name.name}\`.`);
        }
      },
    };
  },
};

const designTokensPlugin = {
  meta: { name: "design-tokens" },
  rules: { "no-hardcoded-values": noHardcodedValues },
};

export default designTokensPlugin;
