import posthog from "posthog-js";
import type { DeviceKind } from "./device";
import type { PlaceSearchEnded } from "./place-search-session";
import type { TripProgressProps } from "./trip-progress";
import type {
  DaysToStartBucket,
  DurationBucket,
  SnapshotRole,
  TripPhase,
} from "./trip-snapshot";

/**
 * Single entry point for product analytics. Components import only from here,
 * never from `posthog-js`, so tests can mock one module and every call is a
 * safe no-op before PostHog is initialised (local dev, CI, Playwright).
 *
 * Event properties are typed per event and contain no free text by design.
 * Policy: opaque ids (`trip_id`) yes; names, notes, emails, exact dates, query text no.
 */

export type AuthMethod = "password" | "google" | "email";

type Surface = "places_tab" | "itinerary_dialog";
type LocationInput = "autocomplete" | "url_paste" | "manual";

export interface EventMap {
  // Auth (design section 3)
  user_logged_in: { method: AuthMethod };
  user_signed_up: { method: AuthMethod };
  login_failed: { method: "password"; code?: string };
  signup_started: { method: "password"; via_invite: boolean };
  oauth_started: { provider: "google"; via_invite: boolean };
  password_reset_requested: undefined;
  password_updated: undefined;
  // Errors (design section 2.4)
  api_client_error: {
    method: string;
    route: string;
    status: number;
    code?: string;
  };
  page_not_found: { path: string };
  // Explicit events (design section 2.5)
  trip_created: {
    trip_id: string;
    has_dates: boolean;
    duration_bucket?: DurationBucket;
  };
  trip_deleted: undefined;
  trip_dates_changed: { action: string };
  location_added: {
    surface: Surface;
    input: LocationInput;
    category?: string;
    has_place_id: boolean;
  };
  location_deleted: undefined;
  location_photo_uploaded: undefined;
  booking_saved: { status?: string };
  booking_cleared: { status?: string };
  list_import_started: undefined;
  list_import_completed: {
    imported_count: number;
    existing_count: number;
    failed_count: number;
    quota_exhausted: boolean;
    duration_ms: number;
  };
  list_import_failed: { duration_ms: number };
  itinerary_day_added: undefined;
  itinerary_days_generated: { count: number };
  itinerary_option_created: { option_index: number };
  itinerary_option_selected: { option_index: number };
  itinerary_option_deleted: { option_index: number };
  itinerary_locations_added: { count: number };
  itinerary_locations_scheduled: { count: number };
  itinerary_locations_reordered: { count: number };
  route_created: { transport_mode: string; stop_count: number };
  // Share dialog: owners/editors are members, so these carry the trip id.
  share_dialog_opened: {
    trip_id: string;
    /** Omitted when unknown: only owners can read the share state. */
    has_share_link?: boolean;
    role?: SnapshotRole;
  };
  invite_link_created: { trip_id: string };
  invite_link_copied: { trip_id: string };
  invite_link_revoked: { trip_id: string };
  member_removed: { trip_id: string };
  share_link_enabled: { trip_id: string };
  share_link_copied: { trip_id: string };
  share_link_disabled: { trip_id: string };
  // Pre-membership views carry no trip id: invite_viewed, *_clicked.
  invite_viewed: { status: string };
  invite_accepted: { trip_id: string };
  invite_signup_clicked: undefined;
  invite_login_clicked: undefined;
  // No trip id: the public response has none and must not get one.
  shared_trip_viewed: {
    result: "ok" | "not_found" | "error";
    trip_phase?: TripPhase;
    device: DeviceKind;
  };
  shared_trip_cta_clicked: undefined;
  trip_opened: {
    title_visible_ms?: number;
    places_usable_ms?: number;
    itinerary_ready_ms?: number;
    map_ready_ms?: number;
    nav: "soft" | "hard";
    reopen: boolean;
    place_count: number;
    place_bucket: "0-20" | "21-60" | "61+";
    day_count: number;
    // Trip snapshot (opaque id + coarse phase + raw counts; no names/dates).
    trip_id?: string;
    role?: SnapshotRole;
    has_dates?: boolean;
    trip_phase?: TripPhase;
    days_to_start?: DaysToStartBucket;
    planned_day_count?: number;
    route_count?: number;
    member_count?: number;
    device: DeviceKind;
    timed_out: boolean;
    abandoned: boolean;
  };
  // Raw counts on every change (editor only); thresholds live in dashboard SQL.
  trip_progress: TripProgressProps;
  // One per typeahead session; counts and an outcome, never query text.
  place_search_ended: PlaceSearchEnded;
  trip_tab_viewed: { tab: string; read_only: boolean };
}

export type EventName = keyof EventMap;
type PropsArg<E extends EventName> = EventMap[E] extends undefined
  ? []
  : [props: EventMap[E]];

/** True once `instrumentation-client` has initialised PostHog. */
export function isAnalyticsActive(): boolean {
  return posthog.__loaded === true;
}

export function track<E extends EventName>(
  event: E,
  ...args: PropsArg<E>
): void {
  if (!isAnalyticsActive()) return;
  try {
    posthog.capture(event, args[0] as Record<string, unknown> | undefined);
  } catch {
    // analytics must never break the app
  }
}

export interface IdentifiableUser {
  id: string;
  email?: string | null;
  created_at?: string | null;
  app_metadata?: { provider?: string } | null;
}

export function emailDomain(email?: string | null): string | undefined {
  if (!email) return undefined;
  const at = email.lastIndexOf("@");
  if (at < 0 || at === email.length - 1) return undefined;
  return email.slice(at + 1).toLowerCase();
}

/**
 * Identify the person by Supabase user id. Email lives only in the person
 * profile ($set), never in event properties. Returns true when an identify
 * call was made.
 */
export function identifyUser(user: IdentifiableUser): boolean {
  if (!isAnalyticsActive()) return false;
  try {
    if (posthog.get_distinct_id() === user.id) return false;
    const set: Record<string, string> = {};
    if (user.email) set.email = user.email;
    const domain = emailDomain(user.email);
    if (domain) set.email_domain = domain;
    set.auth_provider = user.app_metadata?.provider ?? "email";
    const setOnce: Record<string, string> = {};
    if (user.created_at) setOnce.signed_up_at = user.created_at;
    posthog.identify(user.id, set, setOnce);
    return true;
  } catch {
    return false;
  }
}

export function resetUser(): void {
  if (!isAnalyticsActive()) return;
  try {
    posthog.reset();
  } catch {
    // ignore
  }
}

export function captureError(
  error: unknown,
  props?: Record<string, unknown>
): void {
  if (!isAnalyticsActive()) return;
  try {
    posthog.captureException(error, props);
  } catch {
    // ignore
  }
}

const HEADER_SAFE = /^[A-Za-z0-9-]{1,64}$/;

/**
 * Headers that let backend events join the same person/replay. Only set once
 * PostHog is initialised. Used for linking only, never for authorisation.
 */
export function getTracingHeaders(): Record<string, string> {
  if (!isAnalyticsActive()) return {};
  try {
    const headers: Record<string, string> = {};
    const session = posthog.get_session_id();
    const distinct = posthog.get_distinct_id();
    if (session && HEADER_SAFE.test(session)) {
      headers["X-PostHog-Session-Id"] = session;
    }
    if (distinct && HEADER_SAFE.test(distinct)) {
      headers["X-PostHog-Distinct-Id"] = distinct;
    }
    return headers;
  } catch {
    return {};
  }
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
// API paths use /shared/ and /invitations/; page paths use /shared/ and /invite/.
const TOKEN_SEGMENT = /\/(shared|invitations|invite)\/[^/?#]+/g;

/** `/api/v1/trips/<uuid>` -> `/api/v1/trips/{id}`; tokens -> `{token}`. */
export function routeTemplate(path: string): string {
  const noQuery = path.split(/[?#]/)[0];
  return noQuery.replace(TOKEN_SEGMENT, "/$1/{token}").replace(UUID, "{id}");
}

const NOT_FOUND_SECTIONS = new Set([
  "trips",
  "shared",
  "invite",
  "login",
  "auth",
]);

/**
 * A 404 path is whatever the visitor typed or pasted, so analytics gets only
 * its shape: a known top-level section, `{id}`/`{token}` placeholders, and `*`
 * for every other segment (`/invite/<token>/x` -> `/invite/{token}/*`).
 * Anything outside the app's sections is `/(other)`.
 */
export function notFoundPath(pathname: string): string {
  const [, section, ...rest] = routeTemplate(pathname).split("/");
  if (!section || !NOT_FOUND_SECTIONS.has(section)) return "/(other)";
  const shaped = rest.map((seg) =>
    seg === "{id}" || seg === "{token}" ? seg : "*"
  );
  return ["", section, ...shaped].join("/");
}
