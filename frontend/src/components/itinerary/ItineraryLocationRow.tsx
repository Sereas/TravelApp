"use client";

import { useState, useRef, useEffect, useCallback } from "react";
import type { ItineraryOptionLocation } from "@/lib/api";
import { ImageLightbox } from "@/components/ui/image-lightbox";
import { CategoryIcon } from "@/components/locations/CategoryIcon";
import { LoadingSpinner } from "@/components/feedback/LoadingSpinner";
import { SaveStatus } from "@/components/feedback/SaveStatus";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  TIME_PERIODS,
  TIME_PERIOD_LABELS,
  normalizeTimePeriod,
  type TimePeriod,
} from "@/lib/itinerary-derived";
import type { RowMove } from "@/lib/itinerary-mutations";
import {
  CATEGORY_META,
  CATEGORY_OPTIONS,
  type CategoryKey,
} from "@/lib/location-constants";
import { cn } from "@/lib/utils";
import { tokenColor } from "@/lib/design-tokens";
import { useReadOnly } from "@/lib/read-only-context";
import { AnimatePresence, motion } from "motion/react";
import { safeHttpUrl } from "@/lib/safe-url";
import {
  BookingDetailsSection,
  type BookingData,
} from "./BookingDetailsSection";
import {
  Sunrise,
  Sun,
  Sunset,
  Moon,
  Ticket,
  ExternalLink,
  GripVertical,
  ArrowUp,
  ArrowDown,
  Plus,
  X,
  ChevronDown,
  Car,
  Clock,
  Footprints,
  TrainFront,
  Pencil,
  Check,
  CircleAlert,
} from "lucide-react";

const TIME_META: Record<
  string,
  {
    label: string;
    icon: React.ComponentType<{ className?: string; size?: number | string }>;
    bg: string;
    text: string;
  }
> = {
  morning: {
    label: "Morning",
    icon: Sunrise,
    bg: "bg-time-morning-bg",
    text: "text-time-morning-text",
  },
  afternoon: {
    label: "Afternoon",
    icon: Sun,
    bg: "bg-time-afternoon-bg",
    text: "text-time-afternoon-text",
  },
  evening: {
    label: "Evening",
    icon: Sunset,
    bg: "bg-time-evening-bg",
    text: "text-time-evening-text",
  },
  night: {
    label: "Night",
    icon: Moon,
    bg: "bg-time-night-bg",
    text: "text-time-night-text",
  },
};

/** 44px rows on touch devices (DESIGN.md: 44x44 minimum targets). */
const menuItemClass = "hover-none:min-h-11";

const TRANSPORT_ICONS = {
  walk: Footprints,
  drive: Car,
  transit: TrainFront,
} as const;

function formatHoursLines(value: string | null | undefined): string[] {
  if (!value) return [];
  const normalized = value.replace(/\r\n/g, "\n");
  if (/[|;]/.test(normalized)) {
    return normalized
      .split(/[|;]+/)
      .map((v) => v.trim())
      .filter(Boolean);
  }
  if (/\n/.test(normalized)) {
    return normalized
      .split("\n")
      .map((v) => v.trim())
      .filter(Boolean);
  }
  const trimmed = normalized.trim();
  return trimmed ? [trimmed] : [];
}

function formatDuration(seconds: number): string {
  const totalMin = Math.round(seconds / 60);
  if (totalMin < 60) return `${totalMin} min`;
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  return m === 0 ? `${h}h` : `${h}h ${m}min`;
}

function formatSegmentMetrics(
  segment:
    | {
        duration_seconds?: number | null;
        distance_meters?: number | null;
      }
    | null
    | undefined
): string {
  if (
    !segment ||
    (segment.duration_seconds == null && segment.distance_meters == null)
  ) {
    return "-- --";
  }
  const dur =
    segment.duration_seconds != null
      ? formatDuration(segment.duration_seconds)
      : "--";
  const dist =
    segment.distance_meters != null
      ? (() => {
          const km = segment.distance_meters / 1000;
          const decimals = km >= 10 ? 0 : 1;
          return `${km.toFixed(decimals)} km`;
        })()
      : "--";
  return `${dur} / ${dist}`;
}

/* ------------------------------------------------------------------ */
/*  Booking badge — three-state cycle with optimistic update          */
/* ------------------------------------------------------------------ */

const BOOKING_CYCLE: Record<string, string> = {
  no: "yes",
  yes: "yes_done",
  yes_done: "no",
};

function BookingBadge({
  status,
  saving,
  error,
  canEdit,
  onToggle,
}: {
  status: string; // "no" | "yes" | "yes_done"
  saving: boolean;
  error: boolean;
  canEdit: boolean;
  onToggle: () => void;
}) {
  const isNo = status === "no";
  const isDone = status === "yes_done";

  // "no" state: show a subtle add-booking affordance on hover (edit mode only)
  if (isNo) {
    if (!canEdit) return null;
    return (
      <button
        type="button"
        className="shrink-0 inline-flex items-center gap-1 rounded-full border border-transparent px-1.5 py-0.5 text-3xs font-medium text-muted-foreground/40 opacity-0 transition-opacity hover:text-muted-foreground hover:border-border/60 focus-visible:opacity-100 hover-none:text-muted-foreground/70 hover-none:opacity-100 hover-hover:group-hover:opacity-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
        aria-label="Mark as needs booking"
        onClick={(e) => {
          e.stopPropagation();
          onToggle();
        }}
      >
        <Ticket size={9} />
        Booking
      </button>
    );
  }

  // "yes" or "yes_done": show the colored badge, clickable in edit mode
  const badge = (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1 rounded-full border px-1.5 py-0.5 text-3xs font-bold transition-colors duration-150",
        isDone
          ? "border-booking-done-border bg-booking-done-bg text-booking-done-text"
          : "border-booking-pending-border bg-booking-pending-bg text-booking-pending-text",
        error && "border-destructive/40 bg-destructive/10 text-destructive",
        canEdit && "cursor-pointer hover:opacity-80"
      )}
    >
      {saving ? (
        <LoadingSpinner size="sm" className="h-[9px] w-[9px]" />
      ) : error ? (
        <CircleAlert size={9} />
      ) : isDone ? (
        <Check size={9} />
      ) : (
        <Ticket size={9} />
      )}
      {isDone ? "Booked" : "Book"}
    </span>
  );

  if (!canEdit) return badge;

  return (
    <motion.button
      type="button"
      className="shrink-0 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring rounded-full"
      aria-label={isDone ? "Mark as not booked" : "Mark as booked"}
      onClick={(e) => {
        e.stopPropagation();
        onToggle();
      }}
      whileTap={{ scale: 0.95 }}
    >
      {badge}
    </motion.button>
  );
}

/* ------------------------------------------------------------------ */
/*  Inline note editor                                                 */
/* ------------------------------------------------------------------ */

function InlineNoteEditor({
  note,
  saving,
  error,
  onSave,
  onCancel,
}: {
  note: string;
  saving: boolean;
  error: string | null;
  onSave: (text: string) => void;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState(note);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const ta = textareaRef.current;
    if (ta) {
      ta.focus();
      ta.setSelectionRange(ta.value.length, ta.value.length);
    }
  }, []);

  // Auto-resize textarea to fit content
  useEffect(() => {
    const ta = textareaRef.current;
    if (ta) {
      ta.style.height = "auto";
      ta.style.height = `${ta.scrollHeight}px`;
    }
  }, [draft]);

  const handleSave = useCallback(() => {
    if (saving) return;
    const trimmed = draft.trim();
    // Only save if the value actually changed
    if (trimmed === note.trim()) {
      onCancel();
      return;
    }
    onSave(trimmed);
  }, [saving, draft, note, onSave, onCancel]);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onCancel();
      }
      if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        handleSave();
      }
    },
    [onCancel, handleSave]
  );

  return (
    <div className="space-y-1">
      <textarea
        ref={textareaRef}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={handleSave}
        onKeyDown={handleKeyDown}
        disabled={saving}
        className={cn(
          "w-full resize-none rounded-md border bg-background px-2.5 py-2 text-sm leading-relaxed text-foreground outline-none transition-colors duration-150",
          "focus:border-brand/40 focus:ring-1 focus:ring-brand/20",
          saving && "opacity-60",
          error ? "border-destructive/40" : "border-border/60"
        )}
        rows={1}
        placeholder="Add a note..."
      />
      {error && (
        <p className="flex items-center gap-1 text-2xs text-destructive">
          <CircleAlert size={10} className="shrink-0" />
          {error}
        </p>
      )}
      <p className="text-3xs text-muted-foreground/50">
        {saving ? "Saving..." : "Esc to cancel \u00b7 \u2318Enter to save"}
      </p>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/*  Main component                                                     */
/* ------------------------------------------------------------------ */

interface RouteInfo {
  route: {
    route_id: string;
    transport_mode: string;
    option_location_ids: string[];
    segments?: Array<{
      segment_order: number;
      duration_seconds?: number | null;
      distance_meters?: number | null;
      encoded_polyline?: string | null;
      estimate_basis?: "departure_now" | null;
    }>;
  };
  idx: number;
  color: {
    token: string;
  };
}

const ROUTE_MODE_ADJECTIVE: Record<string, string> = {
  walk: "walking",
  drive: "driving",
  transit: "transit",
};

function joinRouteNames(infos: RouteInfo[]): string {
  const names = infos.map(
    (i) =>
      ROUTE_MODE_ADJECTIVE[i.route.transport_mode] ?? i.route.transport_mode
  );
  const list =
    names.length > 1
      ? `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`
      : names[0];
  return `the ${list} ${infos.length > 1 ? "routes" : "route"}`;
}

/**
 * What removing this stop does to the routes it belongs to, mirroring the
 * `remove_location_from_option` RPC: a route left with fewer than two stops
 * is deleted; a longer one loses the stop and is recalculated.
 */
export function describeRouteImpact(routeInfos: RouteInfo[]): string {
  const deleted = routeInfos.filter(
    (i) => i.route.option_location_ids.length - 1 < 2
  );
  const shortened = routeInfos.filter(
    (i) => i.route.option_location_ids.length - 1 >= 2
  );
  const parts: string[] = [];
  if (deleted.length > 0) {
    parts.push(
      `This also deletes ${joinRouteNames(deleted)}, which ${
        deleted.length > 1 ? "need" : "needs"
      } at least two stops.`
    );
  }
  if (shortened.length > 0) {
    parts.push(
      `It is also taken out of ${joinRouteNames(shortened)}, which ${
        shortened.length > 1 ? "are" : "is"
      } recalculated.`
    );
  }
  return parts.join(" ");
}

interface ItineraryLocationRowProps {
  optionLocation: ItineraryOptionLocation;
  expanded: boolean;
  isDrag: boolean;
  isDrop: boolean;
  isPickMode: boolean;
  picking: boolean;
  pickSeq: number;
  routeInfos: RouteInfo[];
  topConnectorColor: string | null;
  bottomConnectorColor: string | null;
  currentOptionId: string | null;
  dayId: string;
  calculatingRouteId: string | null;
  onTogglePick: (locationId: string) => void;
  onDragStart: (locationId: string, e: React.DragEvent) => void;
  onDragEnd: () => void;
  onDragOver: (locationId: string, e: React.DragEvent) => void;
  onDrop: (locationId: string, e: React.DragEvent) => void;
  onDropLeave: () => void;
  onToggleExpanded: (locationId: string) => void;
  /** Change this stop's time of day. Absence = read-only. */
  onSetTimePeriod?: (olId: string, period: TimePeriod) => void;
  /** Move this stop (menu / Alt+Arrow). Absence = no move controls. */
  onMove?: (olId: string, move: RowMove) => void;
  /** Index/count of this stop inside its time-of-day section. */
  positionInPeriod?: { index: number; count: number };
  onInspectLocation?: (locationId: string) => void;
  onRemoveLocation: (
    dayId: string,
    optionId: string,
    locationId: string
  ) => void;
  /** Called with location_id on mouseenter, null on mouseleave. */
  onLocationHover?: (locationId: string | null) => void;
  /** Save an updated note for this location. Absence = read-only. */
  onSaveNote?: (locationId: string, note: string) => Promise<void>;
  /** Toggle booking status for this location. Absence = read-only. */
  onToggleBooking?: (locationId: string, newStatus: string) => Promise<void>;
  /** Save booking details for this location. Absence = read-only. */
  onSaveBookingDetails?: (
    locationId: string,
    data: import("./BookingDetailsSection").BookingUpsertPayload
  ) => Promise<void>;
  /** Trip members for the party member picker. */
  tripMembers?: import("@/lib/api/types").TripMember[];
  /** Trip ID for fetching full booking details. */
  tripId?: string;
  /** The day's date (ISO) — passed to BookingDetailsSection for calendar preselection. */
  dayDate?: string | null;
}

export function ItineraryLocationRow({
  optionLocation,
  expanded,
  isDrag,
  isDrop,
  isPickMode,
  picking,
  pickSeq,
  routeInfos,
  topConnectorColor,
  bottomConnectorColor,
  currentOptionId,
  dayId,
  calculatingRouteId,
  onTogglePick,
  onDragStart,
  onDragEnd,
  onDragOver,
  onDrop,
  onDropLeave,
  onToggleExpanded,
  onSetTimePeriod,
  onMove,
  positionInPeriod = { index: 0, count: 1 },
  onInspectLocation,
  onRemoveLocation,
  onLocationHover,
  onSaveNote,
  onToggleBooking,
  onSaveBookingDetails,
  tripMembers,
  tripId,
  dayDate,
}: ItineraryLocationRowProps) {
  const readOnly = useReadOnly();
  const [lightboxOpen, setLightboxOpen] = useState(false);

  // Hidden until row hover on pointer devices; always shown (quietly) on
  // touch, where there is no hover to reveal it.
  const removeButton = (onRemove: () => void) => (
    <button
      type="button"
      className="shrink-0 rounded text-muted-foreground/30 opacity-0 transition hover:text-destructive focus-visible:text-destructive focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring hover-none:text-muted-foreground/70 hover-none:opacity-100 hover-hover:group-hover:opacity-100"
      aria-label={`Remove ${optionLocation.location.name}`}
      onClick={(event) => {
        event.stopPropagation();
        onRemove();
      }}
    >
      <X size={13} />
    </button>
  );

  // --- Note editing state ---
  const [editingNote, setEditingNote] = useState(false);
  const [noteSaving, setNoteSaving] = useState(false);
  const [noteError, setNoteError] = useState<string | null>(null);

  // --- Booking toggle state (Saving / Saved / Not saved — U2) ---
  const [bookingSave, setBookingSave] = useState<{
    status: "idle" | "saving" | "saved" | "error";
    message?: string;
    /** The status the user was trying to set — replayed by Retry. */
    attempted?: string;
  }>({ status: "idle" });
  const bookingSavedTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const bookingSaving = bookingSave.status === "saving";
  const bookingError = bookingSave.status === "error";

  // --- Reorder menu state ---
  const [gripMenuOpen, setGripMenuOpen] = useState(false);
  // Pointer-initiated opens are handled by onClick instead (so a press that
  // turns into a drag never flashes the menu, and touch taps toggle once).
  const gripPointer = useRef({ down: false, wasOpen: false });
  // Set when a menu choice moves this row; stops Radix returning focus to a
  // trigger that is about to remount (the day card restores focus instead).
  const movedByMenu = useRef(false);

  // Close note editor when card collapses
  useEffect(() => {
    if (!expanded) {
      setEditingNote(false);
      setNoteError(null);
    }
  }, [expanded]);

  useEffect(() => {
    return () => {
      if (bookingSavedTimer.current) clearTimeout(bookingSavedTimer.current);
    };
  }, []);

  const canEditNote = !readOnly && !!onSaveNote;
  const canEditBooking = !readOnly && !!onToggleBooking;
  const canEditBookingDetails = !readOnly && !!onSaveBookingDetails;

  // Derive BookingData from the summary embedded in the itinerary tree
  const bookingData: BookingData | null = optionLocation.location.booking?.id
    ? {
        id: optionLocation.location.booking.id,
        status:
          (optionLocation.location.booking.status as BookingData["status"]) ??
          "pending",
        booking_time: optionLocation.location.booking.booking_time ?? null,
        party_size: optionLocation.location.booking.party_size ?? null,
        party_members: [],
        booked_by_member_id: null,
        booked_by_name: optionLocation.location.booking.booked_by_name ?? null,
        confirmation_code:
          optionLocation.location.booking.confirmation_code ?? null,
        booking_url: null,
        notes: null,
        price_amount: optionLocation.location.booking.price_amount ?? null,
        price_currency: optionLocation.location.booking.price_currency ?? null,
        booking_date_start:
          optionLocation.location.booking.booking_date_start ?? null,
        booking_date_end:
          optionLocation.location.booking.booking_date_end ?? null,
      }
    : null;

  const handleSaveBookingDetails = useCallback(
    async (data: import("./BookingDetailsSection").BookingUpsertPayload) => {
      if (!onSaveBookingDetails) return;
      await onSaveBookingDetails(optionLocation.location_id, data);
    },
    [onSaveBookingDetails, optionLocation.location_id]
  );

  const canMoveEarlier = !!onMove && positionInPeriod.index > 0;
  const canMoveLater =
    !!onMove && positionInPeriod.index < positionInPeriod.count - 1;
  const tk = normalizeTimePeriod(optionLocation.time_period);
  const tm = TIME_META[tk];
  const TIcon = tm.icon;
  const booking = optionLocation.location.requires_booking ?? "no";
  const imageUrl =
    optionLocation.location.user_image_url || optionLocation.location.image_url;
  const catKey: CategoryKey =
    optionLocation.location.category &&
    CATEGORY_OPTIONS.includes(optionLocation.location.category as CategoryKey)
      ? (optionLocation.location.category as CategoryKey)
      : "Other";
  const catColor = CATEGORY_META[catKey].color;

  // --- Handlers ---

  const handleNoteSave = useCallback(
    async (text: string) => {
      if (!onSaveNote) return;
      setNoteSaving(true);
      setNoteError(null);
      try {
        await onSaveNote(optionLocation.location_id, text);
        setEditingNote(false);
      } catch (err) {
        setNoteError(
          err instanceof Error ? err.message : "Failed to save note"
        );
      } finally {
        setNoteSaving(false);
      }
    },
    [onSaveNote, optionLocation.location_id]
  );

  const runBookingToggle = useCallback(
    async (nextStatus: string) => {
      if (!onToggleBooking) return;
      if (bookingSavedTimer.current) clearTimeout(bookingSavedTimer.current);
      setBookingSave({ status: "saving", attempted: nextStatus });
      try {
        await onToggleBooking(optionLocation.location_id, nextStatus);
        setBookingSave({ status: "saved" });
        bookingSavedTimer.current = setTimeout(
          () =>
            setBookingSave((cur) =>
              cur.status === "saved" ? { status: "idle" } : cur
            ),
          1500
        );
      } catch (err) {
        // Persist until Retry, Dismiss, or the next edit — never imply a
        // save that was lost.
        setBookingSave({
          status: "error",
          message: err instanceof Error ? err.message : undefined,
          attempted: nextStatus,
        });
      }
    },
    [onToggleBooking, optionLocation.location_id]
  );

  const handleBookingToggle = useCallback(
    () => runBookingToggle(BOOKING_CYCLE[booking] ?? "no"),
    [runBookingToggle, booking]
  );

  // Determine if the expanded section should show at all.
  // In edit mode, always show it when expanded (so the user can add a note).
  const showBookingSection =
    booking !== "no" || bookingData || canEditBookingDetails;
  const hasExpandedContent =
    optionLocation.location.working_hours ||
    optionLocation.location.note ||
    canEditNote ||
    showBookingSection;

  return (
    <div
      className={cn(
        "flex gap-2 transition-opacity duration-300",
        isPickMode && !picking && "opacity-70"
      )}
    >
      <div className="flex w-5 shrink-0 justify-center pt-2">
        {readOnly ? (
          <div className="w-5" />
        ) : isPickMode ? (
          <button
            type="button"
            onClick={() => onTogglePick(optionLocation.id)}
            className={cn(
              "flex h-6 w-6 items-center justify-center rounded-full text-3xs font-bold transition-all duration-200",
              picking
                ? "bg-brand text-brand-foreground shadow-md shadow-brand/30 scale-110"
                : "border-2 border-dashed border-brand/30 text-brand/50 hover:border-brand hover:text-brand hover:scale-110"
            )}
          >
            {picking ? pickSeq : <Plus size={12} />}
          </button>
        ) : (
          <DropdownMenu
            modal={false}
            open={gripMenuOpen}
            onOpenChange={(next) => {
              // Opens caused by a pointer press are handled in onClick.
              if (next && gripPointer.current.down) return;
              setGripMenuOpen(next);
            }}
          >
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                data-ol-grip={optionLocation.id}
                className="touch-target flex h-6 w-5 cursor-grab items-center justify-center rounded text-muted-foreground/60 hover:text-foreground focus-visible:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring active:cursor-grabbing"
                draggable
                aria-label={`Reorder ${optionLocation.location.name}`}
                onPointerDown={() => {
                  gripPointer.current = { down: true, wasOpen: gripMenuOpen };
                }}
                onClick={() => {
                  setGripMenuOpen(!gripPointer.current.wasOpen);
                  gripPointer.current = { down: false, wasOpen: false };
                }}
                onKeyDown={(e) => {
                  gripPointer.current.down = false;
                  if (
                    e.altKey &&
                    (e.key === "ArrowUp" || e.key === "ArrowDown")
                  ) {
                    // Alt+Arrow moves in place; keep Radix from opening the
                    // menu on ArrowDown.
                    e.preventDefault();
                    e.stopPropagation();
                    const earlier = e.key === "ArrowUp";
                    if (earlier ? canMoveEarlier : canMoveLater) {
                      onMove?.(
                        optionLocation.id,
                        earlier ? "earlier" : "later"
                      );
                    }
                  }
                }}
                onDragStart={(event) => {
                  gripPointer.current = { down: false, wasOpen: false };
                  setGripMenuOpen(false);
                  onDragStart(optionLocation.id, event);
                }}
                onDragEnd={onDragEnd}
              >
                <GripVertical size={14} aria-hidden="true" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="start"
              collisionPadding={8}
              className="w-44"
              onCloseAutoFocus={(e) => {
                if (movedByMenu.current) {
                  e.preventDefault();
                  movedByMenu.current = false;
                }
              }}
            >
              <DropdownMenuItem
                disabled={!canMoveEarlier}
                className={menuItemClass}
                onSelect={() => {
                  movedByMenu.current = true;
                  onMove?.(optionLocation.id, "earlier");
                }}
              >
                <ArrowUp size={12} aria-hidden="true" />
                Move earlier
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={!canMoveLater}
                className={menuItemClass}
                onSelect={() => {
                  movedByMenu.current = true;
                  onMove?.(optionLocation.id, "later");
                }}
              >
                <ArrowDown size={12} aria-hidden="true" />
                Move later
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              {TIME_PERIODS.filter((p) => p !== tk).map((p) => {
                const meta = TIME_META[p];
                const PeriodIcon = meta.icon;
                return (
                  <DropdownMenuItem
                    key={p}
                    className={menuItemClass}
                    onSelect={() => {
                      movedByMenu.current = true;
                      onMove?.(optionLocation.id, { toPeriod: p });
                    }}
                  >
                    <PeriodIcon size={12} aria-hidden="true" />
                    Move to {TIME_PERIOD_LABELS[p]}
                  </DropdownMenuItem>
                );
              })}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>

      <div className="flex w-5 shrink-0 flex-col items-center">
        <div
          className={cn(
            "flex-1 rounded-full transition-all duration-300",
            topConnectorColor ? "w-[3px]" : "w-0"
          )}
          style={{ backgroundColor: topConnectorColor ?? "transparent" }}
        />
        <div
          className={cn(
            "shrink-0 rounded-full transition-all duration-300",
            topConnectorColor || bottomConnectorColor
              ? "h-3 w-3 ring-2 ring-card shadow-sm"
              : "h-2 w-2 border border-border/40"
          )}
          style={
            topConnectorColor || bottomConnectorColor
              ? {
                  backgroundColor:
                    topConnectorColor ?? bottomConnectorColor ?? undefined,
                }
              : undefined
          }
        />
        <div
          className={cn(
            "flex-1 rounded-full transition-all duration-300",
            bottomConnectorColor ? "w-[3px]" : "w-0"
          )}
          style={{ backgroundColor: bottomConnectorColor ?? "transparent" }}
        />
      </div>

      <div
        className={cn(
          "min-w-0 flex-1 pb-1",
          isDrop && "rounded-md bg-accent/60 ring-1 ring-inset ring-primary"
        )}
        onDragOver={(event) => onDragOver(optionLocation.id, event)}
        onDragLeave={onDropLeave}
        onDrop={(event) => onDrop(optionLocation.id, event)}
      >
        <div
          className={cn(
            "group flex items-center gap-3 rounded-xl border px-2 py-2 text-sm transition-all duration-200",
            isDrag && "opacity-40",
            isPickMode && picking
              ? "border-brand/30 bg-brand/5 shadow-md shadow-brand/10 ring-1 ring-brand/20"
              : expanded
                ? "border-primary/20 bg-primary/5 shadow-sm"
                : "border-border/40 bg-card hover:border-primary/10 hover:shadow-sm dark:border-card"
          )}
          onMouseEnter={() => onLocationHover?.(optionLocation.location_id)}
          onMouseLeave={() => onLocationHover?.(null)}
        >
          <button
            type="button"
            className="flex min-w-0 flex-1 items-center gap-3 text-left"
            onClick={() => {
              onInspectLocation?.(optionLocation.id);
              onToggleExpanded(optionLocation.id);
            }}
            aria-expanded={expanded}
          >
            <div className="relative shrink-0">
              <div
                className={cn(
                  "relative h-16 w-16 overflow-hidden rounded-lg bg-muted",
                  imageUrl && "cursor-pointer"
                )}
                onClick={
                  imageUrl
                    ? (e) => {
                        e.stopPropagation();
                        setLightboxOpen(true);
                      }
                    : undefined
                }
                role={imageUrl ? "button" : undefined}
                tabIndex={imageUrl ? 0 : undefined}
                onKeyDown={
                  imageUrl
                    ? (e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.stopPropagation();
                          e.preventDefault();
                          setLightboxOpen(true);
                        }
                      }
                    : undefined
                }
                aria-label={
                  imageUrl
                    ? `View ${optionLocation.location.name} photo`
                    : undefined
                }
              >
                {imageUrl ? (
                  <img
                    src={imageUrl}
                    alt={optionLocation.location.name}
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <div className="flex h-full w-full items-center justify-center bg-primary/5">
                    {optionLocation.location.category ? (
                      <CategoryIcon
                        category={catKey}
                        size={20}
                        className="text-primary/40"
                      />
                    ) : (
                      <span className="text-4xs font-bold uppercase tracking-widest text-muted-foreground/40">
                        Spot
                      </span>
                    )}
                  </div>
                )}
              </div>
              {routeInfos.length > 0 && (
                <span className="absolute -bottom-1.5 -right-1.5 inline-flex items-center gap-0.5 rounded-full bg-card p-[3px] shadow-sm">
                  {routeInfos.map((info) => (
                    <span
                      key={info.route.route_id}
                      className="inline-flex h-[18px] w-[18px] items-center justify-center rounded-full border-2 text-4xs font-bold"
                      style={{
                        borderColor: tokenColor(info.color.token),
                        color: tokenColor(info.color.token),
                      }}
                      title={`${info.route.transport_mode} route, stop ${info.idx + 1}`}
                    >
                      {info.idx + 1}
                    </span>
                  ))}
                </span>
              )}
            </div>
            <div className="min-w-0 flex-1">
              <div className="truncate font-bold text-foreground">
                {optionLocation.location.name}
              </div>
              <div className="mt-0.5 flex items-center gap-1.5 text-xs text-muted-foreground">
                {optionLocation.location.city && (
                  <span className="truncate">
                    {optionLocation.location.city}
                  </span>
                )}
                {optionLocation.location.city && catKey !== "Other" && (
                  <span className="text-muted-foreground/30">·</span>
                )}
                {catKey !== "Other" && (
                  <span
                    className="shrink-0 truncate text-3xs"
                    style={{ color: catColor }}
                  >
                    {catKey}
                  </span>
                )}
              </div>
            </div>
          </button>

          <BookingBadge
            status={booking}
            saving={bookingSaving}
            error={bookingError}
            canEdit={canEditBooking}
            onToggle={handleBookingToggle}
          />

          {safeHttpUrl(optionLocation.location.google_link) ? (
            <a
              href={safeHttpUrl(optionLocation.location.google_link)!}
              target="_blank"
              rel="noopener noreferrer"
              className="shrink-0 text-muted-foreground/60 transition-colors hover:text-primary focus-visible:text-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring rounded"
              aria-label={`Open ${optionLocation.location.name} on Google Maps`}
              onClick={(event) => event.stopPropagation()}
            >
              <ExternalLink size={12} />
            </a>
          ) : null}

          {readOnly ? (
            <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-muted/60 px-2 py-1 text-3xs font-medium text-muted-foreground">
              <TIcon size={10} className="shrink-0" />
              <span className="w-[48px]">{tm.label}</span>
            </span>
          ) : (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  className="touch-target inline-flex shrink-0 items-center gap-1 rounded-full border border-transparent bg-muted/60 px-2 py-1 text-3xs font-medium text-muted-foreground transition-colors hover:border-primary/20 hover:bg-primary/5 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                  data-ol-time={optionLocation.id}
                  aria-label={`Time: ${tm.label}`}
                >
                  <TIcon size={10} className="shrink-0" />
                  <span className="w-[48px]">{tm.label}</span>
                  <ChevronDown size={9} className="opacity-40" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="end"
                collisionPadding={8}
                className="w-44"
                onCloseAutoFocus={(e) => {
                  if (movedByMenu.current) {
                    e.preventDefault();
                    movedByMenu.current = false;
                  }
                }}
              >
                <DropdownMenuRadioGroup
                  value={tk}
                  onValueChange={(value) => {
                    movedByMenu.current = true;
                    onSetTimePeriod?.(optionLocation.id, value as TimePeriod);
                  }}
                >
                  {TIME_PERIODS.map((p) => {
                    const meta = TIME_META[p];
                    const PeriodIcon = meta.icon;
                    return (
                      <DropdownMenuRadioItem
                        key={p}
                        value={p}
                        className={menuItemClass}
                      >
                        <span
                          className={cn(
                            "flex h-5 w-5 items-center justify-center rounded-full",
                            meta.bg,
                            meta.text
                          )}
                        >
                          <PeriodIcon size={12} aria-hidden="true" />
                        </span>
                        {meta.label}
                      </DropdownMenuRadioItem>
                    );
                  })}
                </DropdownMenuRadioGroup>
              </DropdownMenuContent>
            </DropdownMenu>
          )}

          {!readOnly &&
            !isPickMode &&
            currentOptionId &&
            (routeInfos.length > 0 ? (
              // Part of a route: removing it also changes or deletes the
              // route, so ask first. The wrapper keeps clicks and keys in
              // the (portalled) dialog from bubbling to the row.
              <span
                className="contents"
                onClick={(event) => event.stopPropagation()}
                onKeyDown={(event) => event.stopPropagation()}
              >
                <ConfirmDialog
                  trigger={removeButton(() => {})}
                  title={`Remove ${optionLocation.location.name} from this day?`}
                  description={describeRouteImpact(routeInfos)}
                  confirmLabel="Remove"
                  pendingLabel="Removing…"
                  variant="destructive"
                  onConfirm={() =>
                    onRemoveLocation(dayId, currentOptionId, optionLocation.id)
                  }
                />
              </span>
            ) : (
              removeButton(() =>
                onRemoveLocation(dayId, currentOptionId, optionLocation.id)
              )
            ))}
        </div>

        {bookingSave.status !== "idle" && (
          <div className="px-3 pt-1">
            <SaveStatus
              status={bookingSave.status}
              message={bookingSave.message}
              onRetry={
                bookingSave.attempted
                  ? () => void runBookingToggle(bookingSave.attempted!)
                  : undefined
              }
              onDismiss={() => setBookingSave({ status: "idle" })}
            />
          </div>
        )}

        {/* Expanded details panel */}
        <AnimatePresence initial={false}>
          {expanded && hasExpandedContent && (
            <motion.div
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: "auto", opacity: 1 }}
              exit={{ height: 0, opacity: 0 }}
              transition={{ duration: 0.2, ease: "easeOut" }}
              className="overflow-hidden"
            >
              <div className="mb-1 space-y-2.5 rounded-b-xl border border-border/40 bg-card px-4 py-3 shadow-sm">
                {/* Note — primary content, shown first and prominently */}
                {editingNote && canEditNote ? (
                  <InlineNoteEditor
                    note={optionLocation.location.note ?? ""}
                    saving={noteSaving}
                    error={noteError}
                    onSave={handleNoteSave}
                    onCancel={() => {
                      setEditingNote(false);
                      setNoteError(null);
                    }}
                  />
                ) : optionLocation.location.note ? (
                  <div
                    className={cn(
                      "group/note relative",
                      canEditNote && "cursor-pointer"
                    )}
                    onClick={
                      canEditNote
                        ? (e) => {
                            e.stopPropagation();
                            setEditingNote(true);
                          }
                        : undefined
                    }
                    role={canEditNote ? "button" : undefined}
                    tabIndex={canEditNote ? 0 : undefined}
                    onKeyDown={
                      canEditNote
                        ? (e) => {
                            if (e.key === "Enter" || e.key === " ") {
                              e.preventDefault();
                              setEditingNote(true);
                            }
                          }
                        : undefined
                    }
                    aria-label={canEditNote ? "Click to edit note" : undefined}
                  >
                    <p className="ph-mask text-sm leading-relaxed text-foreground/80 pr-6">
                      {optionLocation.location.note}
                    </p>
                    {canEditNote && (
                      <Pencil
                        size={11}
                        className="absolute right-0 top-0.5 text-muted-foreground/30 opacity-0 transition-opacity hover-none:opacity-100 hover-hover:group-hover/note:opacity-100"
                      />
                    )}
                  </div>
                ) : canEditNote ? (
                  <button
                    type="button"
                    className="text-sm text-muted-foreground/50 transition-colors hover:text-muted-foreground"
                    onClick={(e) => {
                      e.stopPropagation();
                      setEditingNote(true);
                    }}
                  >
                    Add a note...
                  </button>
                ) : null}

                {/* Booking details — separated from note */}
                {showBookingSection &&
                  (optionLocation.location.note ||
                    canEditNote ||
                    editingNote) && (
                    <div className="border-t border-border/30" />
                  )}
                {showBookingSection && (
                  <BookingDetailsSection
                    booking={bookingData}
                    locationId={optionLocation.location_id}
                    tripId={tripId}
                    canEdit={canEditBookingDetails}
                    tripMembers={tripMembers}
                    onSave={
                      canEditBookingDetails
                        ? handleSaveBookingDetails
                        : undefined
                    }
                    compact
                    dayDate={dayDate}
                  />
                )}

                {/* Hours — secondary metadata, muted and compact */}
                {optionLocation.location.working_hours && (
                  <div
                    className={cn(
                      "text-xs text-muted-foreground",
                      (optionLocation.location.note || canEditNote) &&
                        "border-t border-border/30 pt-2.5"
                    )}
                  >
                    <div className="flex items-start gap-1.5">
                      <Clock size={11} className="mt-0.5 shrink-0 opacity-40" />
                      <span className="whitespace-pre-wrap">
                        {formatHoursLines(
                          optionLocation.location.working_hours
                        ).map((line, index) => (
                          <span key={index} className="block">
                            {line}
                          </span>
                        ))}
                      </span>
                    </div>
                  </div>
                )}
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        {routeInfos.map((info) => {
          const isLastLeg =
            info.idx === info.route.option_location_ids.length - 1;
          const Icon =
            TRANSPORT_ICONS[
              info.route.transport_mode as keyof typeof TRANSPORT_ICONS
            ] ?? null;
          if (isLastLeg || !Icon) return null;
          const isCalculatingLeg = calculatingRouteId === info.route.route_id;
          return (
            <div
              key={info.route.route_id}
              className="flex items-center gap-1.5 py-0.5 pl-2 text-xs text-muted-foreground/70"
            >
              <div
                className="h-3 w-0.5 shrink-0 rounded-full"
                style={{ backgroundColor: tokenColor(info.color.token) }}
              />
              <Icon
                size={10}
                className="shrink-0"
                style={{ color: tokenColor(info.color.token) }}
              />
              <span>
                {isCalculatingLeg ? (
                  <>
                    <LoadingSpinner
                      size="sm"
                      className="inline-block h-3 w-3 align-middle"
                    />{" "}
                    Calculating...
                  </>
                ) : (
                  <>
                    {formatSegmentMetrics(info.route.segments?.[info.idx])}
                    {info.route.transport_mode === "transit" &&
                      info.route.segments?.[info.idx]?.estimate_basis ===
                        "departure_now" && (
                        <span
                          className="ml-1"
                          title="Estimated for leaving now. Transit times depend on the schedule at your planned departure."
                        >
                          · if leaving now
                        </span>
                      )}
                  </>
                )}
              </span>
            </div>
          );
        })}
      </div>
      {imageUrl && (
        <ImageLightbox
          src={imageUrl}
          alt={optionLocation.location.name}
          open={lightboxOpen}
          onClose={() => setLightboxOpen(false)}
        />
      )}
    </div>
  );
}
