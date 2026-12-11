/**
 * One place-search session (the Add-a-place typeahead): starts with the first
 * query actually sent (or served from cache), ends exactly once on a selection or an
 * abandonment. Pure counters only: never the query text or a place name.
 */

export type PlaceSearchOutcome = "selected" | "abandoned" | "no_results";

export interface PlaceSearchEnded {
  outcome: PlaceSearchOutcome;
  /** Length of the last Google result list (0 when none ever arrived). */
  result_count: number;
  /** 1-based position among the Google results; only for a Google pick. */
  selected_rank?: number;
  /** Network queries sent during the session (cache hits are not counted). */
  query_count: number;
  trip_id?: string;
}

export interface PlaceSearchSession {
  /** Updates the trip id on an open session without ending it. */
  setTripId(id: string | undefined): void;
  /** Idempotent while a session is active. */
  start(): void;
  querySent(): void;
  results(count: number): void;
  /**
   * `lateResultCount`: when the session already ended (blur, then refocus and
   * a pick from the reopened list) a fresh one is opened with that count and
   * `query_count` 0, so the pick is still recorded.
   */
  select(rank?: number, lateResultCount?: number): void;
  /** `no_results` when the last list was empty, else `abandoned`. */
  abandon(): void;
}

export function createPlaceSearchSession(
  emit: (props: PlaceSearchEnded) => void,
  initialTripId?: string
): PlaceSearchSession {
  let tripId = initialTripId;
  let active = false;
  let queryCount = 0;
  let lastCount: number | null = null;

  function end(outcome: PlaceSearchOutcome, rank?: number) {
    if (!active) return;
    const props: PlaceSearchEnded = {
      outcome,
      result_count: lastCount ?? 0,
      query_count: queryCount,
    };
    if (outcome === "selected" && rank !== undefined) {
      props.selected_rank = rank;
    }
    if (tripId) props.trip_id = tripId;
    active = false;
    queryCount = 0;
    lastCount = null;
    try {
      emit(props);
    } catch {
      // analytics must never break the input
    }
  }

  return {
    setTripId(id) {
      tripId = id;
    },
    start() {
      if (active) return;
      active = true;
      queryCount = 0;
      lastCount = null;
    },
    querySent() {
      if (active) queryCount += 1;
    },
    results(count) {
      if (active) lastCount = count;
    },
    select(rank, lateResultCount) {
      if (!active && lateResultCount !== undefined) {
        active = true;
        queryCount = 0;
        lastCount = lateResultCount;
      }
      end("selected", rank);
    },
    abandon() {
      end(lastCount === 0 ? "no_results" : "abandoned");
    },
  };
}
