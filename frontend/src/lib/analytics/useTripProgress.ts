"use client";

import { useEffect, useRef } from "react";
import { track } from "./index";
import {
  createTripProgressTracker,
  type TripProgressProps,
  type TripProgressTracker,
} from "./trip-progress";

/**
 * Feeds the editor's current progress props (or `null` while data is still
 * loading / belongs to another trip) into a debounced change tracker that
 * emits `trip_progress`. Editor views only: never mount it for shared trips.
 */
export function useTripProgress(props: TripProgressProps | null): void {
  const trackerRef = useRef<TripProgressTracker | null>(null);

  useEffect(() => {
    const tracker = createTripProgressTracker((p) => track("trip_progress", p));
    trackerRef.current = tracker;
    return () => {
      tracker.dispose();
      trackerRef.current = null;
    };
  }, []);

  // Leaving within the debounce window must not lose the last change: flush
  // when the tab is hidden or the page is being unloaded (unmount flushes via
  // dispose above). `visibilitychange` (hidden) is the path that delivers:
  // it fires before `pagehide`, so the event is queued before posthog-js
  // beacons its batch queue on unload. A capture made in `pagehide` lands
  // after that beacon and is lost; the listener is only a harmless fallback.
  useEffect(() => {
    const flush = () => trackerRef.current?.flush();
    const onVisibility = () => {
      if (document.visibilityState === "hidden") flush();
    };
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("pagehide", flush);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);

  // Props are rebuilt each render; the counts are what matter, so key on them.
  const key = props ? JSON.stringify(props) : null;
  useEffect(() => {
    trackerRef.current?.observe(
      key ? (JSON.parse(key) as TripProgressProps) : null
    );
  }, [key]);
}
