import { createClient } from "@/lib/supabase/server";
import { NextResponse } from "next/server";
import { safeInternalPath } from "@/lib/safe-url";

export async function GET(request: Request) {
  const { searchParams, origin } = new URL(request.url);
  const code = searchParams.get("code");
  // Prevent open redirect: only same-origin paths are accepted
  const next = safeInternalPath(searchParams.get("next")) ?? "/trips";

  if (code) {
    const supabase = await createClient();
    const { error } = await supabase.auth.exchangeCodeForSession(code);
    if (!error) {
      return NextResponse.redirect(`${origin}${next}`);
    }
  }

  return NextResponse.redirect(`${origin}/login?error=auth_failed`);
}
