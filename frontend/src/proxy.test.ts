/// <reference types="vitest/globals" />

vi.mock("@/lib/supabase/middleware", () => ({ updateSession: vi.fn() }));

import { config } from "./proxy";

// Next compiles the matcher to ^<source>$ (path-to-regexp raw group).
const re = new RegExp(`^${config.matcher[0]}$`);

describe("proxy matcher", () => {
  it.each([
    "/ingest/e/",
    "/ingest/static/array.js",
    "/ingest/array/phc_x/config.js",
    "/ingest/flags/",
  ])("excludes %s (analytics must not hit Supabase auth)", (p) => {
    expect(re.test(p)).toBe(false);
  });

  it.each([
    "/",
    "/trips",
    "/trips/abc",
    "/ingestion-report",
    "/login",
    "/shared/tok",
    "/invite/tok",
  ])("still runs on %s", (p) => {
    expect(re.test(p)).toBe(true);
  });

  it("keeps the static/image exclusions", () => {
    expect(re.test("/_next/static/x.js")).toBe(false);
    expect(re.test("/logo.png")).toBe(false);
  });
});
