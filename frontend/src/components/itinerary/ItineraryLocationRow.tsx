"use client";

import {
  useState,
  useRef,
  useEffect,
  useCallback,
  type MutableRefObject,
} from "react";
import type { ItineraryOptionLocation } from "@/lib/api";
import { ImageLightbox } from "@/components/ui/image-lightbox";
import { CategoryIcon } from "@/components/locations/CategoryIcon";
import { LoadingSpinner } from "@/components/feedback/LoadingSpinner";
import {
  CATEGORY_META,
  CATEGORY_OPTIONS,
  type CategoryKey,
} from "@/lib/location-constants";
import { cn } from "@/lib/utils";
import { useReadOnly } from "@/lib/read-only-context";
import { AnimatePresence, motion } from "motion/react";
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
  Plus,
  X,
  ChevronDown,
  Car,
  Clock,
  Footprints,
  MapPin,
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
        className="shrink-0 inline-flex items-center gap-1 rounded-full border border-transparent px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground/40 opacity-0 transition-opacity group-hover:opacity-100 hover:text-muted-foreground hover:border-border/60 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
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
        "inline-flex shrink-0 items-center gap-1 rounded-full border px-1.5 py-0.5 text-[10px] font-bold transition-colors duration-150",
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
        <p className="flex items-center gap-1 text-[11px] text-destructive">
          <CircleAlert size={10} className="shrink-0" />
          {error}
        </p>
      )}
      <p className="text-[10px] text-muted-foreground/50">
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
    }>;
  };
  idx: number;
  color: {
    hex: string;
  };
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
  topConnectorHex: string | null;
  bottomConnectorHex: string | null;
  timePickerOpenId: string | null;
  tpTriggerRef: MutableRefObject<HTMLDivElement | null>;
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
  onToggleTimePicker: (locationId: string) => void;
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
  topConnectorHex,
  bottomConnectorHex,
  timePickerOpenId,
  tpTriggerRef,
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
  onToggleTimePicker,
  onInspectLocation,
  onRemoveLocation,
  onLocationHover,
  onSaveNote,
  onToggleBooking,
  onSaveBookingDetails,
  tripMembers,
  tripId,
}: ItineraryLocationRowProps) {
  const readOnly = useReadOnly();
  const [lightboxOpen, setLightboxOpen] = useState(false);

  // --- Note editing state ---
  const [editingNote, setEditingNote] = useState(false);
  const [noteSaving, setNoteSaving] = useState(false);
  const [noteError, setNoteError] = useState<string | null>(null);

  // --- Booking toggle state ---
  const [bookingSaving, setBookingSaving] = useState(false);
  const [bookingError, setBookingError] = useState(false);
  const bookingErrorTimer = useRef<ReturnType<typeof setTimeout>>();

  // Close note editor when card collapses
  useEffect(() => {
    if (!expanded) {
      setEditingNote(false);
      setNoteError(null);
    }
  }, [expanded]);

  // Clear booking error flash after 1.5s
  useEffect(() => {
    return () => {
      if (bookingErrorTimer.current) clearTimeout(bookingErrorTimer.current);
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
        price_amount: null,
        price_currency: null,
      }
    : null;

  const handleSaveBookingDetails = useCallback(
    async (data: import("./BookingDetailsSection").BookingUpsertPayload) => {
      if (!onSaveBookingDetails) return;
      await onSaveBookingDetails(optionLocation.location_id, data);
    },
    [onSaveBookingDetails, optionLocation.location_id]
  );

  const tk = optionLocation.time_period || "morning";
  const tm = TIME_META[tk] ?? TIME_META.morning;
  const TIcon = tm.icon;
  const booking = optionLocation.location.requires_booking ?? "no";
  const imageUrl =
    optionLocation.location.user_image_url || optionLocation.location.image_url;
  const catKey: CategoryKey =
    optionLocation.location.category &&
    CATEGORY_OPTIONS.includes(optionLocation.location.category as CategoryKey)
      ? (optionLocation.location.category as CategoryKey)
      : "Other";
  const catColor = CATEGORY_META[catKey].hexText;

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

  const handleBookingToggle = useCallback(async () => {
    if (!onToggleBooking) return;
    const nextStatus = BOOKING_CYCLE[booking] ?? "no";
    setBookingSaving(true);
    setBookingError(false);
    try {
      await onToggleBooking(optionLocation.location_id, nextStatus);
    } catch {
      setBookingError(true);
      // Clear any previous timer before setting a new one
      if (bookingErrorTimer.current) clearTimeout(bookingErrorTimer.current);
      bookingErrorTimer.current = setTimeout(
        () => setBookingError(false),
        1500
      );
    } finally {
      setBookingSaving(false);
    }
  }, [onToggleBooking, booking, optionLocation.location_id]);

  // Determine if the expanded section should show at all.
  // In edit mode, always show it when expanded (so the user can add a note).
  const showBookingSection =
    booking !== "no" || bookingData || canEditBookingDetails;
  const hasExpandedContent =
    optionLocation.location.address ||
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
              "flex h-6 w-6 items-center justify-center rounded-full text-[10px] font-bold transition-all duration-200",
              picking
                ? "bg-brand text-white shadow-md shadow-brand/30 scale-110"
                : "border-2 border-dashed border-brand/30 text-brand/50 hover:border-brand hover:text-brand hover:scale-110"
            )}
          >
            {picking ? pickSeq : <Plus size={12} />}
          </button>
        ) : (
          <div
            className="flex cursor-grab items-center justify-center text-muted-foreground/40 hover:text-foreground focus-visible:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring rounded active:cursor-grabbing"
            tabIndex={0}
            role="button"
            draggable
            onDragStart={(event) => onDragStart(optionLocation.id, event)}
            onDragEnd={onDragEnd}
            aria-label={`Reorder ${optionLocation.location.name}`}
            aria-roledescription="draggable"
          >
            <GripVertical size={14} />
          </div>
        )}
      </div>

      <div className="flex w-5 shrink-0 flex-col items-center">
        <div
          className={cn(
            "flex-1 rounded-full transition-all duration-300",
            topConnectorHex ? "w-[3px]" : "w-0"
          )}
          style={{ backgroundColor: topConnectorHex ?? "transparent" }}
        />
        <div
          className={cn(
            "shrink-0 rounded-full transition-all duration-300",
            topConnectorHex || bottomConnectorHex
              ? "h-3 w-3 ring-2 ring-white shadow-sm"
              : "h-2 w-2 border border-border/40"
          )}
          style={
            topConnectorHex || bottomConnectorHex
              ? {
                  backgroundColor:
                    topConnectorHex ?? bottomConnectorHex ?? undefined,
                }
              : undefined
          }
        />
        <div
          className={cn(
            "flex-1 rounded-full transition-all duration-300",
            bottomConnectorHex ? "w-[3px]" : "w-0"
          )}
          style={{ backgroundColor: bottomConnectorHex ?? "transparent" }}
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
                : "border-border/40 bg-white hover:border-primary/10 hover:shadow-sm dark:border-card dark:bg-card"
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
                      <span className="text-[9px] font-bold uppercase tracking-widest text-muted-foreground/40">
                        Spot
                      </span>
                    )}
                  </div>
                )}
              </div>
              {routeInfos.length > 0 && (
                <span className="absolute -bottom-1.5 -right-1.5 inline-flex items-center gap-0.5 rounded-full bg-white p-[3px] shadow-sm">
                  {routeInfos.map((info) => (
                    <span
                      key={info.route.route_id}
                      className="inline-flex h-[18px] w-[18px] items-center justify-center rounded-full border-2 text-[9px] font-bold"
                      style={{
                        borderColor: info.color.hex,
                        color: info.color.hex,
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
                    className="shrink-0 truncate text-[10px]"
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

          {optionLocation.location.google_link ? (
            <a
              href={optionLocation.location.google_link}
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
            <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-muted/60 px-2 py-1 text-[10px] font-medium text-muted-foreground">
              <TIcon size={10} className="shrink-0" />
              <span className="w-[48px]">{tm.label}</span>
            </span>
          ) : (
            <div
              ref={
                timePickerOpenId === optionLocation.id
                  ? (node) => {
                      tpTriggerRef.current = node;
                    }
                  : undefined
              }
            >
              <button
                type="button"
                className="inline-flex shrink-0 items-center gap-1 rounded-full border border-transparent bg-muted/60 px-2 py-1 text-[10px] font-medium text-muted-foreground transition-colors hover:border-primary/20 hover:bg-primary/5 hover:text-foreground"
                onClick={() => onToggleTimePicker(optionLocation.id)}
                aria-label={`Time: ${tm.label}`}
              >
                <TIcon size={10} className="shrink-0" />
                <span className="w-[48px]">{tm.label}</span>
                <ChevronDown size={9} className="opacity-40" />
              </button>
            </div>
          )}

          {!readOnly && !isPickMode && currentOptionId && (
            <button
              type="button"
              className="shrink-0 text-muted-foreground/30 opacity-0 transition hover:text-destructive group-hover:opacity-100 focus-visible:opacity-100 focus-visible:text-destructive focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring rounded"
              aria-label={`Remove ${optionLocation.location.name}`}
              onClick={(event) => {
                event.stopPropagation();
                onRemoveLocation(dayId, currentOptionId, optionLocation.id);
              }}
            >
              <X size={13} />
            </button>
          )}
        </div>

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
              <div className="mb-1 ml-1 mr-4 space-y-2.5 rounded-b-xl border border-border/40 bg-card px-4 py-3 shadow-sm">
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
                    <p className="text-sm leading-relaxed text-foreground pr-6">
                      {optionLocation.location.note}
                    </p>
                    {canEditNote && (
                      <Pencil
                        size={11}
                        className="absolute right-0 top-0.5 text-muted-foreground/30 opacity-0 transition-opacity group-hover/note:opacity-100"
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

                {/* Booking details — between note and address */}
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
                  />
                )}

                {/* Address + Hours — secondary metadata, muted and compact */}
                {(optionLocation.location.address ||
                  optionLocation.location.working_hours) && (
                  <div
                    className={cn(
                      "space-y-1.5 text-xs text-muted-foreground",
                      (optionLocation.location.note || canEditNote) &&
                        "border-t border-border/30 pt-2.5"
                    )}
                  >
                    {optionLocation.location.address && (
                      <div className="flex items-start gap-1.5">
                        <MapPin
                          size={11}
                          className="mt-0.5 shrink-0 opacity-40"
                        />
                        <span>{optionLocation.location.address}</span>
                      </div>
                    )}
                    {optionLocation.location.working_hours && (
                      <div className="flex items-start gap-1.5">
                        <Clock
                          size={11}
                          className="mt-0.5 shrink-0 opacity-40"
                        />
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
                    )}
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
                style={{ backgroundColor: info.color.hex }}
              />
              <Icon
                size={10}
                className="shrink-0"
                style={{ color: info.color.hex }}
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
                  formatSegmentMetrics(info.route.segments?.[info.idx])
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
