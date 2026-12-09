import { createClient } from "@/lib/supabase/server";
import { NextResponse } from "next/server";
import { safeInternalPath } from "@/lib/safe-url";

const AUTH_EVENT_COOKIE = "ph_auth_evt";
/** A sign-in within this window of account confirmation counts as the signup. */
const FIRST_SIGN_IN_WINDOW_MS = 60_000;

interface CallbackUser {
  app_metadata?: { provider?: string } | null;
  created_at?: string | null;
  confirmed_at?: string | null;
  last_sign_in_at?: string | null;
}

/** `signup:google | signup:email | login:google | login:email`, or null. */
function authEventFor(user: CallbackUser | undefined): string | null {
  const provider = user?.app_metadata?.provider;
  if (provider !== "google" && provider !== "email") return null;
  const start = Date.parse(user?.confirmed_at ?? user?.created_at ?? "");
  const last = Date.parse(user?.last_sign_in_at ?? "");
  if (Number.isNaN(start) || Number.isNaN(last)) return null;
  const kind =
    Math.abs(last - start) < FIRST_SIGN_IN_WINDOW_MS ? "signup" : "login";
  return `${kind}:${provider}`;
}

export async function GET(request: Request) {
  const { searchParams, origin } = new URL(request.url);
  const code = searchParams.get("code");
  // Prevent open redirect: only same-origin paths are accepted
  const next = safeInternalPath(searchParams.get("next")) ?? "/trips";

  if (code) {
    const supabase = await createClient();
    const { data, error } = await supabase.auth.exchangeCodeForSession(code);
    if (!error) {
      const response = NextResponse.redirect(`${origin}${next}`);
      // Password recovery also arrives here with a code; it is not a login.
      const isRecovery =
        searchParams.get("type") === "recovery" ||
        /^\/auth\/update-password(?:[/?#]|$)/.test(next);
      const authEvent = isRecovery ? null : authEventFor(data?.session?.user);
      if (authEvent) {
        // Read by AnalyticsIdentity, which emits user_signed_up/user_logged_in
        // (posthog-js is not available in this server route).
        response.cookies.set(AUTH_EVENT_COOKIE, authEvent, {
          httpOnly: false,
          secure: process.env.NODE_ENV === "production",
          sameSite: "lax",
          maxAge: 120,
          path: "/",
        });
      }
      return response;
    }
  }

  return NextResponse.redirect(`${origin}/login?error=auth_failed`);
}
