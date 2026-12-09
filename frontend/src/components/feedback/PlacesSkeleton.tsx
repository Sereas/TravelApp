import { cn } from "@/lib/utils";

export interface PlacesSkeletonProps {
  className?: string;
  /**
   * Reserve room for the smart search bar that sits above the toolbar in edit
   * mode. Pass `false` where the real Places area would not render it.
   */
  withSearch?: boolean;
}

/** Loads that finish sooner than this never show the placeholder. */
const REVEAL_DELAY_MS = 150;

/** Inactive schedule tabs are plain text; the first one is the active pill. */
const TAB_WIDTHS = ["w-6", "w-16", "w-[4.5rem]", "w-20"] as const;

/**
 * Cards shown per breakpoint: 2 (one column), 4 (two), 6 (three) — always
 * two rows, so the area is calm and roughly as tall as a typical trip.
 */
const CARD_VISIBILITY = [
  "",
  "",
  "hidden sm:block",
  "hidden sm:block",
  "hidden lg:block",
  "hidden lg:block",
] as const;

/**
 * Placeholder for the Places area while the trip's locations load.
 *
 * Mirrors the real layout in `TripView` (search bar, filter toolbar,
 * `LocationsGrid` cards, sticky sidebar map on desktop) so the hand-off to
 * real content does not shift anything. It fades in after a short delay, so
 * a fast or prefetched load swaps straight to content without a grey flash;
 * the space is reserved from the first frame either way.
 *
 * Contract (relied on by tests and assistive tech): one wrapper with
 * `role="status"`, `aria-busy="true"` and the accessible name
 * "Loading places"; every child is decorative (`aria-hidden`).
 */
export function PlacesSkeleton({
  className,
  withSearch = true,
}: PlacesSkeletonProps) {
  return (
    <div
      role="status"
      aria-busy="true"
      aria-label="Loading places"
      // `animate-page-flip` fills backwards, so the delay keeps it invisible
      // (space still reserved) and it drops its animation under reduced motion.
      className={cn(
        "grid gap-6 animate-page-flip lg:grid-cols-trip-places",
        className
      )}
      style={{ animationDelay: `${REVEAL_DELAY_MS}ms` }}
    >
      {/* Left column — mirrors SmartLocationInput + LocationsFilterToolbar + LocationsGrid */}
      <div
        aria-hidden="true"
        data-testid="places-skeleton-main"
        className="min-w-0 animate-pulse motion-reduce:animate-none"
      >
        {withSearch && (
          <div
            data-testid="places-skeleton-search"
            className="mb-6 h-[3.25rem] rounded-2xl border-2 border-primary/15 bg-primary/[0.03]"
          />
        )}

        <div className="mb-4 space-y-3">
          <div className="flex items-center gap-2">
            <div className="flex min-w-0 items-center gap-1 overflow-hidden">
              {TAB_WIDTHS.map((w, i) => (
                <div
                  key={w}
                  className={cn(
                    "flex h-8 shrink-0 items-center rounded-full px-3",
                    i === 0 && "bg-muted"
                  )}
                >
                  <div
                    className={cn(
                      "h-2.5 rounded-full",
                      i === 0 ? "bg-muted-foreground/15" : "bg-muted",
                      w
                    )}
                  />
                </div>
              ))}
            </div>
            <div className="ml-auto h-2.5 w-24 shrink-0 rounded-full bg-muted" />
          </div>
          <div className="flex items-center gap-1.5">
            {/* Mobile-only "Map" pill */}
            <div className="h-7 w-16 rounded-full border border-border lg:hidden" />
            <div className="h-7 w-[4.5rem] rounded-full border border-border" />
            <div className="h-7 w-24 rounded-full border border-border" />
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {CARD_VISIBILITY.map((visibility, i) => (
            <div
              // Static list; index is the identity.
              key={i}
              data-testid="places-skeleton-card"
              className={cn(
                "overflow-hidden rounded-xl border border-border bg-card",
                visibility
              )}
            >
              <div className="aspect-[16/10] w-full bg-muted" />
              <div className="min-h-[140px] px-3.5 pb-3 pt-3">
                <div className="mt-1 h-3.5 w-3/5 rounded-full bg-muted" />
                <div className="mt-2.5 h-2.5 w-1/3 rounded-full bg-muted" />
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Right column — same sticky column classes as the real sidebar map */}
      <div
        aria-hidden="true"
        data-testid="places-skeleton-map"
        className="hidden animate-pulse motion-reduce:animate-none lg:sticky lg:top-[6.75rem] lg:flex lg:max-h-[calc(100vh-8rem)] lg:flex-col lg:overflow-hidden lg:pb-2"
      >
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-2xl border border-border bg-card">
          <div className="flex shrink-0 items-center gap-2 px-4 py-3.5">
            <div className="h-3 w-3 rounded-full bg-muted" />
            <div className="h-2.5 w-10 rounded-full bg-muted" />
          </div>
          <div className="min-h-0 flex-1 bg-muted" />
        </div>
      </div>
    </div>
  );
}
