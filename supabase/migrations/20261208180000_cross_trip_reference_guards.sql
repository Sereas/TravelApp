-- ============================================================================
-- Cross-trip reference guards (security audit).
--
-- 1. move_option_to_day: it never checked that the option belongs to the source day or
--    that both days belong to the same trip, so a member of trip A could pull trip B's
--    option into trip A. It now fails first with OPTION_NOT_IN_DAY unless the option is
--    in p_source_day_id AND the source and target days are in the same trip. The rest of
--    the body is the 20260411120000 version, unchanged. Now INVOKER with a pinned
--    search_path (it was SECURITY DEFINER; the lockdown already converted it).
--
-- 2. Database invariants, whatever the application does:
--      option_locations: the location's trip must be the trip of the option's day
--      route_stops:      the stop's option_location must belong to the route's option
--    Both are BEFORE ROW triggers raising CROSS_TRIP_REFERENCE (ERRCODE 23514). They do
--    a single primary-key lookup join each (locations/day_options/trip_days, resp.
--    option_locations/option_routes), so batch inserts stay cheap. If either side does not
--    exist the trigger stays silent and the foreign key reports the problem as before.
-- ============================================================================

-- 1 -------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.move_option_to_day(
    p_option_id     uuid,
    p_source_day_id uuid,
    p_target_day_id uuid
)
RETURNS void
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
    -- -1. The option must be in the source day, and both days in the same trip.
    IF NOT EXISTS (
        SELECT 1
        FROM day_options o
        JOIN trip_days s ON s.day_id = o.day_id
        JOIN trip_days t ON t.trip_id = s.trip_id
        WHERE o.option_id = p_option_id
          AND o.day_id = p_source_day_id
          AND t.day_id = p_target_day_id
    ) THEN
        RAISE EXCEPTION 'OPTION_NOT_IN_DAY';
    END IF;

    -- 0. If the source day had this option as its "active" selection, clear
    --    the pointer — the option is about to leave this day, so the
    --    reference would be semantically stale (the FK would still be valid
    --    because the option row survives, just on a different day). The
    --    frontend fallback (option_index = 1) takes over cleanly.
    UPDATE trip_days
    SET active_option_id = NULL
    WHERE day_id = p_source_day_id
      AND active_option_id = p_option_id;

    -- 1. Park the option at index 0 so it doesn't conflict
    UPDATE day_options
    SET option_index = 0
    WHERE option_id = p_option_id;

    -- 2. Renumber remaining source-day options starting from 1
    WITH ranked AS (
        SELECT option_id,
               ROW_NUMBER() OVER (ORDER BY option_index) AS new_index
        FROM day_options
        WHERE day_id = p_source_day_id
          AND option_id != p_option_id
          AND option_index > 0
    )
    UPDATE day_options d
    SET option_index = -(r.new_index)
    FROM ranked r
    WHERE d.option_id = r.option_id;

    UPDATE day_options
    SET option_index = -option_index
    WHERE day_id = p_source_day_id
      AND option_id != p_option_id
      AND option_index < 0;

    -- 3. If source day has no remaining options, create an empty main
    IF NOT EXISTS (
        SELECT 1 FROM day_options
        WHERE day_id = p_source_day_id AND option_id != p_option_id
    ) THEN
        INSERT INTO day_options (day_id, option_index)
        VALUES (p_source_day_id, 1);
    END IF;

    -- 4. Bump all target-day option indexes by 1 (negate trick for uniqueness)
    UPDATE day_options
    SET option_index = -option_index
    WHERE day_id = p_target_day_id;

    UPDATE day_options
    SET option_index = (-option_index) + 1
    WHERE day_id = p_target_day_id AND option_index < 0;

    -- 5. Move the option to the target day as main (index 1)
    UPDATE day_options
    SET day_id = p_target_day_id, option_index = 1
    WHERE option_id = p_option_id;
END;
$$;

REVOKE ALL ON FUNCTION public.move_option_to_day(uuid, uuid, uuid)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.move_option_to_day(uuid, uuid, uuid) TO service_role;

-- 2a ------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.guard_option_location_same_trip()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
    v_location_trip uuid;
    v_option_trip   uuid;
BEGIN
    SELECT l.trip_id, d.trip_id
      INTO v_location_trip, v_option_trip
      FROM locations l
      JOIN day_options o ON o.option_id = NEW.option_id
      JOIN trip_days d   ON d.day_id = o.day_id
     WHERE l.location_id = NEW.location_id;

    IF FOUND AND v_location_trip IS DISTINCT FROM v_option_trip THEN
        RAISE EXCEPTION 'CROSS_TRIP_REFERENCE' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.guard_option_location_same_trip()
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.guard_option_location_same_trip() TO service_role;

DROP TRIGGER IF EXISTS trg_option_locations_same_trip ON public.option_locations;
CREATE TRIGGER trg_option_locations_same_trip
    BEFORE INSERT OR UPDATE OF location_id, option_id ON public.option_locations
    FOR EACH ROW
    EXECUTE FUNCTION public.guard_option_location_same_trip();

-- 2b ------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.guard_route_stop_same_option()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
    v_stop_option  uuid;
    v_route_option uuid;
BEGIN
    SELECT ol.option_id, r.option_id
      INTO v_stop_option, v_route_option
      FROM option_locations ol
      JOIN option_routes r ON r.route_id = NEW.route_id
     WHERE ol.id = NEW.option_location_id;

    IF FOUND AND v_stop_option IS DISTINCT FROM v_route_option THEN
        RAISE EXCEPTION 'CROSS_TRIP_REFERENCE' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.guard_route_stop_same_option()
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.guard_route_stop_same_option() TO service_role;

DROP TRIGGER IF EXISTS trg_route_stops_same_option ON public.route_stops;
CREATE TRIGGER trg_route_stops_same_option
    BEFORE INSERT OR UPDATE OF route_id, option_location_id ON public.route_stops
    FOR EACH ROW
    EXECUTE FUNCTION public.guard_route_stop_same_option();

NOTIFY pgrst, 'reload schema';
