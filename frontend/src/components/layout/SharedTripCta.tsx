"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { ArrowRight } from "lucide-react";
import { track } from "@/lib/analytics";

/**
 * "Plan your own trip" — the one way in for people who open a public shared
 * trip. Sits in the site header's right slot, which is empty on
 * `/shared/*` (UserNav hides there), so the trip body stays rendered by
 * `TripView` alone. Signed-in visitors are sent on to their trips when
 * `/login` loads: by `updateSession()` (lib/supabase/middleware.ts) and, as a
 * fallback, client-side by `LoginForm`. The proxy itself skips `/shared/*`.
 */
export function SharedTripCta() {
  const pathname = usePathname();
  if (!pathname?.startsWith("/shared/")) return null;

  return (
    <Link
      href="/login?tab=signup"
      onClick={() => track("shared_trip_cta_clicked")}
      className="touch-target inline-flex items-center gap-1.5 rounded-full border border-input px-3 py-1.5 text-xs font-medium text-foreground transition-colors hover:border-primary/40 hover:bg-primary/[0.04] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
    >
      Plan your own trip
      <ArrowRight size={13} className="text-muted-foreground" />
    </Link>
  );
}
