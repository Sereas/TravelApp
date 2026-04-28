"use client";

import { useMemo } from "react";
import { cn } from "@/lib/utils";
import { Ticket, Check, Clock, X } from "lucide-react";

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
}

export interface BookingsDaySummaryProps {
  bookings: BookingSummaryEntry[];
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

/* ------------------------------------------------------------------ */
/*  Component                                                          */
/* ------------------------------------------------------------------ */

export function BookingsDaySummary({ bookings }: BookingsDaySummaryProps) {
  // Sort: by time (nulls last), then alphabetically
  const sorted = useMemo(
    () =>
      [...bookings].sort((a, b) => {
        if (a.booking_time && b.booking_time)
          return a.booking_time.localeCompare(b.booking_time);
        if (a.booking_time) return -1;
        if (b.booking_time) return 1;
        return a.locationName.localeCompare(b.locationName);
      }),
    [bookings]
  );

  // Group totals by currency
  const currencyTotals = useMemo(() => {
    const totals = new Map<string, number>();
    for (const b of bookings) {
      if (b.price_amount != null) {
        const cur = b.price_currency ?? "EUR";
        totals.set(cur, (totals.get(cur) ?? 0) + b.price_amount);
      }
    }
    return totals;
  }, [bookings]);

  // Don't render if no bookings
  if (bookings.length === 0) return null;

  const confirmedCount = bookings.filter(
    (b) => b.status === "confirmed"
  ).length;

  const pricesExist = bookings.some((b) => b.price_amount != null);

  return (
    <aside className="overflow-hidden rounded-2xl border border-border bg-card p-4">
      {/* Section header */}
      <div className="mb-3 flex items-center gap-2">
        <Ticket size={14} className="text-muted-foreground" />
        <span className="text-xs font-bold uppercase tracking-widest text-muted-foreground">
          Bookings
        </span>
      </div>

      {/* Summary line */}
      <div className="mb-2.5 flex items-center gap-1.5 text-xs text-muted-foreground">
        <Ticket size={11} className="shrink-0 opacity-60" />
        <span>
          <span className="font-bold text-foreground">{confirmedCount}</span> of{" "}
          <span className="font-bold text-foreground">{bookings.length}</span>{" "}
          confirmed
        </span>
      </div>

      {/* Booking rows */}
      <div className="space-y-1">
        {sorted.map((entry, idx) => (
          <div
            key={`${entry.locationName}-${idx}`}
            className={cn(
              "flex items-center gap-2 rounded-lg px-2 py-1.5 text-xs",
              entry.status === "cancelled" && "opacity-50"
            )}
          >
            {/* Time */}
            <span
              className={cn(
                "w-14 shrink-0 tabular-nums text-muted-foreground",
                !entry.booking_time && "text-muted-foreground/40"
              )}
            >
              {formatBookingTime(entry.booking_time)}
            </span>

            {/* Location name */}
            <span
              className={cn(
                "min-w-0 flex-1 truncate text-foreground",
                entry.status === "cancelled" && "line-through"
              )}
            >
              {entry.locationName}
            </span>

            {/* Status icon */}
            {statusIcon(entry.status)}

            {/* Price (if any) */}
            {entry.price_amount != null ? (
              <span className="w-16 shrink-0 text-right tabular-nums font-medium text-foreground">
                {formatPrice(entry.price_amount, entry.price_currency)}
              </span>
            ) : (
              <span className="w-16 shrink-0" />
            )}
          </div>
        ))}
      </div>

      {/* Day total */}
      {pricesExist && (
        <div className="mt-2 flex items-center justify-between border-t border-border/50 pt-2 text-xs">
          <span className="font-medium text-muted-foreground">Day total</span>
          <div className="flex items-center gap-2">
            {Array.from(currencyTotals.entries()).map(([cur, total]) => (
              <span
                key={cur}
                className="tabular-nums font-bold text-foreground"
              >
                {formatPrice(total, cur)}
              </span>
            ))}
          </div>
        </div>
      )}
    </aside>
  );
}
