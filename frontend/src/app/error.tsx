"use client";

import { useEffect, useRef } from "react";
import Link from "next/link";
import { LifeBuoy } from "lucide-react";
import { Button } from "@/components/ui/button";
import { captureError } from "@/lib/analytics";

interface ErrorPageProps {
  error: Error & { digest?: string };
  reset: () => void;
}

/**
 * Segment error boundary. Renders inside the root layout, so the site header
 * stays visible and the user keeps their bearings.
 *
 * Never render `error.message` or `error.stack`: in production they can carry
 * user input, tokens or emails. Only the opaque server `digest` is shown, as a
 * reference the user can quote when reporting the problem.
 */
export default function ErrorPage({ error, reset }: ErrorPageProps) {
  // Guards against StrictMode's double effect run reporting the same error
  // twice; a new error object (after a failed retry) is reported again.
  const reported = useRef<Error | null>(null);

  useEffect(() => {
    if (reported.current === error) return;
    reported.current = error;
    captureError(error, { source: "error_boundary", digest: error.digest });
  }, [error]);

  return (
    // Fill the area under the sticky header (h-14 + notch) minus <main>'s
    // vertical padding, so the message sits at the optical centre.
    <div className="flex min-h-[calc(100dvh-3.5rem-var(--safe-top)-4rem)] items-center justify-center pb-safe-b">
      <section
        aria-labelledby="error-heading"
        className="flex w-full max-w-sm animate-page-flip flex-col items-center text-center"
      >
        <div className="mb-6 flex h-14 w-14 items-center justify-center rounded-full bg-brand-muted">
          <LifeBuoy aria-hidden="true" className="h-7 w-7 text-brand" />
        </div>
        <h1
          id="error-heading"
          className="text-xl font-semibold tracking-tight text-foreground"
        >
          This page hit a snag
        </h1>
        <p className="mt-2 text-sm text-muted-foreground">
          Something went wrong on our side. Please try again in a moment.
        </p>
        <div className="mt-8 flex w-full flex-col gap-2 sm:w-auto sm:flex-row-reverse sm:justify-center">
          <Button type="button" onClick={() => reset()}>
            Try again
          </Button>
          <Button asChild variant="ghost">
            <Link href="/trips">Back to my trips</Link>
          </Button>
        </div>
        {error.digest ? (
          <p className="mt-8 text-xs text-muted-foreground">
            Error reference:{" "}
            <span className="select-all font-mono">{error.digest}</span>
          </p>
        ) : null}
      </section>
    </div>
  );
}
