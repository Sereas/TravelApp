/**
 * Options for `withPostHogConfig` (source map upload to PostHog error
 * tracking), or `null` when the upload must stay off.
 *
 * Enabled only on a Vercel production build that has both the personal API key
 * and the numeric project id. Local, CI and preview builds return `null`, so
 * `next.config.mjs` leaves them untouched (no source maps emitted).
 *
 * `failOnError: false`: an analytics upload problem must never block a
 * release; the plugin still deletes the `.map` files afterwards.
 *
 * @param {Record<string, string | undefined>} env
 */
export function posthogSourcemapOptions(env) {
  const personalApiKey = (env.POSTHOG_SOURCEMAPS_API_KEY ?? "").trim();
  const projectId = (env.POSTHOG_PROJECT_ID ?? "").trim();
  if (!personalApiKey || !/^\d+$/.test(projectId)) return null;
  if (env.VERCEL_ENV !== "production") return null;

  const releaseVersion = env.VERCEL_GIT_COMMIT_SHA;
  return {
    personalApiKey,
    projectId,
    host: "https://eu.posthog.com",
    sourcemaps: {
      enabled: true,
      releaseName: "shtabtravel",
      ...(releaseVersion ? { releaseVersion } : {}),
      deleteAfterUpload: true,
      failOnError: false,
    },
  };
}
