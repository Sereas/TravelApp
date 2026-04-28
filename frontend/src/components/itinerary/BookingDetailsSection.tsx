"use client";

import { useState, useRef, useEffect, useCallback } from "react";
import type { TripMember } from "@/lib/api/types";
import { api } from "@/lib/api";
import { cn } from "@/lib/utils";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { PartyMemberPicker, type PartyMemberEntry } from "./PartyMemberPicker";
import {
  Ticket,
  Pencil,
  Check,
  Copy,
  ExternalLink,
  CircleAlert,
  Clock,
  User,
  Link2,
  StickyNote,
  X,
  ChevronDown,
} from "lucide-react";
import { LoadingSpinner } from "@/components/feedback/LoadingSpinner";

/* ------------------------------------------------------------------ */
/*  Types                                                              */
/* ------------------------------------------------------------------ */

export interface BookingData {
  id: string;
  status: "pending" | "confirmed" | "cancelled";
  booking_time: string | null;
  party_size: number | null;
  party_members: PartyMemberEntry[];
  booked_by_member_id: string | null;
  booked_by_name: string | null;
  confirmation_code: string | null;
  booking_url: string | null;
  notes: string | null;
  price_amount: number | null;
  price_currency: string | null;
}

export interface BookingUpsertPayload {
  status?: BookingData["status"];
  booking_time?: string | null;
  party_members?: PartyMemberEntry[];
  booked_by_member_id?: string | null;
  booked_by_name?: string | null;
  confirmation_code?: string | null;
  booking_url?: string | null;
  notes?: string | null;
  price_amount?: number | null;
  price_currency?: string | null;
  /** Field names to explicitly NULL out on the server. */
  clear_fields?: string[];
}

export interface BookingDetailsSectionProps {
  booking: BookingData | null;
  locationId: string;
  /** Trip ID — needed to fetch full booking details from the API. */
  tripId?: string;
  canEdit: boolean;
  tripMembers?: TripMember[];
  onSave?: (data: BookingUpsertPayload) => Promise<void>;
  compact?: boolean;
}

/* ------------------------------------------------------------------ */
/*  Constants                                                          */
/* ------------------------------------------------------------------ */

const COMMON_CURRENCIES = [
  "EUR",
  "USD",
  "GBP",
  "CHF",
  "JPY",
  "CAD",
  "AUD",
  "PLN",
  "CZK",
  "HUF",
  "SEK",
  "NOK",
  "DKK",
  "TRY",
  "THB",
  "BRL",
  "MXN",
  "INR",
  "CNY",
  "KRW",
];

/* ------------------------------------------------------------------ */
/*  Helpers                                                            */
/* ------------------------------------------------------------------ */

/** Extract HH:MM from a time value (e.g. "12:00:00", "12:00", or legacy ISO). */
function extractTime(value: string | null): string {
  if (!value) return "";
  // Direct HH:MM or HH:MM:SS (from PostgreSQL time type)
  const directMatch = value.match(/^(\d{2}:\d{2})/);
  if (directMatch) return directMatch[1];
  // Legacy ISO format fallback (1970-01-01T12:00:00)
  const isoMatch = value.match(/T(\d{2}:\d{2})/);
  if (isoMatch) return isoMatch[1];
  return "";
}

/** Format HH:MM to a display string like "12:00 PM" or "14:30". */
function formatTime(hhmm: string): string {
  if (!hhmm) return "";
  const [hStr, mStr] = hhmm.split(":");
  const h = parseInt(hStr, 10);
  const m = mStr ?? "00";
  if (isNaN(h)) return hhmm;
  const ampm = h >= 12 ? "PM" : "AM";
  const h12 = h === 0 ? 12 : h > 12 ? h - 12 : h;
  return `${h12}:${m} ${ampm}`;
}

function formatPrice(amount: number | null, currency: string | null): string {
  if (amount == null) return "";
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

/* ------------------------------------------------------------------ */
/*  CopyButton                                                         */
/* ------------------------------------------------------------------ */

function CopyButton({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout>>();

  useEffect(() => () => clearTimeout(timerRef.current), []);

  return (
    <button
      type="button"
      onClick={async (e) => {
        e.stopPropagation();
        try {
          await navigator.clipboard.writeText(text);
          setCopied(true);
          clearTimeout(timerRef.current);
          timerRef.current = setTimeout(() => setCopied(false), 1500);
        } catch {
          /* clipboard unavailable */
        }
      }}
      className="shrink-0 rounded p-1 text-muted-foreground/60 transition-colors hover:bg-muted/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
      aria-label={copied ? "Copied!" : `Copy ${label}`}
    >
      {copied ? <Check size={12} className="text-brand" /> : <Copy size={12} />}
    </button>
  );
}

/* ------------------------------------------------------------------ */
/*  Booked-by picker                                                   */
/* ------------------------------------------------------------------ */

function BookedByPicker({
  value,
  tripMembers,
  onChange,
}: {
  value: { member_id: string | null; name: string | null };
  tripMembers: TripMember[];
  onChange: (member_id: string | null, name: string | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const [otherName, setOtherName] = useState("");

  const displayLabel =
    value.name ??
    (value.member_id
      ? (tripMembers.find((m) => m.id === value.member_id)?.email ?? "Unknown")
      : null);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className={cn(
            "flex h-10 w-full items-center gap-2 rounded-lg border bg-background px-3 text-sm transition-colors",
            "hover:border-border focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
            displayLabel
              ? "border-border/60 text-foreground"
              : "border-dashed border-border/40 text-muted-foreground/40"
          )}
        >
          <User size={14} className="shrink-0 opacity-50" />
          <span className="min-w-0 flex-1 truncate text-left">
            {displayLabel ?? "Select person..."}
          </span>
          <ChevronDown size={12} className="shrink-0 opacity-40" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="w-[min(16rem,calc(100vw-2rem))] p-0"
      >
        {tripMembers.length > 0 && (
          <div className="space-y-0.5 p-2">
            {tripMembers.map((member) => {
              const name = member.email
                ? member.email.split("@")[0]
                : "Unknown";
              return (
                <button
                  key={member.id}
                  type="button"
                  onClick={() => {
                    onChange(member.id, name);
                    setOpen(false);
                  }}
                  className={cn(
                    "w-full rounded-md px-2.5 py-2 text-left text-sm transition-colors hover:bg-muted/60",
                    value.member_id === member.id && "bg-muted/40 font-medium"
                  )}
                >
                  {member.email ?? "Unknown"}
                </button>
              );
            })}
          </div>
        )}
        <div className="border-t border-border/40 p-2">
          <p className="mb-1.5 px-1 text-xs font-medium text-muted-foreground">
            Other person
          </p>
          <div className="flex gap-1.5">
            <input
              type="text"
              value={otherName}
              onChange={(e) => setOtherName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && otherName.trim()) {
                  onChange(null, otherName.trim());
                  setOtherName("");
                  setOpen(false);
                }
              }}
              placeholder="Name"
              className="h-9 flex-1 rounded-md border border-border/60 bg-background px-3 text-sm text-foreground placeholder:text-muted-foreground/50 focus:border-brand/40 focus:outline-none focus:ring-1 focus:ring-brand/20"
            />
            <button
              type="button"
              disabled={!otherName.trim()}
              onClick={() => {
                onChange(null, otherName.trim());
                setOtherName("");
                setOpen(false);
              }}
              className="h-9 shrink-0 rounded-md bg-primary px-3 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:pointer-events-none disabled:opacity-40"
            >
              Set
            </button>
          </div>
        </div>
      </PopoverContent>
    </Popover>
  );
}

/* ------------------------------------------------------------------ */
/*  Main component                                                     */
/* ------------------------------------------------------------------ */

export function BookingDetailsSection({
  booking,
  locationId,
  tripId,
  canEdit,
  tripMembers = [],
  onSave,
  compact = false,
}: BookingDetailsSectionProps) {
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const errorTimerRef = useRef<ReturnType<typeof setTimeout>>();

  // Local state for booking details — initialized from prop, updated on save.
  // The itinerary tree only contains a lean subset (id, status, time,
  // party_size, confirmation_code, booked_by_name). Rich fields like
  // party_members, notes, price, url are fetched on demand when entering
  // edit mode and merged into local state.
  const [local, setLocal] = useState<Partial<BookingData>>({});
  const [fetchedForId, setFetchedForId] = useState<string | null>(null);

  // Merge prop booking with local overrides
  const merged: BookingData | null = booking ? { ...booking, ...local } : null;

  // Reset local state when the prop booking ID changes (different location)
  useEffect(() => {
    setLocal({});
    setEditing(false);
    setFetchedForId(null);
  }, [booking?.id]);

  // Fetch full booking details when component mounts with a booking.
  // The itinerary tree only carries a lean subset (id, status, time,
  // party_size, confirmation_code, booked_by_name). We need the full
  // record for the collapsed summary (guests, price) and edit mode.
  useEffect(() => {
    if (!tripId || !booking?.id || fetchedForId === booking.id) return;
    let cancelled = false;
    (async () => {
      try {
        const full = await api.bookings.get(tripId, locationId);
        if (cancelled) return;
        setLocal((prev) => ({
          ...prev,
          party_members:
            prev.party_members ??
            (full.party_members?.map((m) => ({
              member_id: m.member_id,
              name: m.name,
            })) ??
              []),
          booked_by_member_id:
            prev.booked_by_member_id ?? full.booked_by_member_id ?? null,
          booked_by_name: prev.booked_by_name ?? full.booked_by_name ?? null,
          notes: prev.notes ?? full.notes ?? null,
          booking_url: prev.booking_url ?? full.booking_url ?? null,
          price_amount:
            prev.price_amount ?? full.price_amount ?? null,
          price_currency:
            prev.price_currency ?? full.price_currency ?? null,
          booking_time: prev.booking_time ?? full.booking_time ?? null,
          confirmation_code:
            prev.confirmation_code ?? full.confirmation_code ?? null,
        }));
        setFetchedForId(booking.id);
      } catch {
        // Non-critical: edit mode still works with lean data
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [tripId, locationId, booking?.id, fetchedForId]);

  useEffect(() => () => clearTimeout(errorTimerRef.current), []);

  // Local currency state for the price editor
  const [editCurrency, setEditCurrency] = useState(
    merged?.price_currency ?? "EUR"
  );

  // Sync editCurrency when full booking data arrives from fetch
  useEffect(() => {
    if (merged?.price_currency) {
      setEditCurrency(merged.price_currency);
    }
  }, [merged?.price_currency]);

  /* ---- Save helper ---- */
  const saveField = useCallback(
    async (payload: BookingUpsertPayload) => {
      if (!onSave) return;
      setSaving(true);
      setError(null);
      try {
        await onSave(payload);
        // Update local state with saved values so UI reflects them
        setLocal((prev) => {
          const next = { ...prev, ...payload };
          // When clear_fields is used, null out those fields locally
          if (payload.clear_fields) {
            for (const field of payload.clear_fields) {
              (next as Record<string, unknown>)[field] = null;
            }
          }
          return next;
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Failed to save";
        setError(msg);
        clearTimeout(errorTimerRef.current);
        errorTimerRef.current = setTimeout(() => setError(null), 3000);
      } finally {
        setSaving(false);
      }
    },
    [onSave]
  );

  /* ---- No booking: show add button ---- */
  if (!merged) {
    if (!canEdit) return null;
    return (
      <button
        type="button"
        onClick={async () => {
          try {
            await onSave?.({ status: "pending" });
          } catch (err) {
            const msg =
              err instanceof Error ? err.message : "Failed to create booking";
            setError(msg);
            clearTimeout(errorTimerRef.current);
            errorTimerRef.current = setTimeout(() => setError(null), 3000);
          }
        }}
        className="flex items-center gap-1.5 text-xs text-muted-foreground/50 transition-colors hover:text-muted-foreground"
      >
        <Ticket size={11} className="shrink-0" />
        Add booking details...
      </button>
    );
  }

  const hasPrice = merged.price_amount != null;
  const hasConfCode = !!merged.confirmation_code;
  const hasTime = !!merged.booking_time;
  // Use party_members if available, fall back to party_size from tree summary
  const partyCount =
    merged.party_members.length > 0
      ? merged.party_members.length
      : (merged.party_size ?? 0);
  const hasParty = partyCount > 0;
  const hasBookedBy = !!merged.booked_by_name || !!merged.booked_by_member_id;
  const hasNotes = !!merged.notes;
  const hasUrl = !!merged.booking_url;
  const timeDisplay = hasTime
    ? formatTime(extractTime(merged.booking_time))
    : "";

  /* ---- Display mode (collapsed summary) ---- */
  if (!editing) {
    const hasAnyDetail =
      hasTime || hasConfCode || hasPrice || hasParty || hasBookedBy;
    if (!hasAnyDetail && !canEdit) return null;
    if (!hasAnyDetail && canEdit) {
      return (
        <button
          type="button"
          onClick={() => setEditing(true)}
          className="flex items-center gap-1.5 text-xs text-muted-foreground/50 transition-colors hover:text-muted-foreground"
        >
          <Ticket size={11} className="shrink-0" />
          Add booking details...
        </button>
      );
    }

    return (
      <div
        className={cn(
          "group/booking relative rounded-lg border transition-colors duration-150",
          canEdit
            ? "cursor-pointer border-border/40 bg-muted/30 hover:border-border/60 hover:bg-muted/50"
            : "border-transparent bg-muted/20"
        )}
        onClick={canEdit ? () => setEditing(true) : undefined}
        role={canEdit ? "button" : undefined}
        tabIndex={canEdit ? 0 : undefined}
        onKeyDown={
          canEdit
            ? (e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  setEditing(true);
                }
              }
            : undefined
        }
        aria-label={canEdit ? "Edit booking details" : undefined}
      >
        <div className="px-3 py-2">
          {/* Summary line */}
          <div className="flex items-center gap-2 text-xs">
            <Ticket size={12} className="shrink-0 text-muted-foreground/60" />
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-0.5">
              {hasTime && (
                <span className="font-medium text-foreground">
                  {timeDisplay}
                </span>
              )}
              {hasParty && (
                <span className="text-muted-foreground">
                  {partyCount} {partyCount === 1 ? "guest" : "guests"}
                </span>
              )}
              {hasConfCode && (
                <span className="flex items-center gap-1 text-muted-foreground">
                  <span className="font-mono text-foreground/80">
                    {merged.confirmation_code}
                  </span>
                  <CopyButton
                    text={merged.confirmation_code!}
                    label="confirmation code"
                  />
                </span>
              )}
              {hasPrice && (
                <span className="font-medium text-foreground">
                  {formatPrice(merged.price_amount, merged.price_currency)}
                </span>
              )}
            </div>
            {canEdit && (
              <span className="flex shrink-0 items-center gap-1 text-muted-foreground/40 transition-colors group-hover/booking:text-muted-foreground hover-none:text-muted-foreground/60">
                <Pencil size={11} />
                <span className="text-[11px] opacity-0 transition-opacity group-hover/booking:opacity-100 hover-none:opacity-100">
                  Edit
                </span>
              </span>
            )}
          </div>

          {/* Booked by — secondary line */}
          {hasBookedBy && (
            <div className="mt-1 pl-5 text-xs text-muted-foreground">
              Booked by {merged.booked_by_name ?? "Unknown"}
            </div>
          )}
        </div>
      </div>
    );
  }

  const inputClass = cn(
    "h-10 w-full rounded-lg border border-border/60 bg-background px-3 text-sm text-foreground outline-none transition-colors duration-150",
    "focus:border-brand/40 focus:ring-1 focus:ring-brand/20",
    "placeholder:text-muted-foreground/40",
    saving && "opacity-60"
  );

  /* ---- Edit mode — two-column grid inspired layout ---- */
  return (
    <div
      className="rounded-xl border border-border/40 bg-card p-4"
      onClick={(e) => e.stopPropagation()}
    >
      {/* Header */}
      <div className="mb-3 flex items-center justify-between">
        <span className="text-[11px] font-semibold uppercase tracking-widest text-muted-foreground">
          Booking details
        </span>
        <button
          type="button"
          onClick={() => setEditing(false)}
          className="rounded-md p-1 text-muted-foreground/40 transition-colors hover:bg-muted/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          aria-label="Close booking editor"
        >
          <X size={14} />
        </button>
      </div>

      {/* Error banner */}
      {error && (
        <p className="mb-3 flex items-center gap-1.5 rounded-lg bg-destructive/10 px-3 py-2 text-xs text-destructive">
          <CircleAlert size={12} className="shrink-0" />
          {error}
        </p>
      )}

      {/* Row 1: Time + Guests (two-column) */}
      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
            <Clock size={12} className="shrink-0" />
            Time
          </label>
          <input
            type="time"
            defaultValue={extractTime(merged.booking_time)}
            onBlur={(e) => {
              const val = e.target.value;
              const prev = extractTime(merged.booking_time);
              if (val === prev) return;
              if (val) {
                saveField({ booking_time: `${val}:00` });
              } else {
                saveField({ clear_fields: ["booking_time"] });
              }
            }}
            disabled={saving}
            className={inputClass}
          />
        </div>
        <div>
          <label className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
            <User size={12} className="shrink-0" />
            Guests
          </label>
          <PartyMemberPicker
            selected={merged.party_members}
            tripMembers={tripMembers}
            onChange={(members) => saveField({ party_members: members })}
            disabled={saving}
          />
        </div>
      </div>

      {/* Row 2: Cost + Confirmation code (two-column) */}
      <div className="mt-3 grid grid-cols-2 gap-3">
        <div>
          <label className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
            <Ticket size={12} className="shrink-0" />
            Cost
          </label>
          <div className="flex items-center">
            <Popover>
              <PopoverTrigger asChild>
                <button
                  type="button"
                  className="inline-flex h-10 items-center gap-0.5 rounded-l-lg border border-border/60 bg-muted/30 px-2.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                >
                  {editCurrency}
                  <ChevronDown size={10} className="opacity-40" />
                </button>
              </PopoverTrigger>
              <PopoverContent
                align="start"
                className="max-h-48 w-[min(10rem,calc(100vw-2rem))] overflow-y-auto p-1"
              >
                {COMMON_CURRENCIES.map((cur) => (
                  <button
                    key={cur}
                    type="button"
                    onClick={() => setEditCurrency(cur)}
                    className={cn(
                      "w-full rounded-md px-2.5 py-1.5 text-left text-sm transition-colors hover:bg-muted/60",
                      cur === editCurrency && "bg-muted/40 font-medium"
                    )}
                  >
                    {cur}
                  </button>
                ))}
              </PopoverContent>
            </Popover>
            <input
              type="number"
              defaultValue={merged.price_amount ?? ""}
              onBlur={(e) => {
                const val = e.target.value.trim();
                if (val) {
                  saveField({
                    price_amount: parseFloat(val),
                    price_currency: editCurrency,
                  });
                } else if (hasPrice) {
                  saveField({
                    clear_fields: ["price_amount", "price_currency"],
                  });
                }
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  (e.target as HTMLInputElement).blur();
                }
              }}
              placeholder="0.00"
              disabled={saving}
              className={cn(
                "h-10 min-w-0 flex-1 rounded-r-lg border border-l-0 border-border/60 bg-background px-3 text-sm text-foreground outline-none transition-colors duration-150",
                "focus:border-brand/40 focus:ring-1 focus:ring-brand/20",
                "placeholder:text-muted-foreground/40",
                saving && "opacity-60"
              )}
              min={0}
              step="0.01"
            />
          </div>
        </div>
        <div>
          <label className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
            <span className="text-xs">#</span>
            Confirmation code
          </label>
          <div className="flex items-center gap-1">
            <input
              type="text"
              defaultValue={merged.confirmation_code ?? ""}
              onBlur={(e) => {
                const val = e.target.value.trim();
                if (val !== (merged.confirmation_code ?? "")) {
                  if (val) {
                    saveField({ confirmation_code: val });
                  } else {
                    saveField({ clear_fields: ["confirmation_code"] });
                  }
                }
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  (e.target as HTMLInputElement).blur();
                }
              }}
              placeholder="GVA-8821-X"
              disabled={saving}
              className={cn(inputClass, "font-mono placeholder:font-sans")}
            />
            {hasConfCode && (
              <CopyButton
                text={merged.confirmation_code!}
                label="confirmation code"
              />
            )}
          </div>
        </div>
      </div>

      {/* Divider */}
      <div className="my-3 border-t border-border/30" />

      {/* Who booked — full width */}
      <div>
        <label className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
          <User size={12} className="shrink-0" />
          Who booked
        </label>
        <BookedByPicker
          value={{
            member_id: merged.booked_by_member_id,
            name: merged.booked_by_name,
          }}
          tripMembers={tripMembers}
          onChange={(memberId, name) =>
            saveField({
              booked_by_member_id: memberId,
              booked_by_name: name,
            })
          }
        />
      </div>

      {/* Divider */}
      <div className="my-3 border-t border-border/30" />

      {/* Notes — full width */}
      <div>
        <label className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
          <StickyNote size={12} className="shrink-0" />
          Notes
        </label>
        <AutoResizeTextarea
          defaultValue={merged.notes ?? ""}
          onSave={(val) => {
            if (val !== (merged.notes ?? "")) {
              if (val) {
                saveField({ notes: val });
              } else {
                saveField({ clear_fields: ["notes"] });
              }
            }
          }}
          placeholder="Any notes about this booking..."
          disabled={saving}
        />
      </div>

      {/* Divider */}
      <div className="my-3 border-t border-border/30" />

      {/* Link — full width */}
      <div>
        <label className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
          <Link2 size={12} className="shrink-0" />
          Link
        </label>
        <div className="flex items-center gap-1.5">
          <input
            type="url"
            defaultValue={merged.booking_url ?? ""}
            onBlur={(e) => {
              const val = e.target.value.trim();
              if (val !== (merged.booking_url ?? "")) {
                if (val) {
                  saveField({ booking_url: val });
                } else {
                  saveField({ clear_fields: ["booking_url"] });
                }
              }
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                (e.target as HTMLInputElement).blur();
              }
            }}
            placeholder="https://booking-confirmation.com"
            disabled={saving}
            className={inputClass}
          />
          {hasUrl && (
            <a
              href={merged.booking_url!}
              target="_blank"
              rel="noopener noreferrer"
              className="shrink-0 rounded-lg p-2 text-muted-foreground/60 transition-colors hover:bg-muted/60 hover:text-foreground"
              aria-label="Open booking link"
            >
              <ExternalLink size={14} />
            </a>
          )}
        </div>
      </div>

      {/* Saving indicator */}
      {saving && (
        <div className="mt-3 flex items-center gap-1.5 text-xs text-muted-foreground/60">
          <LoadingSpinner size="sm" className="h-3 w-3" />
          Saving...
        </div>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/*  Auto-resize textarea                                               */
/* ------------------------------------------------------------------ */

function AutoResizeTextarea({
  defaultValue,
  onSave,
  placeholder,
  disabled,
}: {
  defaultValue: string;
  onSave: (val: string) => void;
  placeholder: string;
  disabled: boolean;
}) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const [value, setValue] = useState(defaultValue);

  // Sync when default changes (e.g., different booking loaded)
  useEffect(() => {
    setValue(defaultValue);
  }, [defaultValue]);

  useEffect(() => {
    const ta = textareaRef.current;
    if (ta) {
      ta.style.height = "auto";
      ta.style.height = `${ta.scrollHeight}px`;
    }
  }, [value]);

  return (
    <textarea
      ref={textareaRef}
      value={value}
      onChange={(e) => setValue(e.target.value)}
      onBlur={() => {
        const trimmed = value.trim();
        onSave(trimmed);
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
          e.preventDefault();
          (e.target as HTMLTextAreaElement).blur();
        }
      }}
      disabled={disabled}
      placeholder={placeholder}
      rows={2}
      className={cn(
        "w-full resize-none rounded-lg border border-border/60 bg-background px-3 py-2.5 text-sm leading-relaxed text-foreground outline-none transition-colors duration-150",
        "focus:border-brand/40 focus:ring-1 focus:ring-brand/20",
        "placeholder:text-muted-foreground/40",
        disabled && "opacity-60"
      )}
    />
  );
}
