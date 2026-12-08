/**
 * Pure arithmetic for the per-day bookings summary.
 *
 * Rules:
 *  - Cancelled bookings never contribute to totals or to the "confirmed"
 *    denominator; they are only counted separately.
 *  - Money is split into "confirmed" and "pending" and grouped per currency —
 *    currencies are never summed together.
 *  - A multi-night stay (end date after start date) contributes its price on
 *    the check-in day only, so scheduling it on every night does not repeat
 *    the full charge.
 *  - When the booking has no start date, or the day has no date, we cannot tell
 *    which night this is, so the price is counted once in the day.
 */

export interface BookingTotalsEntry {
  status: string;
  price_amount: number | null;
  price_currency: string | null;
  booking_date_start: string | null;
  booking_date_end: string | null;
}

export interface CurrencyAmount {
  currency: string;
  amount: number;
}

export interface DayBookingTotals {
  confirmed: CurrencyAmount[];
  pending: CurrencyAmount[];
  /** Confirmed bookings on this day (cancelled excluded). */
  confirmedCount: number;
  /** Non-cancelled bookings on this day: the "x/N confirmed" denominator. */
  activeCount: number;
  cancelledCount: number;
}

const DEFAULT_CURRENCY = "EUR";

function isMultiNight(entry: BookingTotalsEntry): boolean {
  return (
    !!entry.booking_date_start &&
    !!entry.booking_date_end &&
    entry.booking_date_end > entry.booking_date_start
  );
}

/**
 * True when the entry is a multi-night stay shown on a day other than its
 * check-in day (so its price must not be added again).
 */
export function isContinuingStay(
  entry: BookingTotalsEntry,
  dayDate?: string | null
): boolean {
  if (!dayDate || !isMultiNight(entry)) return false;
  return dayDate !== entry.booking_date_start;
}

function addTo(map: Map<string, number>, currency: string, amount: number) {
  map.set(currency, (map.get(currency) ?? 0) + amount);
}

function toList(map: Map<string, number>): CurrencyAmount[] {
  return Array.from(map, ([currency, amount]) => ({
    currency,
    // Round away binary float noise (0.1 + 0.2); display allows 2 decimals.
    amount: Math.round(amount * 100) / 100,
  }));
}

export function computeDayBookingTotals(
  entries: readonly BookingTotalsEntry[],
  dayDate?: string | null
): DayBookingTotals {
  const confirmed = new Map<string, number>();
  const pending = new Map<string, number>();
  let confirmedCount = 0;
  let activeCount = 0;
  let cancelledCount = 0;

  for (const entry of entries) {
    if (entry.status === "cancelled") {
      cancelledCount += 1;
      continue;
    }
    activeCount += 1;
    const isConfirmed = entry.status === "confirmed";
    if (isConfirmed) confirmedCount += 1;

    if (entry.price_amount == null || isContinuingStay(entry, dayDate)) {
      continue;
    }
    addTo(
      isConfirmed ? confirmed : pending,
      entry.price_currency ?? DEFAULT_CURRENCY,
      entry.price_amount
    );
  }

  return {
    confirmed: toList(confirmed),
    pending: toList(pending),
    confirmedCount,
    activeCount,
    cancelledCount,
  };
}
