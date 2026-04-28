-- ============================================================
-- Migration: location_bookings
-- 2026-04-28
--
-- Adds location_bookings table, upsert/delete RPCs, updates
-- get_itinerary_tree and get_shared_trip_data to LEFT JOIN
-- booking data, and backfills for existing 'yes_done' locations.
-- ============================================================

-- ------------------------------------------------------------
-- 1. CREATE TABLE
-- ------------------------------------------------------------
CREATE TABLE public.location_bookings (
    id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    location_id         uuid NOT NULL UNIQUE
                        REFERENCES locations(location_id) ON DELETE CASCADE,
    trip_id             uuid NOT NULL
                        REFERENCES trips(trip_id) ON DELETE CASCADE,
    status              varchar(20) NOT NULL DEFAULT 'pending'
                        CHECK (status IN ('pending', 'confirmed', 'cancelled')),
    booking_time        timestamptz,
    party_size          integer CHECK (party_size IS NULL OR party_size > 0),
    party_members       jsonb,
    booked_by_member_id uuid REFERENCES trip_members(id) ON DELETE SET NULL,
    booked_by_name      text,
    confirmation_code   varchar(100),
    booking_url         text,
    notes               text,
    price_amount        decimal(10,2) CHECK (price_amount IS NULL OR price_amount >= 0),
    price_currency      varchar(3),
    created_at          timestamptz NOT NULL DEFAULT now(),
    updated_at          timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.location_bookings IS
    'One booking per location. Locations are already trip-scoped '
    '(each has its own trip_id), so UNIQUE(location_id) is sufficient.';

CREATE INDEX idx_location_bookings_trip_id ON location_bookings(trip_id);

ALTER TABLE public.location_bookings OWNER TO postgres;
ALTER TABLE public.location_bookings ENABLE ROW LEVEL SECURITY;
GRANT ALL ON TABLE public.location_bookings TO service_role;
REVOKE ALL ON TABLE public.location_bookings FROM anon;

-- Reuse existing set_updated_at() trigger function
CREATE TRIGGER trg_location_bookings_updated_at
    BEFORE UPDATE ON location_bookings
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();


-- ------------------------------------------------------------
-- 2. UPSERT RPC (atomic: upsert booking + sync location flag)
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.upsert_location_booking(
    p_location_id         uuid,
    p_trip_id             uuid,
    p_status              varchar(20)   DEFAULT NULL,
    p_booking_time        timestamptz   DEFAULT NULL,
    p_party_size          integer       DEFAULT NULL,
    p_party_members       jsonb         DEFAULT NULL,
    p_booked_by_member_id uuid          DEFAULT NULL,
    p_booked_by_name      text          DEFAULT NULL,
    p_confirmation_code   varchar(100)  DEFAULT NULL,
    p_booking_url         text          DEFAULT NULL,
    p_notes               text          DEFAULT NULL,
    p_price_amount        decimal(10,2) DEFAULT NULL,
    p_price_currency      varchar(3)    DEFAULT NULL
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
        price_amount, price_currency
    )
    VALUES (
        p_location_id, p_trip_id,
        COALESCE(p_status, 'pending'),
        p_booking_time, p_party_size,
        p_party_members, p_booked_by_member_id, p_booked_by_name,
        p_confirmation_code, p_booking_url, p_notes,
        p_price_amount, p_price_currency
    )
    ON CONFLICT (location_id) DO UPDATE SET
        status              = COALESCE(p_status,              location_bookings.status),
        booking_time        = COALESCE(p_booking_time,        location_bookings.booking_time),
        party_size          = COALESCE(p_party_size,          location_bookings.party_size),
        party_members       = COALESCE(p_party_members,       location_bookings.party_members),
        booked_by_member_id = COALESCE(p_booked_by_member_id, location_bookings.booked_by_member_id),
        booked_by_name      = COALESCE(p_booked_by_name,      location_bookings.booked_by_name),
        confirmation_code   = COALESCE(p_confirmation_code,   location_bookings.confirmation_code),
        booking_url         = COALESCE(p_booking_url,         location_bookings.booking_url),
        notes               = COALESCE(p_notes,               location_bookings.notes),
        price_amount        = COALESCE(p_price_amount,        location_bookings.price_amount),
        price_currency      = COALESCE(p_price_currency,      location_bookings.price_currency),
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

GRANT EXECUTE ON FUNCTION public.upsert_location_booking(
    uuid, uuid, varchar, timestamptz, integer, jsonb, uuid, text,
    varchar, text, text, decimal, varchar
) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.upsert_location_booking(
    uuid, uuid, varchar, timestamptz, integer, jsonb, uuid, text,
    varchar, text, text, decimal, varchar
) FROM anon;


-- ------------------------------------------------------------
-- 3. DELETE RPC (atomic: delete booking + reset location flag)
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.delete_location_booking(
    p_location_id uuid,
    p_trip_id     uuid
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    DELETE FROM location_bookings
    WHERE location_id = p_location_id
      AND trip_id = p_trip_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'BOOKING_NOT_FOUND';
    END IF;

    UPDATE locations
    SET requires_booking = 'yes'
    WHERE location_id = p_location_id
      AND trip_id = p_trip_id;
END;
$$;

GRANT EXECUTE ON FUNCTION public.delete_location_booking(uuid, uuid)
    TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.delete_location_booking(uuid, uuid)
    FROM anon;


-- ------------------------------------------------------------
-- 4. Update get_itinerary_tree — LEFT JOIN booking data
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
    -- booking columns (appended — existing columns unchanged)
    booking_id uuid, booking_status varchar(20),
    booking_time timestamptz, booking_party_size integer,
    booking_confirmation_code varchar(100), booking_booked_by_name text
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
        lb.booked_by_name  AS booking_booked_by_name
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
-- 5. Update get_shared_trip_data — add booking fields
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
           lb.status AS booking_status, lb.booking_time, lb.confirmation_code AS booking_confirmation_code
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
           lb.booked_by_name AS booking_booked_by_name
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


-- ------------------------------------------------------------
-- 6. Backfill: create skeleton bookings for existing
--    locations with requires_booking = 'yes_done'
-- ------------------------------------------------------------
INSERT INTO location_bookings (location_id, trip_id, status)
SELECT location_id, trip_id, 'confirmed'
FROM locations
WHERE requires_booking = 'yes_done'
ON CONFLICT (location_id) DO NOTHING;
