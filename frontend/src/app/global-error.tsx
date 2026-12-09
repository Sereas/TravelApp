"use client";

import "./globals.css";
import { useEffect, useRef } from "react";
import { LifeBuoy } from "lucide-react";
import { Button } from "@/components/ui/button";
import { captureError } from "@/lib/analytics";

interface GlobalErrorProps {
  error: Error & { digest?: string };
  reset: () => void;
}

/**
 * Last-resort boundary: replaces the root layout when the layout itself
 * throws, so it renders its own <html>/<body> and must not depend on
 * PageShell, the header or any provider.
 *
 * Never render `error.message` or `error.stack` (they can carry user input,
 * tokens or emails). Only the opaque server `digest` is shown.
 */
export default function GlobalError({ error, reset }: GlobalErrorProps) {
  const reported = useRef<Error | null>(null);

  useEffect(() => {
    if (reported.current === error) return;
    reported.current = error;
    captureError(error, {
      source: "global_error_boundary",
      digest: error.digest,
    });
  }, [error]);

  return (
    <html lang="en">
      <body className="bg-background font-sans text-foreground antialiased">
        <main className="flex min-h-[100dvh] items-center justify-center px-4 pb-safe-b pt-safe-t">
          <section
            aria-labelledby="global-error-heading"
            className="flex w-full max-w-sm animate-page-flip flex-col items-center text-center"
          >
            <p className="mb-10 text-lg font-bold tracking-tight">
              <span className="text-foreground">Shtab</span>
              <span className="text-brand">Travel</span>
            </p>
            <div className="mb-6 flex h-14 w-14 items-center justify-center rounded-full bg-brand-muted">
              <LifeBuoy aria-hidden="true" className="h-7 w-7 text-brand" />
            </div>
            <h1
              id="global-error-heading"
              className="text-xl font-semibold tracking-tight text-foreground"
            >
              We hit a snag
            </h1>
            <p className="mt-2 text-sm text-muted-foreground">
              Something went wrong on our side. Please try again in a moment.
            </p>
            <div className="mt-8 flex w-full flex-col gap-2 sm:w-auto sm:flex-row-reverse sm:justify-center">
              <Button type="button" onClick={() => reset()}>
                Try again
              </Button>
              <Button asChild variant="ghost">
                {/* A full page load on purpose: the root layout just crashed,
                    so a client-side transition could reuse the broken tree. */}
                {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
                <a href="/trips">Back to my trips</a>
              </Button>
            </div>
            {error.digest ? (
              <p className="mt-8 text-xs text-muted-foreground">
                Error reference:{" "}
                <span className="select-all font-mono">{error.digest}</span>
              </p>
            ) : null}
          </section>
        </main>
      </body>
    </html>
  );
}
