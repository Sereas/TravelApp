import {
  api,
  type ItineraryResponse,
  type Location,
  type Trip,
  type TripMember,
} from "@/lib/api";

/**
 * Starts the four requests the trip page makes on mount at the moment the user
 * clicks a trip card, so they overlap Next's route transition instead of
 * waiting for it. The page consumes each promise once for its INITIAL load;
 * every later refetch goes to the API as usual.
 *
 * In memory only (never persisted). Entries older than `MAX_AGE_MS` are
 * ignored so a stale click can never feed outdated data to a later visit.
 */

const MAX_AGE_MS = 10_000;

interface PrefetchResources {
  trip: Trip;
  locations: Location[];
  members: TripMember[];
  itinerary: ItineraryResponse;
}

export type PrefetchKey = keyof PrefetchResources;

type PrefetchEntry = {
  startedAt: number;
  promises: { [K in PrefetchKey]?: Promise<PrefetchResources[K]> };
};

const entries = new Map<string, PrefetchEntry>();

function start<T>(call: () => Promise<T>): Promise<T> {
  let promise: Promise<T>;
  try {
    promise = call();
  } catch (err) {
    promise = Promise.reject(err);
  }
  // Keeps an unconsumed rejection from becoming an unhandled rejection. The
  // consumer still sees the original rejection on the stored promise.
  promise.catch(() => {});
  return promise;
}

export function prefetchTrip(tripId: string): void {
  // Every click starts fresh requests and replaces any older entry, so an
  // in-flight promise can never predate a newer edit.
  entries.set(tripId, {
    startedAt: Date.now(),
    promises: {
      trip: start(() => api.trips.get(tripId)),
      locations: start(() => api.locations.list(tripId)),
      members: start(() => api.members.listMembers(tripId)),
      itinerary: start(() => api.itinerary.get(tripId)),
    },
  });
}

/** Returns the prefetched promise once (consumes it), or undefined. */
export function takePrefetched<K extends PrefetchKey>(
  tripId: string,
  key: K
): Promise<PrefetchResources[K]> | undefined {
  const entry = entries.get(tripId);
  if (!entry) return undefined;
  if (Date.now() - entry.startedAt >= MAX_AGE_MS) {
    entries.delete(tripId);
    return undefined;
  }
  const promise = entry.promises[key];
  delete entry.promises[key];
  if (Object.keys(entry.promises).length === 0) entries.delete(tripId);
  return promise;
}

export function clearTripPrefetch(): void {
  entries.clear();
}
