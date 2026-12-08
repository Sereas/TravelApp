/**
 * Pure itinerary mutation helpers.
 *
 * These are zero-React, zero-async, zero-side-effect reducer functions.
 * Each accepts an ItineraryResponse + identifiers + an updater function,
 * and returns a new ItineraryResponse without mutating the input.
 *
 * Unchanged day / option / location references are preserved so downstream
 * memoization (useMemo, React.memo) can skip reconciliation work.
 */

import type {
  ItineraryDay,
  ItineraryOption,
  ItineraryOptionLocation,
  ItineraryResponse,
  Location,
  LocationSummary,
} from "@/lib/api";
import {
  TIME_PERIODS,
  getVisualOrder,
  normalizeTimePeriod,
  type TimePeriod,
} from "@/lib/itinerary-derived";

/**
 * Return a new itinerary where the day matching `dayId` has been replaced by
 * `updater(day)`. All other days keep the same object reference.
 * If `dayId` is not found the input is returned unchanged.
 */
export function mutateDay(
  itinerary: ItineraryResponse,
  dayId: string,
  updater: (day: ItineraryDay) => ItineraryDay
): ItineraryResponse {
  return {
    ...itinerary,
    days: itinerary.days.map((day) => (day.id === dayId ? updater(day) : day)),
  };
}

/**
 * Return a new itinerary where the option matching `optionId` inside the day
 * matching `dayId` has been replaced by `updater(option)`.
 * Unchanged days and options keep the same object reference.
 * If either id is not found the input is returned unchanged.
 */
export function mutateOption(
  itinerary: ItineraryResponse,
  dayId: string,
  optionId: string,
  updater: (option: ItineraryOption) => ItineraryOption
): ItineraryResponse {
  return mutateDay(itinerary, dayId, (day) => ({
    ...day,
    options: day.options.map((option) =>
      option.id === optionId ? updater(option) : option
    ),
  }));
}

/**
 * Return a new itinerary where the option-location matching `olId` inside
 * `optionId` / `dayId` has been replaced by `updater(ol)`.
 * Unchanged references are preserved throughout.
 * If any id is not found the input is returned unchanged.
 */
export function mutateOptionLocation(
  itinerary: ItineraryResponse,
  dayId: string,
  optionId: string,
  olId: string,
  updater: (ol: ItineraryOptionLocation) => ItineraryOptionLocation
): ItineraryResponse {
  return mutateOption(itinerary, dayId, optionId, (option) => ({
    ...option,
    locations: option.locations.map((ol) =>
      ol.id === olId ? updater(ol) : ol
    ),
  }));
}

/**
 * Return a new itinerary with the option-location `olId` removed from the
 * option `optionId` in day `dayId`.
 * If any id is not found the input is returned unchanged (no-op, no throw).
 */
export function removeOptionLocation(
  itinerary: ItineraryResponse,
  dayId: string,
  optionId: string,
  olId: string
): ItineraryResponse {
  return mutateOption(itinerary, dayId, optionId, (option) => ({
    ...option,
    locations: option.locations.filter((ol) => ol.id !== olId),
  }));
}

/**
 * Return a new itinerary with `ol` appended to the locations of the option
 * `optionId` in day `dayId`.
 * If either `dayId` or `optionId` is not found the input is returned
 * unchanged (no-op, no throw).
 */
export function addOptionLocation(
  itinerary: ItineraryResponse,
  dayId: string,
  optionId: string,
  ol: ItineraryOptionLocation
): ItineraryResponse {
  return mutateOption(itinerary, dayId, optionId, (option) => ({
    ...option,
    locations: [...option.locations, ol],
  }));
}

/**
 * Build a `LocationSummary` from a full `Location` object.
 * Used when building optimistic option-location entries for the itinerary tree.
 */
export function locationSummaryFromLocation(loc: Location): LocationSummary {
  return {
    id: loc.id,
    name: loc.name,
    city: loc.city,
    address: loc.address,
    google_link: loc.google_link,
    category: loc.category,
    note: loc.note,
    working_hours: loc.working_hours,
    useful_link: loc.useful_link,
    requires_booking: loc.requires_booking,
    latitude: loc.latitude,
    longitude: loc.longitude,
    image_url: loc.image_url,
    user_image_url: loc.user_image_url,
    user_image_crop: loc.user_image_crop,
    attribution_name: loc.attribution_name,
    attribution_uri: loc.attribution_uri,
  };
}

/**
 * Build a placeholder `LocationSummary` for an optimistic entry where the full
 * location data isn't available yet.
 */
export function locationSummaryPlaceholder(
  locationId: string
): LocationSummary {
  return {
    id: locationId,
    name: "Loading...",
    city: null,
    address: null,
    google_link: null,
    category: null,
    note: null,
    working_hours: null,
    useful_link: null,
    requires_booking: null,
    latitude: null,
    longitude: null,
    image_url: null,
    user_image_url: null,
    user_image_crop: null,
    attribution_name: null,
    attribution_uri: null,
  };
}

// ---------------------------------------------------------------------------
// Moving a stop (keyboard / menu / drag all funnel through here)
// ---------------------------------------------------------------------------

/** Where to put a stop: into `toPeriod`, before `beforeOlId` or at the end. */
export interface MoveTarget {
  toPeriod: TimePeriod;
  beforeOlId: string | "end";
}

export interface MoveResult {
  /** Every option-location id in the new canonical (visual) order. */
  olIds: string[];
  /** Only rows whose period changed. */
  timePeriods: Record<string, TimePeriod>;
  toPeriod: TimePeriod;
  /** 1-based position of the moved stop inside `toPeriod`. */
  position: number;
  /** Number of stops in `toPeriod` after the move. */
  periodCount: number;
}

/**
 * Pure move. Returns `null` when the move is impossible or would change
 * nothing (unknown ids, anchor outside the target period, same place).
 */
export function moveOptionLocation(
  option: Pick<ItineraryOption, "locations">,
  olId: string,
  target: MoveTarget
): MoveResult | null {
  const visual = getVisualOrder(option);
  const moving = visual.find((ol) => ol.id === olId);
  if (!moving) return null;
  if (target.beforeOlId === olId) return null;

  const byPeriod = new Map<TimePeriod, string[]>(
    TIME_PERIODS.map((p) => [p, []])
  );
  for (const ol of visual) {
    if (ol.id === olId) continue;
    byPeriod.get(normalizeTimePeriod(ol.time_period))!.push(ol.id);
  }

  const targetList = byPeriod.get(target.toPeriod)!;
  const insertAt =
    target.beforeOlId === "end"
      ? targetList.length
      : targetList.indexOf(target.beforeOlId);
  if (insertAt < 0) return null;
  targetList.splice(insertAt, 0, olId);

  const olIds = TIME_PERIODS.flatMap((p) => byPeriod.get(p)!);
  const fromPeriod = normalizeTimePeriod(moving.time_period);
  const unchanged =
    fromPeriod === target.toPeriod &&
    olIds.every((id, i) => id === visual[i].id);
  if (unchanged) return null;

  return {
    olIds,
    timePeriods:
      fromPeriod === target.toPeriod ? {} : { [olId]: target.toPeriod },
    toPeriod: target.toPeriod,
    position: insertAt + 1,
    periodCount: targetList.length,
  };
}

/** The intents a row's reorder menu / Alt+Arrow shortcut can express. */
export type RowMove = "earlier" | "later" | { toPeriod: TimePeriod };

/**
 * Translate a row-level intent into a `MoveTarget`. `earlier`/`later` stay
 * inside the stop's current period; `null` at the boundary (nothing to do).
 */
export function resolveRowMove(
  option: Pick<ItineraryOption, "locations">,
  olId: string,
  move: RowMove
): MoveTarget | null {
  const visual = getVisualOrder(option);
  const me = visual.find((ol) => ol.id === olId);
  if (!me) return null;
  const period = normalizeTimePeriod(me.time_period);

  if (typeof move === "object") {
    return move.toPeriod === period
      ? null
      : { toPeriod: move.toPeriod, beforeOlId: "end" };
  }

  const siblings = visual.filter(
    (ol) => normalizeTimePeriod(ol.time_period) === period
  );
  const i = siblings.findIndex((ol) => ol.id === olId);
  if (move === "earlier") {
    return i > 0 ? { toPeriod: period, beforeOlId: siblings[i - 1].id } : null;
  }
  if (i >= siblings.length - 1) return null;
  return {
    toPeriod: period,
    beforeOlId: siblings[i + 2]?.id ?? "end",
  };
}
