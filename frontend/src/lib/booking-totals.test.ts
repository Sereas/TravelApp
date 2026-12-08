import { describe, expect, it } from "vitest";
import {
  computeDayBookingTotals,
  isContinuingStay,
  type BookingTotalsEntry,
} from "./booking-totals";

function entry(over: Partial<BookingTotalsEntry> = {}): BookingTotalsEntry {
  return {
    status: "confirmed",
    price_amount: null,
    price_currency: null,
    booking_date_start: null,
    booking_date_end: null,
    ...over,
  };
}

describe("computeDayBookingTotals", () => {
  it("returns zeros for no entries", () => {
    const t = computeDayBookingTotals([], "2026-06-01");
    expect(t).toEqual({
      confirmed: [],
      pending: [],
      confirmedCount: 0,
      activeCount: 0,
      cancelledCount: 0,
    });
  });

  it("splits confirmed and pending sums per currency", () => {
    const t = computeDayBookingTotals(
      [
        entry({
          status: "confirmed",
          price_amount: 100,
          price_currency: "EUR",
        }),
        entry({
          status: "confirmed",
          price_amount: 20.5,
          price_currency: "EUR",
        }),
        entry({ status: "pending", price_amount: 30, price_currency: "EUR" }),
      ],
      "2026-06-01"
    );
    expect(t.confirmed).toEqual([{ currency: "EUR", amount: 120.5 }]);
    expect(t.pending).toEqual([{ currency: "EUR", amount: 30 }]);
    expect(t.confirmedCount).toBe(2);
    expect(t.activeCount).toBe(3);
  });

  it("excludes cancelled from totals and from the denominator, and counts them", () => {
    const t = computeDayBookingTotals(
      [
        entry({ status: "confirmed", price_amount: 50, price_currency: "EUR" }),
        entry({
          status: "cancelled",
          price_amount: 900,
          price_currency: "EUR",
        }),
        entry({ status: "cancelled" }),
      ],
      null
    );
    expect(t.confirmed).toEqual([{ currency: "EUR", amount: 50 }]);
    expect(t.pending).toEqual([]);
    expect(t.activeCount).toBe(1);
    expect(t.confirmedCount).toBe(1);
    expect(t.cancelledCount).toBe(2);
  });

  it("never mixes currencies in one sum", () => {
    const t = computeDayBookingTotals(
      [
        entry({ price_amount: 100, price_currency: "EUR" }),
        entry({ price_amount: 80, price_currency: "USD" }),
        entry({ price_amount: 5, price_currency: "EUR" }),
        entry({ status: "pending", price_amount: 7, price_currency: "GBP" }),
      ],
      null
    );
    expect(t.confirmed).toEqual([
      { currency: "EUR", amount: 105 },
      { currency: "USD", amount: 80 },
    ]);
    expect(t.pending).toEqual([{ currency: "GBP", amount: 7 }]);
  });

  it("defaults a missing currency to EUR (existing display behaviour)", () => {
    const t = computeDayBookingTotals([entry({ price_amount: 10 })], null);
    expect(t.confirmed).toEqual([{ currency: "EUR", amount: 10 }]);
  });

  it("treats unknown statuses as pending", () => {
    const t = computeDayBookingTotals(
      [entry({ status: "waitlisted", price_amount: 9, price_currency: "EUR" })],
      null
    );
    expect(t.pending).toEqual([{ currency: "EUR", amount: 9 }]);
    expect(t.confirmedCount).toBe(0);
    expect(t.activeCount).toBe(1);
  });

  it("ignores entries without a price in sums but still counts them", () => {
    const t = computeDayBookingTotals([entry()], null);
    expect(t.confirmed).toEqual([]);
    expect(t.confirmedCount).toBe(1);
  });

  it("avoids floating point drift in sums", () => {
    const t = computeDayBookingTotals(
      [
        entry({ price_amount: 0.1, price_currency: "EUR" }),
        entry({ price_amount: 0.2, price_currency: "EUR" }),
      ],
      null
    );
    expect(t.confirmed).toEqual([{ currency: "EUR", amount: 0.3 }]);
  });

  describe("multi-night stays", () => {
    const stay = entry({
      price_amount: 400,
      price_currency: "EUR",
      booking_date_start: "2026-06-10",
      booking_date_end: "2026-06-14", // 4 nights
    });

    it("counts the price on check-in day only", () => {
      const days = [
        "2026-06-10",
        "2026-06-11",
        "2026-06-12",
        "2026-06-13",
        "2026-06-14",
      ];
      const totals = days.map(
        (d) => computeDayBookingTotals([stay], d).confirmed[0]?.amount ?? 0
      );
      expect(totals).toEqual([400, 0, 0, 0, 0]);
      expect(totals.reduce((a, b) => a + b, 0)).toBe(400);
    });

    it("still counts the booking itself on continuing days", () => {
      const t = computeDayBookingTotals([stay], "2026-06-12");
      expect(t.confirmed).toEqual([]);
      expect(t.activeCount).toBe(1);
      expect(t.confirmedCount).toBe(1);
    });

    it("isContinuingStay is true only for multi-night stays on non-check-in days", () => {
      expect(isContinuingStay(stay, "2026-06-10")).toBe(false);
      expect(isContinuingStay(stay, "2026-06-11")).toBe(true);
      expect(isContinuingStay(stay, "2026-06-14")).toBe(true);
    });

    it("a pending stay lands in pending on check-in only", () => {
      const pendingStay = { ...stay, status: "pending" };
      expect(
        computeDayBookingTotals([pendingStay], "2026-06-10").pending
      ).toEqual([{ currency: "EUR", amount: 400 }]);
      expect(
        computeDayBookingTotals([pendingStay], "2026-06-11").pending
      ).toEqual([]);
    });
  });

  describe("undated fallback", () => {
    it("counts a booking with no dates once in the day", () => {
      const t = computeDayBookingTotals(
        [entry({ price_amount: 60, price_currency: "EUR" })],
        "2026-06-01"
      );
      expect(t.confirmed).toEqual([{ currency: "EUR", amount: 60 }]);
    });

    it("counts a dated multi-night stay in full when the day has no date", () => {
      const stay = entry({
        price_amount: 400,
        price_currency: "EUR",
        booking_date_start: "2026-06-10",
        booking_date_end: "2026-06-14",
      });
      expect(computeDayBookingTotals([stay], null).confirmed).toEqual([
        { currency: "EUR", amount: 400 },
      ]);
      expect(computeDayBookingTotals([stay], undefined).confirmed).toEqual([
        { currency: "EUR", amount: 400 },
      ]);
      expect(isContinuingStay(stay, null)).toBe(false);
    });

    it("same-day or single-night start==end is counted normally", () => {
      const same = entry({
        price_amount: 70,
        price_currency: "EUR",
        booking_date_start: "2026-06-10",
        booking_date_end: "2026-06-10",
      });
      expect(computeDayBookingTotals([same], "2026-06-10").confirmed).toEqual([
        { currency: "EUR", amount: 70 },
      ]);
    });

    it("a booking with only a start date is counted on any day it is shown", () => {
      const e = entry({
        price_amount: 15,
        price_currency: "EUR",
        booking_date_start: "2026-06-10",
      });
      expect(computeDayBookingTotals([e], "2026-06-10").confirmed).toHaveLength(
        1
      );
    });
  });
});
