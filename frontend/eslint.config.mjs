import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import prettier from "eslint-config-prettier";
import designTokens from "./eslint-rules/design-tokens.mjs";

const eslintConfig = defineConfig([
  ...nextVitals,
  prettier,
  {
    // React Compiler rules introduced by eslint-plugin-react-hooks v7 (shipped
    // with eslint-config-next 16). They flag pre-existing patterns, so they are
    // surfaced as warnings until the affected components are reworked.
    rules: {
      "react-hooks/set-state-in-effect": "warn",
      "react-hooks/refs": "warn",
      "react-hooks/preserve-manual-memoization": "warn",
    },
  },
  {
    // Design values come from the tokens in src/app/globals.css only.
    // See eslint-rules/design-tokens.mjs and DESIGN.md → "Tokens: one source".
    files: ["src/**/*.{ts,tsx}"],
    ignores: ["src/**/*.test.{ts,tsx}", "src/**/__tests__/**", "src/test/**"],
    plugins: { "design-tokens": designTokens },
    rules: {
      "design-tokens/no-hardcoded-values": "error",
    },
  },
  {
    // Toasts go through `notify` (@/lib/feedback); only these two files may
    // import the library, so it can be swapped without touching call sites.
    files: ["src/**/*.{ts,tsx}"],
    ignores: [
      "src/lib/feedback/notify.ts",
      "src/components/ui/toaster.tsx",
      "src/**/*.test.{ts,tsx}",
    ],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [
            {
              name: "sonner",
              message:
                "Use notify from @/lib/feedback (sonner is imported only in lib/feedback/notify.ts and components/ui/toaster.tsx).",
            },
          ],
        },
      ],
    },
  },
  {
    // Playwright fixtures receive a `use` callback, which is not React's `use`.
    files: ["e2e/**"],
    rules: {
      "react-hooks/rules-of-hooks": "off",
    },
  },
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // Generated / vendored output:
    "node_modules/**",
    "dist/**",
    "coverage/**",
    "playwright-report/**",
    "test-results/**",
    "e2e/test-results/**",
    "e2e/.auth/**",
  ]),
]);

export default eslintConfig;
