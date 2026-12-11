"use client";

/**
 * /trips/[id] — authenticated trip detail route.
 *
 * Thin wrapper around the shared `<TripView>` component. This file owns:
 *   - Data fetching (trip + locations)
 *   - All mutation handlers (wired to `api.*`)
 *   - Dialog state (DateChangeDialog, ShareTripDialog)
 *   - Route-level navigation (back link, redirect after delete)
 *   - Edit-mode local state (addingLocation, editingLocationId,
 *     focusedLocation, highlightedLocationId)
 *
 * All trip-body JSX lives in `features/trip-view/TripView.tsx` so it is
 * automatically shared with `/shared/[token]`.
 */

import { useEffect, useRef, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import {
  api,
  ApiError,
  type Trip,
  type Location,
  type TripMember,
  type ImageCropData,
  type UpsertBookingBody,
  type BookingSummary,
  type ChangeTripDatesBody,
  type ItineraryDay,
  type ItineraryResponse,
} from "@/lib/api";
import type { BookingUpsertPayload } from "@/components/itinerary/BookingDetailsSection";
import {
  DateChangeDialog,
  type DateChangeResult,
} from "@/components/trips/DateChangeDialog";
import { ShareTripDialog } from "@/components/trips/ShareTripDialog";
import { LoadingSpinner } from "@/components/feedback/LoadingSpinner";
import { ErrorBanner } from "@/components/feedback/ErrorBanner";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Button } from "@/components/ui/button";
import { ChevronLeft, Trash2 } from "lucide-react";
import { format } from "date-fns";
import { useItineraryState } from "@/features/itinerary/useItineraryState";
import { TripView, type AddingLocationMode } from "@/features/trip-view";
import { takePrefetched } from "@/features/trip-view/trip-prefetch";
import { usePinHighlight } from "@/features/trip-view/usePinHighlight";
import { track } from "@/lib/analytics";
import {
  afterPaint,
  startTripOpen,
  type TripOpenTimer,
} from "@/lib/analytics/trip-open-timer";
import { TripOpenTimerContext } from "@/lib/analytics/trip-open-context";
import { deriveTripSnapshot } from "@/lib/analytics/trip-snapshot";
import { deriveTripProgress } from "@/lib/analytics/trip-progress";
import { useTripProgress } from "@/lib/analytics/useTripProgress";

/** The dates the user is trying to move the trip to (and came from). */
interface DateChangeTarget {
  expectedStart: string | null;
  expectedEnd: string | null;
  newStart: string;
  newEnd: string;
}

/** Open date-change dialog: target dates + the non-empty days to decide on. */
interface DateChangeState extends DateChangeTarget {
  days: ItineraryDay[];
}

interface PageNotice {
  lead: string;
  message: string;
}

const DATES_CHANGED_ELSEWHERE: PageNotice = {
  lead: "Trip dates not saved.",
  message: "These dates were changed elsewhere — review and try again.",
};
const ITINERARY_CHANGED_ELSEWHERE: PageNotice = {
  lead: "Trip dates not saved.",
  message:
    "The affected days were changed elsewhere — review the itinerary and try again.",
};

function errorMessage(err: unknown, fallback: string): string {
  return err instanceof Error && err.message ? err.message : fallback;
}

function errorCode(err: unknown): string | undefined {
  return err instanceof ApiError ? err.code : undefined;
}

function findDays(
  itinerary: ItineraryResponse | null,
  ids: string[]
): ItineraryDay[] {
  if (!itinerary) return [];
  const wanted = new Set(ids);
  return itinerary.days.filter((d) => wanted.has(d.id));
}

/** The booking summary currently embedded for a location in the tree. */
function findBookingSummary(
  itinerary: ItineraryResponse | null,
  locationId: string
): BookingSummary | null | undefined {
  for (const day of itinerary?.days ?? []) {
    for (const option of day.options) {
      for (const ol of option.locations) {
        if (ol.location_id === locationId) return ol.location.booking;
      }
    }
  }
  return undefined;
}

/** `requires_booking` currently embedded for a location in the tree. */
function findRequiresBooking(
  itinerary: ItineraryResponse | null,
  locationId: string
): string | null | undefined {
  for (const day of itinerary?.days ?? []) {
    for (const option of day.options) {
      for (const ol of option.locations) {
        if (ol.location_id === locationId) return ol.location.requires_booking;
      }
    }
  }
  return undefined;
}

export default function TripDetailPage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const tripId = params.id;

  const [trip, setTrip] = useState<Trip | null>(null);
  const [locations, setLocations] = useState<Location[]>([]);
  // Per-resource loading: the trip gates the page shell; locations only gate
  // the Places area; members never gate anything (they fall back to `[]`).
  const [locationsStatus, setLocationsStatus] = useState<
    "loading" | "ready" | "error"
  >("loading");
  const [locationsError, setLocationsError] = useState<string | null>(null);
  // Mirrors of state for async callbacks (closures would see stale values).
  const locationsStatusRef = useRef<"loading" | "ready" | "error">("loading");
  // A location write happened while the initial GET was in flight: that
  // response may predate it, so it is discarded in favour of one fresh GET.
  const locationsDirtyRef = useRef(false);
  function updateLocationsStatus(next: "loading" | "ready" | "error") {
    locationsStatusRef.current = next;
    setLocationsStatus(next);
  }
  /** Every handler-driven change to `locations` goes through here. */
  function patchLocations(updater: (prev: Location[]) => Location[]) {
    if (locationsStatusRef.current === "loading") {
      locationsDirtyRef.current = true;
    }
    setLocations(updater);
  }
  // Page-level error: only the TRIP failing (404 or other) lands here.
  const [error, setError] = useState<string | null>(null);
  const [tripMembers, setTripMembers] = useState<TripMember[]>([]);

  const [dateChange, setDateChange] = useState<DateChangeState | null>(null);
  // Dismissible, in-place failure message. Keeps the trip view on screen —
  // the full-page error state is only for the initial load.
  const [notice, setNotice] = useState<PageNotice | null>(null);
  const [addingLocation, setAddingLocation] =
    useState<AddingLocationMode | null>(null);
  const [editingLocationId, setEditingLocationId] = useState<string | null>(
    null
  );
  const [focusedLocation, setFocusedLocation] = useState<{
    id: string;
    seq: number;
  } | null>(null);
  const focusSeqRef = useRef(0);
  // mountedRef guards async callbacks that outlive the component. Start false
  // and flip to true in the mount effect so that React 18 Strict Mode's
  // double-invoke (setup → cleanup → setup) leaves the ref in the correct
  // mounted state instead of permanently false.
  const mountedRef = useRef(false);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  // Transient highlight flash when a sidebar map pin is clicked.
  const { highlightedLocationId, handlePinClick } = usePinHighlight();
  const [shareDialogOpen, setShareDialogOpen] = useState(false);

  const itineraryState = useItineraryState({
    tripId,
    enabled: true,
    locations,
  });
  const {
    itinerary,
    fetchItinerary,
    handleScheduleLocationToDay,
    syncLocationSummary,
  } = itineraryState;

  // Guards against out-of-order responses: only the latest request per
  // resource may write state (a retry or a newer load supersedes older ones).
  const requestSeq = useRef({ trip: 0, locations: 0, members: 0 });

  /** Sets the trip, or surfaces the page-level error (unless `silent`). */
  function loadTrip(source: Promise<Trip>, silent: boolean) {
    const seq = ++requestSeq.current.trip;
    return source.then(
      (data) => {
        if (!mountedRef.current || seq !== requestSeq.current.trip) return;
        setTrip(data);
      },
      (err: unknown) => {
        if (!mountedRef.current || seq !== requestSeq.current.trip) return;
        // A background refresh must never blank the header.
        if (silent) return;
        if (
          err instanceof Error &&
          "status" in err &&
          (err as { status?: number }).status === 404
        ) {
          setError("Trip not found");
        } else {
          setError(err instanceof Error ? err.message : "Failed to load trip");
        }
      }
    );
  }

  /** `silent`: keep the current places on screen if the refetch fails. */
  function loadLocations(source: Promise<Location[]>, silent: boolean) {
    const seq = ++requestSeq.current.locations;
    return source.then(
      (data) => {
        if (!mountedRef.current || seq !== requestSeq.current.locations) return;
        if (locationsDirtyRef.current) {
          locationsDirtyRef.current = false;
          void loadLocations(api.locations.list(tripId), silent);
          return;
        }
        setLocations(data);
        setLocationsError(null);
        updateLocationsStatus("ready");
      },
      (err: unknown) => {
        if (!mountedRef.current || seq !== requestSeq.current.locations) return;
        const message = errorMessage(err, "Failed to load places");
        // Only a loaded grid can stay on screen; otherwise show the error.
        if (silent && locationsStatusRef.current === "ready") {
          setNotice({ lead: "Places not refreshed.", message });
          return;
        }
        setLocationsError(message);
        updateLocationsStatus("error");
      }
    );
  }

  function loadMembers(source: Promise<TripMember[]>) {
    const seq = ++requestSeq.current.members;
    return source.then(
      (data) => {
        if (!mountedRef.current || seq !== requestSeq.current.members) return;
        setTripMembers(data);
      },
      () => {
        /* members are best-effort: consumers keep receiving [] */
      }
    );
  }

  // `initial` consumes the requests started at the trip-card click, once;
  // every other mode hits the API. `refresh` (e.g. after a list import)
  // reloads everything in place without blanking the header or the places.
  function loadData(mode: "initial" | "retry" | "refresh") {
    const silent = mode === "refresh";
    const pre = <K extends "trip" | "locations" | "members">(key: K) =>
      mode === "initial" ? takePrefetched(tripId, key) : undefined;
    if (!silent) {
      setError(null);
      setLocationsError(null);
      updateLocationsStatus("loading");
    }
    void loadTrip(pre("trip") ?? api.trips.get(tripId), silent);
    void loadLocations(pre("locations") ?? api.locations.list(tripId), silent);
    void loadMembers(pre("members") ?? api.members.listMembers(tripId));
  }

  const fetchData = () => loadData("retry");
  const refreshData = () => loadData("refresh");

  /** Places-area retry: refetches only the locations. */
  function retryLocations() {
    setLocationsError(null);
    updateLocationsStatus("loading");
    void loadLocations(api.locations.list(tripId), false);
  }

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- kicks off the initial fetch; state is set when the requests resolve
    loadData("initial");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tripId]);

  // Open-time measurement (no behaviour change). One timer per trip id; the
  // release/acquire pair keeps React StrictMode's double mount to one event.
  const [openTimer, setOpenTimer] = useState<TripOpenTimer | null>(null);
  useEffect(() => {
    const timer = startTripOpen(tripId);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the timer is an external resource handed to context consumers
    setOpenTimer(timer);
    return () => {
      timer.release();
      setOpenTimer(null);
    };
  }, [tripId]);

  // The header is on screen as soon as the trip is; the places grid only
  // once locations are. They diverge when locations are the slower request.
  const tripReady = !error && trip != null;
  const locationsReady = locationsStatus === "ready";
  useEffect(() => {
    if (!openTimer || !tripReady) return;
    afterPaint(() => openTimer.mark("title_visible"));
  }, [openTimer, tripReady]);
  useEffect(() => {
    if (!openTimer || !tripReady || !locationsReady) return;
    afterPaint(() => openTimer.mark("places_usable"));
  }, [openTimer, tripReady, locationsReady]);

  const itineraryLoaded = itinerary != null;
  // Latest data for the lazy `finish` getter below. Updated in an effect so
  // the getter (run once at send time) sees late-arriving members too.
  const snapshotInput = useRef({ trip, locations, itinerary, tripMembers });
  useEffect(() => {
    snapshotInput.current = { trip, locations, itinerary, tripMembers };
  });
  useEffect(() => {
    if (!openTimer || !tripReady || !locationsReady || !itineraryLoaded) return;
    openTimer.finish(() => {
      const cur = snapshotInput.current;
      const base = {
        place_count: cur.locations.length,
        day_count: cur.itinerary?.days.length ?? 0,
      };
      // A client-side switch to another trip must not tag the old trip's
      // state with the new trip's open.
      if (!cur.trip || cur.trip.id !== tripId) return base;
      try {
        return {
          ...deriveTripSnapshot({
            trip: cur.trip,
            locations: cur.locations,
            itinerary: cur.itinerary,
            members: cur.tripMembers,
            role: cur.trip.role,
          }),
          ...base,
        };
      } catch {
        // analytics must never take the page down
        return base;
      }
    });
    afterPaint(() => openTimer.mark("itinerary_ready"));
  }, [openTimer, tripId, tripReady, locationsReady, itineraryLoaded]);

  // Editor progress (`trip_progress`): raw counts whenever they change. Only
  // fed once everything for THIS trip has loaded, so the initial load and a
  // switch to another trip never emit.
  const progress =
    tripReady && trip.id === tripId && locationsReady && itineraryLoaded
      ? safeProgress()
      : null;
  function safeProgress() {
    try {
      return deriveTripProgress({
        trip: trip!,
        locations,
        itinerary,
        members: tripMembers,
        role: trip!.role,
      });
    } catch {
      return null; // analytics must never take the page down
    }
  }
  useTripProgress(progress);

  if (error) {
    return (
      <div className="space-y-4">
        <ErrorBanner message={error} onRetry={fetchData} />
        <button
          type="button"
          className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
          onClick={() => router.push("/trips")}
        >
          <ChevronLeft size={14} className="shrink-0" />
          All trips
        </button>
      </div>
    );
  }

  // Shell not available until the trip resolves.
  if (!trip) {
    return (
      <div className="flex justify-center py-12">
        <LoadingSpinner size="lg" />
      </div>
    );
  }

  // -------------------------------------------------------------------------
  // Mutation handlers
  // -------------------------------------------------------------------------

  async function handleInlineNameSave(name: string) {
    if (!trip) return;
    const prev = { ...trip };
    setTrip({ ...trip, name });
    try {
      const updated = await api.trips.update(tripId, { name });
      setTrip(updated);
    } catch (err) {
      setTrip(prev);
      setNotice({
        lead: "Trip name not saved.",
        message: errorMessage(err, "Please try again."),
      });
    }
  }

  /** Put the header back to the dates the server last confirmed. */
  function revertHeaderDates(target: DateChangeTarget) {
    setTrip((t) =>
      t
        ? {
            ...t,
            start_date: target.expectedStart,
            end_date: target.expectedEnd,
          }
        : t
    );
  }

  /** Someone else changed the trip/itinerary: reload both, reset, explain. */
  async function resyncAfterDatesConflict(
    target: DateChangeTarget,
    code: string
  ) {
    setDateChange(null);
    try {
      const fresh = await api.trips.get(tripId);
      setTrip(fresh);
    } catch {
      revertHeaderDates(target);
    }
    void fetchItinerary().catch(() => {
      /* stale tree is replaced on the next successful fetch */
    });
    setNotice(
      code === "TRIP_DATES_CONFLICT"
        ? DATES_CHANGED_ELSEWHERE
        : ITINERARY_CHANGED_ELSEWHERE
    );
  }

  /**
   * The ONE write behind a date change (POST /trips/{id}/dates). Outcomes:
   *   - success: adopt the server's trip, close the dialog, refetch the tree
   *   - 409 RECONCILE_REQUIRED: open the dialog for the listed days, resolve
   *   - 409 TRIP_DATES_CONFLICT / RECONCILE_STALE: resync + message, resolve
   *   - anything else: throw (first attempt reverts + shows a notice; the
   *     dialog shows the error inline and stays open for a retry)
   */
  async function commitDates(
    target: DateChangeTarget,
    reconcile: ChangeTripDatesBody["reconcile"],
    extra: Partial<ChangeTripDatesBody> = {}
  ): Promise<void> {
    try {
      const res = await api.trips.changeDates(tripId, {
        expected_start_date: target.expectedStart,
        expected_end_date: target.expectedEnd,
        start_date: target.newStart,
        end_date: target.newEnd,
        reconcile,
        generate_missing_days: false,
        ...extra,
      });
      track("trip_dates_changed", { action: reconcile ?? "none" });
      if (!mountedRef.current) return;
      setTrip((prev) => ({
        ...prev,
        ...res.trip,
        role: res.trip.role ?? prev?.role,
      }));
      setDateChange(null);
      void fetchItinerary().catch(() => {
        /* the dates are saved; the tree refreshes on next interaction */
      });
    } catch (err) {
      if (!mountedRef.current) return;
      const code = errorCode(err);
      if (code === "RECONCILE_REQUIRED") {
        const detail = (err as ApiError).detail as {
          non_empty_day_ids?: string[];
        };
        const ids = detail.non_empty_day_ids ?? [];
        let days = findDays(itinerary, ids);
        if (days.length < ids.length) {
          // Unknown locally (another tab added it): load the fresh tree.
          try {
            days = findDays(await api.itinerary.get(tripId), ids);
            void fetchItinerary().catch(() => {});
          } catch {
            /* fall through to the resync below */
          }
        }
        if (days.length === 0) {
          await resyncAfterDatesConflict(target, "RECONCILE_STALE");
          return;
        }
        setDateChange({ ...target, days });
        return;
      }
      if (code === "TRIP_DATES_CONFLICT" || code === "RECONCILE_STALE") {
        await resyncAfterDatesConflict(target, code);
        return;
      }
      throw err;
    }
  }

  async function handleDateRangeSave(newStart: string, newEnd: string) {
    if (!trip) return;
    const target: DateChangeTarget = {
      expectedStart: trip.start_date,
      expectedEnd: trip.end_date,
      newStart,
      newEnd,
    };
    setTrip({ ...trip, start_date: newStart, end_date: newEnd });
    try {
      await commitDates(target, "auto");
    } catch (err) {
      revertHeaderDates(target);
      setNotice({
        lead: "Trip dates not saved.",
        message: errorMessage(err, "Please try again."),
      });
    }
  }

  async function handleDateChangeConfirm(result: DateChangeResult) {
    if (!dateChange) return;
    // Errors propagate to DateChangeDialog, which shows them and stays open.
    if (result.action === "shift") {
      await commitDates(dateChange, "shift", {
        offset_days: result.offsetDays,
      });
    } else {
      await commitDates(dateChange, "per_day", {
        delete_day_ids: result.deleteDayIds,
        keep_day_ids: result.keepDayIds,
      });
    }
  }

  function handleDateChangeCancel() {
    if (dateChange) revertHeaderDates(dateChange);
    setDateChange(null);
  }

  async function handlePhotoUpload(
    locationId: string,
    file: File,
    cropData: ImageCropData
  ) {
    const updated = await api.locations.uploadPhoto(
      tripId,
      locationId,
      file,
      cropData
    );
    track("location_photo_uploaded");
    patchLocations((prev) =>
      prev.map((loc) => (loc.id === locationId ? updated : loc))
    );
    syncLocationSummary(locationId, () => ({
      user_image_url: updated.user_image_url,
      user_image_crop: updated.user_image_crop,
    }));
  }

  async function handlePhotoReset(locationId: string) {
    await api.locations.deletePhoto(tripId, locationId);
    patchLocations((prev) =>
      prev.map((loc) =>
        loc.id === locationId
          ? { ...loc, user_image_url: null, user_image_crop: null }
          : loc
      )
    );
    syncLocationSummary(locationId, () => ({
      user_image_url: null,
      user_image_crop: null,
    }));
  }

  function handleSmartInputSubmit(value: string, isUrl: boolean) {
    setAddingLocation(
      isUrl
        ? { mode: "prefilled", googleLink: value }
        : { mode: "prefilled", name: value }
    );
  }

  function handleGoogleSuggestionResolved(
    prefill: Parameters<typeof setAddingLocation>[0] extends infer _
      ? Extract<
          AddingLocationMode,
          { mode: "prefilled-from-typeahead" }
        >["prefill"]
      : never
  ) {
    // The typeahead hook has already called /resolve; reuse the resolved
    // payload directly to open the form without a second Places call.
    setAddingLocation({ mode: "prefilled-from-typeahead", prefill });
  }

  function handlePickExistingLocation(locationId: string) {
    // Scroll the existing LocationCard into view and highlight it. No
    // Google call is made because the place is already saved.
    const el = document.getElementById(`loc-card-${locationId}`);
    el?.scrollIntoView({ behavior: "smooth", block: "center" });
    setFocusedLocation({ id: locationId, seq: focusSeqRef.current++ });
  }

  function handleLocationAdded(
    location: Location,
    scheduleDayId?: string | null
  ) {
    patchLocations((prev) => [...prev, location]);
    setAddingLocation(null);
    if (scheduleDayId) {
      handleScheduleLocationToDay(location.id, scheduleDayId);
    }
    // Background photo fetch: poll once after 4s to pick up the cached photo
    if (location.google_place_id && !location.image_url) {
      const locId = location.id;
      const timer = setTimeout(() => {
        if (!mountedRef.current) return;
        api.locations
          .list(tripId)
          .then((fresh) => {
            if (!mountedRef.current) return;
            const refreshed = fresh.find((l) => l.id === locId);
            if (refreshed?.image_url) {
              patchLocations((prev) =>
                prev.map((l) =>
                  l.id === locId ? { ...l, image_url: refreshed.image_url } : l
                )
              );
              syncLocationSummary(locId, () => ({
                image_url: refreshed.image_url,
              }));
            }
          })
          .catch(() => {
            /* swallow — cosmetic refresh only */
          });
      }, 4000);
      return () => clearTimeout(timer);
    }
  }

  function handleLocationUpdated(updated: Location) {
    patchLocations((prev) =>
      prev.map((loc) => (loc.id === updated.id ? updated : loc))
    );
    setEditingLocationId(null);
    // Itinerary tab embeds LocationSummary (name, note, etc.); refetch so it shows the update.
    fetchItinerary();
  }

  async function handleDeleteLocation(locationId: string) {
    try {
      await api.locations.delete(tripId, locationId);
      track("location_deleted");
      patchLocations((prev) => prev.filter((loc) => loc.id !== locationId));
      fetchItinerary(); // Itinerary embeds LocationSummary; refetch so removed location is updated.
    } catch (err) {
      // Keep the trip on screen; surface the failure in place.
      setNotice({
        lead: "Location not deleted.",
        message: errorMessage(err, "Failed to delete location"),
      });
    }
  }

  // Note-only save path used by the map pin popup. Mirrors
  // `handleLocationUpdated`: persist to backend, update local state and the
  // itinerary summary. We let `handleMapNoteSave` throw on failure so the
  // popup can display an inline error and stay in edit mode.
  async function handleMapNoteSave(locationId: string, nextNote: string) {
    const updated = await api.locations.update(tripId, locationId, {
      note: nextNote,
    });
    patchLocations((prev) =>
      prev.map((loc) => (loc.id === locationId ? updated : loc))
    );
    syncLocationSummary(locationId, () => ({ note: updated.note }));
  }

  // Delete path used by the map pin popup. Separate from `handleDeleteLocation`
  // because the popup surfaces errors inline in its own confirm row —
  // duplicating them to the page-level `ErrorBanner` via `setError(...)` would
  // show two simultaneous error UIs for a single failure. We re-throw so the
  // popup's inline `deleteError` state picks up the rejection.
  async function handleMapDelete(locationId: string) {
    await api.locations.delete(tripId, locationId);
    track("location_deleted");
    patchLocations((prev) => prev.filter((loc) => loc.id !== locationId));
    // Fire-and-forget refresh: the delete already succeeded, so a failure
    // in the itinerary refetch shouldn't surface as an unhandled rejection.
    fetchItinerary().catch(() => {
      /* stale itinerary tree is acceptable until the next interaction */
    });
  }

  // Booking toggle path used by the itinerary row inline badge.
  // Syncs both the location flag AND the booking record atomically.
  // Badge cycle: no → yes (creates booking "pending"), yes → yes_done
  // (updates to "confirmed"), yes_done → no (deletes booking).
  async function handleBookingToggle(locationId: string, newStatus: string) {
    // While places load `locations` is empty: fall back to the tree summary.
    const prev = locations.find((l) => l.id === locationId);
    const previousStatus =
      (prev
        ? prev.requires_booking
        : findRequiresBooking(itinerary, locationId)) ?? "no";
    const previousBooking = findBookingSummary(itinerary, locationId);
    // Optimistic update — badge switches instantly
    syncLocationSummary(locationId, () => ({ requires_booking: newStatus }));
    try {
      if (newStatus === "yes") {
        // Create or update booking as "pending"
        const result = await api.bookings.upsert(tripId, locationId, {
          status: "pending",
        });
        track("booking_saved", { status: result.status });
        syncLocationSummary(locationId, () => ({
          requires_booking: "yes",
          booking: {
            id: result.id,
            status: result.status,
            booking_time: result.booking_time,
            party_size: result.party_size,
            confirmation_code: result.confirmation_code,
            booked_by_name: result.booked_by_name,
            booking_date_start: result.booking_date_start ?? null,
            booking_date_end: result.booking_date_end ?? null,
            price_amount: result.price_amount ?? null,
            price_currency: result.price_currency ?? null,
          },
        }));
      } else if (newStatus === "yes_done") {
        // Update booking to "confirmed"
        const result = await api.bookings.upsert(tripId, locationId, {
          status: "confirmed",
        });
        track("booking_saved", { status: result.status });
        syncLocationSummary(locationId, () => ({
          requires_booking: "yes_done",
          booking: {
            id: result.id,
            status: result.status,
            booking_time: result.booking_time,
            party_size: result.party_size,
            confirmation_code: result.confirmation_code,
            booked_by_name: result.booked_by_name,
            booking_date_start: result.booking_date_start ?? null,
            booking_date_end: result.booking_date_end ?? null,
            price_amount: result.price_amount ?? null,
            price_currency: result.price_currency ?? null,
          },
        }));
      } else {
        // "no" — the DELETE is idempotent (204 even if no booking row
        // existed) and resets requires_booking atomically, so any rejection
        // is a real failure and falls through to the rollback below.
        await api.bookings.delete(tripId, locationId);
        track("booking_cleared", {
          status: previousBooking?.status ?? undefined,
        });
        syncLocationSummary(locationId, () => ({
          requires_booking: "no",
          booking: undefined,
        }));
      }
      // Update the locations array for the Places tab badge
      patchLocations((locs) =>
        locs.map((loc) =>
          loc.id === locationId ? { ...loc, requires_booking: newStatus } : loc
        )
      );
    } catch (err) {
      // Roll back BOTH the status and the booking summary, then surface the
      // server's reason to the row.
      syncLocationSummary(locationId, () => ({
        requires_booking: previousStatus,
        booking: previousBooking,
      }));
      throw new Error(errorMessage(err, "Failed to update booking status"));
    }
  }

  // Booking details save path used by the itinerary row booking section.
  // Calls the upsert endpoint, then syncs the booking summary into the
  // itinerary tree so the badge/inspector reflect the update immediately.
  async function handleSaveBookingDetails(
    locationId: string,
    data: BookingUpsertPayload
  ) {
    const result = await api.bookings.upsert(
      tripId,
      locationId,
      data as UpsertBookingBody
    );
    track("booking_saved", { status: result.status });
    // Sync the booking summary into the itinerary tree
    syncLocationSummary(locationId, () => ({
      requires_booking: result.status === "confirmed" ? "yes_done" : "yes",
      booking: {
        id: result.id,
        status: result.status,
        booking_time: result.booking_time,
        party_size: result.party_size,
        confirmation_code: result.confirmation_code,
        booked_by_name: result.booked_by_name,
        booking_date_start: result.booking_date_start ?? null,
        booking_date_end: result.booking_date_end ?? null,
        price_amount: result.price_amount ?? null,
        price_currency: result.price_currency ?? null,
      },
    }));
    // Also update the locations array (for the Places tab badge)
    patchLocations((locs) =>
      locs.map((loc) =>
        loc.id === locationId
          ? {
              ...loc,
              requires_booking:
                result.status === "confirmed" ? "yes_done" : "yes",
            }
          : loc
      )
    );
  }

  const editingLocation = editingLocationId
    ? (locations.find((l) => l.id === editingLocationId) ?? null)
    : null;

  const handleCardClick = (locationId: string) => {
    focusSeqRef.current += 1;
    setFocusedLocation({ id: locationId, seq: focusSeqRef.current });
  };

  // Merge the page-level map-popup handlers into the itineraryMutations object
  // so that ItineraryTab's SidebarMap can thread them through to ItineraryDayMap.
  // `handleLocationNoteSave` / `handleLocationDelete` satisfy the two new fields
  // added to `ItineraryMutations` in itinerary-state-types.ts.
  const itineraryMutations = {
    ...itineraryState,
    handleLocationNoteSave: handleMapNoteSave,
    handleLocationDelete: handleMapDelete,
    handleLocationBookingToggle: handleBookingToggle,
    handleSaveBookingDetails,
  };

  return (
    <TripOpenTimerContext.Provider value={openTimer}>
      {notice && (
        <div
          role="alert"
          className="mb-4 flex items-start justify-between gap-3 rounded-md border border-destructive/50 bg-destructive/10 px-4 py-3 text-sm text-destructive"
        >
          <p>
            <span className="font-medium">{notice.lead}</span>{" "}
            <span>{notice.message}</span>
          </p>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="shrink-0 font-medium underline underline-offset-4 hover:no-underline"
          >
            Dismiss
          </button>
        </div>
      )}
      <TripView
        trip={trip}
        tripId={tripId}
        locations={locations}
        placesLoading={locationsStatus === "loading"}
        placesError={
          locationsStatus === "error"
            ? {
                message: locationsError ?? "Failed to load places",
                onRetry: retryLocations,
              }
            : null
        }
        readOnly={false}
        canShare={trip.role !== "editor"}
        userRole={trip.role}
        onBack={() => router.push("/trips")}
        itineraryState={itineraryState}
        itineraryMutations={itineraryMutations}
        addingLocation={addingLocation}
        editingLocation={editingLocation}
        focusedLocation={focusedLocation}
        highlightedLocationId={highlightedLocationId}
        onInlineNameSave={
          trip.role === "editor" ? undefined : handleInlineNameSave
        }
        onDateRangeSave={
          trip.role === "editor" ? undefined : handleDateRangeSave
        }
        onShareClick={
          trip.role === "editor" ? undefined : () => setShareDialogOpen(true)
        }
        onSmartInputSubmit={handleSmartInputSubmit}
        onGoogleSuggestionResolved={handleGoogleSuggestionResolved}
        onPickExistingLocation={handlePickExistingLocation}
        onStartAddingLocation={setAddingLocation}
        onCancelAddingLocation={() => setAddingLocation(null)}
        onLocationAdded={handleLocationAdded}
        onStartEditingLocation={setEditingLocationId}
        onCancelEditingLocation={() => setEditingLocationId(null)}
        onLocationUpdated={handleLocationUpdated}
        onRefreshData={refreshData}
        onPhotoUpload={handlePhotoUpload}
        onPhotoReset={handlePhotoReset}
        onMapPinClick={handlePinClick}
        onCardClick={handleCardClick}
        onMapNoteSave={handleMapNoteSave}
        onMapDelete={handleMapDelete}
        tripMembers={tripMembers}
        renderLocationDeleteTrigger={(loc) => (
          <ConfirmDialog
            trigger={
              <Button
                variant="ghost"
                size="icon"
                className="touch-target h-7 w-7 shrink-0 rounded-full bg-scrim/20 text-scrim-foreground backdrop-blur-sm transition-opacity hover:bg-destructive/80 hover:text-destructive-foreground hover-hover:opacity-0 hover-hover:group-hover:opacity-100 hover-none:opacity-100"
                aria-label="Delete location"
              >
                <Trash2 size={16} />
              </Button>
            }
            title="Delete location?"
            description={`"${loc.name}" will be permanently removed from this trip.`}
            confirmLabel="Delete"
            pendingLabel="Deleting…"
            variant="destructive"
            onConfirm={() => handleDeleteLocation(loc.id)}
          />
        )}
      />

      <ShareTripDialog
        tripId={tripId}
        open={shareDialogOpen}
        onOpenChange={setShareDialogOpen}
        userRole={trip.role}
      />

      {dateChange &&
        (() => {
          const { expectedStart, expectedEnd, newStart, newEnd } = dateChange;

          // Shift is viable when the trip had dates before and every dated
          // day, after shifting, still falls inside the new range.
          const hasOldDates = !!(expectedStart && expectedEnd);
          const offsetDays = hasOldDates
            ? Math.round(
                (new Date(newStart + "T00:00:00").getTime() -
                  new Date(expectedStart + "T00:00:00").getTime()) /
                  86400000
              )
            : 0;
          const canShift =
            hasOldDates &&
            offsetDays !== 0 &&
            itinerary != null &&
            itinerary.days
              .filter((d) => d.date)
              .every((d) => {
                const shifted = new Date(d.date! + "T00:00:00");
                shifted.setDate(shifted.getDate() + offsetDays);
                const iso = format(shifted, "yyyy-MM-dd");
                return iso >= newStart && iso <= newEnd;
              });

          return (
            <DateChangeDialog
              key={dateChange.days.map((d) => d.id).join(",")}
              open
              onClose={handleDateChangeCancel}
              onConfirm={handleDateChangeConfirm}
              orphanedDays={dateChange.days}
              oldStart={expectedStart}
              oldEnd={expectedEnd}
              newStart={newStart}
              newEnd={newEnd}
              canShift={canShift}
              offsetDays={offsetDays}
            />
          );
        })()}
    </TripOpenTimerContext.Provider>
  );
}
