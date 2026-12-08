-- ============================================================================
-- Follow-ups from the database review of the 20261208* set.
--
-- (a) Deadlock between stop mutators.
--     update_route_with_stops locks the option_routes row first and the
--     route_stops rows second. remove_location_from_option and
--     delete_location_cascade deleted the stops first (via the FK cascade); the
--     revision trigger from 20261208140000 (and the old "reset metrics" UPDATE)
--     then wanted the route row. Run concurrently on one route they deadlock
--     (SQLSTATE 40P01, reproduced on a throwaway cluster).
--     Both functions now lock the affected option_routes rows FOR UPDATE, in
--     ORDER BY route_id, BEFORE deleting anything, i.e. the same order as
--     update_route_with_stops. Signature, return type and side effects are
--     unchanged.
--
-- (b) get_itinerary_tree(uuid): the 1-argument overload has no membership check and
--     makes 1-argument calls ambiguous with get_itinerary_tree(uuid, uuid DEFAULT NULL).
--     The backend only calls the 2-argument form. Dropped.
--
-- (c) get_shared_trip_data: contract C1 says booking / requires_booking keys are
--     ABSENT from the public payload. The previous version emitted them as null.
--     They are no longer selected at all (the c_booking_* constants are gone). The
--     remaining owner toggles (c_notes, c_user_images) omit their keys entirely when
--     off. Other legitimately-null public fields (city, address, ...) are unchanged.
-- ============================================================================

-- (a) -------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.remove_location_from_option(p_option_id uuid, p_ol_id uuid)
RETURNS void
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
    v_route_id    uuid;
    v_stop_count  integer;
    v_affected_routes uuid[];
BEGIN
    -- Verify the option_location exists
    IF NOT EXISTS (
        SELECT 1 FROM option_locations
        WHERE id = p_ol_id AND option_id = p_option_id
    ) THEN
        RAISE EXCEPTION 'OPTION_LOCATION_NOT_FOUND';
    END IF;

    -- Collect routes affected by this option_location BEFORE cascade
    SELECT array_agg(DISTINCT rs.route_id)
    INTO v_affected_routes
    FROM route_stops rs
    WHERE rs.option_location_id = p_ol_id;

    -- Lock the affected routes first (deterministic order), before any stop row is
    -- touched: same order as update_route_with_stops (route row, then stops).
    IF v_affected_routes IS NOT NULL THEN
        PERFORM 1
        FROM option_routes r
        WHERE r.route_id = ANY (v_affected_routes)
        ORDER BY r.route_id
        FOR UPDATE;
    END IF;

    -- Delete the option_location (cascades to route_stops via FK)
    DELETE FROM option_locations WHERE id = p_ol_id;

    -- Clean up affected routes
    IF v_affected_routes IS NOT NULL THEN
        FOREACH v_route_id IN ARRAY v_affected_routes LOOP
            SELECT COUNT(*) INTO v_stop_count
            FROM route_stops WHERE route_id = v_route_id;

            IF v_stop_count < 2 THEN
                -- Route has fewer than 2 stops, delete it entirely
                DELETE FROM option_routes WHERE route_id = v_route_id;
            ELSE
                -- Remove stale segments and renumber
                DELETE FROM route_segments
                WHERE route_id = v_route_id;

                WITH numbered AS (
                    SELECT stop_order AS old_order,
                           ROW_NUMBER() OVER (ORDER BY stop_order) - 1 AS new_order
                    FROM route_stops WHERE route_id = v_route_id
                )
                UPDATE route_stops rs SET stop_order = numbered.new_order
                FROM numbered
                WHERE rs.route_id = v_route_id
                  AND rs.stop_order = numbered.old_order;

                -- Reset metrics (segments were deleted, need recalculation)
                UPDATE option_routes
                SET duration_seconds = NULL, distance_meters = NULL
                WHERE route_id = v_route_id;
            END IF;
        END LOOP;
    END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.remove_location_from_option(uuid, uuid)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.remove_location_from_option(uuid, uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.delete_location_cascade(p_trip_id uuid, p_location_id uuid)
RETURNS void
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
    v_route_id    uuid;
    v_stop_count  integer;
    v_affected_routes uuid[];
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM locations
        WHERE location_id = p_location_id AND trip_id = p_trip_id
    ) THEN
        RAISE EXCEPTION 'LOCATION_NOT_FOUND';
    END IF;

    -- Collect routes referencing this location via option_locations
    SELECT array_agg(DISTINCT rs.route_id)
    INTO v_affected_routes
    FROM route_stops rs
    JOIN option_locations ol ON ol.id = rs.option_location_id
    WHERE ol.location_id = p_location_id;

    -- Lock the affected routes first (deterministic order), before any stop row is
    -- touched: same order as update_route_with_stops (route row, then stops).
    IF v_affected_routes IS NOT NULL THEN
        PERFORM 1
        FROM option_routes r
        WHERE r.route_id = ANY (v_affected_routes)
        ORDER BY r.route_id
        FOR UPDATE;
    END IF;

    -- Delete the location (cascades: locations -> option_locations -> route_stops)
    DELETE FROM locations
    WHERE location_id = p_location_id AND trip_id = p_trip_id;

    -- Clean up affected routes (some may have lost stops due to cascade)
    IF v_affected_routes IS NOT NULL THEN
        FOREACH v_route_id IN ARRAY v_affected_routes LOOP
            -- Check if route still exists (may have been cascade-deleted)
            IF NOT EXISTS (SELECT 1 FROM option_routes WHERE route_id = v_route_id) THEN
                CONTINUE;
            END IF;

            SELECT COUNT(*) INTO v_stop_count
            FROM route_stops WHERE route_id = v_route_id;

            IF v_stop_count < 2 THEN
                DELETE FROM option_routes WHERE route_id = v_route_id;
            ELSE
                -- Delete stale segments and renumber stops
                DELETE FROM route_segments WHERE route_id = v_route_id;

                WITH numbered AS (
                    SELECT stop_order AS old_order,
                           ROW_NUMBER() OVER (ORDER BY stop_order) - 1 AS new_order
                    FROM route_stops WHERE route_id = v_route_id
                )
                UPDATE route_stops rs SET stop_order = numbered.new_order
                FROM numbered
                WHERE rs.route_id = v_route_id
                  AND rs.stop_order = numbered.old_order;

                UPDATE option_routes
                SET duration_seconds = NULL, distance_meters = NULL
                WHERE route_id = v_route_id;
            END IF;
        END LOOP;
    END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.delete_location_cascade(uuid, uuid)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.delete_location_cascade(uuid, uuid) TO service_role;

-- (b) -------------------------------------------------------------------------
-- Verified unused: backend/ calls get_itinerary_tree only with {p_trip_id, p_user_id};
-- no SQL function body references it (checked on the rebuilt cluster, see review).
DROP FUNCTION IF EXISTS public.get_itinerary_tree(uuid);

-- (b2) get_itinerary_tree(uuid, uuid): membership check fails CLOSED.
-- Before: `p_user_id IS NULL OR EXISTS (...)` returned the whole tree for a NULL user
-- (legacy shared path) and p_user_id DEFAULT NULL let a 1-argument call through.
-- Now: NULL user or non-member => 0 rows, and p_user_id is required (no default), so a
-- 1-argument call fails with "function does not exist". Verified: the only caller is
-- backend/app/routers/itinerary_tree.py (passes both ids, user id from the auth
-- dependency); no SQL function body calls it. Body is otherwise copied unchanged from
-- 20260428130000. A default cannot be removed with CREATE OR REPLACE, hence DROP + CREATE.
DROP FUNCTION IF EXISTS public.get_itinerary_tree(uuid, uuid);

CREATE FUNCTION public.get_itinerary_tree(p_trip_id uuid, p_user_id uuid)
RETURNS TABLE(
    day_id uuid, day_date date, day_sort_order integer,
    day_created_at timestamp with time zone, day_active_option_id uuid,
    option_id uuid, option_index integer,
    option_starting_city character varying, option_ending_city character varying,
    option_created_by character varying, option_created_at timestamp with time zone,
    ol_id uuid, location_id uuid, ol_sort_order integer, time_period text,
    loc_name text, loc_city text, loc_address text, loc_google_link text,
    loc_category text, loc_note text, loc_working_hours text,
    loc_requires_booking text,
    loc_photo_url text, loc_user_image_url text, loc_user_image_crop jsonb,
    loc_attribution_name text, loc_attribution_uri text,
    loc_useful_link text, loc_latitude double precision, loc_longitude double precision,
    -- booking columns
    booking_id uuid, booking_status varchar(20),
    booking_time time, booking_party_size integer,
    booking_confirmation_code varchar(100), booking_booked_by_name text,
    booking_date_start date, booking_date_end date,
    booking_price_amount decimal(10,2), booking_price_currency varchar(3)
)
LANGUAGE sql STABLE
SET search_path = public, pg_temp
AS $$
    SELECT
        d.day_id,
        d.date             AS day_date,
        d.sort_order       AS day_sort_order,
        d.created_at       AS day_created_at,
        d.active_option_id AS day_active_option_id,
        o.option_id,
        o.option_index,
        o.starting_city    AS option_starting_city,
        o.ending_city      AS option_ending_city,
        o.created_by       AS option_created_by,
        o.created_at       AS option_created_at,
        ol.id              AS ol_id,
        ol.location_id,
        ol.sort_order      AS ol_sort_order,
        ol.time_period,
        l.name             AS loc_name,
        l.city             AS loc_city,
        l.address          AS loc_address,
        l.google_link      AS loc_google_link,
        l.category         AS loc_category,
        l.note             AS loc_note,
        l.working_hours    AS loc_working_hours,
        l.requires_booking AS loc_requires_booking,
        pp.photo_url       AS loc_photo_url,
        l.user_image_url   AS loc_user_image_url,
        l.user_image_crop  AS loc_user_image_crop,
        pp.attribution_name AS loc_attribution_name,
        pp.attribution_uri  AS loc_attribution_uri,
        l.useful_link      AS loc_useful_link,
        l.latitude         AS loc_latitude,
        l.longitude        AS loc_longitude,
        -- booking
        lb.id              AS booking_id,
        lb.status          AS booking_status,
        lb.booking_time,
        COALESCE(lb.party_size, jsonb_array_length(COALESCE(lb.party_members, '[]'::jsonb))) AS booking_party_size,
        lb.confirmation_code AS booking_confirmation_code,
        lb.booked_by_name  AS booking_booked_by_name,
        lb.booking_date_start,
        lb.booking_date_end,
        lb.price_amount    AS booking_price_amount,
        lb.price_currency  AS booking_price_currency
    FROM trip_days d
    LEFT JOIN day_options o        ON o.day_id = d.day_id
    LEFT JOIN option_locations ol  ON ol.option_id = o.option_id
    LEFT JOIN locations l          ON l.trip_id = d.trip_id
                                  AND l.location_id = ol.location_id
    LEFT JOIN place_photos pp      ON pp.google_place_id = l.google_place_id
    LEFT JOIN location_bookings lb ON lb.location_id = l.location_id
    WHERE d.trip_id = p_trip_id
      AND (p_user_id IS NOT NULL AND EXISTS (
          SELECT 1 FROM trip_members m
          WHERE m.trip_id = p_trip_id AND m.user_id = p_user_id
      ))
    ORDER BY d.sort_order, o.option_index NULLS LAST, ol.sort_order NULLS LAST;
$$;;

REVOKE ALL ON FUNCTION public.get_itinerary_tree(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_itinerary_tree(uuid, uuid) TO service_role;

-- (c) -------------------------------------------------------------------------
-- Output shape is unchanged ({trip, locations, itinerary_rows}); only the booking
-- keys are gone. Keys that are absent in the DB payload are read with .get() by
-- backend/app/services/shared_projection.py, so it needs no change.
CREATE OR REPLACE FUNCTION public.get_shared_trip_data(p_share_token text)
RETURNS json
LANGUAGE plpgsql
STABLE
SET search_path = public, pg_temp
AS $$
DECLARE
  -- Owner visibility toggles (flip + redeploy). A disabled toggle OMITS its keys.
  c_notes          CONSTANT boolean := true;   -- location notes
  c_user_images    CONSTANT boolean := true;   -- user-uploaded photo + crop

  v_trip_id uuid;
  v_trip json;
  v_locations jsonb;
  v_itinerary_rows jsonb;
BEGIN
  SELECT ts.trip_id INTO v_trip_id
  FROM trip_shares ts
  WHERE ts.share_token = p_share_token
    AND ts.is_active = true
    AND (ts.expires_at IS NULL OR ts.expires_at > now());
  IF v_trip_id IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT json_build_object('trip_name', t.trip_name, 'start_date', t.start_date, 'end_date', t.end_date)
    INTO v_trip
  FROM trips t
  WHERE t.trip_id = v_trip_id;

  -- Locations list: explicit allowlist, no booking data of any kind.
  SELECT COALESCE(jsonb_agg(
           jsonb_build_object(
             'id', l.location_id, 'name', l.name, 'city', l.city, 'address', l.address,
             'google_link', l.google_link, 'category', l.category,
             'working_hours', l.working_hours, 'useful_link', l.useful_link,
             'latitude', l.latitude, 'longitude', l.longitude,
             'image_url', pp.photo_url,
             'attribution_name', pp.attribution_name, 'attribution_uri', pp.attribution_uri)
           || CASE WHEN c_notes THEN jsonb_build_object('note', l.note) ELSE '{}'::jsonb END
           || CASE WHEN c_user_images
                   THEN jsonb_build_object('user_image_url', l.user_image_url,
                                           'user_image_crop', l.user_image_crop)
                   ELSE '{}'::jsonb END
           ORDER BY l.created_at), '[]'::jsonb)
    INTO v_locations
  FROM locations l
  LEFT JOIN place_photos pp ON pp.google_place_id = l.google_place_id
  WHERE l.trip_id = v_trip_id;

  -- Itinerary rows (same prefixed column names the API builder reads).
  SELECT COALESCE(jsonb_agg(
           jsonb_build_object(
             'day_id', d.day_id, 'day_date', d.date, 'day_sort_order', d.sort_order,
             'day_created_at', d.created_at, 'day_active_option_id', d.active_option_id,
             'option_id', o.option_id, 'option_index', o.option_index,
             'option_starting_city', o.starting_city, 'option_ending_city', o.ending_city,
             'option_created_at', o.created_at,
             'ol_id', ol.id, 'location_id', l.location_id, 'ol_sort_order', ol.sort_order,
             'time_period', ol.time_period,
             'loc_name', l.name, 'loc_city', l.city, 'loc_address', l.address,
             'loc_google_link', l.google_link, 'loc_category', l.category,
             'loc_working_hours', l.working_hours, 'loc_useful_link', l.useful_link,
             'loc_latitude', l.latitude, 'loc_longitude', l.longitude,
             'loc_photo_url', pp.photo_url,
             'loc_attribution_name', pp.attribution_name,
             'loc_attribution_uri', pp.attribution_uri)
           || CASE WHEN c_notes THEN jsonb_build_object('loc_note', l.note) ELSE '{}'::jsonb END
           || CASE WHEN c_user_images
                   THEN jsonb_build_object('loc_user_image_url', l.user_image_url,
                                           'loc_user_image_crop', l.user_image_crop)
                   ELSE '{}'::jsonb END
           ORDER BY d.sort_order, o.option_index NULLS LAST, ol.sort_order NULLS LAST), '[]'::jsonb)
    INTO v_itinerary_rows
  FROM trip_days d
  LEFT JOIN day_options o ON o.day_id = d.day_id
  LEFT JOIN option_locations ol ON ol.option_id = o.option_id
  LEFT JOIN locations l ON l.trip_id = d.trip_id AND l.location_id = ol.location_id
  LEFT JOIN place_photos pp ON pp.google_place_id = l.google_place_id
  WHERE d.trip_id = v_trip_id;

  RETURN json_build_object('trip', v_trip, 'locations', v_locations, 'itinerary_rows', v_itinerary_rows);
END;
$$;

REVOKE ALL ON FUNCTION public.get_shared_trip_data(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_shared_trip_data(text) TO service_role;

-- PostgREST caches function signatures; reload after the dropped overload.
NOTIFY pgrst, 'reload schema';
