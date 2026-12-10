"use client";

import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  api,
  type ItineraryDay,
  type ItineraryOption,
  type Location,
} from "@/lib/api";
import { ItineraryDayHeader } from "@/components/itinerary/ItineraryDayHeader";
import { ItineraryDayTimeline } from "@/components/itinerary/ItineraryDayTimeline";
import {
  ItineraryRouteManager,
  RouteBuilderToolbar,
} from "@/components/itinerary/ItineraryRouteManager";
import type { TransportMode } from "@/components/itinerary/itinerary-route-constants";
import { AddLocationsToOptionDialog } from "@/components/itinerary/AddLocationsToOptionDialog";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { useReadOnly } from "@/lib/read-only-context";
import { track } from "@/lib/analytics";
import {
  TIME_PERIOD_LABELS,
  normalizeTimePeriod,
  type TimePeriod,
} from "@/lib/itinerary-derived";
import {
  moveOptionLocation,
  resolveRowMove,
  type MoveTarget,
  type RowMove,
} from "@/lib/itinerary-mutations";
import { Plus } from "lucide-react";

import { ROUTE_COLORS } from "@/components/itinerary/itinerary-route-constants";
export { ROUTE_COLORS };

const ADD_LOCATIONS_BUTTON_CLASS =
  "inline-flex items-center gap-1.5 rounded-full bg-primary px-4 py-1.5 text-xs font-medium text-primary-foreground shadow-sm transition-[background-color,box-shadow,transform,opacity] duration-200 enabled:hover:bg-primary-strong enabled:hover:shadow enabled:active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-50 disabled:shadow-none";

export interface ItineraryDayCardProps {
  day: ItineraryDay;
  tripId: string;
  currentOption: ItineraryOption | undefined;
  tripLocations: Location[];
  /**
   * The trip's places are still loading. The "Add locations" picker is
   * disabled meanwhile so it never opens empty (and can't create a duplicate
   * of a place it doesn't know about yet).
   */
  tripLocationsLoading?: boolean;
  createOptionLoading: boolean;
  tripStartDate: string | null;
  tripEndDate: string | null;
  onSelectOption: (dayId: string, optionId: string) => void;
  /**
   * Mutation callbacks — all optional. When undefined (shared trip view),
   * the corresponding affordance is either hidden by `useReadOnly()` in the
   * descendant component or no-ops safely. Never called in read-only mode.
   */
  onUpdateDayDate?: (
    dayId: string,
    date: string | null,
    optionId: string | undefined
  ) => void;
  onCreateAlternative?: (
    dayId: string,
    name?: string
  ) => Promise<string | null> | void;
  onDeleteOption?: (dayId: string, optionId: string) => void;
  onSaveOptionDetails?: (
    dayId: string,
    optionId: string,
    updates: {
      starting_city?: string | null;
      ending_city?: string | null;
      created_by?: string | null;
    }
  ) => void;
  onAddLocations?: (
    dayId: string,
    optionId: string,
    locationIds: string[]
  ) => Promise<void>;
  onRemoveLocation?: (
    dayId: string,
    optionId: string,
    locationId: string
  ) => void;
  onUpdateTimePeriod?: (
    dayId: string,
    optionId: string,
    locationId: string,
    timePeriod: string
  ) => void;
  onReorderLocations?: (
    dayId: string,
    optionId: string,
    locationIds: string[]
  ) => void;
  /**
   * Move one stop to a period + position (drag, menu, Alt+Arrow). Resolve
   * `false` when the move failed and was rolled back; anything else counts as
   * success. When omitted, same-period moves fall back to
   * `onReorderLocations`.
   */
  onMoveLocation?: (
    dayId: string,
    optionId: string,
    olId: string,
    target: MoveTarget
  ) => Promise<boolean | void> | void;
  onDeleteRoute?: (dayId: string, optionId: string, routeId: string) => void;
  onRouteCreated?: (
    dayId: string,
    optionId: string,
    routeResponse: import("@/lib/api").RouteResponse
  ) => Promise<void>;
  onRetryRouteMetrics?: (
    dayId: string,
    optionId: string,
    routeId: string
  ) => void;
  calculatingRouteId: string | null;
  routeMetricsError: Record<string, string>;
  onInspectLocation: (dayId: string, locationId: string) => void;
  onLocationHover?: (locationId: string | null) => void;
  onLocationCreated?: (location: Location) => void;
  onSaveLocationNote?: (locationId: string, note: string) => Promise<void>;
  onToggleLocationBooking?: (
    locationId: string,
    newStatus: string
  ) => Promise<void>;
  onSaveBookingDetails?: (
    locationId: string,
    data: import("./BookingDetailsSection").BookingUpsertPayload
  ) => Promise<void>;
  tripMembers?: import("@/lib/api/types").TripMember[];
}

// Shared no-op fallbacks used when mutation callbacks are omitted (shared
// trip view). Affordances that would actually call these are already gated
// by `useReadOnly()` in the descendant components, so these are safety nets,
// never executed at runtime. Hoisted so identities are stable across renders.
const noopAsync = async () => {};
const noopVoid = () => {};

export function ItineraryDayCard({
  day,
  tripId,
  currentOption,
  tripLocations,
  tripLocationsLoading = false,
  createOptionLoading,
  tripStartDate,
  tripEndDate,
  onUpdateDayDate,
  onSelectOption,
  onCreateAlternative,
  onDeleteOption,
  onSaveOptionDetails,
  onAddLocations,
  onRemoveLocation,
  onUpdateTimePeriod,
  onReorderLocations,
  onMoveLocation,
  onDeleteRoute,
  onRouteCreated,
  onRetryRouteMetrics,
  calculatingRouteId,
  routeMetricsError,
  onInspectLocation,
  onLocationHover,
  onLocationCreated,
  onSaveLocationNote,
  onToggleLocationBooking,
  onSaveBookingDetails,
  tripMembers,
}: ItineraryDayCardProps) {
  const readOnly = useReadOnly();
  const placesLoadingHintId = useId();

  // Stable no-op fallbacks for missing mutation handlers. Descendant
  // components (`ItineraryDayHeader`, `ItineraryDayTimeline`,
  // `ItineraryRouteManager`) still declare required handler props, but the
  // code paths that trigger them are all wrapped in `{!readOnly && ...}`.
  // `onCreateAlternative` is NOT wrapped — it's passed raw to the header,
  // which gates the whole plan switcher on it.
  const safeUpdateDayDate = onUpdateDayDate ?? noopVoid;
  const safeDeleteOption = onDeleteOption ?? noopVoid;
  const safeSaveOptionDetails = onSaveOptionDetails ?? noopVoid;
  const safeRemoveLocation = onRemoveLocation ?? noopVoid;
  const safeUpdateTimePeriod = onUpdateTimePeriod ?? noopVoid;
  const safeRouteCreated = onRouteCreated ?? noopAsync;
  const safeRetryRouteMetrics = onRetryRouteMetrics ?? noopVoid;
  const alreadyAdded = useMemo(
    () => new Set(currentOption?.locations.map((l) => l.location_id) ?? []),
    [currentOption]
  );

  const routes = useMemo(
    () => currentOption?.routes ?? [],
    [currentOption?.routes]
  );

  // ── Route builder state (lifted from ItineraryRouteManager) ──────────
  const [builderMode, setBuilderMode] = useState<"create" | "edit" | null>(
    null
  );
  const [editingRouteId, setEditingRouteId] = useState<string | null>(null);
  const [pickIds, setPickIds] = useState<string[]>([]);
  const [transport, setTransport] = useState<TransportMode>("drive");
  const [saving, setSaving] = useState(false);

  // Clear builder state when the user switches day options
  useEffect(() => {
    setBuilderMode(null);
    setEditingRouteId(null);
    setPickIds([]);
    setTransport("drive");
  }, [currentOption?.id]);

  const handleBeginCreate = useCallback(() => {
    setBuilderMode("create");
    setEditingRouteId(null);
    setPickIds([]);
    setTransport("drive");
  }, []);

  const handleBeginEdit = useCallback((route: (typeof routes)[0]) => {
    setBuilderMode("edit");
    setEditingRouteId(route.route_id);
    setPickIds(route.option_location_ids ?? []);
    setTransport((route.transport_mode as TransportMode) ?? "drive");
  }, []);

  const handleCancelBuilder = useCallback(() => {
    setBuilderMode(null);
    setEditingRouteId(null);
    setPickIds([]);
    setTransport("drive");
  }, []);

  const handleTogglePick = useCallback((olId: string) => {
    setPickIds((prev) =>
      prev.includes(olId) ? prev.filter((id) => id !== olId) : [...prev, olId]
    );
  }, []);

  // ─────────────────────────────────────────────────────────────────────

  // Build lookup: locationId → all route memberships
  const locRouteMap = useMemo(() => {
    const m = new Map<
      string,
      {
        route: (typeof routes)[0];
        idx: number;
        color: (typeof ROUTE_COLORS)[0];
      }[]
    >();
    routes.forEach((r, ri) => {
      const color = ROUTE_COLORS[ri % ROUTE_COLORS.length];
      r.option_location_ids.forEach((olId, idx) => {
        const arr = m.get(olId) ?? [];
        arr.push({ route: r, idx, color });
        m.set(olId, arr);
      });
    });
    return m;
  }, [routes]);

  // Drag state
  const [dragId, setDragId] = useState<string | null>(null);
  const [dropId, setDropId] = useState<string | null>(null);

  const [expandedId, setExpandedId] = useState<string | null>(null);

  // Live region + focus restoration for moves. A moved row can remount in
  // another section (or the DOM node is re-inserted), which drops focus.
  const cardRef = useRef<HTMLDivElement | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const pendingFocus = useRef<{ olId: string; attr: string } | null>(null);
  const lastFocusTick = useRef(0);
  const [focusTick, setFocusTick] = useState(0);

  useEffect(() => {
    const pending = pendingFocus.current;
    if (!pending) return;
    const settled = focusTick !== lastFocusTick.current;
    lastFocusTick.current = focusTick;
    const target = Array.from(
      cardRef.current?.querySelectorAll<HTMLElement>(`[${pending.attr}]`) ?? []
    ).find((el) => el.getAttribute(pending.attr) === pending.olId);
    const active = document.activeElement;
    // Only restore when focus was lost (or is stranded in the closing menu);
    // never pull focus away from somewhere the user moved on to.
    const focusLost =
      !active || active === document.body || !!active.closest('[role="menu"]');
    if (target && focusLost) target.focus();
    if (settled) pendingFocus.current = null;
  }, [currentOption, focusTick]);

  const sorted = useMemo(
    () =>
      currentOption
        ? [...currentOption.locations].sort(
            (a, b) => a.sort_order - b.sort_order
          )
        : [],
    [currentOption]
  );

  async function performMove(olId: string, target: MoveTarget) {
    if (readOnly || !currentOption) return;
    const result = moveOptionLocation(currentOption, olId, target);
    if (!result) return;
    const name =
      currentOption.locations.find((l) => l.id === olId)?.location.name ??
      "Stop";

    let ok: boolean;
    if (onMoveLocation) {
      pendingFocus.current = { olId, attr: "data-ol-grip" };
      ok =
        (await onMoveLocation(day.id, currentOption.id, olId, target)) !==
        false;
    } else if (
      onReorderLocations &&
      Object.keys(result.timePeriods).length === 0
    ) {
      onReorderLocations(day.id, currentOption.id, result.olIds);
      ok = true;
    } else {
      return;
    }

    setAnnouncement(
      ok
        ? `${name} moved to ${TIME_PERIOD_LABELS[result.toPeriod]}, position ${result.position} of ${result.periodCount}`
        : `Couldn't move ${name}. Order restored.`
    );
    setFocusTick((t) => t + 1);
  }

  function handleRowMove(olId: string, move: RowMove) {
    if (!currentOption) return;
    const target = resolveRowMove(currentOption, olId, move);
    if (target) void performMove(olId, target);
  }

  function handleSetTimePeriod(olId: string, period: TimePeriod) {
    if (!currentOption) return;
    pendingFocus.current = { olId, attr: "data-ol-time" };
    safeUpdateTimePeriod(day.id, currentOption.id, olId, period);
    // The row re-renders in another section; restore focus to its chip.
    setFocusTick((t) => t + 1);
  }

  // Drag handlers
  function onDragStart(locId: string, e: React.DragEvent) {
    setDragId(locId);
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", locId);
  }
  function onDragEnd() {
    setDragId(null);
    setDropId(null);
  }
  function onDragOver(locId: string, e: React.DragEvent) {
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    if (dragId) setDropId(locId);
  }
  function onDrop(targetId: string, e: React.DragEvent) {
    e.preventDefault();
    setDropId(null);
    // Defense in depth: read-only viewers shouldn't have draggable items in
    // the first place, but guard here too so a future regression can't
    // silently fire a reorder request.
    const draggedId = dragId;
    setDragId(null);
    if (readOnly || !draggedId || !currentOption || draggedId === targetId) {
      return;
    }
    const targetRow = currentOption.locations.find((l) => l.id === targetId);
    if (!targetRow) return;
    // Dropping on a row means "put it here": the target row's period AND
    // position, so what you see after the drop matches where you dropped.
    void performMove(draggedId, {
      toPeriod: normalizeTimePeriod(targetRow.time_period),
      beforeOlId: targetId,
    });
  }

  function onDropAtEnd(period: TimePeriod, e: React.DragEvent) {
    e.preventDefault();
    setDropId(null);
    const draggedId = dragId;
    setDragId(null);
    if (readOnly || !draggedId || !currentOption) return;
    void performMove(draggedId, { toPeriod: period, beforeOlId: "end" });
  }

  async function handleSaveRoute(
    transportMode: TransportMode,
    locationIds: string[],
    routeEditId: string | null
  ) {
    if (!currentOption) return;
    setSaving(true);
    try {
      if (routeEditId) {
        const routeResponse = await api.itinerary.updateRoute(
          tripId,
          day.id,
          currentOption.id,
          routeEditId,
          {
            transport_mode: transportMode,
            option_location_ids: locationIds,
          }
        );
        await safeRouteCreated(day.id, currentOption.id, routeResponse);
      } else {
        const routeResponse = await api.itinerary.createRoute(
          tripId,
          day.id,
          currentOption.id,
          {
            transport_mode: transportMode,
            label: null,
            option_location_ids: locationIds,
          }
        );
        track("route_created", {
          transport_mode: transportMode,
          stop_count: locationIds.length,
        });
        await safeRouteCreated(day.id, currentOption.id, routeResponse);
      }
      // Clear builder state on success
      setBuilderMode(null);
      setEditingRouteId(null);
      setPickIds([]);
    } catch {
      /* error shown by parent */
    } finally {
      setSaving(false);
    }
  }

  function handleDeleteRoute(routeId: string) {
    if (!currentOption) return;
    onDeleteRoute?.(day.id, currentOption.id, routeId);
  }

  return (
    <>
      <Card ref={cardRef}>
        <CardHeader className="pb-2">
          <ItineraryDayHeader
            day={day}
            currentOption={currentOption}
            createOptionLoading={createOptionLoading}
            tripStartDate={tripStartDate}
            tripEndDate={tripEndDate}
            onUpdateDayDate={safeUpdateDayDate}
            onSelectOption={onSelectOption}
            onCreateAlternative={onCreateAlternative}
            onDeleteOption={safeDeleteOption}
            onSaveOptionDetails={safeSaveOptionDetails}
          />
        </CardHeader>

        <CardContent className="pt-0">
          {currentOption && (
            <div key={currentOption.id} className="animate-page-flip">
              {!readOnly && onAddLocations && tripLocationsLoading && (
                <div className="mb-5 mt-3">
                  <button
                    type="button"
                    disabled
                    aria-describedby={placesLoadingHintId}
                    className={ADD_LOCATIONS_BUTTON_CLASS}
                  >
                    <Plus size={13} strokeWidth={2.5} />
                    Add locations
                  </button>
                  <span
                    id={placesLoadingHintId}
                    className="ml-2.5 text-xs text-muted-foreground"
                  >
                    Loading places…
                  </span>
                </div>
              )}
              {!readOnly && onAddLocations && !tripLocationsLoading && (
                <div className="mb-5 mt-3">
                  <AddLocationsToOptionDialog
                    trigger={
                      <button
                        type="button"
                        className={ADD_LOCATIONS_BUTTON_CLASS}
                      >
                        <Plus size={13} strokeWidth={2.5} />
                        Add locations
                      </button>
                    }
                    allLocations={tripLocations}
                    alreadyAddedIds={alreadyAdded}
                    startingCity={currentOption.starting_city}
                    endingCity={currentOption.ending_city}
                    onConfirm={(ids) =>
                      onAddLocations(day.id, currentOption.id, ids)
                    }
                    tripId={tripId}
                    onLocationCreated={onLocationCreated}
                  />
                </div>
              )}

              <ItineraryDayTimeline
                sorted={sorted}
                canAddLocations={!readOnly && !!onAddLocations}
                locRouteMap={locRouteMap}
                expandedId={expandedId}
                dragId={dragId}
                dropId={dropId}
                isPickMode={builderMode !== null}
                pickIds={pickIds}
                currentOptionId={currentOption.id}
                dayId={day.id}
                dayDate={day.date ?? null}
                calculatingRouteId={calculatingRouteId}
                onTogglePick={handleTogglePick}
                onDragStart={onDragStart}
                onDragEnd={onDragEnd}
                onDragOver={onDragOver}
                onDrop={onDrop}
                onDropLeave={() => setDropId(null)}
                onToggleExpanded={(locationId) =>
                  setExpandedId((current) =>
                    current === locationId ? null : locationId
                  )
                }
                onInspectLocation={(locationId) =>
                  onInspectLocation(day.id, locationId)
                }
                onSetTimePeriod={
                  readOnly || !onUpdateTimePeriod
                    ? undefined
                    : handleSetTimePeriod
                }
                onMoveLocation={
                  readOnly || !(onMoveLocation || onReorderLocations)
                    ? undefined
                    : handleRowMove
                }
                onRemoveLocation={safeRemoveLocation}
                onLocationHover={onLocationHover}
                onSaveNote={onSaveLocationNote}
                onToggleBooking={onToggleLocationBooking}
                onSaveBookingDetails={onSaveBookingDetails}
                tripMembers={tripMembers}
                tripId={tripId}
                onDropAtEnd={onDropAtEnd}
                onEndZoneDragOver={(period) => setDropId(`__end__:${period}`)}
              />

              <ItineraryRouteManager
                day={day}
                currentOption={currentOption}
                sortedLocations={sorted}
                routes={routes}
                calculatingRouteId={calculatingRouteId}
                routeMetricsError={routeMetricsError}
                builderMode={builderMode}
                onRetryRouteMetrics={safeRetryRouteMetrics}
                onDeleteRoute={handleDeleteRoute}
                onBeginCreate={handleBeginCreate}
                onBeginEdit={handleBeginEdit}
              />

              {/* Sticky toolbar — stays visible at bottom of viewport
                  while the user scrolls through the timeline to pick
                  route stops. Positioned here (outside RouteManager,
                  inside CardContent) so the sticky range spans the full
                  card height including the timeline above. */}
              <RouteBuilderToolbar
                builderMode={builderMode}
                pickIds={pickIds}
                transport={transport}
                saving={saving}
                onSetTransport={setTransport}
                onCancelBuilder={handleCancelBuilder}
                onSave={() => {
                  if (pickIds.length < 2) return;
                  void handleSaveRoute(transport, pickIds, editingRouteId);
                }}
              />
            </div>
          )}
          {!currentOption && (
            <p className="text-sm text-muted-foreground">No locations</p>
          )}
          <div role="status" aria-live="polite" className="sr-only">
            {announcement}
          </div>
        </CardContent>
      </Card>
    </>
  );
}
