"use client";

import { createContext, useCallback, useContext } from "react";
import { afterPaint, type TripOpenTimer } from "./trip-open-timer";

/**
 * Provided only by the authenticated trip page. Without a provider (shared
 * view, tests) every hook below is a no-op, so nothing is ever measured there.
 */
export const TripOpenTimerContext = createContext<TripOpenTimer | null>(null);

/** Stable callback that marks `map_ready` after the next paint, or undefined. */
export function useTripOpenMapLoad(): (() => void) | undefined {
  const timer = useContext(TripOpenTimerContext);
  const cb = useCallback(() => {
    if (timer) afterPaint(() => timer.mark("map_ready"));
  }, [timer]);
  return timer ? cb : undefined;
}
