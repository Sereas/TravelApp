import { track } from "./index";
import { deviceKind } from "./device";
import type { TripSnapshot } from "./trip-snapshot";

/**
 * Measures how long opening a trip takes from the user's point of view.
 * Real users: one `trip_opened` PostHog event. Lab benchmark: Playwright reads
 * the `trip_open:*` User Timing marks and `window.__tripOpenTimings`.
 *
 * Measurement only. Nothing here changes loading behaviour. State is in
 * memory (module variables) and never persisted. Policy: opaque ids yes; names,
 * notes, emails, exact dates, query text no. The event carries `trip_id` plus the
 * snapshot fields (see `trip-snapshot.ts`): coarse phase and raw counts only.
 *
 * `nav` detection:
 *   - "soft": the user clicked a trip card (`markTripNavigation`) less than
 *     10 s before the trip page mounted -> measured from the click; or a later
 *     route in the same document without a click (back/forward, redirect after
 *     create) -> measured from mount.
 *   - "hard": the trip page is the first route rendered in this document
 *     (reload, direct link) -> measured from `performance.timeOrigin` (0).
 *     "First route" = no other route has rendered before in this document:
 *     the layout-level `RouteRenderTracker` calls `noteRouteRendered()` on
 *     every pathname change after the first, and a trip page start also counts.
 */

export type TripOpenMilestone =
  | "title_visible"
  | "places_usable"
  | "itinerary_ready"
  | "map_ready";

export interface TripOpenExtra extends Partial<TripSnapshot> {
  place_count: number;
  day_count: number;
}

/** Snapshot fields forwarded to the event (everything else is dropped). */
const SNAPSHOT_KEYS = [
  "trip_id",
  "role",
  "has_dates",
  "trip_phase",
  "days_to_start",
  "planned_day_count",
  "route_count",
  "member_count",
] as const;

export interface TripOpenTimer {
  /** Record a milestone (first call per name wins). */
  mark(name: TripOpenMilestone): void;
  /**
   * Provide the final counts; sends the event if all required marks exist.
   * A function is evaluated once, at send time (never after), so the event
   * carries the latest state without recomputing on every change.
   */
  finish(extra: TripOpenExtra | (() => TripOpenExtra)): void;
  /** Call from effect cleanup. Disposes silently unless re-acquired at once. */
  release(): void;
}

declare global {
  interface Window {
    __tripOpenTimings?: Record<string, number | string | boolean>;
  }
}

const CLICK_MAX_AGE_MS = 10_000;
const TIMEOUT_MS = 20_000;
const MAP_WAIT_MS = 5_000;
const REQUIRED: TripOpenMilestone[] = [
  "title_visible",
  "places_usable",
  "itinerary_ready",
];

let navMark: { tripId: string; t: number } | null = null;
let routeRendered = false;
const openedTrips = new Set<string>();
let active: { tripId: string; timer: TripOpenTimer } | null = null;

/** Called when the user clicks a trip card on `/trips`. */
export function markTripNavigation(tripId: string): void {
  navMark = { tripId, t: performance.now() };
}

/** Called when any non-trip route that can precede a trip renders (`/trips`). */
export function noteRouteRendered(): void {
  routeRendered = true;
}

/** Run `cb` after the browser has painted (double rAF; timeout fallback). */
export function afterPaint(cb: () => void): void {
  if (typeof requestAnimationFrame === "function") {
    requestAnimationFrame(() => requestAnimationFrame(() => cb()));
  } else {
    setTimeout(cb, 0);
  }
}

function bucket(count: number): "0-20" | "21-60" | "61+" {
  if (count <= 20) return "0-20";
  if (count <= 60) return "21-60";
  return "61+";
}

export function startTripOpen(tripId: string): TripOpenTimer {
  if (active && active.tripId === tripId) {
    const existing = active.timer as InternalTimer;
    existing.acquire();
    return existing;
  }

  const nowMs = performance.now();
  let start: number;
  let nav: "soft" | "hard";
  if (
    navMark &&
    navMark.tripId === tripId &&
    nowMs - navMark.t < CLICK_MAX_AGE_MS
  ) {
    start = navMark.t;
    nav = "soft";
  } else if (!routeRendered) {
    start = 0;
    nav = "hard";
  } else {
    start = nowMs;
    nav = "soft";
  }
  navMark = null;
  routeRendered = true;

  const reopen = openedTrips.has(tripId);
  openedTrips.add(tripId);

  const marks: Partial<Record<TripOpenMilestone, number>> = {};
  let extraSource: TripOpenExtra | (() => TripOpenExtra) = {
    place_count: 0,
    day_count: 0,
  };
  // sent: the PostHog event went out. disposed: the timer is dead (marks
  // ignored). Marks after `sent` still feed the lab hooks (User Timing +
  // window.__tripOpenTimings), e.g. a map that loads after the event.
  let sent = false;
  let disposed = false;
  let refs = 1;
  let timeoutId: ReturnType<typeof setTimeout> | null = null;
  let mapWaitId: ReturnType<typeof setTimeout> | null = null;

  const timings: Record<string, number | string | boolean> = { nav, reopen };
  if (typeof window !== "undefined") window.__tripOpenTimings = timings;

  function stopSending() {
    if (timeoutId) clearTimeout(timeoutId);
    if (mapWaitId) clearTimeout(mapWaitId);
    timeoutId = null;
    mapWaitId = null;
    window.removeEventListener("pagehide", onHide);
    document.removeEventListener("visibilitychange", onVisibility);
    if (active && active.timer === timer) active = null;
  }

  function requiredDone() {
    return REQUIRED.every((n) => marks[n] !== undefined);
  }

  function send(reason: "complete" | "timeout" | "hidden") {
    if (sent) return;
    sent = true;
    stopSending();
    const complete = requiredDone();
    let extra: TripOpenExtra;
    try {
      extra = typeof extraSource === "function" ? extraSource() : extraSource;
    } catch {
      extra = { place_count: 0, day_count: 0 };
    }
    const props: Record<string, unknown> = {};
    for (const name of [
      "title_visible",
      "places_usable",
      "itinerary_ready",
      "map_ready",
    ] as TripOpenMilestone[]) {
      const v = marks[name];
      if (v !== undefined) props[`${name}_ms`] = v;
    }
    props.nav = nav;
    props.reopen = reopen;
    props.place_count = extra.place_count;
    props.place_bucket = bucket(extra.place_count);
    props.day_count = extra.day_count;
    for (const key of SNAPSHOT_KEYS) {
      if (extra[key] !== undefined) props[key] = extra[key];
    }
    props.device = deviceKind();
    props.timed_out = reason === "timeout" && !complete;
    props.abandoned = reason === "hidden" && !complete;
    track("trip_opened", props as never);
  }

  function maybeSend() {
    if (sent || !requiredDone()) return;
    // Desktop shows the sidebar map: give it a little longer to load.
    if (marks.map_ready !== undefined || deviceKind() === "mobile") {
      send("complete");
    } else if (!mapWaitId) {
      mapWaitId = setTimeout(() => send("complete"), MAP_WAIT_MS);
    }
  }

  function onHide() {
    send("hidden");
  }
  function onVisibility() {
    if (document.visibilityState === "hidden") send("hidden");
  }

  const timer: InternalTimer = {
    mark(name) {
      if (disposed || marks[name] !== undefined) return;
      const ms = Math.round(performance.now() - start);
      marks[name] = ms;
      timings[`${name}_ms`] = ms;
      try {
        performance.mark(`trip_open:${name}`);
      } catch {
        // User Timing unavailable
      }
      maybeSend();
    },
    finish(next) {
      if (sent || disposed) return;
      extraSource = next;
      maybeSend();
    },
    dispose() {
      disposed = true;
      stopSending();
    },
    acquire() {
      refs += 1;
    },
    release() {
      refs -= 1;
      void Promise.resolve().then(() => {
        if (refs <= 0 && !disposed) {
          // Navigating away during the desktop map wait: the required
          // milestones are in, so report them instead of losing the event.
          if (!sent && requiredDone()) send("complete");
          disposed = true;
          stopSending();
        }
      });
    },
  };

  window.addEventListener("pagehide", onHide);
  document.addEventListener("visibilitychange", onVisibility);
  timeoutId = setTimeout(() => send("timeout"), TIMEOUT_MS);
  active = { tripId, timer };
  return timer;
}

interface InternalTimer extends TripOpenTimer {
  acquire(): void;
  dispose(): void;
}

/** Test helper: reset all module state. */
export function resetTripOpenForTests(): void {
  (active?.timer as InternalTimer | undefined)?.dispose();
  navMark = null;
  routeRendered = false;
  openedTrips.clear();
  active = null;
}
