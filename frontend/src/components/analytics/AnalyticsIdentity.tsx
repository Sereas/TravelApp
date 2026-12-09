"use client";

import { useEffect } from "react";
import { createBrowserClient } from "@/lib/supabase";
import { clearTripPrefetch } from "@/features/trip-view/trip-prefetch";
import { identifyUser, resetUser, track } from "@/lib/analytics";

const AUTH_EVENT_COOKIE = "ph_auth_evt";
const AUTH_EVENT_RE = /^(signup|login):(google|email)$/;

/**
 * Reads and deletes the short-lived cookie set by /auth/callback, which
 * finishes OAuth and email confirmation on the server where posthog-js is not
 * available. Holds no personal data.
 */
function consumeAuthEventCookie(): void {
  const match = document.cookie
    .split("; ")
    .find((c) => c.startsWith(`${AUTH_EVENT_COOKIE}=`));
  if (!match) return;
  document.cookie = `${AUTH_EVENT_COOKIE}=; Max-Age=0; Path=/; SameSite=Lax`;
  let value: string;
  try {
    // The server route percent-encodes ":" in the cookie value.
    value = decodeURIComponent(match.slice(AUTH_EVENT_COOKIE.length + 1));
  } catch {
    return;
  }
  const parsed = AUTH_EVENT_RE.exec(value);
  if (!parsed) return;
  const method = parsed[2] as "google" | "email";
  track(parsed[1] === "signup" ? "user_signed_up" : "user_logged_in", {
    method,
  });
}

/**
 * Keeps the PostHog person in sync with the Supabase session. Mounted once in
 * the root layout (UserNav is hidden on /shared/*, so it cannot host this).
 * Resets only on SIGNED_OUT: an absent session on page load is just an
 * anonymous visitor and must keep its anonymous id.
 */
export function AnalyticsIdentity() {
  useEffect(() => {
    const supabase = createBrowserClient();
    let lastUserId: string | null = null;
    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === "SIGNED_OUT") {
        resetUser();
        clearTripPrefetch();
        lastUserId = null;
        return;
      }
      if (session?.user) {
        // A different account must never see the previous one's prefetch.
        if (lastUserId && lastUserId !== session.user.id) clearTripPrefetch();
        lastUserId = session.user.id;
        identifyUser(session.user);
        consumeAuthEventCookie();
      }
    });
    return () => subscription.unsubscribe();
  }, []);

  return null;
}
