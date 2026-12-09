"use client";

import { useEffect, useRef } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { MapPinOff } from "lucide-react";
import { Button } from "@/components/ui/button";
import { notFoundPath, track } from "@/lib/analytics";

/** Root 404 page. Renders inside the root layout (header stays visible). */
export default function NotFound() {
  const pathname = usePathname() ?? "";
  // One event per path, even under StrictMode's double effect run.
  const trackedPath = useRef<string | null>(null);

  useEffect(() => {
    if (trackedPath.current === pathname) return;
    trackedPath.current = pathname;
    track("page_not_found", { path: notFoundPath(pathname) });
  }, [pathname]);

  return (
    // Fill the area under the sticky header (h-14 + notch) minus <main>'s
    // vertical padding, so the message sits at the optical centre.
    <div className="flex min-h-[calc(100dvh-3.5rem-var(--safe-top)-4rem)] items-center justify-center pb-safe-b">
      <section
        aria-labelledby="not-found-heading"
        className="flex w-full max-w-sm animate-page-flip flex-col items-center text-center"
      >
        <div className="mb-6 flex h-14 w-14 items-center justify-center rounded-full bg-brand-muted">
          <MapPinOff aria-hidden="true" className="h-7 w-7 text-brand" />
        </div>
        <h1
          id="not-found-heading"
          className="text-xl font-semibold tracking-tight text-foreground"
        >
          Page not found
        </h1>
        <p className="mt-2 text-sm text-muted-foreground">
          This page doesn&apos;t exist, or the link has moved or expired.
        </p>
        <div className="mt-8 flex w-full flex-col sm:w-auto">
          <Button asChild>
            <Link href="/trips">Back to my trips</Link>
          </Button>
        </div>
      </section>
    </div>
  );
}
