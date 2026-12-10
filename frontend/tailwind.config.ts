import type { Config } from "tailwindcss";
import plugin from "tailwindcss/plugin";
import defaultTheme from "tailwindcss/defaultTheme";
import tailwindcssAnimate from "tailwindcss-animate";
import { readCssTokens } from "./tailwind.tokens";

// Colours, extra font sizes and extra shadows are declared once, in
// src/app/globals.css, and read from there (see tailwind.tokens.ts).
// Do not add colour values or names here.
const tokens = readCssTokens();

const config: Config = {
  darkMode: ["class"],
  // All of src/: class names also live in lib/ (category map). Listing only
  // some folders left every category chip colour out of the CSS.
  content: ["./src/**/*.{js,ts,jsx,tsx,mdx}"],
  theme: {
    extend: {
      // Semantic alias for the mobile↔desktop sidebar cutover.
      // Same value as Tailwind's default `lg` (1024px), but named so it's
      // obvious at call sites that this is the breakpoint at which the
      // sidebar flips from bottom-sheet (mobile) to sticky column (desktop).
      screens: {
        sidebar: "1024px",
      },
      // Inter comes from next/font (layout.tsx sets `--font-sans` on <body>).
      // The fallback lives inside var() so a page without that variable
      // (global-error.tsx renders its own <body>) still gets a sans stack
      // instead of an invalid declaration that falls back to Times.
      fontFamily: {
        sans: [
          "var(--font-sans, ui-sans-serif)",
          ...defaultTheme.fontFamily.sans,
        ],
      },
      spacing: {
        // Safe-area inset tokens. Compose with Tailwind utilities:
        //   `pt-safe-t` → padding-top: env(safe-area-inset-top)
        //   `pb-safe-b` → padding-bottom: env(safe-area-inset-bottom)
        //   `md:mt-safe-t` etc.
        // Variables are declared in `globals.css` at `:root`.
        "safe-t": "var(--safe-top)",
        "safe-b": "var(--safe-bottom)",
        "safe-l": "var(--safe-left)",
        "safe-r": "var(--safe-right)",
      },
      gridTemplateColumns: {
        // Named grid templates for the two trip-body sidebar layouts.
        // Use as `lg:grid-cols-trip-places` / `lg:grid-cols-trip-itinerary`.
        // Replaces the fragile arbitrary classes
        // `xl:grid-cols-[minmax(0,1fr)_480px]` / `[minmax(0,1fr)_320px]`
        // used by the pre-mobile layout — safer for JIT regeneration and
        // discoverable in one place when adjusting sidebar widths.
        "trip-places": "minmax(0, 1fr) 480px",
        "trip-itinerary": "minmax(0, 1fr) 320px",
      },
      colors: tokens.colors,
      fontSize: tokens.fontSize,
      boxShadow: tokens.boxShadow,
      borderRadius: {
        lg: "var(--radius)",
        md: "calc(var(--radius) - 2px)",
        sm: "calc(var(--radius) - 4px)",
      },
      keyframes: {
        shimmer: {
          "0%": { transform: "translateX(-100%)" },
          "100%": { transform: "translateX(400%)" },
        },
      },
      animation: {
        shimmer: "shimmer 1.5s ease-in-out infinite",
      },
    },
  },
  plugins: [
    // Enter/exit animations for Radix overlays: the `animate-in`,
    // `fade-in-0`, `zoom-in-95`, `slide-in-from-*` classes in
    // components/ui/{dialog,sheet,popover,dropdown-menu}.tsx come from here.
    tailwindcssAnimate,
    // Hover-capability variants.
    //
    // `hover-none:`  → `@media (hover: none)`   (touch devices: phones, tablets)
    // `hover-hover:` → `@media (hover: hover)`  (mouse/trackpad devices: desktop)
    //
    // Usage: invert hover-only affordances so they're always visible on
    // touch, but hidden-until-hover on desktop. Example from Phase 2:
    //   opacity-0 hover-none:opacity-100 hover-hover:group-hover:opacity-100
    // means "invisible by default, visible on touch, revealed on desktop
    // hover". Pure CSS — no JS detection, no hydration mismatch.
    //
    // Trackpad-with-touch hybrids (modern iPads with Magic Keyboard,
    // Surface) correctly report `hover: hover` and get the desktop
    // treatment, which is what we want.
    plugin(({ addVariant }) => {
      addVariant("hover-none", "@media (hover: none)");
      addVariant("hover-hover", "@media (hover: hover)");
    }),
  ],
};

export default config;
