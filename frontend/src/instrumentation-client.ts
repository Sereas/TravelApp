import posthog from "posthog-js";
import { buildPosthogConfig } from "@/lib/analytics/config";

// Runs before hydration (Next 15.3+). No-op without a project key (local dev,
// CI, Vitest) and under automation (Playwright incl. the production check).
const key = process.env.NEXT_PUBLIC_POSTHOG_KEY;

if (key && typeof navigator !== "undefined" && !navigator.webdriver) {
  posthog.init(
    key,
    buildPosthogConfig(process.env.NEXT_PUBLIC_POSTHOG_UI_HOST)
  );
  const release = process.env.NEXT_PUBLIC_VERCEL_GIT_COMMIT_SHA;
  posthog.register({
    app_surface: "web",
    ...(release ? { release } : {}),
  });
}
