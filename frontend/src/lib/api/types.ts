export type ImportSSEEvent =
  | { event: "scraping"; message: string }
  | { event: "scraping_done"; total: number; message: string }
  | {
      event: "enriching";
      current: number;
      total: number;
      name: string;
      status: "imported" | "existing" | "failed";
    }
  | { event: "saving"; message: string }
  | {
      event: "complete";
      imported_count: number;
      existing_count: number;
      failed_count: number;
      imported: Array<{ name: string; status: string; detail: string | null }>;
      existing: Array<{ name: string; status: string; detail: string | null }>;
      failed: Array<{ name: string; status: string; detail: string | null }>;
      /** True when the daily Google lookup limit stopped the import early. */
      quota_exhausted?: boolean;
    }
  | { event: "error"; message: string };

export interface Trip {
  id: string;
  name: string;
  start_date: string | null;
  end_date: string | null;
  role?: string | null;
}

/** How the server should treat out-of-range days when trip dates change (C3). */
export type TripDatesReconcileMode = "auto" | "shift" | "per_day";

/** Body for POST /api/v1/trips/{id}/dates (atomic, owner only). */
export interface ChangeTripDatesBody {
  /** Dates the client currently shows (compare-and-swap guard). */
  expected_start_date: string | null;
  expected_end_date: string | null;
  /** New dates. */
  start_date: string | null;
  end_date: string | null;
  /** Defaults to "auto" on the server. */
  reconcile?: TripDatesReconcileMode;
  /** "shift" only. */
  offset_days?: number | null;
  /** "per_day" only. `keep_day_ids` get their date cleared ("date pending"). */
  delete_day_ids?: string[];
  keep_day_ids?: string[];
  /** Defaults to false on the server. */
  generate_missing_days?: boolean;
}

export interface ChangeTripDatesResponse {
  /** "unchanged" = stored dates already equal the requested ones. */
  status: "applied" | "unchanged";
  trip: Trip;
}

/** 409 detail codes returned by POST /trips/{id}/dates. */
export type TripDatesErrorCode =
  | "TRIP_DATES_CONFLICT"
  | "RECONCILE_REQUIRED"
  | "RECONCILE_STALE";

export interface TripMember {
  id: string;
  user_id: string;
  email: string | null;
  role: string;
  joined_at: string;
}

export interface InviteLink {
  id: string;
  invite_url: string;
  expires_at: string;
  created_at: string;
}

export interface InvitePreview {
  trip_name: string;
  expires_at: string;
  status: "active" | "expired" | "revoked";
}

export interface InviteAcceptResult {
  trip_id: string;
  role: string;
}

export interface Location {
  id: string;
  name: string;
  address: string | null;
  google_link: string | null;
  google_place_id: string | null;
  note: string | null;
  added_by_user_id: string | null;
  added_by_email: string | null;
  city: string | null;
  working_hours: string | null;
  useful_link: string | null;
  requires_booking: string | null; // no | yes | yes_done
  category: string | null;
  latitude: number | null;
  longitude: number | null;
  image_url: string | null;
  user_image_url: string | null;
  user_image_crop: ImageCropData | null;
  attribution_name: string | null;
  attribution_uri: string | null;
  created_at: string | null;
}

/** Crop region as percentages (0-100) of the full image dimensions. */
export interface ImageCropData {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Minimal location info embedded in itinerary tree. */
/** Minimal booking info embedded in the itinerary tree (from LEFT JOIN). */
export interface BookingSummary {
  id: string | null;
  status: string | null; // "pending" | "confirmed" | "cancelled"
  booking_time: string | null;
  party_size: number | null;
  confirmation_code: string | null;
  booked_by_name: string | null;
  booking_date_start: string | null; // ISO date "2026-06-15"
  booking_date_end: string | null; // ISO date "2026-06-18", null for single-date
  price_amount: number | null;
  price_currency: string | null;
}

export interface LocationSummary {
  id: string;
  name: string;
  city: string | null;
  address: string | null;
  google_link: string | null;
  category: string | null;
  note: string | null;
  working_hours: string | null;
  useful_link: string | null;
  requires_booking: string | null;
  latitude: number | null;
  longitude: number | null;
  image_url: string | null;
  user_image_url: string | null;
  user_image_crop: ImageCropData | null;
  attribution_name: string | null;
  attribution_uri: string | null;
  booking?: BookingSummary | null;
}

export interface ItineraryOptionLocation {
  id: string;
  location_id: string;
  sort_order: number;
  time_period: string;
  location: LocationSummary;
}

/** Route status for UI: pending = metrics not yet calculated; ok = success; error = one or more segments failed. */
export type RouteStatus = "pending" | "ok" | "error";

/** Per-segment metrics in itinerary tree (one per leg between consecutive stops). segment_order i = leg from stop i to stop i+1. */
export interface RouteSegmentSummary {
  segment_order: number;
  duration_seconds: number | null;
  distance_meters: number | null;
  encoded_polyline: string | null;
  /** C5: "departure_now" for transit estimates computed for leaving now. */
  estimate_basis?: "departure_now" | null;
}

export interface ItineraryOptionRoute {
  route_id: string;
  label: string | null;
  transport_mode: string;
  duration_seconds: number | null;
  distance_meters: number | null;
  sort_order: number;
  option_location_ids: string[];
  route_status?: RouteStatus;
  /** Per-leg metrics in order; use segments[idx] for pill between stop idx and idx+1. */
  segments?: RouteSegmentSummary[];
}

export interface ItineraryOption {
  id: string;
  option_index: number;
  starting_city: string | null;
  ending_city: string | null;
  created_by: string | null;
  locations: ItineraryOptionLocation[];
  routes: ItineraryOptionRoute[];
}

export interface ItineraryDay {
  id: string;
  date: string | null;
  sort_order: number;
  /**
   * Server-persisted pointer to the currently-active option for this day.
   * When null/undefined (or pointing at an option that no longer exists on
   * this day), the frontend falls back to `option_index === 1` ("Main").
   * Backed by `trip_days.active_option_id`; survives logout/login; shared
   * viewers see the owner's current value.
   *
   * Optional at the type level so test fixtures can omit it — the backend
   * always returns the field (even as null), so runtime code can rely on
   * truthy checks without worrying about the `undefined` branch.
   */
  active_option_id?: string | null;
  options: ItineraryOption[];
}

/** Flat day from days API (create/generate/list); no options. */
export interface DayResponse {
  id: string;
  trip_id: string;
  date: string | null;
  sort_order: number;
  created_at: string | null;
  active_option_id?: string | null;
}

/** Flat option from options API (create/update); no locations. */
export interface OptionResponse {
  id: string;
  day_id: string;
  option_index: number;
  starting_city: string | null;
  ending_city: string | null;
  created_by: string | null;
  created_at: string | null;
}

export interface OptionLocationResponse {
  id: string;
  option_id: string;
  location_id: string;
  sort_order: number;
  time_period: string;
  location: LocationSummary | null;
}

export interface RouteResponse {
  route_id: string;
  option_id: string;
  label: string | null;
  transport_mode: string;
  duration_seconds: number | null;
  distance_meters: number | null;
  sort_order: number;
  option_location_ids: string[];
  route_status?: RouteStatus;
}

export interface RouteSegmentResponse {
  segment_order: number;
  from_location_id: string;
  to_location_id: string;
  distance_meters: number | null;
  duration_seconds: number | null;
  encoded_polyline: string | null;
  status: string;
  error_type: string | null;
  error_message: string | null;
  provider_http_status: number | null;
  next_retry_at: string | null;
  /** C5: non-null for transit only. */
  estimate_basis?: "departure_now" | null;
  calculated_at?: string | null;
}

export interface RouteWithSegmentsResponse extends RouteResponse {
  segments: RouteSegmentResponse[];
  route_status: RouteStatus;
}

export interface ItineraryResponse {
  days: ItineraryDay[];
}

export interface ShareResponse {
  share_token: string;
  share_url: string;
  created_at: string;
  expires_at: string | null;
}

export interface SharedTripInfo {
  name: string;
  start_date: string | null;
  end_date: string | null;
}

/**
 * Public (unauthenticated) location shape — contract C1. Booking data,
 * `requires_booking`, `google_place_id`, `created_by` and added-by emails are
 * never part of it. Keys the API omits (nulls) are optional here; treat a
 * missing key as null.
 */
export interface PublicLocation {
  id: string;
  name: string;
  city?: string | null;
  address?: string | null;
  google_link?: string | null;
  category?: string | null;
  note?: string | null;
  working_hours?: string | null;
  useful_link?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  image_url?: string | null;
  user_image_url?: string | null;
  user_image_crop?: ImageCropData | null;
  attribution_name?: string | null;
  attribution_uri?: string | null;
}

/** @deprecated Use `PublicLocation`. */
export type SharedLocationSummary = PublicLocation;

export interface SharedOptionLocation {
  id: string;
  location_id: string;
  sort_order: number;
  time_period: string;
  location: PublicLocation;
}

export interface SharedItineraryOption {
  id: string;
  option_index: number;
  starting_city?: string | null;
  ending_city?: string | null;
  locations: SharedOptionLocation[];
  routes?: ItineraryOptionRoute[];
}

export interface SharedItineraryDay {
  id: string;
  date?: string | null;
  sort_order: number;
  active_option_id?: string | null;
  options: SharedItineraryOption[];
}

export interface SharedItinerary {
  days: SharedItineraryDay[];
}

export interface SharedTripData {
  trip: SharedTripInfo;
  locations: PublicLocation[];
  itinerary: SharedItinerary;
}

/**
 * Body type for creating or batch-creating a location.
 * Used in api.locations.add and api.locations.batchAdd.
 */
export interface LocationWriteBody {
  name: string;
  address?: string | null;
  google_link?: string | null;
  google_place_id?: string | null;
  google_source_type?: string | null;
  note?: string | null;
  city?: string | null;
  working_hours?: string | null;
  useful_link?: string | null;
  requires_booking?: string | null;
  category?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  photo_resource_name?: string | null;
}

/**
 * Body type for partially updating a location.
 * Used in api.locations.update.
 */
export type UpdateLocationBody = Partial<LocationWriteBody> & {
  name?: string;
};

// ---------------------------------------------------------------------------
// Location bookings
// ---------------------------------------------------------------------------

export interface PartyMember {
  member_id: string | null; // trip_members.id or null for guests
  name: string;
}

/** Full booking details (returned by GET/PUT booking endpoint). */
export interface BookingResponse {
  id: string;
  location_id: string;
  trip_id: string;
  status: string; // "pending" | "confirmed" | "cancelled"
  booking_time: string | null;
  party_size: number | null;
  party_members: PartyMember[] | null;
  booked_by_member_id: string | null;
  booked_by_name: string | null;
  confirmation_code: string | null;
  booking_url: string | null;
  notes: string | null;
  price_amount: number | null;
  price_currency: string | null;
  booking_date_start: string | null;
  booking_date_end: string | null;
  created_at: string | null;
  updated_at: string | null;
}

/** Body for PUT upsert booking. All fields optional on update.
 *  To explicitly clear a field to NULL, include its name in `clear_fields`. */
export interface UpsertBookingBody {
  status?: string;
  booking_time?: string;
  party_size?: number;
  party_members?: PartyMember[];
  booked_by_member_id?: string;
  booked_by_name?: string;
  confirmation_code?: string;
  booking_url?: string;
  notes?: string;
  price_amount?: number;
  price_currency?: string;
  booking_date_start?: string;
  booking_date_end?: string;
  clear_fields?: string[];
}
