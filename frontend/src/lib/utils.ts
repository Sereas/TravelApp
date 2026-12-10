import { type ClassValue, clsx } from "clsx";
import { extendTailwindMerge } from "tailwind-merge";
import { FONT_SIZE_TOKENS, SHADOW_TOKENS } from "@/lib/design-tokens";

// Teach tailwind-merge the token font sizes and shadows, or it reads
// `text-xs-plus` as a colour and drops it next to `text-foreground`.
const twMerge = extendTailwindMerge({
  extend: {
    classGroups: {
      "font-size": [{ text: FONT_SIZE_TOKENS }],
      shadow: [{ shadow: SHADOW_TOKENS }],
    },
  },
});

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}
