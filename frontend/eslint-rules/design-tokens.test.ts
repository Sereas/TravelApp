import { RuleTester } from "eslint";
import plugin from "./design-tokens.mjs";

const rule = plugin.rules["no-hardcoded-values"];

const tester = new RuleTester({
  languageOptions: {
    ecmaVersion: "latest",
    sourceType: "module",
    parserOptions: { ecmaFeatures: { jsx: true } },
  },
});

const error = { messageId: "hardcoded" as const };

tester.run("design-tokens/no-hardcoded-values", rule, {
  valid: [
    `const a = "bg-card text-foreground border-input shadow-sm rounded-lg";`,
    `const a = "text-2xs text-3xs text-md text-category-museum-text";`,
    `const a = "bg-scrim/60 text-scrim-foreground/80 hover:bg-destructive/80";`,
    `const a = "w-[3px] h-[18px] p-[3px] grid-cols-[1fr_2fr] border-l-[3px]";`,
    `const a = "animate-[topoFloat_25s_ease-in-out_infinite]";`,
    `const a = "bg-primary/[0.04] text-[length:var(--text-2xs)] rounded-[var(--radius)]";`,
    `const a = "[&_svg]:size-4 data-[state=open]:bg-accent";`,
    `const c = "hsl(var(--route-1))"; const d = \`hsl(var(--\${t}) / 0.5)\`;`,
    `const s = { color: tokenColor("card"), borderRadius: "calc(var(--radius) - 2px)" };`,
    `const s = { fontSize: "var(--text-2xs)", fill: "none", stroke: "currentColor" };`,
    `const el = <path fill="none" stroke="currentColor" />;`,
    `const href = "#main"; const q = "#added";`,
    `const t = "The bar is white"; const n = 12;`,
  ],
  invalid: [
    { code: `const a = "bg-slate-100";`, errors: [error] },
    { code: `const a = "px-2 hover:text-amber-700";`, errors: [error] },
    { code: `const a = "bg-white/90 text-foreground";`, errors: [error] },
    { code: `const a = "text-white";`, errors: [error] },
    { code: `const a = "from-black/50 to-transparent";`, errors: [error] },
    { code: `const a = "text-[11px] font-bold";`, errors: [error] },
    { code: `const a = "bg-[#f1f5f9]";`, errors: [error] },
    { code: `const a = "border-[hsl(12_30%_40%)]";`, errors: [error] },
    { code: `const a = "rounded-[5px]";`, errors: [error] },
    {
      code: `const a = "shadow-[0_1px_2px_rgba(0,0,0,0.1)]";`,
      errors: [error],
    },
    { code: `const a = "font-[Georgia]";`, errors: [error] },
    { code: `const a = "bg-white/[0.08]";`, errors: [error] },
    { code: `const a = "hover:bg-black/[.5]";`, errors: [error] },
    { code: `const a = "text-[length:12px]";`, errors: [error] },
    { code: `const a = "md:[&_svg]:text-[length:12px]";`, errors: [error] },
    { code: `const c = "#6898d3";`, errors: [error] },
    { code: `const c = "rgba(0,0,0,.3)";`, errors: [error] },
    { code: `const c = "hsl(20, 20%, 10%)";`, errors: [error] },
    {
      code: "const css = `background:${bg};font-size:11px;`;",
      errors: [error],
    },
    { code: `const s = { color: "white" };`, errors: [error] },
    { code: `const s = { background: "black" };`, errors: [error] },
    { code: `const s = { fontSize: 12 };`, errors: [error] },
    { code: `const s = { borderRadius: "0.5rem" };`, errors: [error] },
    { code: `const s = { fontFamily: "Inter" };`, errors: [error] },
    { code: `const el = <path fill="white" />;`, errors: [error] },
  ],
});
