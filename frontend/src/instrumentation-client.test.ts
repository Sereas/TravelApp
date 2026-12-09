/// <reference types="vitest/globals" />
import { buildPosthogConfig } from "@/lib/analytics/config";

const ph = vi.hoisted(() => ({ init: vi.fn(), register: vi.fn() }));
vi.mock("posthog-js", () => ({ default: ph }));

async function load() {
  vi.resetModules();
  await import("./instrumentation-client");
}

function setWebdriver(v: boolean) {
  Object.defineProperty(navigator, "webdriver", {
    value: v,
    configurable: true,
  });
}

describe("instrumentation-client", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.unstubAllEnvs();
    setWebdriver(false);
  });
  afterEach(() => vi.unstubAllEnvs());

  it("is a no-op without NEXT_PUBLIC_POSTHOG_KEY", async () => {
    vi.stubEnv("NEXT_PUBLIC_POSTHOG_KEY", "");
    await load();
    expect(ph.init).not.toHaveBeenCalled();
  });

  it("is a no-op under navigator.webdriver (Playwright)", async () => {
    vi.stubEnv("NEXT_PUBLIC_POSTHOG_KEY", "phc_test");
    setWebdriver(true);
    await load();
    expect(ph.init).not.toHaveBeenCalled();
    expect(ph.register).not.toHaveBeenCalled();
  });

  it("initialises with the key and registers super properties", async () => {
    vi.stubEnv("NEXT_PUBLIC_POSTHOG_KEY", "phc_test");
    vi.stubEnv("NEXT_PUBLIC_VERCEL_GIT_COMMIT_SHA", "abc123");
    await load();
    expect(ph.init).toHaveBeenCalledTimes(1);
    expect(ph.init.mock.calls[0][0]).toBe("phc_test");
    expect(ph.register).toHaveBeenCalledWith({
      app_surface: "web",
      release: "abc123",
    });
  });

  it("omits release when unset", async () => {
    vi.stubEnv("NEXT_PUBLIC_POSTHOG_KEY", "phc_test");
    vi.stubEnv("NEXT_PUBLIC_VERCEL_GIT_COMMIT_SHA", "");
    await load();
    expect(ph.register).toHaveBeenCalledWith({ app_surface: "web" });
  });

  it("honours NEXT_PUBLIC_POSTHOG_UI_HOST", async () => {
    vi.stubEnv("NEXT_PUBLIC_POSTHOG_KEY", "phc_test");
    vi.stubEnv("NEXT_PUBLIC_POSTHOG_UI_HOST", "https://ui.example");
    await load();
    expect(ph.init.mock.calls[0][1].ui_host).toBe("https://ui.example");
  });
});

describe("buildPosthogConfig", () => {
  const cfg = buildPosthogConfig();

  it("routes through /ingest with the EU UI host", () => {
    expect(cfg.api_host).toBe("/ingest");
    expect(cfg.ui_host).toBe("https://eu.posthog.com");
  });

  it("uses privacy-first, budget-safe options", () => {
    expect(cfg).toMatchObject({
      defaults: "2026-08-30",
      person_profiles: "identified_only",
      capture_pageleave: true,
      capture_exceptions: true,
      autocapture: true,
      capture_heatmaps: false,
      capture_dead_clicks: false,
      disable_surveys: true,
      capture_performance: { web_vitals: true, network_timing: false },
      mask_personal_data_properties: true,
      mask_all_text: true,
      mask_all_element_attributes: true,
    });
    expect(cfg.custom_personal_data_properties).toEqual([
      "redirect",
      "next",
      "code",
      "token",
      "token_hash",
      "error_description",
    ]);
  });

  it("masks inputs and .ph-mask text in session recording", () => {
    expect(cfg.session_recording).toMatchObject({
      maskAllInputs: true,
      maskTextSelector: ".ph-mask",
      recordCrossOriginIframes: false,
    });
  });

  it("scrubs events before send", () => {
    const fn = cfg.before_send as (e: unknown) => {
      properties: Record<string, string>;
    };
    const out = fn({
      uuid: "1",
      event: "$pageview",
      properties: { $current_url: "https://x.app/shared/SECRET" },
    });
    expect(out.properties.$current_url).toBe("https://x.app/shared/:token");
  });
});
