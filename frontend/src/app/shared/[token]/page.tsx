"use client";

/**
 * /shared/[token] — public, unauthenticated trip view.
 *
 * Thin wrapper around the shared `<TripView>` component. This route:
 *   - Fetches `SharedTripData` from the public endpoint (rate-limited by IP)
 *   - Adapts `PublicLocation[]` → `Location[]` (filling missing fields
 *     with null — PII like `added_by_email` is intentionally not in the
 *     public shape)
 *   - Builds a lightweight `ReadOnlyItineraryState` from the returned
 *     itinerary snapshot (does NOT call `useItineraryState`, which hits
 *     authenticated endpoints)
 *   - Renders `<TripView readOnly canShare={false}>` wrapped in a
 *     `ReadOnlyProvider` so every nested component's `useReadOnly()` gates
 *     fire.
 *
 * Zero-drift guarantee: all trip-body JSX lives in `TripView.tsx`. Any future
 * UI change to the owner page automatically appears here with no edits to
 * this file.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useParams } from "next/navigation";
import {
  api,
  ApiError,
  type ItineraryDay,
  type ItineraryOption,
  type ItineraryResponse,
  type Location,
  type LocationSummary,
  type PublicLocation,
  type SharedItinerary,
  type SharedTripData,
  type Trip,
} from "@/lib/api";
import { ReadOnlyProvider } from "@/lib/read-only-context";
import { track } from "@/lib/analytics";
import { deviceKind } from "@/lib/analytics/device";
import { tripPhase } from "@/lib/analytics/trip-snapshot";
import { LoadingSpinner } from "@/components/feedback/LoadingSpinner";
import { Globe } from "lucide-react";
import { TripView } from "@/features/trip-view";
import type { ReadOnlyItineraryState } from "@/features/itinerary/itinerary-state-types";
import { usePinHighlight } from "@/features/trip-view/usePinHighlight";
import {
  getSelectedOption,
  buildItineraryLocationMap,
  buildAvailableDays,
} from "@/lib/itinerary-derived";

/**
 * Client-side allowlist for a public location (contract C1). Every field is
 * copied explicitly, so nothing unexpected the API might send (booking
 * objects, confirmation codes, emails, ...) can flow into component props.
 * `requires_booking` is forced to "no": the public view never shows booking
 * UI. Missing keys are treated as null.
 */
function toLocationSummary(s: PublicLocation): LocationSummary {
  return {
    id: s.id,
    name: s.name,
    city: s.city ?? null,
    address: s.address ?? null,
    google_link: s.google_link ?? null,
    category: s.category ?? null,
    note: s.note ?? null,
    working_hours: s.working_hours ?? null,
    useful_link: s.useful_link ?? null,
    requires_booking: "no",
    latitude: s.latitude ?? null,
    longitude: s.longitude ?? null,
    image_url: s.image_url ?? null,
    user_image_url: s.user_image_url ?? null,
    user_image_crop: s.user_image_crop ?? null,
    attribution_name: s.attribution_name ?? null,
    attribution_uri: s.attribution_uri ?? null,
    booking: null,
  };
}

function toLocations(shared: PublicLocation[]): Location[] {
  return shared.map((s) => {
    const { booking: _booking, ...summary } = toLocationSummary(s);
    return {
      ...summary,
      google_place_id: null,
      added_by_user_id: null,
      added_by_email: null,
      created_at: null,
    };
  });
}

/** Rebuild the itinerary tree through the same allowlist (single pass). */
function toItinerary(shared: SharedItinerary): ItineraryResponse {
  return {
    days: shared.days.map((day) => ({
      id: day.id,
      date: day.date ?? null,
      sort_order: day.sort_order,
      active_option_id: day.active_option_id ?? null,
      options: day.options.map((opt) => ({
        id: opt.id,
        option_index: opt.option_index,
        starting_city: opt.starting_city ?? null,
        ending_city: opt.ending_city ?? null,
        created_by: null,
        routes: opt.routes ?? [],
        locations: opt.locations.map((ol) => ({
          id: ol.id,
          location_id: ol.location_id,
          sort_order: ol.sort_order,
          time_period: ol.time_period,
          location: toLocationSummary(ol.location),
        })),
      })),
    })),
  };
}

function toTrip(info: SharedTripData["trip"]): Trip {
  return {
    id: "shared",
    name: info.name,
    start_date: info.start_date ?? null,
    end_date: info.end_date ?? null,
  };
}

/**
 * Read-only itinerary state hook for the shared route.
 *
 * Returns only the `ReadOnlyItineraryState` slice — no mutation handlers,
 * no network I/O. The `itinerary` snapshot is provided by the shared
 * endpoint in one shot, so there's nothing to fetch.
 */
function useSharedItineraryReadState(
  itinerary: ItineraryResponse
): ReadOnlyItineraryState {
  // In the shared (public) view, option selection is read-only: the viewer
  // sees whatever `active_option_id` the owner currently has persisted on
  // each day, and `selectOption` is a no-op because there's no writable
  // session. This keeps the zero-drift contract with `TripView` — the
  // component signature is identical, gating happens at the `useReadOnly()`
  // layer.
  const selectOption = useCallback((_dayId: string, _optionId: string) => {
    // intentional no-op: shared viewers cannot mutate the owner's selection
  }, []);

  const getSelectedOptionCallback = useCallback(
    (day: ItineraryDay): ItineraryOption | undefined => getSelectedOption(day),
    []
  );

  const itineraryLocationMap = useMemo(
    () => buildItineraryLocationMap(itinerary),
    [itinerary]
  );

  const availableDays = useMemo(
    () => buildAvailableDays(itinerary),
    [itinerary]
  );

  return {
    itinerary,
    itineraryLoading: false,
    itineraryError: null,
    itineraryActionError: null,
    addDayLoading: false,
    generateDaysLoading: false,
    createOptionLoading: null,
    calculatingRouteId: null,
    routeMetricsError: {},
    itineraryLocationMap,
    availableDays,
    fetchItinerary: async () => {},
    clearItineraryActionError: () => {},
    selectOption,
    getSelectedOption: getSelectedOptionCallback,
  };
}

export default function SharedTripPage() {
  const params = useParams<{ token: string }>();
  const token = params.token;

  const [data, setData] = useState<SharedTripData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    async function fetchSharedTrip() {
      setLoading(true);
      setError(null);
      try {
        const result = await api.sharing.getSharedTrip(token);
        setData(result);
        track("shared_trip_viewed", {
          result: "ok",
          trip_phase: tripPhase(
            result.trip.start_date,
            result.trip.end_date,
            new Date()
          ),
          device: deviceKind(),
        });
      } catch (err) {
        if (err instanceof ApiError && err.status === 404) {
          track("shared_trip_viewed", {
            result: "not_found",
            device: deviceKind(),
          });
          setError("This shared link is no longer valid.");
        } else {
          track("shared_trip_viewed", {
            result: "error",
            device: deviceKind(),
          });
          setError("Failed to load shared trip.");
        }
      } finally {
        setLoading(false);
      }
    }
    fetchSharedTrip();
  }, [token]);

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <LoadingSpinner size="lg" />
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-4 px-4">
        <Globe size={48} className="text-muted-foreground/40" />
        <h1 className="text-xl font-bold text-foreground">
          {error ?? "Trip not found"}
        </h1>
        <p className="text-sm text-muted-foreground">
          The link may have expired or been revoked by the trip owner.
        </p>
      </div>
    );
  }

  return (
    <ReadOnlyProvider value={true}>
      <SharedTripContent data={data} />
    </ReadOnlyProvider>
  );
}

function SharedTripContent({ data }: { data: SharedTripData }) {
  const trip = useMemo(() => toTrip(data.trip), [data.trip]);
  const locations = useMemo(
    () => toLocations(data.locations),
    [data.locations]
  );
  const itinerary = useMemo(
    () => toItinerary(data.itinerary),
    [data.itinerary]
  );
  const itineraryState = useSharedItineraryReadState(itinerary);

  // Map ↔ card interactions are pure UI (no data mutations), so they run in
  // shared mode too. Card click → focus the sidebar map on that location.
  // Pin click → scroll the card into view and briefly highlight it.
  const [focusedLocation, setFocusedLocation] = useState<{
    id: string;
    seq: number;
  } | null>(null);
  const focusSeqRef = useRef(0);

  // Highlight logic is shared with the owner route via usePinHighlight.
  const { highlightedLocationId, handlePinClick } = usePinHighlight();

  const handleCardClick = useCallback((locationId: string) => {
    focusSeqRef.current += 1;
    setFocusedLocation({ id: locationId, seq: focusSeqRef.current });
  }, []);

  return (
    <TripView
      trip={trip}
      tripId={trip.id}
      locations={locations}
      itineraryState={itineraryState}
      readOnly={true}
      canShare={false}
      focusedLocation={focusedLocation}
      highlightedLocationId={highlightedLocationId}
      onCardClick={handleCardClick}
      onMapPinClick={handlePinClick}
    />
  );
}
