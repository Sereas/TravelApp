"use client";

import {
  useState,
  useRef,
  useEffect,
  useCallback,
  type KeyboardEvent,
} from "react";
import type { TripMember } from "@/lib/api/types";
import { api } from "@/lib/api";
import { cn } from "@/lib/utils";
import { safeHttpUrl } from "@/lib/safe-url";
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
  Clock,
  User,
  Link2,
  CalendarDays,
  X,
  ChevronDown,
} from "lucide-react";
import { Calendar } from "@/components/ui/calendar";
import { LoadingSpinner } from "@/components/feedback/LoadingSpinner";
import { SaveStatus } from "@/components/feedback/SaveStatus";
import { format, parse } from "date-fns";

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
  booking_date_start: string | null;
  booking_date_end: string | null;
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
  booking_date_start?: string | null;
  booking_date_end?: string | null;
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
  /** The day's date (ISO) — used to pre-select the calendar month. */
  dayDate?: string | null;
}

/* ------------------------------------------------------------------ */
/*  Constants                                                          */
/* ------------------------------------------------------------------ */

const CURRENCIES: { code: string; name: string }[] = [
  { code: "EUR", name: "Euro" },
  { code: "USD", name: "US Dollar" },
  { code: "GBP", name: "British Pound" },
  { code: "CHF", name: "Swiss Franc" },
  { code: "JPY", name: "Japanese Yen" },
  { code: "CAD", name: "Canadian Dollar" },
  { code: "AUD", name: "Australian Dollar" },
  { code: "NZD", name: "New Zealand Dollar" },
  { code: "PLN", name: "Polish Zloty" },
  { code: "CZK", name: "Czech Koruna" },
  { code: "HUF", name: "Hungarian Forint" },
  { code: "SEK", name: "Swedish Krona" },
  { code: "NOK", name: "Norwegian Krone" },
  { code: "DKK", name: "Danish Krone" },
  { code: "ISK", name: "Icelandic Krona" },
  { code: "RON", name: "Romanian Leu" },
  { code: "BGN", name: "Bulgarian Lev" },
  { code: "HRK", name: "Croatian Kuna" },
  { code: "RSD", name: "Serbian Dinar" },
  { code: "TRY", name: "Turkish Lira" },
  { code: "RUB", name: "Russian Ruble" },
  { code: "UAH", name: "Ukrainian Hryvnia" },
  { code: "GEL", name: "Georgian Lari" },
  { code: "ILS", name: "Israeli Shekel" },
  { code: "AED", name: "UAE Dirham" },
  { code: "SAR", name: "Saudi Riyal" },
  { code: "QAR", name: "Qatari Riyal" },
  { code: "EGP", name: "Egyptian Pound" },
  { code: "MAD", name: "Moroccan Dirham" },
  { code: "ZAR", name: "South African Rand" },
  { code: "KES", name: "Kenyan Shilling" },
  { code: "NGN", name: "Nigerian Naira" },
  { code: "INR", name: "Indian Rupee" },
  { code: "LKR", name: "Sri Lankan Rupee" },
  { code: "THB", name: "Thai Baht" },
  { code: "VND", name: "Vietnamese Dong" },
  { code: "MYR", name: "Malaysian Ringgit" },
  { code: "SGD", name: "Singapore Dollar" },
  { code: "IDR", name: "Indonesian Rupiah" },
  { code: "PHP", name: "Philippine Peso" },
  { code: "CNY", name: "Chinese Yuan" },
  { code: "KRW", name: "South Korean Won" },
  { code: "TWD", name: "Taiwan Dollar" },
  { code: "HKD", name: "Hong Kong Dollar" },
  { code: "BRL", name: "Brazilian Real" },
  { code: "MXN", name: "Mexican Peso" },
  { code: "ARS", name: "Argentine Peso" },
  { code: "CLP", name: "Chilean Peso" },
  { code: "COP", name: "Colombian Peso" },
  { code: "PEN", name: "Peruvian Sol" },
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

/** Format booking date(s) compactly: "Jun 15" or "Jun 15 – 18" or "Jun 15 – Jul 2". */
function formatDateRange(start: string | null, end: string | null): string {
  if (!start) return "";
  const s = new Date(start + "T00:00:00");
  const sMonth = s.toLocaleDateString(undefined, { month: "short" });
  const sDay = s.getDate();
  if (!end || end === start) return `${sMonth} ${sDay}`;
  const e = new Date(end + "T00:00:00");
  const eMonth = e.toLocaleDateString(undefined, { month: "short" });
  const eDay = e.getDate();
  if (sMonth === eMonth) return `${sMonth} ${sDay}\u2013${eDay}`;
  return `${sMonth} ${sDay} \u2013 ${eMonth} ${eDay}`;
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
  const timerRef = useRef<ReturnType<typeof setTimeout>>(undefined);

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
      className="touch-target shrink-0 rounded p-1 text-muted-foreground/60 transition-colors duration-150 hover:bg-muted/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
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
  compact = false,
  disabled = false,
}: {
  value: { member_id: string | null; name: string | null };
  tripMembers: TripMember[];
  onChange: (member_id: string | null, name: string | null) => void;
  compact?: boolean;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [otherName, setOtherName] = useState("");

  const displayLabel =
    value.name ??
    (value.member_id
      ? (tripMembers.find((m) => m.id === value.member_id)?.email ?? "Unknown")
      : null);

  return (
    <Popover
      open={disabled ? false : open}
      onOpenChange={disabled ? undefined : setOpen}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          disabled={disabled}
          className={cn(
            "flex w-full items-center gap-2 rounded-md border bg-background transition-colors duration-150",
            "hover:border-border focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
            compact ? "h-8 px-2.5 text-xs" : "h-10 px-3 text-sm",
            displayLabel
              ? "border-border/60 text-foreground"
              : "border-dashed border-border/40 text-muted-foreground/40",
            disabled && "opacity-60"
          )}
        >
          <User size={compact ? 12 : 14} className="shrink-0 opacity-50" />
          <span className="ph-mask min-w-0 flex-1 truncate text-left">
            {displayLabel ?? "Select..."}
          </span>
          <ChevronDown
            size={compact ? 10 : 12}
            className="shrink-0 opacity-40"
          />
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
                    "ph-mask w-full rounded-md px-2.5 py-2 text-left text-sm transition-colors hover:bg-muted/60",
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
              className="h-8 flex-1 rounded-md border border-border/60 bg-background px-3 text-sm text-foreground placeholder:text-muted-foreground/50 focus:border-brand/40 focus:outline-none focus:ring-1 focus:ring-brand/20"
            />
            <button
              type="button"
              disabled={!otherName.trim()}
              onClick={() => {
                onChange(null, otherName.trim());
                setOtherName("");
                setOpen(false);
              }}
              className="h-8 shrink-0 rounded-md bg-primary px-3 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:pointer-events-none disabled:opacity-40"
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
/*  TimeInput — custom 24h HH:MM inline widget (AP-004 fix)            */
/* ------------------------------------------------------------------ */

function TimeInput({
  defaultValue,
  onSave,
  disabled = false,
}: {
  defaultValue: string; // "HH:MM" or ""
  onSave: (value: string | null) => void;
  disabled?: boolean;
}) {
  const [hh, mm] = defaultValue ? defaultValue.split(":") : ["", ""];
  const [hours, setHours] = useState(hh);
  const [minutes, setMinutes] = useState(mm);
  const hhRef = useRef<HTMLInputElement>(null);
  const mmRef = useRef<HTMLInputElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const blurTimerRef = useRef<ReturnType<typeof setTimeout>>(undefined);
  const savedRef = useRef(defaultValue);

  // Sync when external value changes (different booking loaded)
  useEffect(() => {
    const [newHH, newMM] = defaultValue ? defaultValue.split(":") : ["", ""];
    setHours(newHH);
    setMinutes(newMM);
    savedRef.current = defaultValue;
  }, [defaultValue]);

  useEffect(() => () => clearTimeout(blurTimerRef.current), []);

  const pad = (v: string) => v.padStart(2, "0");

  const clamp = (v: number, min: number, max: number) =>
    Math.min(max, Math.max(min, v));

  const handleBlur = () => {
    clearTimeout(blurTimerRef.current);
    blurTimerRef.current = setTimeout(() => {
      // Check if focus moved to the other segment
      if (containerRef.current?.contains(document.activeElement)) {
        return;
      }
      // Pad on blur
      let h = hours;
      let m = minutes;
      if (h) h = pad(String(clamp(parseInt(h, 10), 0, 23)));
      if (m) m = pad(String(clamp(parseInt(m, 10), 0, 59)));
      setHours(h);
      setMinutes(m);

      const newValue = h && m ? `${h}:${m}` : "";
      if (newValue !== savedRef.current) {
        savedRef.current = newValue;
        onSave(newValue || null);
      }
    }, 50);
  };

  const handleHoursChange = (raw: string) => {
    const digits = raw.replace(/\D/g, "").slice(0, 2);
    const num = parseInt(digits, 10);
    if (digits && num > 23) return;
    setHours(digits);
    if (digits.length === 2) {
      mmRef.current?.focus();
      mmRef.current?.select();
    }
  };

  const handleMinutesChange = (raw: string) => {
    const digits = raw.replace(/\D/g, "").slice(0, 2);
    const num = parseInt(digits, 10);
    if (digits && num > 59) return;
    setMinutes(digits);
    // Don't auto-blur: the blur handler's closure captures stale state
    // and would pad "30" → "03". User commits via Enter, Tab, or click-away.
  };

  const handleKeyDown = (
    e: KeyboardEvent<HTMLInputElement>,
    segment: "hh" | "mm"
  ) => {
    const isHH = segment === "hh";
    const val = isHH ? hours : minutes;
    const setter = isHH ? setHours : setMinutes;
    const max = isHH ? 23 : 59;

    if (e.key === "ArrowUp") {
      e.preventDefault();
      const num = parseInt(val || "0", 10);
      setter(pad(String(num >= max ? 0 : num + 1)));
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      const num = parseInt(val || "0", 10);
      setter(pad(String(num <= 0 ? max : num - 1)));
    } else if (e.key === ":" || e.key === "Tab") {
      if (isHH && e.key === ":") {
        e.preventDefault();
        mmRef.current?.focus();
        mmRef.current?.select();
      }
    } else if (e.key === "Backspace" && !val && !isHH) {
      e.preventDefault();
      hhRef.current?.focus();
    } else if (e.key === "Enter") {
      e.preventDefault();
      (e.target as HTMLInputElement).blur();
      // Blur the container too
      containerRef.current?.blur();
    }
  };

  const segmentClass = cn(
    "w-7 text-center text-xs bg-transparent outline-none select-all",
    "placeholder:text-muted-foreground/40",
    disabled && "opacity-60"
  );

  const handleContainerClick = (e: React.MouseEvent<HTMLDivElement>) => {
    // If the click landed on dead space (container, colon, or clock icon), focus hours
    const target = e.target as HTMLElement;
    if (target.tagName !== "INPUT") {
      hhRef.current?.focus();
    }
  };

  return (
    <div
      ref={containerRef}
      onClick={handleContainerClick}
      className={cn(
        "flex h-8 w-fit cursor-text items-center gap-0.5 rounded-md border border-border/60 bg-background px-1.5 transition-colors duration-150",
        "focus-within:border-brand/40 focus-within:ring-1 focus-within:ring-brand/20",
        disabled && "opacity-60"
      )}
    >
      <input
        ref={hhRef}
        type="text"
        inputMode="numeric"
        maxLength={2}
        value={hours}
        onChange={(e) => handleHoursChange(e.target.value)}
        onBlur={handleBlur}
        onFocus={(e) => {
          clearTimeout(blurTimerRef.current);
          e.target.select();
        }}
        onKeyDown={(e) => handleKeyDown(e, "hh")}
        disabled={disabled}
        placeholder="HH"
        className={segmentClass}
        aria-label="Hours"
      />
      <span className="text-xs text-muted-foreground/60 select-none">:</span>
      <input
        ref={mmRef}
        type="text"
        inputMode="numeric"
        maxLength={2}
        value={minutes}
        onChange={(e) => handleMinutesChange(e.target.value)}
        onBlur={handleBlur}
        onFocus={(e) => {
          clearTimeout(blurTimerRef.current);
          e.target.select();
        }}
        onKeyDown={(e) => handleKeyDown(e, "mm")}
        disabled={disabled}
        placeholder="MM"
        className={segmentClass}
        aria-label="Minutes"
      />
      <Clock size={12} className="shrink-0 text-muted-foreground/40" />
    </div>
  );
}

/* ------------------------------------------------------------------ */
/*  BookingDatePicker — compact calendar trigger for booking dates      */
/* ------------------------------------------------------------------ */

/** Parse ISO date string to Date, avoiding timezone offset issues. */
function isoToDate(iso: string): Date {
  return parse(iso, "yyyy-MM-dd", new Date());
}

function BookingDatePicker({
  value,
  onSelect,
  onClear,
  placeholder = "Set date",
  minDate,
  defaultMonth: defaultMonthProp,
  /** When set and no value exists, clicking the trigger auto-saves this date. */
  autoSelectValue,
  disabled = false,
  ariaLabel,
}: {
  value: string | null; // ISO "2026-06-15"
  onSelect: (iso: string) => void;
  onClear?: () => void;
  placeholder?: string;
  minDate?: string | null;
  /** Hint month to show when no value is set (e.g. the itinerary day's date). */
  defaultMonth?: string | null;
  /** Auto-save this date on first click instead of opening the calendar. */
  autoSelectValue?: string | null;
  disabled?: boolean;
  ariaLabel: string;
}) {
  const [open, setOpen] = useState(false);
  const selected = value ? isoToDate(value) : undefined;
  const fromDate = minDate ? isoToDate(minDate) : undefined;
  const hintDate = defaultMonthProp ? isoToDate(defaultMonthProp) : undefined;
  const [month, setMonth] = useState<Date | undefined>(
    selected ?? fromDate ?? hintDate ?? new Date()
  );

  // Sync calendar month when value changes externally
  useEffect(() => {
    if (selected) setMonth(selected);
    else if (fromDate) setMonth(fromDate);
    else if (hintDate) setMonth(hintDate);
  }, [value, minDate, defaultMonthProp]); // eslint-disable-line react-hooks/exhaustive-deps

  // When no value and autoSelectValue is provided, clicking the trigger
  // auto-saves instead of opening the calendar (fewer clicks).
  const handleTriggerClick = useCallback(() => {
    if (!value && autoSelectValue) {
      onSelect(autoSelectValue);
    }
  }, [value, autoSelectValue, onSelect]);

  // Show the suggested date in the placeholder when autoSelectValue is available
  const displayPlaceholder =
    !value && autoSelectValue
      ? format(isoToDate(autoSelectValue), "MMM d")
      : placeholder;

  return (
    <Popover
      open={disabled ? false : open}
      onOpenChange={(next) => {
        if (disabled) return;
        // Block the popover from opening when auto-select fires
        if (next && !value && autoSelectValue) return;
        setOpen(next);
      }}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          disabled={disabled}
          onClick={handleTriggerClick}
          className={cn(
            "flex h-8 items-center gap-1.5 rounded-md border bg-background px-2 text-xs transition-colors duration-150",
            "hover:border-border focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
            value
              ? "border-border/60 text-foreground"
              : "border-dashed border-border/40 text-muted-foreground/50",
            disabled && "opacity-60"
          )}
          aria-label={ariaLabel}
        >
          <CalendarDays size={11} className="shrink-0 opacity-50" />
          <span className="whitespace-nowrap">
            {value
              ? format(isoToDate(value), "MMM d, yyyy")
              : displayPlaceholder}
          </span>
          {value && onClear && !disabled && (
            <span
              role="button"
              tabIndex={0}
              onClick={(e) => {
                e.stopPropagation();
                onClear();
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.stopPropagation();
                  e.preventDefault();
                  onClear();
                }
              }}
              className="touch-target -mr-0.5 rounded-full p-0.5 text-muted-foreground/40 hover:text-foreground"
              aria-label="Clear date"
            >
              <X size={10} />
            </span>
          )}
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-auto p-0" align="start" collisionPadding={8}>
        <Calendar
          mode="single"
          selected={selected}
          onSelect={(date) => {
            if (date) {
              onSelect(format(date, "yyyy-MM-dd"));
              setOpen(false);
            }
          }}
          month={month}
          onMonthChange={setMonth}
          disabled={fromDate ? { before: fromDate } : undefined}
          initialFocus
        />
      </PopoverContent>
    </Popover>
  );
}

/** Say what was not saved, e.g. "Time: Failed to save". */
function describeFailure(payload: BookingUpsertPayload, msg: string): string {
  const keys = [...Object.keys(payload), ...(payload.clear_fields ?? [])];
  const labels: [string, string][] = [
    ["booking_time", "Time"],
    ["booking_date", "Date"],
    ["party_members", "Guests"],
    ["booked_by", "Who booked"],
    ["price_", "Cost"],
    ["confirmation_code", "Confirmation code"],
    ["booking_url", "Link"],
    ["status", "Status"],
  ];
  const label = labels.find(([prefix]) =>
    keys.some((k) => k.startsWith(prefix))
  )?.[1];
  return label ? `${label}: ${msg}` : msg;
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
  dayDate,
}: BookingDetailsSectionProps) {
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showEndDate, setShowEndDate] = useState(false);
  const [currencySearch, setCurrencySearch] = useState("");
  const [currencyOpen, setCurrencyOpen] = useState(false);
  const priceRef = useRef<HTMLInputElement>(null);
  const [failedPayload, setFailedPayload] =
    useState<BookingUpsertPayload | null>(null);
  const [justSaved, setJustSaved] = useState(false);
  const savedTimerRef = useRef<ReturnType<typeof setTimeout>>(undefined);
  const enterEditOnCreateRef = useRef(false);

  // Local state for booking details — initialized from prop, updated on save.
  // The itinerary tree only contains a lean subset (id, status, time,
  // party_size, confirmation_code, booked_by_name). Rich fields like
  // party_members, notes, price, url are fetched on demand when entering
  // edit mode and merged into local state.
  const [local, setLocal] = useState<Partial<BookingData>>({});
  const [fetchedForId, setFetchedForId] = useState<string | null>(null);

  // Merge prop booking with local overrides
  // While a save error is shown, picker fields (not typed text inputs, which
  // are uncontrolled and keep their own draft) display the attempted value.
  const attempt = error && failedPayload ? failedPayload : null;
  const attemptOverlay: Partial<BookingData> = {};
  if (attempt) {
    if (attempt.booking_date_start !== undefined)
      attemptOverlay.booking_date_start = attempt.booking_date_start;
    if (attempt.booking_date_end !== undefined)
      attemptOverlay.booking_date_end = attempt.booking_date_end;
    if (attempt.party_members !== undefined)
      attemptOverlay.party_members = attempt.party_members;
    if (attempt.booked_by_member_id !== undefined)
      attemptOverlay.booked_by_member_id = attempt.booked_by_member_id;
    if (attempt.booked_by_name !== undefined)
      attemptOverlay.booked_by_name = attempt.booked_by_name;
    if (attempt.clear_fields?.includes("booking_date_start")) {
      attemptOverlay.booking_date_start = null;
      attemptOverlay.booking_date_end = null;
    }
    if (attempt.clear_fields?.includes("booking_date_end"))
      attemptOverlay.booking_date_end = null;
  }
  const merged: BookingData | null = booking
    ? { ...booking, ...local, ...attemptOverlay }
    : null;

  // Reset local state when the prop booking ID changes (different location).
  // Skip the editing reset when we just created a booking (enterEditOnCreateRef).
  useEffect(() => {
    setLocal({});
    if (enterEditOnCreateRef.current) {
      enterEditOnCreateRef.current = false;
    } else {
      setEditing(false);
    }
    setShowEndDate(false);
    setFetchedForId(null);
  }, [booking?.id]);

  // Fetch full booking details on demand (when entering edit mode).
  // The itinerary tree carries enough for the collapsed summary (status,
  // time, party_size, price, confirmation_code, booked_by_name). Rich
  // fields (party_members, notes, url) are only needed in edit mode.
  const fetchFullBooking = useCallback(async () => {
    if (!tripId || !booking?.id || fetchedForId === booking.id) return;
    try {
      const full = await api.bookings.get(tripId, locationId);
      setLocal((prev) => ({
        ...prev,
        party_members:
          prev.party_members ??
          full.party_members?.map((m) => ({
            member_id: m.member_id,
            name: m.name,
          })) ??
          [],
        booked_by_member_id:
          prev.booked_by_member_id ?? full.booked_by_member_id ?? null,
        booked_by_name: prev.booked_by_name ?? full.booked_by_name ?? null,
        notes: prev.notes ?? full.notes ?? null,
        booking_url: prev.booking_url ?? full.booking_url ?? null,
        price_amount: prev.price_amount ?? full.price_amount ?? null,
        price_currency: prev.price_currency ?? full.price_currency ?? null,
        booking_time: prev.booking_time ?? full.booking_time ?? null,
        confirmation_code:
          prev.confirmation_code ?? full.confirmation_code ?? null,
        booking_date_start:
          prev.booking_date_start ?? full.booking_date_start ?? null,
        booking_date_end:
          prev.booking_date_end ?? full.booking_date_end ?? null,
      }));
      setFetchedForId(booking.id);
    } catch {
      // Non-critical: edit mode still works with lean data
    }
  }, [tripId, locationId, booking?.id, fetchedForId]);

  useEffect(() => () => clearTimeout(savedTimerRef.current), []);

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

  /* ---- Enter edit mode + lazy fetch ---- */
  const enterEditMode = useCallback(() => {
    setEditing(true);
    fetchFullBooking();
  }, [fetchFullBooking]);

  /* ---- Save helper ---- */
  const markSaved = useCallback(() => {
    setJustSaved(true);
    clearTimeout(savedTimerRef.current);
    savedTimerRef.current = setTimeout(() => setJustSaved(false), 2000);
  }, []);

  const saveField = useCallback(
    async (payload: BookingUpsertPayload) => {
      if (!onSave) return;
      clearTimeout(savedTimerRef.current);
      setJustSaved(false);
      setSaving(true);
      setError(null);
      setFailedPayload(null);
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
        markSaved();
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Failed to save";
        // Persistent until retried, dismissed or superseded by a new save.
        setFailedPayload(payload);
        setError(describeFailure(payload, msg));
      } finally {
        setSaving(false);
      }
    },
    [onSave, markSaved]
  );

  const createBooking = useCallback(async () => {
    setSaving(true);
    setError(null);
    setFailedPayload(null);
    try {
      await onSave?.({ status: "pending" });
      enterEditOnCreateRef.current = true;
      setEditing(true);
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : "Failed to create booking";
      setFailedPayload({ status: "pending" });
      setError(`Booking was not created: ${msg}`);
    } finally {
      setSaving(false);
    }
  }, [onSave]);

  const retryFailed = useCallback(() => {
    if (!failedPayload) return;
    if (!booking) {
      void createBooking();
    } else {
      void saveField(failedPayload);
    }
  }, [failedPayload, booking, createBooking, saveField]);

  // Dismiss hides the message only; typed text lives in uncontrolled inputs
  // and is never reset here.
  const dismissError = useCallback(() => {
    setError(null);
    setFailedPayload(null);
  }, []);

  const saveState = saving
    ? "saving"
    : error
      ? "error"
      : justSaved
        ? "saved"
        : "idle";

  /* ---- No booking: show add button ---- */
  if (!merged) {
    if (!canEdit) return null;
    return (
      <div className="flex flex-col items-start gap-1">
        <button
          type="button"
          onClick={() => void createBooking()}
          disabled={saving}
          className="flex items-center gap-1.5 text-xs text-muted-foreground/50 transition-colors hover:text-muted-foreground"
        >
          <Ticket size={11} className="shrink-0" />
          Add booking details...
        </button>
        <SaveStatus
          status={saveState === "error" ? "error" : "idle"}
          message={error ?? undefined}
          onRetry={retryFailed}
          onDismiss={dismissError}
        />
      </div>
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
  const safeBookingUrl = safeHttpUrl(merged.booking_url);
  const hasUrl = !!safeBookingUrl;
  const hasDate = !!merged.booking_date_start;
  const timeDisplay = hasTime
    ? formatTime(extractTime(merged.booking_time))
    : "";
  const dateDisplay = hasDate
    ? formatDateRange(merged.booking_date_start, merged.booking_date_end)
    : "";

  /* ---- Display mode (collapsed summary) ---- */
  if (!editing) {
    const hasAnyDetail =
      hasDate || hasTime || hasConfCode || hasPrice || hasParty || hasBookedBy;
    if (!hasAnyDetail && !canEdit) return null;
    if (!hasAnyDetail && canEdit) {
      return (
        <button
          type="button"
          onClick={enterEditMode}
          className="flex items-center gap-1.5 text-xs text-muted-foreground/50 transition-colors hover:text-muted-foreground"
        >
          <Ticket size={11} className="shrink-0" />
          Add booking details...
        </button>
      );
    }

    /* Compact inline summary — boarding-pass stub with booking details.
     *
     * Priority: time > date (temporal), then guests, price, confCode.
     * Date and confCode are fallback fragments — they appear when
     * the primary fields (time/guests/price) leave the line too sparse.
     */
    const fragments: React.ReactNode[] = [];

    if (hasTime) {
      fragments.push(
        <span key="time" className="font-semibold">
          {timeDisplay}
        </span>
      );
    } else if (hasDate) {
      fragments.push(
        <span key="date" className="font-semibold">
          {dateDisplay}
        </span>
      );
    }

    if (hasParty) {
      fragments.push(
        <span key="party" className="flex items-center gap-0.5">
          <User size={10} className="shrink-0 opacity-60" />
          <span className="font-semibold">{partyCount}</span>
        </span>
      );
    }

    if (hasPrice) {
      fragments.push(
        <span key="price" className="font-semibold">
          {formatPrice(merged.price_amount, merged.price_currency)}
        </span>
      );
    }

    const isConfirmed = merged.status === "confirmed";

    return (
      <div
        className={cn(
          "group/booking inline-flex w-fit items-center gap-0 text-xs",
          canEdit && "cursor-pointer"
        )}
        onClick={canEdit ? enterEditMode : undefined}
        role={canEdit ? "button" : undefined}
        tabIndex={canEdit ? 0 : undefined}
        onKeyDown={
          canEdit
            ? (e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  enterEditMode();
                }
              }
            : undefined
        }
        aria-label={canEdit ? "Edit booking details" : undefined}
      >
        {/* ── Main stub: status bg + ticket icon + data fragments ── */}
        <div
          className={cn(
            "flex items-center gap-2 border py-1 pl-2 transition-colors duration-150",
            hasConfCode
              ? "rounded-l-md border-r-0 pr-2.5"
              : "rounded-md pr-2.5",
            isConfirmed
              ? "border-booking-done-border bg-booking-done-bg text-booking-done-text"
              : "border-booking-pending-border bg-booking-pending-bg text-booking-pending-text",
            canEdit &&
              isConfirmed &&
              "group-hover/booking:bg-booking-done-border/30",
            canEdit &&
              !isConfirmed &&
              "group-hover/booking:bg-booking-pending-border/30"
          )}
        >
          <Ticket
            size={11}
            className="shrink-0 opacity-50"
            aria-hidden="true"
          />

          {fragments.map((frag, i) => (
            <span key={i} className="flex items-center gap-2">
              {i > 0 && <span className="opacity-30">&middot;</span>}
              {frag}
            </span>
          ))}

          {/* Pencil inside main stub when no conf code */}
          {!hasConfCode && canEdit && (
            <Pencil
              size={8}
              className="shrink-0 opacity-0 transition-opacity duration-150 group-hover/booking:opacity-40 hover-none:opacity-30"
            />
          )}
        </div>

        {/* ── Perforated divider + conf code tear-off tab (only when conf code exists) ── */}
        {hasConfCode && (
          <>
            <div
              className={cn(
                "flex h-[26px] w-px flex-col items-center justify-evenly",
                isConfirmed
                  ? "bg-booking-done-border"
                  : "bg-booking-pending-border"
              )}
              aria-hidden="true"
            >
              {[0, 1, 2].map((i) => (
                <span
                  key={i}
                  className="block h-[3px] w-px rounded-full bg-background"
                />
              ))}
            </div>

            <div
              className={cn(
                "flex items-center gap-1.5 rounded-r-md border border-l-0 py-1 pl-2 pr-2 transition-colors duration-150",
                isConfirmed
                  ? "border-booking-done-border bg-booking-done-bg/60"
                  : "border-booking-pending-border bg-booking-pending-bg/60",
                canEdit &&
                  isConfirmed &&
                  "group-hover/booking:bg-booking-done-border/20",
                canEdit &&
                  !isConfirmed &&
                  "group-hover/booking:bg-booking-pending-border/20"
              )}
            >
              <span className="ph-mask font-mono text-[10px] font-medium tracking-tight opacity-70">
                {merged.confirmation_code}
              </span>
              {canEdit && (
                <Pencil
                  size={8}
                  className="shrink-0 opacity-0 transition-opacity duration-150 group-hover/booking:opacity-40 hover-none:opacity-30"
                />
              )}
            </div>
          </>
        )}
      </div>
    );
  }

  const inputClass = cn(
    "h-8 w-full rounded-md border border-border/60 bg-background px-2.5 text-xs text-foreground outline-none transition-colors duration-150",
    "focus:border-brand/40 focus:ring-1 focus:ring-brand/20",
    "placeholder:text-muted-foreground/40",
    saving && "opacity-60"
  );

  const labelClass =
    "mb-1 flex items-center gap-1 text-[11px] font-medium text-muted-foreground";

  /* ---- Edit mode — compact, visually structured ---- */
  return (
    <div
      className="overflow-hidden rounded-xl border border-border/40 bg-card"
      onClick={(e) => e.stopPropagation()}
    >
      {/* Status accent strip */}
      <div
        className={cn(
          "h-0.5",
          merged.status === "confirmed"
            ? "bg-booking-done-text/40"
            : "bg-booking-pending-text/40"
        )}
        aria-hidden="true"
      />

      {/* Header bar */}
      <div className="flex items-center justify-between px-3 py-2">
        <div className="flex items-center gap-2">
          <Ticket size={12} className="text-muted-foreground/60" />
          <span className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
            Booking details
          </span>
          {saving && (
            <LoadingSpinner
              size="sm"
              className="h-3 w-3 text-muted-foreground/40"
            />
          )}
          {saveState !== "error" && <SaveStatus status={saveState} />}
        </div>
        <button
          type="button"
          onClick={() => setEditing(false)}
          className="touch-target rounded-md p-1 text-muted-foreground/40 transition-colors duration-150 hover:bg-muted/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          aria-label="Close booking editor"
        >
          <X size={14} />
        </button>
      </div>

      {/* Save error: persistent until retried, dismissed or superseded */}
      {saveState === "error" && (
        <div className="mx-3 mb-2 rounded-md bg-destructive/10 px-2.5 py-1.5">
          <SaveStatus
            status="error"
            message={error ?? undefined}
            onRetry={retryFailed}
            onDismiss={dismissError}
          />
        </div>
      )}

      {/* === Booking fields section === */}
      <div className="space-y-1.5 px-3 pb-2.5">
        {/* Row 0: Date (single or range) + Time + Guests */}
        <div className="flex flex-wrap items-end gap-x-2 gap-y-1.5">
          <div className="shrink-0">
            <label className={labelClass}>
              <CalendarDays size={11} className="shrink-0" />
              Date
            </label>
            <BookingDatePicker
              value={merged.booking_date_start}
              onSelect={(iso) => saveField({ booking_date_start: iso })}
              onClear={() =>
                saveField({
                  clear_fields: ["booking_date_start", "booking_date_end"],
                })
              }
              defaultMonth={dayDate}
              autoSelectValue={dayDate}
              disabled={saving}
              ariaLabel="Booking start date"
            />
          </div>
          {merged.booking_date_end != null || showEndDate ? (
            <div className="shrink-0">
              <label className={labelClass}>
                <span className="text-[11px]">&rarr;</span>
                End date
              </label>
              <BookingDatePicker
                value={merged.booking_date_end}
                onSelect={(iso) => {
                  saveField({
                    booking_date_end: iso,
                    // Always include start date to satisfy DB constraint
                    // (chk_booking_date_range: end requires start)
                    ...(merged.booking_date_start
                      ? { booking_date_start: merged.booking_date_start }
                      : {}),
                  });
                  setShowEndDate(false);
                }}
                onClear={() => {
                  saveField({ clear_fields: ["booking_date_end"] });
                  setShowEndDate(false);
                }}
                minDate={merged.booking_date_start}
                defaultMonth={merged.booking_date_start ?? dayDate}
                disabled={saving}
                ariaLabel="Booking end date"
              />
            </div>
          ) : (
            merged.booking_date_start &&
            !saving && (
              <button
                type="button"
                onClick={() => setShowEndDate(true)}
                className="mb-0.5 self-end text-[11px] text-muted-foreground/50 transition-colors hover:text-muted-foreground"
                aria-label="Add end date for a date range"
              >
                + range
              </button>
            )
          )}
          <div className="shrink-0">
            <label className={labelClass}>
              <Clock size={11} className="shrink-0" />
              Time
            </label>
            <TimeInput
              defaultValue={extractTime(merged.booking_time)}
              onSave={(val) => {
                const prev = extractTime(merged.booking_time);
                if (val === prev) return;
                if (val) {
                  saveField({ booking_time: `${val}:00` });
                } else {
                  saveField({ clear_fields: ["booking_time"] });
                }
              }}
              disabled={saving}
            />
          </div>
          <div className="min-w-0 flex-1">
            <label className={labelClass}>
              <User size={11} className="shrink-0" />
              Guests
            </label>
            <PartyMemberPicker
              selected={merged.party_members}
              tripMembers={tripMembers}
              onChange={(members) => saveField({ party_members: members })}
              disabled={saving}
              avatarMode
            />
          </div>
        </div>

        {/* Row 1: Cost + Confirmation + Who booked */}
        <div className="flex flex-wrap items-end gap-x-2 gap-y-1.5">
          <div className="shrink-0">
            <label className={labelClass}>
              <Ticket size={11} className="shrink-0" />
              Cost
            </label>
            <div className="flex w-[14ch] items-center">
              <Popover
                open={currencyOpen}
                onOpenChange={(next) => {
                  if (!next) setCurrencySearch("");
                  setCurrencyOpen(next);
                }}
              >
                <PopoverTrigger asChild>
                  <button
                    type="button"
                    className="inline-flex h-8 items-center gap-0.5 rounded-l-md border border-border/60 bg-muted/30 px-2 text-[11px] font-medium text-muted-foreground transition-colors duration-150 hover:bg-muted/60 focus-visible:border-brand/40 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-brand/20"
                  >
                    {editCurrency}
                    <ChevronDown size={9} className="opacity-40" />
                  </button>
                </PopoverTrigger>
                <PopoverContent
                  align="start"
                  className="w-[min(14rem,calc(100vw-2rem))] p-0"
                  onOpenAutoFocus={(e) => e.preventDefault()}
                >
                  <div className="p-1.5 pb-0">
                    <input
                      type="text"
                      value={currencySearch}
                      onChange={(e) => setCurrencySearch(e.target.value)}
                      placeholder="Search currency..."
                      autoFocus
                      className="h-7 w-full rounded-md border border-border/60 bg-background px-2 text-xs text-foreground placeholder:text-muted-foreground/50 focus:border-brand/40 focus:outline-none focus:ring-1 focus:ring-brand/20"
                    />
                  </div>
                  <div className="max-h-48 overflow-y-auto p-1">
                    {CURRENCIES.filter((c) => {
                      if (!currencySearch) return true;
                      const q = currencySearch.toLowerCase();
                      return (
                        c.code.toLowerCase().includes(q) ||
                        c.name.toLowerCase().includes(q)
                      );
                    }).map((c) => (
                      <button
                        key={c.code}
                        type="button"
                        onClick={() => {
                          setEditCurrency(c.code);
                          setCurrencySearch("");
                          setCurrencyOpen(false);
                          // Save currency immediately with current price
                          const currentPrice = priceRef.current?.value.trim();
                          const amount = currentPrice
                            ? parseFloat(currentPrice)
                            : merged.price_amount;
                          if (amount != null) {
                            saveField({
                              price_currency: c.code,
                              price_amount: amount,
                            });
                          }
                        }}
                        className={cn(
                          "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors hover:bg-muted/60",
                          c.code === editCurrency && "bg-muted/40 font-medium"
                        )}
                      >
                        <span className="w-8 shrink-0 font-medium">
                          {c.code}
                        </span>
                        <span className="min-w-0 truncate text-muted-foreground">
                          {c.name}
                        </span>
                      </button>
                    ))}
                  </div>
                </PopoverContent>
              </Popover>
              <input
                ref={priceRef}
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
                  "h-8 min-w-0 flex-1 rounded-r-md border border-l-0 border-border/60 bg-background px-2.5 text-xs text-foreground outline-none transition-colors duration-150",
                  "focus:border-brand/40 focus:ring-1 focus:ring-brand/20",
                  "placeholder:text-muted-foreground/40",
                  saving && "opacity-60"
                )}
                min={0}
                step="0.01"
              />
            </div>
          </div>
          <div className="shrink-0">
            <label className={labelClass}>
              <span className="text-[11px] font-semibold">#</span>
              Confirmation
            </label>
            <div className="flex w-[16ch] items-center gap-0.5">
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
          <div className="w-[11rem] shrink-0">
            <label className={labelClass}>
              <User size={11} className="shrink-0" />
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
              compact
              disabled={saving}
            />
          </div>
        </div>
      </div>

      {/* === Additional info section === */}
      <div className="space-y-2 border-t border-border/30 bg-muted/20 px-3 py-2.5 last:rounded-b-xl">
        {/* Link */}
        <div>
          <label className={labelClass}>
            <Link2 size={11} className="shrink-0" />
            Link
          </label>
          <div className="flex items-center gap-1">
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
              placeholder="https://..."
              disabled={saving}
              className={inputClass}
            />
            {hasUrl && (
              <a
                href={safeBookingUrl!}
                target="_blank"
                rel="noopener noreferrer"
                className="touch-target shrink-0 rounded p-1.5 text-muted-foreground/60 transition-colors duration-150 hover:bg-muted/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                aria-label="Open booking link"
              >
                <ExternalLink size={12} />
              </a>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
