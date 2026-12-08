-- Migration: Add booking date columns (single date or date range)
--
-- booking_date_start — the date of the booking (e.g. museum ticket) or
--                      the start of a range (hotel check-in, car rental pickup).
-- booking_date_end   — NULL for single-date bookings; set for ranges
--                      (hotel check-out, car rental return).

-- ------------------------------------------------------------
-- 1. Add columns + constraints
-- ------------------------------------------------------------
ALTER TABLE location_bookings
    ADD COLUMN booking_date_start date,
    ADD COLUMN booking_date_end   date;

ALTER TABLE location_bookings
    ADD CONSTRAINT chk_booking_date_range
        CHECK (booking_date_end IS NULL OR booking_date_start IS NOT NULL),
    ADD CONSTRAINT chk_booking_date_order
        CHECK (booking_date_end IS NULL OR booking_date_end >= booking_date_start);


-- ------------------------------------------------------------
-- 2. Update upsert_location_booking — add date parameters
-- ------------------------------------------------------------
DROP FUNCTION IF EXISTS public.upsert_location_booking(
    uuid, uuid, varchar, time, integer, jsonb, uuid, text,
    varchar, text, text, decimal, varchar, text[]
);

CREATE OR REPLACE FUNCTION public.upsert_location_booking(
    p_location_id         uuid,
    p_trip_id             uuid,
    p_status              varchar(20)   DEFAULT NULL,
    p_booking_time        time          DEFAULT NULL,
    p_party_size          integer       DEFAULT NULL,
    p_party_members       jsonb         DEFAULT NULL,
    p_booked_by_member_id uuid          DEFAULT NULL,
    p_booked_by_name      text          DEFAULT NULL,
    p_confirmation_code   varchar(100)  DEFAULT NULL,
    p_booking_url         text          DEFAULT NULL,
    p_notes               text          DEFAULT NULL,
    p_price_amount        decimal(10,2) DEFAULT NULL,
    p_price_currency      varchar(3)    DEFAULT NULL,
    p_booking_date_start  date          DEFAULT NULL,
    p_booking_date_end    date          DEFAULT NULL,
    p_clear_fields        text[]        DEFAULT '{}'
)
RETURNS json
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_booking record;
    v_new_req_booking text;
BEGIN
    -- Verify location belongs to trip
    IF NOT EXISTS (
        SELECT 1 FROM locations
        WHERE location_id = p_location_id
          AND trip_id = p_trip_id
    ) THEN
        RAISE EXCEPTION 'LOCATION_NOT_IN_TRIP';
    END IF;

    -- Upsert booking row
    INSERT INTO location_bookings (
        location_id, trip_id, status, booking_time, party_size,
        party_members, booked_by_member_id, booked_by_name,
        confirmation_code, booking_url, notes,
        price_amount, price_currency,
        booking_date_start, booking_date_end
    )
    VALUES (
        p_location_id, p_trip_id,
        COALESCE(p_status, 'pending'),
        p_booking_time, p_party_size,
        p_party_members, p_booked_by_member_id, p_booked_by_name,
        p_confirmation_code, p_booking_url, p_notes,
        p_price_amount, p_price_currency,
        p_booking_date_start,
        -- Guard: end date without start date violates chk_booking_date_range
        CASE WHEN p_booking_date_start IS NOT NULL THEN p_booking_date_end ELSE NULL END
    )
    ON CONFLICT (location_id) DO UPDATE SET
        status              = COALESCE(p_status, location_bookings.status),
        booking_time        = CASE WHEN 'booking_time'        = ANY(p_clear_fields) THEN NULL
                                   WHEN p_booking_time        IS NOT NULL THEN p_booking_time
                                   ELSE location_bookings.booking_time END,
        party_size          = CASE WHEN 'party_size'          = ANY(p_clear_fields) THEN NULL
                                   WHEN p_party_size          IS NOT NULL THEN p_party_size
                                   ELSE location_bookings.party_size END,
        party_members       = CASE WHEN 'party_members'       = ANY(p_clear_fields) THEN NULL
                                   WHEN p_party_members       IS NOT NULL THEN p_party_members
                                   ELSE location_bookings.party_members END,
        booked_by_member_id = CASE WHEN 'booked_by_member_id' = ANY(p_clear_fields) THEN NULL
                                   WHEN p_booked_by_member_id IS NOT NULL THEN p_booked_by_member_id
                                   ELSE location_bookings.booked_by_member_id END,
        booked_by_name      = CASE WHEN 'booked_by_name'      = ANY(p_clear_fields) THEN NULL
                                   WHEN p_booked_by_name      IS NOT NULL THEN p_booked_by_name
                                   ELSE location_bookings.booked_by_name END,
        confirmation_code   = CASE WHEN 'confirmation_code'   = ANY(p_clear_fields) THEN NULL
                                   WHEN p_confirmation_code   IS NOT NULL THEN p_confirmation_code
                                   ELSE location_bookings.confirmation_code END,
        booking_url         = CASE WHEN 'booking_url'         = ANY(p_clear_fields) THEN NULL
                                   WHEN p_booking_url         IS NOT NULL THEN p_booking_url
                                   ELSE location_bookings.booking_url END,
        notes               = CASE WHEN 'notes'               = ANY(p_clear_fields) THEN NULL
                                   WHEN p_notes               IS NOT NULL THEN p_notes
                                   ELSE location_bookings.notes END,
        price_amount        = CASE WHEN 'price_amount'        = ANY(p_clear_fields) THEN NULL
                                   WHEN p_price_amount        IS NOT NULL THEN p_price_amount
                                   ELSE location_bookings.price_amount END,
        price_currency      = CASE WHEN 'price_currency'      = ANY(p_clear_fields) THEN NULL
                                   WHEN p_price_currency      IS NOT NULL THEN p_price_currency
                                   ELSE location_bookings.price_currency END,
        booking_date_start  = CASE WHEN 'booking_date_start'  = ANY(p_clear_fields) THEN NULL
                                   WHEN p_booking_date_start  IS NOT NULL THEN p_booking_date_start
                                   ELSE location_bookings.booking_date_start END,
        booking_date_end    = CASE WHEN 'booking_date_end'    = ANY(p_clear_fields) THEN NULL
                                   WHEN p_booking_date_end    IS NOT NULL THEN p_booking_date_end
                                   ELSE location_bookings.booking_date_end END,
        updated_at          = now()
    RETURNING * INTO v_booking;

    -- Sync location.requires_booking based on booking status
    v_new_req_booking := CASE v_booking.status
        WHEN 'confirmed' THEN 'yes_done'
        ELSE 'yes'
    END;

    UPDATE locations
    SET requires_booking = v_new_req_booking
    WHERE location_id = p_location_id
      AND trip_id = p_trip_id;

    RETURN row_to_json(v_booking);
END;
$$;

ALTER FUNCTION public.upsert_location_booking OWNER TO postgres;
GRANT EXECUTE ON FUNCTION public.upsert_location_booking(
    uuid, uuid, varchar, time, integer, jsonb, uuid, text,
    varchar, text, text, decimal, varchar, date, date, text[]
) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.upsert_location_booking(
    uuid, uuid, varchar, time, integer, jsonb, uuid, text,
    varchar, text, text, decimal, varchar, date, date, text[]
) FROM anon;


-- ------------------------------------------------------------
-- 3. Update get_itinerary_tree — add date columns to projection
-- ------------------------------------------------------------
DROP FUNCTION IF EXISTS public.get_itinerary_tree(uuid, uuid);

CREATE FUNCTION public.get_itinerary_tree(p_trip_id uuid, p_user_id uuid DEFAULT NULL::uuid)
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
    booking_date_start date, booking_date_end date
)
LANGUAGE sql STABLE AS $$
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
        lb.party_size      AS booking_party_size,
        lb.confirmation_code AS booking_confirmation_code,
        lb.booked_by_name  AS booking_booked_by_name,
        lb.booking_date_start,
        lb.booking_date_end
    FROM trip_days d
    LEFT JOIN day_options o        ON o.day_id = d.day_id
    LEFT JOIN option_locations ol  ON ol.option_id = o.option_id
    LEFT JOIN locations l          ON l.trip_id = d.trip_id
                                  AND l.location_id = ol.location_id
    LEFT JOIN place_photos pp      ON pp.google_place_id = l.google_place_id
    LEFT JOIN location_bookings lb ON lb.location_id = l.location_id
    WHERE d.trip_id = p_trip_id
      AND (p_user_id IS NULL OR EXISTS (
          SELECT 1 FROM trip_members m
          WHERE m.trip_id = p_trip_id AND m.user_id = p_user_id
      ))
    ORDER BY d.sort_order, o.option_index NULLS LAST, ol.sort_order NULLS LAST;
$$;

ALTER FUNCTION public.get_itinerary_tree(uuid, uuid) OWNER TO postgres;
GRANT ALL ON FUNCTION public.get_itinerary_tree(uuid, uuid) TO authenticated, service_role;


-- ------------------------------------------------------------
-- 4. Update get_shared_trip_data — add date columns
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_shared_trip_data(p_share_token text) RETURNS json
    LANGUAGE plpgsql STABLE
    AS $$
DECLARE v_trip_id UUID; v_trip JSON; v_locations JSON; v_itinerary_rows JSON;
BEGIN
  SELECT ts.trip_id INTO v_trip_id FROM trip_shares ts WHERE ts.share_token = p_share_token AND ts.is_active = true AND (ts.expires_at IS NULL OR ts.expires_at > now());
  IF v_trip_id IS NULL THEN RETURN NULL; END IF;
  SELECT json_build_object('trip_name', t.trip_name, 'start_date', t.start_date, 'end_date', t.end_date) INTO v_trip FROM trips t WHERE t.trip_id = v_trip_id;

  -- Locations list with booking summary
  SELECT COALESCE(json_agg(row_to_json(loc_q)), '[]'::json) INTO v_locations FROM (
    SELECT l.location_id AS id, l.name, l.city, l.address, l.google_link, l.category, l.note,
           l.working_hours, l.requires_booking, l.latitude, l.longitude, l.google_place_id,
           l.useful_link, pp.photo_url AS image_url, l.user_image_url, l.user_image_crop,
           pp.attribution_name, pp.attribution_uri,
           lb.status AS booking_status, lb.booking_time,
           lb.confirmation_code AS booking_confirmation_code,
           lb.booking_date_start, lb.booking_date_end
    FROM locations l
    LEFT JOIN place_photos pp ON pp.google_place_id = l.google_place_id
    LEFT JOIN location_bookings lb ON lb.location_id = l.location_id
    WHERE l.trip_id = v_trip_id ORDER BY l.created_at
  ) loc_q;

  -- Itinerary rows with booking summary
  SELECT COALESCE(json_agg(row_to_json(itin_q)), '[]'::json) INTO v_itinerary_rows FROM (
    SELECT d.day_id, d.date AS day_date, d.sort_order AS day_sort_order,
           d.created_at AS day_created_at, d.active_option_id AS day_active_option_id,
           o.option_id, o.option_index,
           o.starting_city AS option_starting_city, o.ending_city AS option_ending_city,
           o.created_at AS option_created_at,
           ol.id AS ol_id, ol.location_id, ol.sort_order AS ol_sort_order, ol.time_period,
           l.name AS loc_name, l.city AS loc_city, l.address AS loc_address,
           l.google_link AS loc_google_link, l.category AS loc_category, l.note AS loc_note,
           l.working_hours AS loc_working_hours, l.requires_booking AS loc_requires_booking,
           pp.photo_url AS loc_photo_url, l.user_image_url AS loc_user_image_url,
           l.user_image_crop AS loc_user_image_crop,
           pp.attribution_name AS loc_attribution_name, pp.attribution_uri AS loc_attribution_uri,
           l.useful_link AS loc_useful_link, l.latitude AS loc_latitude, l.longitude AS loc_longitude,
           lb.id AS booking_id, lb.status AS booking_status,
           lb.booking_time, lb.party_size AS booking_party_size,
           lb.confirmation_code AS booking_confirmation_code,
           lb.booked_by_name AS booking_booked_by_name,
           lb.booking_date_start, lb.booking_date_end
    FROM trip_days d
    LEFT JOIN day_options o ON o.day_id = d.day_id
    LEFT JOIN option_locations ol ON ol.option_id = o.option_id
    LEFT JOIN locations l ON l.trip_id = d.trip_id AND l.location_id = ol.location_id
    LEFT JOIN place_photos pp ON pp.google_place_id = l.google_place_id
    LEFT JOIN location_bookings lb ON lb.location_id = l.location_id
    WHERE d.trip_id = v_trip_id
    ORDER BY d.sort_order, o.option_index NULLS LAST, ol.sort_order NULLS LAST
  ) itin_q;

  RETURN json_build_object('trip', v_trip, 'locations', v_locations, 'itinerary_rows', v_itinerary_rows);
END;
$$;

ALTER FUNCTION public.get_shared_trip_data(p_share_token text) OWNER TO postgres;
GRANT ALL ON FUNCTION public.get_shared_trip_data(p_share_token text) TO anon, authenticated, service_role;
