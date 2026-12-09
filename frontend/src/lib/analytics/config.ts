import type { PostHogConfig } from "posthog-js";
import { scrubEvent } from "./scrub";

/** Latest dated defaults snapshot of posthog-js 1.458.x (turns on history_change pageviews). */
export const POSTHOG_DEFAULTS = "2026-08-30" as const;

export const POSTHOG_DEFAULT_UI_HOST = "https://eu.posthog.com";

/** PostHog init options (design section 2.1). All traffic goes via /ingest. */
export function buildPosthogConfig(uiHost?: string): Partial<PostHogConfig> {
  return {
    api_host: "/ingest",
    ui_host: uiHost || POSTHOG_DEFAULT_UI_HOST,
    defaults: POSTHOG_DEFAULTS,
    person_profiles: "identified_only",
    capture_pageleave: true,
    capture_exceptions: true,
    autocapture: true,
    capture_heatmaps: false,
    capture_dead_clicks: false,
    disable_surveys: true,
    // Web Vitals only; per-request network timing stays off.
    capture_performance: { web_vitals: true, network_timing: false },
    // Autocapture must not record element text or attribute values (trip,
    // location and member names, emails).
    mask_all_text: true,
    mask_all_element_attributes: true,
    mask_personal_data_properties: true,
    custom_personal_data_properties: [
      "redirect",
      "next",
      "code",
      "token",
      "token_hash",
      "error_description",
    ],
    session_recording: {
      maskAllInputs: true,
      maskTextSelector: ".ph-mask",
      recordCrossOriginIframes: false,
    },
    before_send: scrubEvent,
  };
}
