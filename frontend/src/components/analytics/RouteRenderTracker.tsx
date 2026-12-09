"use client";

import { useEffect, useRef } from "react";
import { usePathname } from "next/navigation";
import { noteRouteRendered } from "@/lib/analytics/trip-open-timer";

/**
 * Tells the trip-open timer that this document has already moved off its
 * first route, so a trip page reached by client navigation (login redirect,
 * invite accept, create trip, ...) is "soft", not "hard". The first pathname is
 * skipped: a trip page that IS the first route must stay "hard". Mounted
 * before the page content, so its effect runs before the page's effects.
 */
export function RouteRenderTracker() {
  const pathname = usePathname();
  const first = useRef(pathname);
  useEffect(() => {
    if (pathname !== first.current) noteRouteRendered();
  }, [pathname]);
  return null;
}
