"use client";

import { useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ErrorBanner } from "@/components/feedback/ErrorBanner";
import { createBrowserClient } from "@/lib/supabase";
import { safeInternalPath } from "@/lib/safe-url";
import { identifyUser, track } from "@/lib/analytics";
import { GoogleLogo } from "@/components/icons/GoogleLogo";

type AuthMode = "login" | "signup";

export function LoginForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const passwordUpdated = searchParams.get("message") === "password_updated";
  // Only same-origin paths are honoured; anything else falls back to /trips.
  const redirectTo = safeInternalPath(searchParams.get("redirect"));
  const initialTab = searchParams.get("tab");
  const viaInvite = !!redirectTo?.startsWith("/invite/");

  useEffect(() => {
    const supabase = createBrowserClient();
    supabase.auth.getUser().then(({ data: { user } }) => {
      if (user && !passwordUpdated) {
        router.replace(redirectTo || "/trips");
      }
    });
  }, [router, passwordUpdated, redirectTo]);
  const [mode, setMode] = useState<AuthMode>(
    initialTab === "signup" ? "signup" : "login"
  );
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [resetSent, setResetSent] = useState(false);
  const [confirmationSent, setConfirmationSent] = useState(false);

  function switchMode(newMode: AuthMode) {
    setMode(newMode);
    setError(null);
    setResetSent(false);
    setConfirmationSent(false);
    setConfirmPassword("");
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setLoading(true);

    const supabase = createBrowserClient();

    if (mode === "signup") {
      if (password !== confirmPassword) {
        setError("Passwords do not match");
        setLoading(false);
        return;
      }

      track("signup_started", { method: "password", via_invite: viaInvite });
      const callbackUrl = redirectTo
        ? `${window.location.origin}/auth/callback?next=${encodeURIComponent(redirectTo)}`
        : `${window.location.origin}/auth/callback`;
      const { error } = await supabase.auth.signUp({
        email,
        password,
        options: {
          emailRedirectTo: callbackUrl,
        },
      });

      setLoading(false);
      if (error) {
        setError(error.message);
        return;
      }
      setConfirmationSent(true);
      return;
    }

    const { data, error } = await supabase.auth.signInWithPassword({
      email,
      password,
    });

    if (error) {
      // Code only: the message can echo the email address.
      track("login_failed", { method: "password", code: error.code });
      setError(error.message);
      setLoading(false);
      return;
    }

    if (data?.user) identifyUser(data.user);
    track("user_logged_in", { method: "password" });

    router.push(redirectTo || "/trips");
    router.refresh();
  }

  async function handleGoogleLogin() {
    setError(null);
    track("oauth_started", { provider: "google", via_invite: viaInvite });
    const supabase = createBrowserClient();
    const oauthCallback = redirectTo
      ? `${window.location.origin}/auth/callback?next=${encodeURIComponent(redirectTo)}`
      : `${window.location.origin}/auth/callback`;
    const { error } = await supabase.auth.signInWithOAuth({
      provider: "google",
      options: {
        redirectTo: oauthCallback,
        queryParams: {
          prompt: "select_account",
        },
      },
    });

    if (error) {
      setError(error.message);
    }
  }

  async function handleForgotPassword() {
    if (!email) {
      setError("Enter your email address first");
      return;
    }
    setError(null);
    setLoading(true);

    const supabase = createBrowserClient();
    const { error } = await supabase.auth.resetPasswordForEmail(email, {
      redirectTo: `${window.location.origin}/auth/update-password`,
    });

    setLoading(false);
    if (error) {
      setError(error.message);
      return;
    }
    track("password_reset_requested");
    setResetSent(true);
  }

  const isLogin = mode === "login";

  return (
    <div className="flex min-h-[60vh] items-center justify-center px-4">
      <div className="w-full max-w-sm">
        {/* Header */}
        <div className="mb-8 text-center">
          <h1 className="text-3xl font-bold tracking-tight text-foreground">
            {isLogin ? "Welcome back" : "Create an account"}
          </h1>
          <p className="mt-2 text-sm text-muted-foreground">
            {isLogin
              ? "Sign in to plan your next trip"
              : "Sign up to start planning trips"}
          </p>
        </div>

        {/* Banners */}
        {error && <ErrorBanner message={error} />}

        {passwordUpdated && (
          <div className="mb-4 rounded-lg border border-brand/20 bg-brand-muted px-4 py-3 text-sm text-brand-strong">
            Your password has been updated successfully. You can sign in with
            your new password.
          </div>
        )}

        {resetSent && (
          <div className="mb-4 rounded-lg border border-brand/20 bg-brand-muted px-4 py-3 text-sm text-muted-foreground">
            Password reset link sent to <strong>{email}</strong>. Check your
            inbox.
          </div>
        )}

        {confirmationSent && (
          <div className="mb-4 rounded-lg border border-brand/20 bg-brand-muted px-4 py-3 text-sm text-muted-foreground">
            Confirmation email sent to <strong>{email}</strong>. Check your
            inbox and click the link to activate your account.
          </div>
        )}

        {!confirmationSent && (
          <>
            <form onSubmit={handleSubmit} className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor="email" className="text-foreground">
                  Email
                </Label>
                <Input
                  id="email"
                  type="email"
                  placeholder="you@example.com"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  required
                  autoComplete="email"
                  className="rounded-lg bg-card focus-visible:ring-brand"
                />
              </div>

              <div className="space-y-2">
                <Label htmlFor="password" className="text-foreground">
                  Password
                </Label>
                <Input
                  id="password"
                  type="password"
                  placeholder={isLogin ? "••••••••" : "At least 6 characters"}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                  minLength={6}
                  autoComplete={isLogin ? "current-password" : "new-password"}
                  className="rounded-lg bg-card focus-visible:ring-brand"
                />
              </div>

              {!isLogin && (
                <div className="space-y-2">
                  <Label htmlFor="confirm-password" className="text-foreground">
                    Confirm password
                  </Label>
                  <Input
                    id="confirm-password"
                    type="password"
                    placeholder="Re-enter your password"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    required
                    minLength={6}
                    autoComplete="new-password"
                    className="rounded-lg bg-card focus-visible:ring-brand"
                  />
                </div>
              )}

              <button
                type="submit"
                className="w-full cursor-pointer rounded-full bg-primary px-6 py-2.5 text-sm font-semibold text-primary-foreground shadow-sm transition-all duration-200 hover:bg-primary-strong hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50"
                disabled={loading}
              >
                {loading
                  ? isLogin
                    ? "Signing in…"
                    : "Creating account…"
                  : isLogin
                    ? "Sign in"
                    : "Create account"}
              </button>
            </form>

            {isLogin && (
              <div className="mt-4 text-center">
                <button
                  type="button"
                  onClick={handleForgotPassword}
                  className="cursor-pointer text-sm text-muted-foreground underline underline-offset-4 transition-colors duration-150 hover:text-brand"
                >
                  Forgot your password?
                </button>
              </div>
            )}

            <div className="relative my-6">
              <div className="absolute inset-0 flex items-center">
                <span className="w-full border-t border-border" />
              </div>
              <div className="relative flex justify-center text-xs uppercase">
                <span className="bg-background px-2 text-muted-foreground">
                  Or continue with
                </span>
              </div>
            </div>

            <button
              type="button"
              onClick={handleGoogleLogin}
              className="flex w-full cursor-pointer items-center justify-center gap-2 rounded-lg border border-border bg-card px-4 py-2.5 text-sm font-medium text-foreground shadow-sm transition-all duration-200 hover:bg-brand-muted hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2"
            >
              <GoogleLogo className="h-4 w-4" />
              Continue with Google
            </button>
          </>
        )}

        <div className="mt-6 text-center text-sm text-muted-foreground">
          {isLogin ? (
            <>
              Don&apos;t have an account?{" "}
              <button
                type="button"
                onClick={() => switchMode("signup")}
                className="cursor-pointer font-medium text-brand underline underline-offset-4 transition-colors duration-150 hover:text-brand-strong"
              >
                Create one
              </button>
            </>
          ) : (
            <>
              Already have an account?{" "}
              <button
                type="button"
                onClick={() => switchMode("login")}
                className="cursor-pointer font-medium text-brand underline underline-offset-4 transition-colors duration-150 hover:text-brand-strong"
              >
                Sign in
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
