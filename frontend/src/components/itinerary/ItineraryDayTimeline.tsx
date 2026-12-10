"use client";

import type { ItineraryOptionLocation } from "@/lib/api";
import { normalizeTimePeriod, type TimePeriod } from "@/lib/itinerary-derived";
import type { RowMove } from "@/lib/itinerary-mutations";
import { ItineraryLocationRow } from "@/components/itinerary/ItineraryLocationRow";
import { cn } from "@/lib/utils";
import { tokenColor } from "@/lib/design-tokens";
import { Moon, Sun, Sunrise, Sunset } from "lucide-react";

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

interface ItineraryDayTimelineProps {
  sorted: ItineraryOptionLocation[];
  locRouteMap: Map<string, RouteInfo[]>;
  expandedId: string | null;
  dragId: string | null;
  dropId: string | null;
  isPickMode: boolean;
  pickIds: string[];
  currentOptionId: string | null;
  dayId: string;
  /** The day's date (ISO) — for calendar preselection in booking date pickers. */
  dayDate?: string | null;
  calculatingRouteId: string | null;
  onTogglePick: (locationId: string) => void;
  onDragStart: (locationId: string, e: React.DragEvent) => void;
  onDragEnd: () => void;
  onDragOver: (locationId: string, e: React.DragEvent) => void;
  onDrop: (locationId: string, e: React.DragEvent) => void;
  onDropLeave: () => void;
  onToggleExpanded: (locationId: string) => void;
  onInspectLocation: (locationId: string) => void;
  /** Change a stop's time of day. Absence = read-only. */
  onSetTimePeriod?: (olId: string, period: TimePeriod) => void;
  /** Move a stop via the row menu / Alt+Arrow. Absence = no move controls. */
  onMoveLocation?: (olId: string, move: RowMove) => void;
  onRemoveLocation: (
    dayId: string,
    optionId: string,
    locationId: string
  ) => void;
  /** Drop on a section's "end of <period>" zone. */
  onDropAtEnd: (period: TimePeriod, e: React.DragEvent) => void;
  /** Drag is over a section's end zone (lets the card highlight it). */
  onEndZoneDragOver?: (period: TimePeriod, e: React.DragEvent) => void;
  onLocationHover?: (locationId: string | null) => void;
  onSaveNote?: (locationId: string, note: string) => Promise<void>;
  onToggleBooking?: (locationId: string, newStatus: string) => Promise<void>;
  onSaveBookingDetails?: (
    locationId: string,
    data: import("./BookingDetailsSection").BookingUpsertPayload
  ) => Promise<void>;
  tripMembers?: import("@/lib/api/types").TripMember[];
  tripId?: string;
  /**
   * The day card shows an "Add locations" button above the timeline. When
   * true, the empty state points at it; read-only views get no hint.
   */
  canAddLocations?: boolean;
}

const TIME_SECTIONS = [
  {
    key: "morning",
    label: "Morning",
    displayLabel: "Morning",
    icon: Sunrise,
    accent: "text-time-morning-text",
  },
  {
    key: "afternoon",
    label: "Afternoon",
    displayLabel: "Afternoon",
    icon: Sun,
    accent: "text-time-afternoon-text",
  },
  {
    key: "evening",
    label: "Evening",
    displayLabel: "Evening",
    icon: Sunset,
    accent: "text-time-evening-text",
  },
  {
    key: "night",
    label: "Night",
    displayLabel: "Night",
    icon: Moon,
    accent: "text-time-night-text",
  },
] as const;

export function ItineraryDayTimeline({
  sorted,
  locRouteMap,
  expandedId,
  dragId,
  dropId,
  isPickMode,
  pickIds,
  currentOptionId,
  dayId,
  dayDate,
  calculatingRouteId,
  onTogglePick,
  onDragStart,
  onDragEnd,
  onDragOver,
  onDrop,
  onDropLeave,
  onToggleExpanded,
  onInspectLocation,
  onSetTimePeriod,
  onMoveLocation,
  onRemoveLocation,
  onDropAtEnd,
  onEndZoneDragOver,
  onLocationHover,
  onSaveNote,
  onToggleBooking,
  onSaveBookingDetails,
  tripMembers,
  tripId,
  canAddLocations = false,
}: ItineraryDayTimelineProps) {
  if (sorted.length === 0) {
    return (
      <div className="flex flex-col items-center gap-3 py-8 text-muted-foreground">
        <p className="text-sm text-muted-foreground">No stops planned yet</p>
        {canAddLocations && (
          <p className="text-xs text-muted-foreground">
            Use{" "}
            <span className="font-medium text-foreground">Add locations</span>{" "}
            above to put places on this day
          </p>
        )}
      </div>
    );
  }

  // Build connector map: route stop N gets a top line if N > 0,
  // and a bottom line if N < last stop.
  const connectorMap = new Map<
    string,
    { top: string | null; bottom: string | null }
  >();

  for (const ol of sorted) {
    const routeInfos = locRouteMap.get(ol.id) ?? [];
    let top: string | null = null;
    let bottom: string | null = null;

    for (const info of routeInfos) {
      if (!top && info.idx > 0) {
        top = tokenColor(info.color.token);
      }
      if (!bottom && info.idx < info.route.option_location_ids.length - 1) {
        bottom = tokenColor(info.color.token);
      }
    }

    connectorMap.set(ol.id, { top, bottom });
  }

  const groupedSections = TIME_SECTIONS.map((section) => ({
    ...section,
    items: sorted.filter(
      (optionLocation) =>
        normalizeTimePeriod(optionLocation.time_period) === section.key
    ),
  })).filter((section) => section.items.length > 0);

  return (
    <div className="space-y-3">
      {groupedSections.map((section) => {
        const SectionIcon = section.icon;

        return (
          <section key={section.key} aria-label={`${section.label} stops`}>
            <div className="mb-1.5 flex items-center gap-2 px-1">
              <SectionIcon
                size={12}
                className={cn("shrink-0", section.accent)}
              />
              <span className="text-xs font-semibold uppercase tracking-widest text-foreground/70">
                {section.displayLabel}
              </span>
              <span className="text-xs tabular-nums text-foreground/70">
                {section.items.length}
              </span>
            </div>

            <div className="space-y-0">
              {section.items.map((optionLocation, indexInSection) => {
                const expanded = expandedId === optionLocation.id;
                const isDrag = dragId === optionLocation.id;
                const isDrop = dropId === optionLocation.id && !isDrag;
                const routeInfos = locRouteMap.get(optionLocation.id) ?? [];
                const picking =
                  isPickMode && pickIds.includes(optionLocation.id);
                const pickSeq = pickIds.indexOf(optionLocation.id) + 1;

                const connectors = connectorMap.get(optionLocation.id);
                const topConnectorColor = connectors?.top ?? null;
                const bottomConnectorColor = connectors?.bottom ?? null;

                return (
                  <ItineraryLocationRow
                    key={optionLocation.id}
                    optionLocation={optionLocation}
                    expanded={expanded}
                    isDrag={isDrag}
                    isDrop={isDrop}
                    isPickMode={isPickMode}
                    picking={picking}
                    pickSeq={pickSeq}
                    routeInfos={routeInfos}
                    topConnectorColor={topConnectorColor}
                    bottomConnectorColor={bottomConnectorColor}
                    currentOptionId={currentOptionId}
                    dayId={dayId}
                    calculatingRouteId={calculatingRouteId}
                    onTogglePick={onTogglePick}
                    onDragStart={onDragStart}
                    onDragEnd={onDragEnd}
                    onDragOver={onDragOver}
                    onDrop={onDrop}
                    onDropLeave={onDropLeave}
                    onToggleExpanded={onToggleExpanded}
                    onInspectLocation={onInspectLocation}
                    onSetTimePeriod={onSetTimePeriod}
                    onMove={onMoveLocation}
                    positionInPeriod={{
                      index: indexInSection,
                      count: section.items.length,
                    }}
                    onRemoveLocation={onRemoveLocation}
                    onLocationHover={onLocationHover}
                    onSaveNote={onSaveNote}
                    onToggleBooking={onToggleBooking}
                    onSaveBookingDetails={onSaveBookingDetails}
                    tripMembers={tripMembers}
                    tripId={tripId}
                    dayDate={dayDate}
                  />
                );
              })}
            </div>

            {dragId && (
              <div
                data-testid="timeline-end-drop-zone"
                data-period={section.key}
                aria-hidden="true"
                className={cn(
                  "mx-9 mt-0.5 h-7 rounded-md border-2 border-dashed transition-colors",
                  dropId === `__end__:${section.key}`
                    ? "border-primary bg-primary/10"
                    : "border-muted-foreground/20"
                )}
                onDragOver={(e) => {
                  e.preventDefault();
                  e.dataTransfer.dropEffect = "move";
                  onEndZoneDragOver?.(section.key, e);
                }}
                onDragLeave={onDropLeave}
                onDrop={(e) => onDropAtEnd(section.key, e)}
              />
            )}
          </section>
        );
      })}
    </div>
  );
}
