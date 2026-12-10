import type {
  ItineraryDay,
  ItineraryOption,
  ItineraryResponse,
  Trip,
  TripMember,
} from "@/lib/api/types";

/**
 * Pure, coarse description of a trip's state for analytics. Raw counts plus
 * bucketed phase only: stage thresholds (seeded, planned, ...) are computed
 * later in dashboard SQL. No names, notes, cities, exact dates or durations.
 */

export type TripPhase = "undated" | "before" | "during" | "after";
export type DaysToStartBucket = "0-7" | "8-30" | "31-90" | "90+";
export type DurationBucket = "1" | "2-3" | "4-7" | "8-14" | "15+";
export type SnapshotRole = "owner" | "editor";

export interface TripSnapshot {
  trip_id: string;
  role?: SnapshotRole;
  has_dates: boolean;
  trip_phase: TripPhase;
  days_to_start?: DaysToStartBucket;
  place_count: number;
  planned_day_count: number;
  route_count: number;
  member_count?: number;
}

const DATE_PART = /^(\d{4})-(\d{2})-(\d{2})/;

/** `YYYY-MM-DD` -> whole calendar-day number (timezone independent). */
function dayNumber(value: string | null | undefined): number | null {
  if (!value) return null;
  const m = DATE_PART.exec(value);
  if (!m) return null;
  const ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return Number.isNaN(ms) ? null : Math.round(ms / 86_400_000);
}

/** The viewer's local calendar date as a day number. */
function todayNumber(today: Date): number {
  return Math.round(
    Date.UTC(today.getFullYear(), today.getMonth(), today.getDate()) /
      86_400_000
  );
}

export function tripPhase(
  startDate: string | null | undefined,
  endDate: string | null | undefined,
  today: Date
): TripPhase {
  const start = dayNumber(startDate);
  if (start === null) return "undated";
  const parsedEnd = dayNumber(endDate);
  const end = parsedEnd === null || parsedEnd < start ? start : parsedEnd;
  const now = todayNumber(today);
  if (now < start) return "before";
  if (now <= end) return "during";
  return "after";
}

export function daysToStartBucket(
  startDate: string | null | undefined,
  today: Date
): DaysToStartBucket | undefined {
  const start = dayNumber(startDate);
  if (start === null) return undefined;
  const diff = start - todayNumber(today);
  if (diff <= 0) return undefined;
  if (diff <= 7) return "0-7";
  if (diff <= 30) return "8-30";
  if (diff <= 90) return "31-90";
  return "90+";
}

export function durationBucket(days: number): DurationBucket {
  if (days <= 1) return "1";
  if (days <= 3) return "2-3";
  if (days <= 7) return "4-7";
  if (days <= 14) return "8-14";
  return "15+";
}

function activeOption(day: ItineraryDay): ItineraryOption | undefined {
  return (
    day.options?.find((o) => o.id === day.active_option_id) ??
    day.options?.find((o) => o.option_index === 1)
  );
}

function isRole(role: string | null | undefined): role is SnapshotRole {
  return role === "owner" || role === "editor";
}

export function deriveTripSnapshot(input: {
  trip: Pick<Trip, "id" | "start_date" | "end_date">;
  locations: readonly unknown[];
  itinerary: ItineraryResponse | null | undefined;
  members: readonly TripMember[] | null | undefined;
  role: string | null | undefined;
  today?: Date;
}): TripSnapshot {
  const { trip, locations, itinerary, members, role } = input;
  const today = input.today ?? new Date();

  let planned = 0;
  let routes = 0;
  for (const day of itinerary?.days ?? []) {
    const option = activeOption(day);
    if (!option) continue;
    if ((option.locations?.length ?? 0) >= 1) planned += 1;
    routes += (option.routes ?? []).filter(
      (r) => (r.option_location_ids?.length ?? 0) >= 2
    ).length;
  }

  const phase = tripPhase(trip.start_date, trip.end_date, today);
  const snapshot: TripSnapshot = {
    trip_id: trip.id,
    has_dates: dayNumber(trip.start_date) !== null,
    trip_phase: phase,
    place_count: locations.length,
    planned_day_count: planned,
    route_count: routes,
  };
  if (isRole(role)) snapshot.role = role;
  if (phase === "before") {
    const bucket = daysToStartBucket(trip.start_date, today);
    if (bucket) snapshot.days_to_start = bucket;
  }
  if (members && members.length > 0) snapshot.member_count = members.length;
  return snapshot;
}
