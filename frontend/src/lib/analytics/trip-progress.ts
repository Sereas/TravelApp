import type { ItineraryResponse, Trip, TripMember } from "@/lib/api/types";
import { deriveTripSnapshot, type TripPhase } from "./trip-snapshot";

/**
 * `trip_progress`: the editor's raw counts each time they change. No stage
 * thresholds (seeded, planned, ...) live here; dashboard SQL derives "first
 * time place_count >= N" from these events. No names, dates or free text.
 */
export interface TripProgressProps {
  trip_id: string;
  has_dates: boolean;
  trip_phase: TripPhase;
  place_count: number;
  planned_day_count: number;
  day_count: number;
  route_count: number;
  /** Absent until the members list has loaded. */
  member_count?: number;
}

export function deriveTripProgress(input: {
  trip: Pick<Trip, "id" | "start_date" | "end_date">;
  locations: readonly unknown[];
  itinerary: ItineraryResponse | null | undefined;
  members: readonly TripMember[] | null | undefined;
  role: string | null | undefined;
  today?: Date;
}): TripProgressProps {
  const s = deriveTripSnapshot(input);
  const props: TripProgressProps = {
    trip_id: s.trip_id,
    has_dates: s.has_dates,
    trip_phase: s.trip_phase,
    place_count: s.place_count,
    planned_day_count: s.planned_day_count,
    day_count: input.itinerary?.days.length ?? 0,
    route_count: s.route_count,
  };
  if (s.member_count !== undefined) props.member_count = s.member_count;
  return props;
}

const COUNT_KEYS = [
  "place_count",
  "planned_day_count",
  "day_count",
  "route_count",
] as const;

function changed(a: TripProgressProps, b: TripProgressProps): boolean {
  if (COUNT_KEYS.some((k) => a[k] !== b[k])) return true;
  // Members load last: an unknown count is never a change.
  return (
    a.member_count !== undefined &&
    b.member_count !== undefined &&
    a.member_count !== b.member_count
  );
}

export interface TripProgressTracker {
  /** `null` = data not ready yet; keeps the current baseline untouched. */
  observe(props: TripProgressProps | null): void;
  /** Emits the pending change now (if any). Safe to call repeatedly. */
  flush(): void;
  /** Flushes, then stops: nothing pending survives. */
  dispose(): void;
}

/**
 * Debounced (trailing) change detector. The first observation of a trip is
 * its baseline (initial load never emits). A switch to another trip first
 * flushes the old trip's pending change (with the old trip's data), then
 * baselines the new one, so an event only ever describes the trip it was
 * observed for. `flush`/`dispose` let the caller save the last change when the
 * user leaves within the debounce window.
 */
export function createTripProgressTracker(
  emit: (props: TripProgressProps) => void,
  debounceMs = 2000
): TripProgressTracker {
  let tripId: string | null = null;
  let baseline: TripProgressProps | null = null;
  let latest: TripProgressProps | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;

  function clear() {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  }

  function fire() {
    timer = null;
    if (!baseline || !latest || !changed(baseline, latest)) return;
    const out = latest;
    baseline = out;
    try {
      emit(out);
    } catch {
      // analytics must never break the page
    }
  }

  return {
    observe(props) {
      if (!props) return;
      if (props.trip_id !== tripId || !baseline) {
        fire();
        clear();
        tripId = props.trip_id;
        baseline = props;
        latest = props;
        return;
      }
      if (
        baseline.member_count === undefined &&
        props.member_count !== undefined
      ) {
        baseline = { ...baseline, member_count: props.member_count };
      }
      latest = props;
      clear();
      if (changed(baseline, props)) timer = setTimeout(fire, debounceMs);
    },
    flush() {
      clear();
      fire();
    },
    dispose() {
      clear();
      fire();
    },
  };
}
