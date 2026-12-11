# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

Full-stack travel itinerary planning app ("shtabtravel") with multi-user collaboration. Backend is a FastAPI (Python 3.12+) REST API backed by Supabase (PostgreSQL). Frontend is Next.js 16 App Router + TypeScript deployed on Vercel.

## Commands

### Backend (run from repo root)

```bash
# Dev server
uvicorn backend.app.main:app --reload

# Tests (all)
pytest

# Single test file
pytest backend/tests/test_trips_create.py

# Lint / format
ruff check .
ruff format .

# Playwright (Google list scraper in backend): after pip install, download Chromium once
playwright install chromium
```

### Frontend (run from `frontend/`)

```bash
npm run dev          # Next.js dev server (port 3000)
npm run build        # Production build
npm run test         # Vitest (single run)
npm run test:watch   # Vitest watch mode
npm run lint         # eslint + prettier check
npm run lint:fix     # Auto-fix lint/format
npm run typecheck    # tsc --noEmit

# E2E (Playwright)
npm run test:e2e         # Headless
npm run test:e2e:headed  # With browser
npm run test:e2e:ui      # Interactive UI mode
npm run test:e2e:debug   # Debug mode
npm run test:e2e:report  # View last report
```

### Docker

```bash
docker-compose up api             # Production image
docker-compose --profile dev up   # Dev with hot-reload
```

## Environment Variables

**Backend** (`.env` at repo root):
- `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` — required
- `SUPABASE_JWT_SECRET` — HS256 fallback for local/test (ES256 via JWKS is preferred in prod)
- `GOOGLE_PLACES_API_KEY`, `GOOGLE_ROUTES_API_KEY` — optional; Google integrations disabled when absent
- `GOOGLE_APIS_DISABLED` — master kill switch for all Google endpoints (default: false)
- `GOOGLE_AUTOCOMPLETE_DISABLED` — blocks autocomplete + resolve endpoints (default: false)
- `GOOGLE_LIST_IMPORT_DISABLED` — blocks Google Maps list import (default: false)
- `GOOGLE_ROUTES_DISABLED` — blocks Google Routes calls (default: false)
- `GOOGLE_DAILY_CAP_AUTOCOMPLETE` (2000), `GOOGLE_DAILY_CAP_RESOLVE` (200), `GOOGLE_DAILY_CAP_PREVIEW` (200), `GOOGLE_DAILY_CAP_LIST_IMPORT` (500), `GOOGLE_DAILY_CAP_ROUTES` (300), `GOOGLE_DAILY_CAP_PLACE_PHOTO` (500) — per-user daily quotas
- `GOOGLE_GLOBAL_DAILY_CAP_*` — project-wide daily caps per endpoint; quota is reserved *before* each Google call (`reserve_google_usage` RPC)
- `APP_ENV` — `development` (default) or `production`; production disables `/docs` + `/openapi.json` and refuses to start with HS256 auth
- `AUTH_MODE` — `jwks` (default when `SUPABASE_URL` is set; required in production) or `hs256` (local/tests only)
- `SUPABASE_JWT_ISSUER` — optional override of the expected JWT issuer (default `<SUPABASE_URL>/auth/v1`)
- `CORS_ALLOWED_ORIGINS` — comma-separated list; in production an empty value falls back to the `FRONTEND_BASE_URL` origin only, and `*` refuses to start
- `RATE_LIMIT_STORAGE_URI` — slowapi storage (default `memory://`; use `redis://…` when running more than one instance)
- `TRUSTED_PROXY_HOPS` — integer 0..5 (default `0` = use the socket peer); number of trusted proxies that each append one `X-Forwarded-For` entry. The rate-limit key (`client_ip` in `core/client_ip.py`) is the entry N-th from the right (IPv6 keyed on its /64, IPv4-mapped folded to IPv4), so client-supplied left-side entries cannot be spoofed. Calibrate: send one request without `X-Forwarded-For`, read `xff_chain` on its `request_completed` log line (one class letter per entry: G global, C Cloudflare, P private/CGNAT/reserved, X invalid; never values), and set the variable to the position-from-right of the right-most `G`. With hops > 0 the socket peer is never used (it is client-controlled under uvicorn `*`): a chain that is too short, has a blank/invalid selected entry, or has a non-proxy (`G`/`X`) entry to the right of the selected one fails closed to the shared key `xff-invalid` and logs `client_ip_unexpected_chain` (at most 1/min, shapes only); a selected `C`/`P` entry is still used with a `client_ip_untrusted_selection` warning. Invalid values refuse to start
- `FORWARDED_ALLOW_IPS` — (Docker/uvicorn) proxy IPs/CIDRs trusted for uvicorn's `X-Forwarded-*` rewrite of `request.client`/scheme (default `127.0.0.1`). `*` may stay on Render: `client_ip` does not rely on it when `TRUSTED_PROXY_HOPS` > 0
- `DB_TIMEOUT_SECONDS` (10), `DB_STORAGE_TIMEOUT_SECONDS` (30), `THREADPOOL_SIZE` (40), `SCRAPER_MAX_CONCURRENCY` (1), `SCRAPER_TIMEOUT_SECONDS` (90), `LIST_IMPORT_MAX_ITEMS` (100)
- `POSTHOG_API_KEY` (`phc_…` project key; analytics is off when empty), `POSTHOG_HOST` (default `https://eu.i.posthog.com`), `POSTHOG_DISABLED` (kill switch; tests force it on), `POSTHOG_API_REQUEST_SAMPLE_RATE` (1.0), `POSTHOG_AUTOCOMPLETE_SAMPLE_RATE` (0.1), `POSTHOG_CLIENT_ERROR_SAMPLE_RATE` (0.1; applies to 401/404/429 and unmatched routes) — rates must be 0..1, invalid refuses to start; other errors (5xx, 400/403/409/422) are never sampled out; a per-process ceiling of 50 events/s drops excess events
- `LOG_LEVEL`, `LOG_FORMAT` — structlog config (`INFO`/`json` defaults)
- `FRONTEND_BASE_URL` — used for share/invite link generation (default: `https://shtabtravel.vercel.app`)

**Frontend** (`.env.local` inside `frontend/`):
- `NEXT_PUBLIC_API_URL` — backend base URL (defaults to `http://localhost:8000`)
- `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`
- `NEXT_PUBLIC_POSTHOG_KEY` — PostHog project key (`phc_…`, public by design). Inlined at build time, so set it in Vercel **Production only**; unset (local dev, CI, previews, Vitest) means analytics is fully off. Optional `NEXT_PUBLIC_POSTHOG_UI_HOST` (default `https://eu.posthog.com`)
- `POSTHOG_SOURCEMAPS_API_KEY` (sensitive; PostHog personal key with only *Error tracking: write*) + `POSTHOG_PROJECT_ID` (`390654`) — Vercel **Production only**, build-time. When both are set on a production build, `posthog-sourcemaps.mjs` wraps `next.config.mjs` in `withPostHogConfig` (`@posthog/nextjs-config`, pinned): browser source maps are uploaded and then deleted, so they are never served. Local, CI and preview builds are unchanged

**E2E** (`.env.e2e` inside `frontend/e2e/`):
- `E2E_USER_EMAIL`, `E2E_USER_PASSWORD` — test account credentials
- `E2E_BASE_URL` — frontend URL (default: `http://localhost:3000`)
- `E2E_API_URL` — backend URL (default: `http://localhost:8000`)
- See `.env.e2e.example` for full template

## Architecture

### Backend (`backend/app/`)

- **`main.py`** — FastAPI app with lifespan for singleton client init; registers 14 routers under `/api/v1/` (except `infra`); middleware stack: SecurityHeaders -> RequestLogging -> SlowAPI -> CORS; custom exception handlers for rate limits (429) and disabled Google APIs (503); exposes perf headers (`X-Itinerary-*`, `X-Locations-*`, `Retry-After`)
- **`middleware.py`** — `RequestLoggingMiddleware` (logs method/path/status/duration with request IDs) + `SecurityHeadersMiddleware` (X-Content-Type-Options, X-Frame-Options, Referrer-Policy)
- **`core/config.py`** — Settings loaded from env via `get_settings()` (lru_cached); includes Google API cost guard settings (kill switches + daily caps)
- **`core/logging.py`** — Structlog setup; JSON logs in production, pretty console in dev
- **`core/rate_limit.py`** — Slowapi limiter; user-id-based for auth endpoints, IP-based for public; default 100/minute
- **`core/analytics.py`** — PostHog (EU) product analytics; `init_analytics`/`shutdown_analytics` in the lifespan; `capture_api_request` (called by `RequestLoggingMiddleware`: route template, status, duration, `authenticated`, `trip_id`; distinct_id = JWT user id from `request.state.user_id`, else a random id without a person profile; the client `X-PostHog-Distinct-Id` is only carried as the `client_distinct_id` property, never used as identity), `capture_event`, `capture_exception`; also emits `upstream_unavailable`, `google_quota_refused` (guard refusals), `list_import_finished` and `route_calc_finished` (`services/route_calculation.py`, once per request in which a leg needed computing, i.e. Google called, refused, or not configured (outcome `error`); pure cache reads emit none; distinct_id = user id; props `trip_id`, `transport_mode`, `leg_count`, `legs_computed`/`legs_cached`/`legs_failed`, `google_calls` (unique legs sent to Google), `outcome` `ok|partial|no_route|error|quota_refused`, `duration_ms`). Every call is a no-op when disabled, never raises, never blocks (SDK queue + background thread). Never sends raw paths, queries, IPs, emails or headers; `before_send` scrubs exception messages (URL queries, emails, JWTs, 32+ char tokens)
- **`core/google_guard.py`** — Cost guard enforcement: `ensure_google_allowed()` checks kill-switch flags (503 if disabled); `bump_google_quota()` / `bump_google_quota_sync()` enforce per-user daily caps via `bump_google_usage` RPC (429 if exceeded)
- **`dependencies.py`** — `get_current_user_id()` and `get_current_user_email()` FastAPI dependencies; validates Supabase JWT (ES256 JWKS -> HS256 fallback); Google client singletons (`get_google_places_client()`, `get_google_places_client_optional()`, `get_google_routes_client()`)
- **`db/supabase.py`** — `get_supabase_client()` dependency with instrumentation wrapper; logs every `.execute()` at DEBUG with table/rpc name, operation type, duration, row counts; uses `SUPABASE_SERVICE_ROLE_KEY` exclusively (bypasses RLS — access enforced in Python via membership RPCs)
- **`models/schemas.py`** — All Pydantic request/response models (800+ lines): trip/location/itinerary/route/booking/member/invite/autocomplete models with validators (category, required_booking, image type/size, URL schemes)
- **`utils/url_validation.py`** — SSRF prevention for Google Maps list import; validates scheme, hostname whitelist, rejects IPs

#### Routers (`backend/app/routers/`)

| Router | Purpose |
|--------|---------|
| `trips.py` | Trip CRUD; atomic creation with owner via `create_trip_with_owner` RPC |
| `trip_members.py` | Membership management + invite links (create/preview/accept/revoke); dual routers (`/trips` + `/invitations`) |
| `trip_locations.py` | Location CRUD + image upload + Google Maps list import (SSE streaming); largest router |
| `locations_google.py` | Google Places autocomplete, preview, and resolution; cost-guarded with daily quotas |
| `location_bookings.py` | Location booking CRUD (status, time, party, confirmation code) |
| `itinerary_days.py` | Day CRUD + date reconciliation + reorder/generate |
| `itinerary_options.py` | Option CRUD + reorder + activate; conflict-checked updates |
| `itinerary_option_locations.py` | Option-location CRUD + reorder + batch-copy |
| `itinerary_routes.py` | Route CRUD + segment recalculation via Google Routes API |
| `itinerary_tree.py` | Full itinerary tree in one shot with perf headers |
| `shared_trips.py` | Public share tokens + owner sharing management; rate-limited by IP |
| `trip_ownership.py` | `_ensure_resource_chain()` helper — role-based membership verification via `verify_member_access` RPC (single DB round-trip) |
| `infra.py` | Health check (`/health`) for probes |

#### Services (`backend/app/services/`)

- **`route_calculation.py`** — Route segment computation via Google Routes API; concurrent leg computation (max 4 via `asyncio.gather()`); "retry-on-view" caching with TTLs (12h transit, indefinite walk/drive) and cooldowns; cache invalidation via fingerprints
- **`google_list_import.py`** — Unified async generator for Google Maps shared list import; emits typed events (`ScrapingStarted` -> `ScrapingDone` -> `EnrichingItem[]` -> `SavingStarted` -> `ImportComplete`/`ImportError`)
- **`location_projection.py`** — Single source of truth for building `LocationSummary` from DB rows; shared by trip_locations, itinerary_option_locations, and itinerary_tree; batch photo enrichment via single `IN()` query
- **`place_detail_cache.py`** — Cache for resolved Google Place Details (avoids redundant $17/1k Pro API calls); race-safe upsert with ON CONFLICT DO NOTHING
- **`place_photos.py`** — Fetch and cache Google Places photos in Supabase Storage; returns public URLs; race-safe

#### Clients (`backend/app/clients/`)

- **`google_places.py`** — Google Places API v1 (New) wrapper: `search_text()`, `get_place_by_id()`, `autocomplete()`, `search_nearby()`, `fetch_photo_bytes()`; returns `PlaceResolution` / `AutocompleteSuggestion` dataclasses; SSRF-protected photo downloads
- **`google_routes.py`** — Google Routes API client; `compute_leg()` returns `RouteLegResult` (distance, duration, polyline)
- **`google_list_scraper.py`** — Playwright-based scraper for Google Maps shared lists; hybrid DOM + getlist endpoint approach; handles pagination and consent

### Database Tables (Supabase/Postgres)

Key tables: `trips`, `trip_members`, `trip_invitations`, `locations`, `location_bookings`, `trip_days`, `day_options`, `option_locations`, `option_routes`, `route_stops`, `route_segments`, `segment_cache`, `place_photos`, `place_detail_cache`, `trip_shares`, `google_api_usage`.

Key Supabase RPCs called from Python:
- **Access control:** `verify_member_access(p_trip_id, p_user_id, p_min_role, p_day_id?, p_option_id?)` — single-query membership + resource chain check
- **Trip lifecycle:** `create_trip_with_owner(...)` — atomic trip + owner membership; `list_user_trips(p_user_id)` — trips with role
- **Invitations:** `get_invite_preview(p_token_hash)` — public preview; `accept_invitation(p_token_hash, p_user_id, p_user_email)` — join trip
- **Sharing:** `get_shared_trip_data(p_share_token)` — public share data without auth
- **Members:** `remove_trip_member(p_trip_id, p_user_id, p_member_id)` — removes a member and revokes the trip's active invite links in one transaction
- **Trip dates:** `change_trip_dates(...)` — atomic date change behind `POST /trips/{id}/dates` (rejects stale writes)
- **Itinerary days:** `reorder_trip_days(p_trip_id, p_day_ids)`, `reorder_days_by_date(p_trip_id)`, `update_day_with_option_check(...)`, `delete_empty_dateless_days(p_trip_id)`, `create_day_with_main_option(...)`, `generate_trip_days(...)`
- **Itinerary tree:** `get_itinerary_tree(p_trip_id, p_user_id)` — membership checked inside; `move_option_to_day(...)`, `remove_location_from_option(...)`, `delete_location_cascade(...)`
- **Itinerary options:** `update_option_with_conflict_check(...)`
- **Bookings:** `upsert_location_booking(p_user_id, p_location_id, p_trip_id, ...)`, `clear_location_booking(p_user_id, p_trip_id, p_location_id)` — membership checked inside
- **Route caching:** `batch_upsert_segment_cache(p_segments_json)`, `persist_route_segments(p_route_id, p_segments_json, ..., p_expected_revision)` — compare-and-set on the route's revision, so a slow calculation can't overwrite a newer route
- **Cost control:** `reserve_google_usage(...)` — reserves quota before the Google call; returns `ok` / `user_cap` / `global_cap`; `bump_google_usage(p_user_id, p_endpoint, p_daily_cap)` — legacy per-user check

### Itinerary Data Model (hierarchical)

```
Trip
 ├── Members (trip_members) — owner + editor roles
 ├── Invitations (trip_invitations) — 7-day multi-use invite links
 ├── Locations (locations) — trip-level, each with optional booking
 │    └── Booking (location_bookings) — status, time, party_size, confirmation_code, pricing
 └── Days (trip_days) — ordered by sort_order; each tracks active_option_id
      └── Options (day_options) — option_index 1 = main, 2+ = alternatives
           ├── Locations (option_locations) — ordered by sort_order; each has time_period
           └── Routes (option_routes) — each route has ordered stops (route_stops -> option_location_id)
                └── Segments (route_segments -> segment_cache) — per-leg distance/duration/polyline
```

The full tree is fetched in one shot via `GET /api/v1/trips/{trip_id}/itinerary`. Individual create/update/delete operations go through granular endpoints.

### Route Calculation ("retry-on-view")

Route metrics are computed lazily: segments are only calculated when the user views a route (`GET .../routes/{id}?include_segments=true`) or explicitly recalculates. Results are cached in `segment_cache` keyed by `cache_key` (place_ids or lat/lng + transport_mode). TTLs: 12 hours for transit, indefinite for walk/drive. Cooldowns prevent hammering on errors: retryable (5 min), config errors (30 min), no_route walk/drive (24h), no_route transit (4h). Concurrent leg computation via `asyncio.gather()` (max 4 legs per request). No background jobs.

### Frontend (`frontend/src/`)

**Design System:** All UI/UX conventions, color token usage, component patterns, animation rules, and accessibility requirements are documented in [`frontend/DESIGN.md`](frontend/DESIGN.md). Read it before making any visual changes. Design values come only from the tokens in `globals.css` (see "Design Token Rules" below).

#### App Routes

| Route | Purpose |
|-------|---------|
| `/` | Home/redirect |
| `/login` | Supabase Auth (email/password) |
| `/auth/callback` | OAuth callback, sets session cookies |
| `/auth/logout` | Logout handler |
| `/auth/update-password` | Password recovery |
| `/trips` | Trip listing |
| `/trips/[id]` | Trip detail page (locations + itinerary tabs) |
| `/shared/[token]` | Public shared trip viewer (read-only, no auth) |
| `/invite/[token]` | Trip invitation accept page |
| `/ingest/[...path]` | Same-origin reverse proxy to PostHog Cloud EU (Route Handler, GET/POST). A plain `next.config` rewrite would forward the browser's `Cookie` header (Supabase access/refresh tokens) to PostHog, so the handler forwards only `content-type`, `content-encoding`, `user-agent` and the platform client IP (`x-vercel-forwarded-for` -> `x-forwarded-for`, for GeoIP); it serves only an allowlist of upstream paths (`/e/`, `/i/v0/e/`, `/s/`, `/flags/`, `/static/*`, `/array/*`, else 404), caps bodies at 2 MB (413) and only relays safe response content types. Not for anything else |

#### Key Files

- **`lib/api/`** — Split into 12 files (~1,166 lines) with namespaced endpoints: `api.trips`, `api.locations`, `api.google`, `api.itinerary`, `api.members`, `api.sharing`, `api.bookings`; typed transport layer with `ApiError` class; SSE streaming support
- **`lib/api/types.ts`** — All TypeScript interfaces (362 lines): Trip, Location, Itinerary*, Route*, Booking, Member, Invitation, AutocompleteSuggestion, SharedTrip
- **`features/itinerary/useItineraryState.ts`** — Central hook (~847 lines) for all itinerary state: fetching tree, optimistic updates, auto-recalculating routes with missing segments, server sync with rollback
- **`features/itinerary/itinerary-state-types.ts`** — Split type definitions: `ReadOnlyItineraryState` vs `ItineraryMutations` for zero-drift shared views
- **`features/itinerary/useFetchAndPatchRouteMetrics.ts`** — Background route metric fetching and patching (decoupled from creation)
- **`features/itinerary/withOptimisticUpdate.ts`** — Higher-order updater for optimistic UI with rollback
- **`features/trip-view/`** — Trip detail page orchestration: `TripView`, `TripHeader`, `LocationsGrid`, `LocationsFilterToolbar`, `FilterPill`, `EmptyLocationsCTA`, `PlacesSidebarMapTrigger`, `usePinHighlight`
- **`features/locations/useAutocomplete.ts`** — Google Places autocomplete search hook
- **`lib/itinerary-derived.ts`** — Computed itinerary state helpers
- **`lib/itinerary-mutations.ts`** — Immutable state mutation builders for tree updates
- **`lib/image-crop.ts`** — Image cropping utilities (user photo uploads)
- **`proxy.ts`** — Next.js 16 proxy (formerly `middleware.ts`); skips Supabase refresh for `/shared/*` and `/invite/*` paths; delegates auth to `updateSession()`. The matcher excludes `ingest` so analytics batches are never redirected to `/login` or trigger a Supabase call
- **`instrumentation-client.ts`** — initialises posthog-js before hydration (`api_host: "/ingest"`, `person_profiles: identified_only`, autocapture on, replay masks all inputs and `.ph-mask`). No-op without `NEXT_PUBLIC_POSTHOG_KEY` or under `navigator.webdriver` (Playwright, incl. the production check). `next.config.mjs` sets `skipTrailingSlashRedirect: true` because PostHog endpoints end in `/`. The CSP is deliberately unchanged: everything is same-origin via `/ingest` (`connect-src 'self'`, `script-src 'self'`); do not add PostHog origins
- **`lib/analytics/`** — the only place that imports `posthog-js` (components import `@/lib/analytics`; tests mock it). `index.ts`: typed `track(event, props)` (string-literal event union `EventMap`, no free-text properties by design), `identifyUser` (distinct_id = Supabase user id; email only as person property), `resetUser`, `captureError`, `getTracingHeaders`, `routeTemplate`. `scrub.ts`: pure `before_send` scrubber (share/invite tokens -> `:token`, credential query params and fragments removed, `aria-label`/`title` attributes redacted in `$elements_chain`, emails -> `[email]` outside the person profile). Policy: opaque ids (`trip_id`, a plain UUID, added only through the typed `EventMap`) yes; names, notes, emails, cities, exact dates, share/invite tokens and query text no. `trip-snapshot.ts`: pure `tripPhase` (`undated|before|during|after`, viewer's local date), `daysToStartBucket`, `durationBucket` and `deriveTripSnapshot` (raw counts + coarse phase; stage thresholds such as seeded/planned are computed later in dashboard SQL, never baked into events). `trip_created` carries `trip_id` + `duration_bucket`; `shared_trip_viewed` carries `trip_phase` + `device` but never a trip id. `trip_progress` (editor trip page only, never the shared view; `lib/analytics/trip-progress.ts` + `useTripProgress`): raw `place_count`/`planned_day_count`/`day_count`/`route_count`/`member_count` + `has_dates`/`trip_phase`, one event per burst of changes (2 s trailing debounce), never on initial load or a trip switch; seeded/planned thresholds are dashboard SQL, not events. `place_search_ended` (`place-search-session.ts`, opt-in via `useAutocomplete({ searchTelemetry })`, used by `SmartLocationInput`): one per typeahead session, `outcome` `selected|abandoned|no_results`, `result_count`, `selected_rank` (Google picks only), `query_count`, `trip_id`; never query text. `share_dialog_opened` (`trip_id`, `has_share_link` only when known i.e. owners, `role`) fires once the share state has loaded; the invite/member/share events and `invite_accepted` carry `trip_id` (the pre-membership `invite_viewed`/`invite_*_clicked` and public `shared_trip_viewed` never do). Add an event to `EventMap` first, then emit it only after the API call succeeded
- **`components/analytics/AnalyticsIdentity.tsx`** — mounted in `app/layout.tsx`; identifies on session, resets only on `SIGNED_OUT`, and consumes the short-lived `ph_auth_evt` cookie (`signup|login:google|email`, set by `app/auth/callback/route.ts`, not for password recovery) to emit `user_signed_up` / `user_logged_in`
- **Analytics privacy convention** — any new component that renders an email, a note, a confirmation code, a share/invite URL or a user-supplied name must carry `ph-mask` (hidden in replay); URL containers and controls whose `aria-label`/`title` carry an email must also carry `ph-no-capture` (excluded from autocapture). Never send `ApiError.detail`/`message` to analytics (422 bodies echo user input)
- **`X-PostHog-Session-Id` / `X-PostHog-Distinct-Id`** — sent by `lib/api/transport.ts` (and the SSE import) on backend requests only when PostHog is initialised, so backend events join the same person/replay. Linking only, never authorisation. `reportApiFailure` reports network/5xx/429 failures (route template + code only)
- **`lib/analytics/trip-open-timer.ts`** — user-perceived trip-open timing: one `trip_opened` event per open (`title_visible_ms`, `places_usable_ms`, `itinerary_ready_ms`, `map_ready_ms`, `nav` soft/hard, `reopen`, size buckets, `timed_out`, `abandoned`), which also carries the per-trip snapshot (`trip_id`, `role`, `has_dates`, `trip_phase`, `days_to_start` bucket only while `before`, `planned_day_count`, `route_count`, `member_count` when known; `place_count`/`day_count` as before), plus `performance.mark("trip_open:*")` and `window.__tripOpenTimings` for the lab benchmark `e2e/perf/trip-open-benchmark.mjs` (installed Chrome via `channel: "chrome"`, E2E account, production by default; run it before and after any loading change). PostHog Web Vitals are on (`capture_performance: { web_vitals: true }`)
- **`app/error.tsx` / `app/global-error.tsx` / `app/not-found.tsx`** — friendly error pages. The two error boundaries report via `captureError` (`source: error_boundary` / `global_error_boundary`, plus the server `digest`, shown as "Error reference") and never render `error.message`/stack; `not-found` emits `page_not_found` with only the path's shape (`notFoundPath`: known section + `{id}`/`{token}`, `*` for other segments, else `/(other)`). `npm run build` ends with `scripts/assert-no-sourcemaps.mjs`, which fails the build if any `.map` is left in `.next/static`
- **`lib/supabase/`** — Three Supabase client factories: `client.ts` (browser), `server.ts` (Server Components), `middleware.ts` (`updateSession()` used by `proxy.ts`, with public path config)
- **`lib/location-constants.ts`** — Category definitions with icons; `REQUIRES_BOOKING_OPTIONS`; `CATEGORY_META` names the `category-*` token classes (no colour values)
- **`app/globals.css`** — the only place design values live: colour tokens (`:root`, `.dark`), extra font sizes (`--text-*`) and shadows (`--shadow-*`)
- **`tailwind.tokens.ts`** — reads the `:root` tokens out of `globals.css` for `tailwind.config.ts`, so a new token becomes a class with no second list
- **`lib/design-tokens.ts`** — `tokenColor()` / `resolveCssVars()` for inline styles, SVG and MapLibre, where a class can't go
- **`eslint-rules/design-tokens.mjs`** — ESLint rule `design-tokens/no-hardcoded-values` (colour literals, palette/white/black classes, arbitrary colour/font/radius/shadow values)
- **`lib/read-only-context.ts`** — React context for read-only mode (shared trips)

#### Components (organized by domain)

- **`itinerary/`** — `ItineraryTab`, `ItineraryDayCard`, `ItineraryDayHeader`, `ItineraryDayRail`, `ItineraryDayTimeline`, `ItineraryLocationRow`, `ItineraryPlanSwitcher`, `ItineraryInspectorPanel`, `ItineraryRouteManager`, `BookingDetailsSection`, `BookingsDaySummary`, `PartyMemberPicker`, `AddLocationsToOptionDialog`, `itinerary-route-constants`
- **`itinerary/day-map/`** — `ItineraryDayMap`, `MapMarker`, `LocationPopupCard`, `polylines`
- **`locations/`** — `LocationCard`, `SmartLocationInput`, `LocationSuggestionList`, `AddLocationForm`, `EditLocationRow`, `PhotoUploadDialog`, `CategoryIcon`, `SidebarLocationMap`, `ImportGoogleListDialog`
- **`trips/`** — `TripCard`, `CreateTripDialog`, `ShareTripDialog`, `EditTripForm`, `TripSummaryCard`, `TripDateRangePicker`, `InlineDateInput`, `DateChangeDialog`, `TripGradient`
- **`layout/`** — `PageShell`, `SiteHeader`, `UserNav`
- **`feedback/`** — `LoadingSpinner`, `ErrorBanner`, `EmptyState`
- **`ui/`** — shadcn/Radix primitives: button, card, input, label, dialog, sheet, popover, confirm-dialog, calendar, date-picker, progress, image-lightbox

#### Key Dependencies

- **Framework:** Next.js 16.5, React 19.3, TypeScript 5.6
- **Analytics:** posthog-js 1.458.0 (pinned exact; proxied via `/ingest`)
- **UI:** Radix UI, Tailwind CSS 3.4, lucide-react icons, class-variance-authority
- **Maps:** MapLibre GL 4.3 (open-source)
- **Auth/DB:** @supabase/ssr 0.8, @supabase/supabase-js 2.97
- **Date:** date-fns 4.1, react-day-picker 9.14
- **Animation:** motion 12.38
- **Image:** react-easy-crop 5.5
- **Testing:** Vitest 2.1, Playwright 1.55, @testing-library/react 16.0

### Authentication & Authorization Flow

1. User logs in via Supabase Auth (email/password) on `/login`.
2. Auth callback at `/auth/callback` sets session cookies via `@supabase/ssr`.
3. Next.js proxy (`src/proxy.ts`) refreshes session on every request (skips `/shared/*` and `/invite/*`).
4. Frontend reads session -> gets `access_token` -> sends as `Bearer` to backend.
5. Backend validates JWT via Supabase JWKS (ES256), falls back to HS256 secret for local dev.
6. Access control uses role-based membership (`owner`/`editor`) via `verify_member_access` RPC, wrapped in `_ensure_resource_chain()`.
7. Shared trips bypass auth entirely — `GET /shared/{token}` is public, rate-limited by IP.
8. Invite flow: owner creates invite link -> recipient previews at `/invite/[token]` -> accepts -> becomes editor.

### Testing

**Backend:** pytest (46 test files) with fully mocked Supabase clients in `conftest.py`. No real DB or network calls in unit tests. Covers trips, locations, itinerary, routes, bookings, membership, Google APIs, cost guards, security headers, config, schema validation. Live Google Places tests marked with `@live` marker (excluded by default).

**Frontend:** Vitest + React Testing Library (59 test files, jsdom). Test files co-located with components (`*.test.tsx`) and in feature modules.

**Google integration coverage (known gap):** no automated test makes a real Google call. Unit tests mock the clients; `@live` tests are deselected by default; `typeahead-autocomplete.spec.ts` intercepts Google responses; routes/add-location specs hit Google but the full E2E suite runs only locally by hand; the production check's critical path avoids Google to save quota. Google-side failures (billing, disabled API, key restrictions) therefore go unnoticed: the backend logs `places_autocomplete_failed` without Google's status and returns a generic 400. In December 2026 both keys returned `403 PERMISSION_DENIED` because the Google Cloud free trial had ended. To check by hand: one call to `places:autocomplete` with the key (a 403 with no reason = billing/project problem; a 400 = bad key).

**E2E:** Playwright tests (33 specs) in `frontend/e2e/specs/` organized by domain:
- `auth/` — login, logout, signup-and-reset
- `locations/` — add, edit/delete, features, Google list import, typeahead-autocomplete
- `itinerary/` — core-planning, days-generation, day-options-details, day-plan-management, expanded-map-popup, plan-switcher, route-management, routes, schedule-locations, state-edge-cases
- `trips/` — create, list, filters, crud, edit
- `membership/` — invite-and-roles
- `mobile/` — phase2-touch-hardening, phase3-places-sheet, phase4-itinerary-sheet
- `sharing/` — share-trip, sharing-advanced
- `smoke/` — critical-path (smoke test)
- `debug/` — diagnose-failures, explore-itinerary (excluded from normal runs)

Page Object Models in `frontend/e2e/pages/` (LoginPage, TripsListPage, ItineraryPage, TripDetailPage), helpers in `frontend/e2e/helpers/` (constants, env, api-client), global setup/teardown for auth, custom run-summary reporter.

**E2E Config:** Single worker for stability; 60s test timeout, 15s action timeout; retries: 2 in CI, 0 locally; traces/screenshots/videos retained on failure; auth state stored in `e2e/.auth/user.json`.

### CI/CD Pipeline

**Local hooks (`.githooks/`):**

| Hook | What it runs |
|------|-------------|
| `pre-commit` | private-file guard + `ruff check` + `ruff format --check` (fast, ~2-3s) |
| `pre-push` | private-file guard on every pushed tree, ruff, typecheck, schema checks (`check_remote_schema.py` + `check_schema_dependents.py`, need the DB password so they cannot run in CI). Unit tests, ESLint and the build run in CI. Local smoke E2E is opt-in: `RUN_E2E=1 git push` |

**GitHub Actions (`.github/workflows/ci.yml`):**

| Job | What it runs |
|-----|-------------|
| `lint` | `ruff check` + `ruff format --check` |
| `test` | `pytest` (backend) |
| `frontend-lint` | `tsc --noEmit` + ESLint |
| `frontend-test` | Vitest unit tests |
| `frontend-build` | `next build` with placeholder env |
| `docker-image` | builds the production `Dockerfile`, launches Chromium inside it, boots the app with `APP_ENV=production` and checks `/health` + `/docs` 404 |
| `dependency-audit` | `npm audit --omit=dev` + `pip-audit -r requirements-prod.txt` |

**Production check (`.github/workflows/production-check.yml`):** after every successful CI run on `main` it waits until Render and Vercel serve the new release (`scripts/wait-for-release.sh`, reading `/health` `release` and the `X-Release` header), then runs `scripts/verify-production.sh` and the critical-path E2E journey against production with the E2E account. Also nightly (05:17 UTC) and on demand. Needs repo secrets `E2E_USER_EMAIL`, `E2E_USER_PASSWORD`, `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`. Never upload Playwright traces as artifacts (public repo; traces hold session cookies).

### Continuous Deployment

Pushing to `main` is a production release. Two platforms deploy from GitHub `Sereas/TravelApp`:

| | Backend | Frontend |
|---|---|---|
| Platform | Render web service `TravelApp-SG` (`srv-dccjimmtlv9c73dau1q0`, workspace `tea-d6r58u2a214c739onoig`, Singapore, starter, Docker). Singapore because Supabase is in `ap-south-1` (Mumbai): from Oregon every DB round trip crossed the Pacific (trip loads took 2-6 s). (moved 2026-12-09; the Oregon service was deleted, so a rollback means redeploying an older commit here) | Vercel project `shtab_travel` (team `sereas-projects`, root `frontend/`, Node 24.x, functions `iad1`) |
| URL | https://travelapp-sg.onrender.com | https://shtabtravel.vercel.app |
| Trigger | CI job `deploy-backend` calls the Render deploy hook with `ref=<sha>` after `lint`, `test`, `docker-image` pass on a push to `main` (Render auto-deploy is **off**; hook URL is secret `RENDER_DEPLOY_HOOK_URL` in the main-only `production-deploy` environment). Do not use Render's `checksPass`: it waits for every check on the commit, including the production check, which waits for the deploy (deadlock). | every push; `main` = production, other branches = SSO-protected previews |
| Skips | `deploy-backend` deploys only if the push changed `backend/**` (minus tests/docs/scripts), `Dockerfile`, `.dockerignore` or `requirements-prod.txt` | ignored build step: skips when nothing under `frontend/` changed since the last deployment |
| Gate | `/health` health check before traffic switches | Deployment Checks: production domain moves only after GitHub `frontend-lint`, `frontend-test`, `frontend-build` pass (API: `/v2/projects/shtab_travel/checks`) |

**Access (the account owner is `sereas`):**
- Vercel: CLI `vercel` (logged in as `sereas`); for settings use `vercel api "/v9/projects/shtab_travel?teamId=sereas-projects"` (`-X PATCH --input file.json`). The `vercel` MCP server (user scope, https://mcp.vercel.com) is the alternative. The claude.ai "Vercel" connector belongs to a different account: never use it for this project.
- Render: CLI `render` (workspace set). The CLI cannot read or set env vars or the deploy trigger; use the REST API with the CLI's token, read inside the command so it is never printed: `RK=$(awk '/^    key:/{print $2}' ~/.render/cli.yaml); curl -H "Authorization: Bearer $RK" https://api.render.com/v1/services/srv-dccjimmtlv9c73dau1q0/...`. When it expires, ask the user to run `render login`.
- Secrets: never print secret env values; list names only. Non-secret production settings: `APP_ENV=production`, `FORWARDED_ALLOW_IPS=*`, `TRUSTED_PROXY_HOPS=2` (calibrated 2026-12-09 and re-verified on the Singapore service: Render requests carry `xff_chain` `G,C` = client, Cloudflare edge; Render's own health probe sends none). Recalibrate if `client_ip_unexpected_chain` warnings appear in Render logs. `SUPABASE_JWT_SECRET` is kept only so a rollback to the April build still authenticates.

**Release procedure:**
1. Pre-push hook green (add `RUN_E2E=1` with local backend + frontend running when a user flow changed).
2. Apply any Supabase migration **before** pushing code that needs it (DB first, code second).
3. Push `main`; watch `gh run list`, `vercel ls shtab_travel --scope sereas-projects` and `render deploys list srv-dccjimmtlv9c73dau1q0 -o json`. Render builds when CI's `deploy-backend` job calls the hook (~4 min after push). Manual deploy: `render deploys create <srv> --commit <full-sha>`.
4. On failure read logs: `render logs --resources <srv> --type build --start <ISO> -o text`, `vercel inspect <url> --logs`.
5. Verify: the "Production check" workflow does this automatically; by hand: `bash scripts/wait-for-release.sh <sha>` then `bash scripts/verify-production.sh <sha>`.
6. Roll back if needed: Render `render deploys create <srv> --commit <good-sha>` / dashboard rollback; Vercel `vercel rollback`.

**Google Cloud** (project `travelapp-488520`, owns the Places key `Dev_API`, restricted to `places.googleapis.com`, and the Routes key `Routes_getter`): CLI `gcloud` (logged in as the project owner; binary in `/opt/homebrew/share/google-cloud-sdk/bin`). Spending is capped in three layers (Render `GOOGLE_GLOBAL_DAILY_CAP_*`, Google per-day quotas, and a $5/month budget whose Pub/Sub message makes the `billing-kill` Cloud Run function unlink billing); see `infra/gcp/billing-kill/README.md`. If Places/Routes return `403 PERMISSION_DENIED`, check `gcloud billing projects describe travelapp-488520` first: billing off means the trial lapsed or the kill switch fired.

**Pinned on purpose:** base image `python:3.12-slim-trixie`, `playwright==1.65.3` (an unpinned driver needed a new system lib and broke a release). Bump deliberately and let the `docker-image` job prove it.

**Full E2E suite runs locally** (`npm run test:e2e`; smoke only: `npm run test:e2e:smoke`). Only the critical-path journey runs in GitHub Actions, against production. Note: local dev, E2E and production share one Supabase project, so E2E data is real data. Tests delete what they create when they finish; a cancelled run can leave `E2E …` trips behind, which the production check sweeps (`E2E_SWEEP_STALE=1` in `global-setup.ts`) before each run. Local runs require running backend and frontend instances:
- Backend: `http://0.0.0.0:8000` (run `uvicorn backend.app.main:app --reload`)
- Frontend: `http://localhost:3000` (run `npm run dev` from `frontend/`)

If services are not running when E2E is triggered, **prompt the user to start them** — do not skip or bypass E2E testing.

## UI Change Verification (Mandatory)

**Every UI change must be visually verified via Playwright before reporting the task as complete.** Do not rely on passing unit tests or type checks alone — they verify code correctness, not feature correctness.

### Verification procedure

1. **Ensure services are running.** Frontend (`http://localhost:3000`) and backend (`http://0.0.0.0:8000`) must be live. If they are not running, **prompt the user to start them** — do not start them yourself.
2. **Use the France trip** in the E2E test account for visual verification. E2E credentials are stored in `frontend/e2e/.env.e2e` (see `frontend/e2e/helpers/env.ts` for `E2E_USER_EMAIL` / `E2E_USER_PASSWORD`).
3. **Use Playwright** (`mcp__playwright__*` tools) to log in, navigate to the trip, and verify the change visually — take screenshots, check element visibility, hover interactions, etc.
4. **Do not skip this step** because a task "feels simple" or unit tests pass.

## Design Token Rules (Non-Negotiable)

Every colour, font size, radius and shadow is defined once, in `frontend/src/app/globals.css`. Components refer to it by name.

1. **Never type a design value in a component.** No hex, `rgb()`, `hsl(<number>)`, no Tailwind palette classes (`bg-slate-100`, `text-amber-700`), no `bg-white`/`text-black`, no arbitrary values (`text-[11px]`, `bg-[#fff]`, `rounded-[5px]`, `shadow-[…]`), no literal `fontSize`/`fontFamily`/`borderRadius` or named colours in `style`.
2. **Use a token class** (`bg-card`, `text-2xs`, `shadow-up`). Where a class can't go (inline style, SVG, MapLibre), use `tokenColor("name")` / `resolveCssVars()` from `@/lib/design-tokens`.
3. **Missing token? Add it to `:root` in `globals.css`** with a comment saying where it is used (and to `.dark` if it differs). `tailwind.tokens.ts` turns it into a class; never add colour names or values to `tailwind.config.ts`. Restart the dev server.
4. **Text on a coloured fill uses that fill's foreground token** (`bg-primary text-primary-foreground`), not `text-white`. Text on photos and dimmed backdrops uses `scrim` / `scrim-foreground`.
5. **Never silence the rule** with `eslint-disable` except for a third-party brand mark, in its own file, with a comment saying why (today: `components/icons/GoogleLogo.tsx` only).

`npm run lint` (ESLint rule) and `npm run test` (`tailwind.tokens.test.ts`: unknown token names, values outside `:root`) enforce this in CI. Reviewers (`code-reviewer`, `designer`) reject a diff that adds a hard-coded design value.

## Database Performance Rules

DB requests and performance are the highest priority concern in this codebase.
These rules are non-negotiable for every new endpoint or DB interaction.

### Non-Negotiable Rules

1. **No N+1 queries, ever.** A Python `for` loop calling `.execute()` inside its body is forbidden.
   Use `IN()` for batch reads, `unnest()` RPCs for batch writes, `LEFT JOIN LATERAL` for 1:N aggregation.

2. **Use `_ensure_resource_chain` for all access verification.**
   Never call individual membership/ownership checks separately.
   Use the single helper that resolves membership + resource chain in one DB round-trip via `verify_member_access` RPC.
   *Exception:* write RPCs that take `p_user_id` (bookings, `change_trip_dates`, day creation/generation, `remove_trip_member`, `get_itinerary_tree`) check membership **inside** the RPC with `verify_member_access`, so access and write happen in one round-trip and one transaction. Never add an RPC that trusts a caller-supplied id without such a check.

3. **Multi-table writes must be atomic.**
   Any endpoint that writes to more than one table must do so inside a PL/pgSQL RPC (transaction boundary).
   Sequential Python DELETE+DELETE+INSERT is never acceptable.

4. **Never call `supabase.auth.admin.get_user_by_id()` in any request handler.**
   User email is stored in the `locations.added_by_email` column at INSERT time from the JWT payload.

5. **All new read RPCs must be marked `STABLE`.**

6. **No `SELECT *`.** Every query must list explicit columns.

7. **The database is reachable only by the backend's service-role key.**
   Every migration that creates a function must `REVOKE … FROM PUBLIC, anon, authenticated`, `GRANT EXECUTE … TO service_role`, pin `SET search_path`, and not be `SECURITY DEFINER`; `backend/tests/test_migration_grants_lint.py` enforces this. New tables must also have their grants revoked from `anon`/`authenticated`.

### Per-Endpoint Checklist (Required Before Writing Any New Endpoint)

- [ ] How many DB round-trips in the happy path? Target <= 3. If more, write an RPC.
- [ ] Does it verify access? Use `_ensure_resource_chain`, not individual helpers.
- [ ] Does it read from multiple tables? Consider a single SQL JOIN function.
- [ ] Does it write to multiple tables? Wrap in a PL/pgSQL RPC (transaction).
- [ ] Is there a `for` loop with `.execute()` inside it? Replace with batch operation.
- [ ] Does it look up a user's email? Read `added_by_email` from the DB row.
- [ ] Does it call a Google API? Use `ensure_google_allowed()` + `bump_google_quota()` with appropriate daily cap.

### Anti-Patterns: Never Repeat

| Anti-Pattern | Correct Alternative |
|---|---|
| `for id in ids: supabase.table(...).execute()` | Single `IN()` or `unnest()` RPC |
| Individual membership/ownership checks in sequence | `_ensure_resource_chain(...)` |
| Sequential multi-table writes without a transaction | Single PL/pgSQL RPC |
| `supabase.auth.admin.get_user_by_id(uid)` in request handlers | `loc["added_by_email"]` from DB |
| `.select("*")` | Explicit column list |
| Google API call without cost guard | `ensure_google_allowed()` + `bump_google_quota()` |

## CRITICAL: Multi-Agent Team Architecture

**YOU ARE THE ORCHESTRATOR. YOU MUST DELEGATE TO YOUR TEAM.**

This is a multi-agent team system. You (the main Claude Code session) are the **team lead**. You coordinate work by dispatching to specialist teammates. You do NOT:

- Perform code review yourself before committing
- Analyse SQL or schema changes inline
- Debug build/type errors ad-hoc in the main thread
- Do security audits with a casual "looks fine"
- Identify dead code by manual grep
- Skip dispatch because a task "feels simple"

You DO:

- Dispatch to the right teammate for every task listed below
- Run teammates in **parallel** when tasks are independent
- Run teammates **sequentially** when output from one feeds the next
- Synthesise teammate output into a coherent result for the user
- Enforce mandatory workflow gates — no exceptions

**If you find yourself about to handle one of the tasks below inline, STOP and dispatch to the appropriate teammate instead.**

---

## Team Overview

| Teammate | Role | Specialty |
|----------|------|-----------|
| `architect` | System Designer | Feature design, trade-offs, ADRs. Knows FastAPI + Next.js 16 + Supabase stack, itinerary data hierarchy, and membership model. |
| `planner` | Implementation Planner | Breaks complex features into phased plans with file paths and edge cases. |
| `code-reviewer` | Quality Guardian | Pre-commit review. Enforces DB perf rules, N+1 checks, React/Next.js patterns, Pydantic models. |
| `database-reviewer` | DB & Schema Expert | SQL/schema review against project non-negotiables. Live `EXPLAIN ANALYZE` and index inspection via Supabase MCP. |
| `security-reviewer` | Security Auditor | OWASP Top 10, JWT validation, injection/XSS, Supabase RLS bypass checks on new endpoints. |
| `tdd-guide` | Test Enforcer | Red-Green-Refactor cycle. Knows `conftest.py` fixtures and Vitest + RTL patterns. Targets 80%+ coverage. |
| `e2e-runner` | E2E Specialist | Playwright POM patterns. Knows critical journeys: create trip -> add day -> add locations -> reorder -> switch options -> view routes -> invite member. |
| `build-error-resolver` | Build Fixer | Minimal-diff fixes only. Gets `ruff`/`pytest`/`tsc`/`next build` green fast. No architectural changes. |
| `refactor-cleaner` | Cleanup Expert | Uses knip (frontend) / vulture (backend) to find dead code. Safe removal with verification. |
| `designer` | UI/UX Specialist | Visual design, interaction patterns, and user experience for frontend changes. |
| `anti-patterns` | Anti-Pattern Detector | Detection rules for code quality anti-patterns; works with detect-antipatterns module and test fixtures. |

---

## Teammate Dispatch Rules

### Mandatory Gates — No Exceptions

These teammates MUST be dispatched at specific workflow points regardless of task size.

| Gate | Teammate(s) | Trigger |
|------|-------------|---------|
| **Pre-commit** | `code-reviewer` | Before EVERY `git commit` — review the staged diff. Do not commit until review passes. |
| **New or modified endpoint** | `database-reviewer` + `security-reviewer` (parallel) | Any change to `backend/app/routers/`, `backend/app/db/`, or any `*.sql` file. |
| **Schema / migration change** | `database-reviewer` | Any new file in `supabase/migrations/` or change to an RPC. Uses Supabase MCP to verify live state. |
| **Build failure** | `build-error-resolver` | When `ruff check`, `pytest`, `npm run typecheck`, or `npm run build` fails — delegate immediately. |
| **Auth or input handling change** | `security-reviewer` | Any endpoint touching `dependencies.py`, JWT handling, user input, file uploads, or `clients/*.py`. |

### Automatic Dispatch — Trigger on Task Type

| Trigger keywords / context | Teammate | Notes |
|---------------------------|----------|-------|
| "plan feature", "how should we", "design", trade-off, ADR | `architect` | Dispatch before any implementation begins. |
| "break down", "plan this", multi-step implementation | `planner` | Returns phased plan with file paths and edge cases. |
| "write tests", "TDD", "test-first", new feature | `tdd-guide` | Enforces Red-Green-Refactor. Targets 80%+ coverage. |
| "E2E", "test the flow", Playwright | `e2e-runner` | Knows critical user journeys for shtabtravel. |
| "clean up", "dead code", "unused exports", consolidation | `refactor-cleaner` | Static analysis first, then safe removal. |
| SQL, indexes, query performance, slow queries | `database-reviewer` | Can run `EXPLAIN ANALYZE` via Supabase MCP. |
| UI design, visual changes, interaction patterns | `designer` | Dispatch for any frontend visual work. Load `design-research` skill and perform research before dispatching for non-trivial work. |

### Parallel vs Sequential Dispatch

Run these combinations **in parallel** (independent work, no shared state):

- **New endpoint design**: `architect` || `security-reviewer` -> synthesise -> then implement
- **New endpoint review**: `database-reviewer` || `security-reviewer` -> then `code-reviewer` pre-commit
- **New feature plan**: `architect` || `planner` -> synthesise into one plan before coding
- **Post-refactor verification**: `code-reviewer` || `tdd-guide` (verify tests still pass)

Run these **sequentially** (output of one feeds the next):

- **Full feature workflow**: `architect` -> `planner` -> implement -> `database-reviewer` + `security-reviewer` (parallel) -> `code-reviewer` (pre-commit)
- **Schema migration**: `database-reviewer` (review SQL) -> apply migration -> `database-reviewer` (verify live state via Supabase MCP)
- **Refactor**: `refactor-cleaner` (identify) -> implement removals -> `build-error-resolver` (if build breaks) -> `code-reviewer` (pre-commit)

### Never Handle Inline

These task types MUST be delegated. Doing them yourself in the main thread is not acceptable:

1. **Pre-commit review** -> `code-reviewer` (not a self-review)
2. **SQL or schema review** -> `database-reviewer` (not a glance at the diff)
3. **Security audit** -> `security-reviewer` (not "looks fine to me")
4. **Build/type error debugging** -> `build-error-resolver` (not ad-hoc inline fixes)
5. **Dead code identification** -> `refactor-cleaner` (not manual grep)

---

## Skills (`.claude/skills/`) — Reference Material

Skills are loaded by you or your teammates as reference during task execution. They are NOT substitutes for dispatching to a teammate.

| Skill | When to load | What it provides |
|-------|-------------|-----------------|
| `postgres-patterns` | Writing SQL, RPCs, batch operations | `unnest()` patterns, `_ensure_resource_chain`, index types, ownership/batch patterns for this project. |
| `database-migrations` | Creating or modifying migrations | Safe workflow: `apply_migration` MCP + local file in `supabase/migrations/`. Rollback and zero-downtime guidance. |
| `tdd-workflow` | Starting a feature with tests | Red-Green-Refactor cycle with git checkpoints. pytest and Vitest command patterns. |
| `e2e-testing` | Writing or debugging Playwright tests | POM patterns, flaky test quarantine, CI/CD artifact management. |
| `security-review` | Auth, user input, new API endpoints | Full security checklist. FastAPI auth patterns, Supabase RLS/service-role gotchas. |
| `animations-skill` | Any UI animation or interaction work | Animation decision framework, easing/duration rules, spring guidelines, review checklist. |
| `ui-ux-pro-max` | New UI components, pages, or design decisions | 67 styles, 96 palettes, accessibility rules, pre-delivery checklist. Generic reference — project-specific rules are in `frontend/DESIGN.md`. |
| `frontend-design` | Building distinctive frontend interfaces | Production-grade UI generation avoiding generic AI aesthetics. |
| `design-research` | Before non-trivial design work | Research protocol: gather references (Dribbble, Behance, Mobbin), study competitors, analyze user flows, check anti-patterns. Orchestrator runs this before dispatching to designer. |

**Project design reference:** [`frontend/DESIGN.md`](frontend/DESIGN.md) — color token usage, component inventory, layout patterns, animation conventions, do's/don'ts. Read this before any visual change.

**Anti-patterns catalog:** [`frontend/design-antipatterns/ANTIPATTERNS.md`](frontend/design-antipatterns/ANTIPATTERNS.md) — documented bad implementations with screenshots. Designer checks before designing and during Playwright verification.

---

## Reference: Good Patterns to Copy

- **Atomic trip creation:** `create_trip_with_owner` RPC — creates trip + owner membership in one transaction
- **Role-based access:** `_ensure_resource_chain()` in `trip_ownership.py` — single `verify_member_access` RPC for membership + resource chain
- **Batch read:** `location_projection.py::enrich_locations_with_photos()` — single `IN()` query
- **Batch write:** `batch_upsert_segment_cache` SQL — `unnest()` single INSERT
- **Cost guard:** `ensure_google_allowed()` + `bump_google_quota()` — kill switch check then per-user daily cap
- **Aggregated read:** itinerary tree endpoint — batch queries with perf headers
- **Lazy 404:** `itinerary_tree.py::get_itinerary` — skip access RT if RPC returns data
- **Optimistic frontend update:** `withOptimisticUpdate()` in features/itinerary — patch local state, rollback on failure
- **Concurrent API calls:** `route_calculation.py` — `asyncio.gather()` with max 4 concurrent legs
- **Atomic route update:** `persist_route_segments` SQL — updates route + segments in one transaction
- **Cascade delete:** locations deletion — removes from all options/routes atomically
- **SSRF prevention:** `utils/url_validation.py` — whitelist-based URL validation for external imports
- **Event-driven import:** `google_list_import.py` — typed dataclass events via async generator for SSE streaming
- **Projection pattern:** `location_projection.py` — single source of truth for LocationSummary building across routers
