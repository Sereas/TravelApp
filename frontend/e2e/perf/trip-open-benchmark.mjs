#!/usr/bin/env node
// Lab benchmark: how long does opening a trip take, as the user sees it?
//
//   node e2e/perf/trip-open-benchmark.mjs [--runs 8] [--trip "France Summer '26"] [--label before]
//
// Logs in with the E2E account (e2e/.env.e2e), then opens the trip repeatedly:
//   soft: click the trip card on /trips (in-app navigation, the common path)
//   hard: load the trip URL directly (reload / shared link)
// and reports, per run and as median / p90, the time from click (soft) or
// navigation start (hard) to:
//   title     the trip name is in the page header
//   places    the first place card is rendered
//   api_*     each trip API response finished (trip, locations, members, itinerary)
//   app_*     the app's own trip_open timings (window.__tripOpenTimings), once deployed
// Measured inside the page with requestAnimationFrame when the DOM first shows
// the element; the app's own app_* marks wait one more frame (until painted),
// so they read ~1 heavy frame later. Compare like with like.
// Targets production by default (E2E_BENCH_BASE_URL overrides). PostHog stays off
// under automation, so runs never pollute analytics.
import { readFileSync } from "node:fs";
import { chromium } from "@playwright/test";

const args = process.argv.slice(2);
const arg = (name, dflt) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : dflt;
};
const RUNS = Number(arg("runs", "8"));
const TRIP = arg("trip", "France Summer '26");
const LABEL = arg("label", "");

const envFile = new URL("../.env.e2e", import.meta.url);
for (const line of readFileSync(envFile, "utf8").split("\n")) {
  const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
  if (m && process.env[m[1]] === undefined) {
    process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
}
const BASE = process.env.E2E_BENCH_BASE_URL ?? "https://shtabtravel.vercel.app";
const { E2E_USER_EMAIL: EMAIL, E2E_USER_PASSWORD: PASSWORD } = process.env;
if (!EMAIL || !PASSWORD)
  throw new Error("E2E credentials missing in e2e/.env.e2e");

// Runs in every document: records first-seen times relative to __probe.t0.
const PROBE = (tripName) => {
  window.__probe = { t0: 0, marks: {} };
  const tick = () => {
    const p = window.__probe;
    const now = performance.now() - p.t0;
    const onTrip = /^\/trips\/[^/]+/.test(location.pathname);
    // The trip title is the editable header button (text-2xl); the /trips
    // list shows the name in an h3 instead, so this cannot match there.
    const title = [...document.querySelectorAll("button.text-2xl, h1")].some(
      (el) => el.textContent?.includes(tripName)
    );
    if (onTrip && p.marks.title === undefined && title) {
      p.marks.title = now;
    }
    // Place cards are h3s; require the trip header too so a lingering /trips
    // card (also an h3) cannot count during the route change.
    const placeCard = [...document.querySelectorAll("h3")].some(
      (el) => el.textContent?.trim() && !el.textContent.includes(tripName)
    );
    if (onTrip && p.marks.places === undefined && title && placeCard) {
      p.marks.places = now;
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
};

function apiTimes(t0) {
  // Resource entries for the trip API calls that started after t0.
  const out = {};
  for (const e of performance.getEntriesByType("resource")) {
    if (e.startTime < t0) continue;
    // The page's own server request (RSC payload on a soft navigation).
    if (
      /[?&]_rsc=/.test(e.name) &&
      /\/trips\/[^/?]+/.test(new URL(e.name).pathname)
    ) {
      if (out.rsc_done === undefined) out.rsc_done = e.responseEnd - t0;
      continue;
    }
    if (!e.name.includes("/api/v1/trips/")) continue;
    // First trip API request start: everything before it is page/auth work.
    if (
      out.api_first_start === undefined ||
      e.startTime - t0 < out.api_first_start
    ) {
      out.api_first_start = e.startTime - t0;
    }
    const path = new URL(e.name).pathname;
    const key = /\/itinerary$/.test(path)
      ? "api_itinerary"
      : /\/locations$/.test(path)
        ? "api_locations"
        : /\/members$/.test(path)
          ? "api_members"
          : /\/trips\/[^/]+$/.test(path)
            ? "api_trip"
            : null;
    if (key && out[key] === undefined) out[key] = e.responseEnd - t0;
  }
  return out;
}

async function collect(page) {
  await page.waitForFunction(
    () =>
      window.__probe.marks.title !== undefined &&
      window.__probe.marks.places !== undefined,
    null,
    { timeout: 30_000 }
  );
  // Give the itinerary and app timings a moment to land.
  await page.waitForTimeout(2500);
  return page.evaluate(
    ([apiTimesSrc]) => {
      const p = window.__probe;
      const api = new Function(`return (${apiTimesSrc})`)()(p.t0);
      const app = {};
      for (const [k, v] of Object.entries(window.__tripOpenTimings ?? {})) {
        if (typeof v === "number" && k.endsWith("_ms"))
          app[`app_${k.replace(/_ms$/, "")}`] = v;
      }
      return { ...p.marks, ...api, ...app };
    },
    [apiTimes.toString()]
  );
}

async function backToList(page) {
  await page.goto(`${BASE}/trips`);
  await page.getByRole("heading", { level: 3, name: TRIP }).waitFor();
}

async function softOpen(page) {
  await page.evaluate(() => {
    performance.clearResourceTimings();
    window.__probe.t0 = performance.now();
    window.__probe.marks = {};
  });
  await page.getByRole("heading", { level: 3, name: TRIP }).click();
  return collect(page);
}

async function hardOpen(page, url) {
  await page.goto(url, { waitUntil: "commit" });
  return collect(page);
}

const stats = (rows) => {
  const keys = [...new Set(rows.flatMap((r) => Object.keys(r)))].sort();
  const pct = (xs, q) =>
    xs[Math.min(xs.length - 1, Math.ceil(q * xs.length) - 1)];
  const res = {};
  for (const k of keys) {
    const xs = rows
      .map((r) => r[k])
      .filter((v) => typeof v === "number")
      .sort((a, b) => a - b);
    if (xs.length)
      res[k] = {
        median: Math.round(pct(xs, 0.5)),
        p90: Math.round(pct(xs, 0.9)),
        n: xs.length,
      };
  }
  return res;
};

// Installed Google Chrome (headless): Playwright's bundled headless shell has
// no working WebGL, so MapLibre fails and the map error takes the page down.
const browser = await chromium.launch({ channel: "chrome" });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
await page.addInitScript(PROBE, TRIP);

await page.goto(`${BASE}/login`);
await page.getByLabel("Email").fill(EMAIL);
await page.getByLabel("Password").fill(PASSWORD);
await page.getByRole("button", { name: "Sign in" }).click();
await page
  .getByRole("heading", { level: 3, name: TRIP })
  .waitFor({ timeout: 30_000 });

// Warm-up: wake the backend and fill the CORS preflight cache like a real session.
await softOpen(page);
await backToList(page);
const tripUrl = await (async () => {
  await page.getByRole("heading", { level: 3, name: TRIP }).click();
  await page.waitForURL(/\/trips\/[^/]+$/);
  return page.url();
})();

const soft = [];
const hard = [];
for (let i = 0; i < RUNS; i++) {
  await backToList(page);
  soft.push(await softOpen(page));
  hard.push(await hardOpen(page, tripUrl));
}
await browser.close();

const round = (r) =>
  Object.fromEntries(Object.entries(r).map(([k, v]) => [k, Math.round(v)]));
const result = {
  label: LABEL,
  at: new Date().toISOString(),
  base: BASE,
  runs: RUNS,
  soft: stats(soft),
  hard: stats(hard),
  raw: { soft: soft.map(round), hard: hard.map(round) },
};
console.log(JSON.stringify(result, null, 2));
