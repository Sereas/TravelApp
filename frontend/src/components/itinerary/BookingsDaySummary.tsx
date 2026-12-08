"use client";

import { useMemo } from "react";
import { cn } from "@/lib/utils";
import {
  computeDayBookingTotals,
  isContinuingStay,
} from "@/lib/booking-totals";
import { Ticket, Check, Clock, X, BedDouble } from "lucide-react";

/* ------------------------------------------------------------------ */
/*  Types                                                              */
/* ------------------------------------------------------------------ */

export interface BookingSummaryEntry {
  locationName: string;
  status: string;
  booking_time: string | null;
  confirmation_code: string | null;
  price_amount: number | null;
  price_currency: string | null;
  category: string | null;
  booking_date_start: string | null;
  booking_date_end: string | null;
}

export interface BookingsDaySummaryProps {
  bookings: BookingSummaryEntry[];
  /** The date of the current day (ISO string, e.g. "2026-06-15") */
  dayDate: string | null;
}

/* ------------------------------------------------------------------ */
/*  Helpers                                                            */
/* ------------------------------------------------------------------ */

function formatBookingTime(value: string | null): string {
  if (!value) return "\u2014";
  // PostgreSQL time type returns "HH:MM:SS" or "HH:MM"
  const match = value.match(/^(\d{2}):(\d{2})/);
  if (match) {
    const h = parseInt(match[1], 10);
    const m = match[2];
    const ampm = h >= 12 ? "PM" : "AM";
    const h12 = h === 0 ? 12 : h > 12 ? h - 12 : h;
    return `${h12}:${m} ${ampm}`;
  }
  // Legacy ISO fallback
  try {
    const date = new Date(value);
    return date.toLocaleTimeString(undefined, {
      hour: "numeric",
      minute: "2-digit",
    });
  } catch {
    return value;
  }
}

function formatPrice(amount: number, currency: string | null): string {
  const cur = currency ?? "EUR";
  try {
    return new Intl.NumberFormat(undefined, {
      style: "currency",
      currency: cur,
      minimumFractionDigits: 0,
      maximumFractionDigits: 2,
    }).format(amount);
  } catch {
    return `${amount} ${cur}`;
  }
}

function statusIcon(status: string) {
  switch (status) {
    case "confirmed":
      return <Check size={11} className="shrink-0 text-booking-done-text" />;
    case "pending":
      return <Clock size={11} className="shrink-0 text-booking-pending-text" />;
    case "cancelled":
      return <X size={11} className="shrink-0 text-muted-foreground/60" />;
    default:
      return <Clock size={11} className="shrink-0 text-muted-foreground/40" />;
  }
}

/** Determine the accommodation context for the current day. */
type AccommodationContext = "check-in" | "check-out" | "staying" | null;

function getAccommodationContext(
  entry: BookingSummaryEntry,
  dayDate: string | null
): AccommodationContext {
  if (entry.category !== "Accommodation") return null;
  if (!dayDate || !entry.booking_date_start) return null;

  const start = entry.booking_date_start;
  const end = entry.booking_date_end;

  if (end && dayDate === end) return "check-out";
  if (dayDate === start) return "check-in";
  if (end && dayDate > start && dayDate < end) return "staying";

  return null;
}

function accommodationLabel(context: AccommodationContext): string | null {
  switch (context) {
    case "check-in":
      return "Check-in";
    case "check-out":
      return "Check-out";
    case "staying":
      return "Staying";
    default:
      return null;
  }
}

/** Sort priority for accommodation context: check-out first (morning), check-in last (evening) */
function accommodationSortOrder(context: AccommodationContext): number {
  switch (context) {
    case "check-out":
      return 0; // Morning — first in the day
    case "staying":
      return 1;
    default:
      return 99; // Non-accommodation or check-in at evening
  }
}

function isAccommodation(entry: BookingSummaryEntry): boolean {
  return entry.category === "Accommodation";
}

/* ------------------------------------------------------------------ */
/*  Component                                                          */
/* ------------------------------------------------------------------ */

export function BookingsDaySummary({
  bookings,
  dayDate,
}: BookingsDaySummaryProps) {
  const sorted = useMemo(() => {
    return [...bookings].sort((a, b) => {
      const aIsAccom = isAccommodation(a);
      const bIsAccom = isAccommodation(b);
      const aCtx = getAccommodationContext(a, dayDate);
      const bCtx = getAccommodationContext(b, dayDate);

      // Check-out accommodations go first (morning)
      if (aCtx === "check-out" && bCtx !== "check-out") return -1;
      if (bCtx === "check-out" && aCtx !== "check-out") return 1;

      // Check-in accommodations go last (evening)
      if (aCtx === "check-in" && !bIsAccom) return 1;
      if (bCtx === "check-in" && !aIsAccom) return -1;

      // Both are accommodations — sort by context
      if (aIsAccom && bIsAccom) {
        const diff =
          accommodationSortOrder(aCtx) - accommodationSortOrder(bCtx);
        if (diff !== 0) return diff;
      }

      // Regular bookings: sort by time (nulls last), then alphabetically
      if (a.booking_time && b.booking_time)
        return a.booking_time.localeCompare(b.booking_time);
      if (a.booking_time) return -1;
      if (b.booking_time) return 1;
      return a.locationName.localeCompare(b.locationName);
    });
  }, [bookings, dayDate]);

  // Cancelled excluded; confirmed/pending split per currency; multi-night
  // stays priced on check-in only (see lib/booking-totals).
  const totals = useMemo(
    () => computeDayBookingTotals(bookings, dayDate),
    [bookings, dayDate]
  );

  if (bookings.length === 0) return null;

  const { confirmedCount, activeCount, cancelledCount } = totals;

  return (
    <div className="border-t border-border/50 pt-2">
      {/* Section header — single line with label + summary */}
      <div className="mb-1.5 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Ticket size={12} className="text-muted-foreground" />
          <span className="text-xs font-bold uppercase tracking-widest text-muted-foreground">
            Bookings
          </span>
        </div>
        {/* Summary: confirmed count with a single status icon, no duplicate Ticket */}
        <div className="flex items-center gap-1 text-xs text-muted-foreground">
          {activeCount > 0 && (
            <>
              {confirmedCount === activeCount ? (
                <Check size={11} className="text-booking-done-text" />
              ) : (
                <Clock size={11} className="text-booking-pending-text" />
              )}
              <span>
                <span className="font-semibold text-foreground">
                  {confirmedCount}
                </span>
                /{activeCount} confirmed
              </span>
            </>
          )}
          {cancelledCount > 0 && (
            <span>
              {activeCount > 0 && "\u00B7 "}
              {cancelledCount} cancelled
            </span>
          )}
        </div>
      </div>

      {/* Booking rows */}
      <div className="space-y-0.5">
        {sorted.map((entry, idx) => {
          const accomCtx = getAccommodationContext(entry, dayDate);
          const accomLabel = accommodationLabel(accomCtx);
          const entryIsAccom = isAccommodation(entry);
          const continuing = isContinuingStay(entry, dayDate);

          return (
            <div
              key={`${entry.locationName}-${entry.booking_date_start ?? idx}`}
              className={cn(
                "flex items-center gap-2 rounded-md px-1.5 py-1 text-xs",
                entry.status === "cancelled" && "opacity-50"
              )}
            >
              {/* Icon: BedDouble for accommodation, status icon for others */}
              {entryIsAccom ? (
                <BedDouble
                  size={11}
                  className={cn(
                    "shrink-0",
                    accomCtx === "check-out"
                      ? "text-muted-foreground/60"
                      : "text-primary/60"
                  )}
                />
              ) : (
                statusIcon(entry.status)
              )}

              {/* Location name + accommodation label */}
              <span
                className={cn(
                  "min-w-0 flex-1 truncate",
                  entry.status === "cancelled"
                    ? "text-muted-foreground line-through"
                    : "text-foreground"
                )}
              >
                {entry.locationName}
                {accomLabel && (
                  <span className="ml-1 text-muted-foreground">
                    {"\u00B7"} {accomLabel}
                  </span>
                )}
              </span>

              {/* Time display */}
              {entry.booking_time ? (
                <span className="shrink-0 tabular-nums text-muted-foreground">
                  {formatBookingTime(entry.booking_time)}
                </span>
              ) : null}

              {/* Price (if any) */}
              {entry.price_amount != null &&
                (continuing && entry.status !== "cancelled" ? (
                  <span
                    className="shrink-0 text-muted-foreground"
                    title="Price is counted on the check-in day"
                  >
                    Continuing stay
                  </span>
                ) : (
                  <span className="shrink-0 tabular-nums font-medium text-foreground">
                    {formatPrice(entry.price_amount, entry.price_currency)}
                  </span>
                ))}
            </div>
          );
        })}
      </div>

      {/* Totals: confirmed and pending are shown separately, per currency */}
      {(totals.confirmed.length > 0 || totals.pending.length > 0) && (
        <div className="mt-1.5 space-y-0.5 border-t border-border/30 pt-1.5 text-xs">
          {(
            [
              ["confirmed", "Confirmed", totals.confirmed],
              ["pending", "Pending", totals.pending],
            ] as const
          ).map(
            ([key, label, amounts]) =>
              amounts.length > 0 && (
                <div
                  key={key}
                  data-testid={`booking-total-${key}`}
                  className="flex items-center justify-between"
                >
                  <span className="text-muted-foreground">{label}</span>
                  <div className="flex items-center gap-2">
                    {amounts.map(({ currency, amount }) => (
                      <span
                        key={currency}
                        className={cn(
                          "tabular-nums",
                          key === "confirmed"
                            ? "font-bold text-foreground"
                            : "font-medium text-foreground/70"
                        )}
                      >
                        {formatPrice(amount, currency)}
                      </span>
                    ))}
                  </div>
                </div>
              )
          )}
        </div>
      )}
    </div>
  );
}
