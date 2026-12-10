/**
 * Design-token colours for code that takes a CSS colour string rather than a
 * class name: inline `style`, SVG attributes, DOM built by hand, map layers.
 *
 * Values live only in `src/app/globals.css`. Prefer a Tailwind class
 * (`bg-route-1`, `text-category-museum-text`); use these helpers only where a
 * class can't go.
 */

/**
 * `hsl(var(--<token>))`, optionally with an alpha (0..1). It stays a CSS
 * variable, so it follows the theme. Works in inline styles and SVG `style`.
 */
export function tokenColor(token: string, alpha?: number): string {
  return alpha === undefined
    ? `hsl(var(--${token}))`
    : `hsl(var(--${token}) / ${alpha})`;
}

/**
 * Replaces every `var()` token reference in a colour string with its computed
 * value, for consumers that can't read CSS variables (MapLibre paint
 * properties). Browser only; read it again after a theme change.
 */
export function resolveCssVars(value: string): string {
  if (typeof window === "undefined" || !value.includes("var(")) return value;
  const style = getComputedStyle(document.documentElement);
  return value.replace(/var\((--[a-z0-9-]+)\)/gi, (match, name: string) => {
    const resolved = style.getPropertyValue(name).trim();
    return resolved || match;
  });
}

/**
 * The `--text-*` and `--shadow-*` token names in globals.css, for `cn()`:
 * tailwind-merge can't tell `text-xs-plus` (a size) from `text-foreground`
 * (a colour) without them. tailwind.tokens.test.ts fails if these drift
 * from globals.css.
 */
export const FONT_SIZE_TOKENS = ["4xs", "3xs", "2xs", "xs-plus", "md"];
export const SHADOW_TOKENS = ["up"];
