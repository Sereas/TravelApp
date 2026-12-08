-- S1 + A1: booking RPCs authorize the caller themselves and deletion is idempotent.
--
-- Before: upsert_location_booking / delete_location_booking were SECURITY DEFINER,
-- executable by PUBLIC (anon + authenticated through PostgREST) and only checked that
-- the location belonged to the trip, never that the caller was a member.
-- delete_location_booking also raised BOOKING_NOT_FOUND before resetting
-- locations.requires_booking, so a location with the flag set but no row was stuck.
--
-- After:
--   upsert_location_booking(p_user_id, p_location_id, p_trip_id, ...)
--       ACCESS_DENIED        caller is not an editor/owner of p_trip_id
--       LOCATION_NOT_IN_TRIP location is not in the trip
--       INVALID_MEMBER       p_booked_by_member_id is not a trip_members row of this trip
--   clear_location_booking(p_user_id, p_trip_id, p_location_id) RETURNS boolean
--       same access checks; deletes the booking if any, ALWAYS sets requires_booking='no';
--       returns true if a booking row was deleted.
-- Both are SECURITY INVOKER and callable by service_role only.

-- Drop every existing overload so PostgREST has no ambiguity.
DO $$
DECLARE
    r record;
BEGIN
    FOR r IN
        SELECT p.oid::regprocedure AS sig
        FROM pg_proc p
        JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public'
          AND p.proname IN ('upsert_location_booking', 'delete_location_booking',
                            'clear_location_booking')
    LOOP
        EXECUTE format('DROP FUNCTION %s', r.sig);
    END LOOP;
END
$$;


CREATE FUNCTION public.upsert_location_booking(
    p_user_id             uuid,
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
SET search_path = public, pg_temp
AS $$
DECLARE
    v_booking record;
    v_new_req_booking text;
BEGIN
    -- 1. Caller must be an editor/owner of the trip (NULL role => not a member).
    IF public.verify_member_access(p_trip_id, p_user_id, 'editor') IS NULL THEN
        RAISE EXCEPTION 'ACCESS_DENIED';
    END IF;

    -- 2. Lock the location row (serialises concurrent upsert/clear) and check trip scope.
    PERFORM 1
    FROM locations
    WHERE location_id = p_location_id
      AND trip_id = p_trip_id
    FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'LOCATION_NOT_IN_TRIP';
    END IF;

    -- 3. The booker must be a member of THIS trip.
    IF p_booked_by_member_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM trip_members m
        WHERE m.id = p_booked_by_member_id
          AND m.trip_id = p_trip_id
    ) THEN
        RAISE EXCEPTION 'INVALID_MEMBER';
    END IF;

    -- 4. Upsert (logic unchanged from 20260428120000_booking_dates.sql)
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
    RETURNING
        location_bookings.id, location_bookings.location_id, location_bookings.trip_id,
        location_bookings.status, location_bookings.booking_time,
        location_bookings.party_size, location_bookings.party_members,
        location_bookings.booked_by_member_id, location_bookings.booked_by_name,
        location_bookings.confirmation_code, location_bookings.booking_url,
        location_bookings.notes, location_bookings.price_amount,
        location_bookings.price_currency, location_bookings.booking_date_start,
        location_bookings.booking_date_end, location_bookings.created_at,
        location_bookings.updated_at
    INTO v_booking;

    -- 5. Sync location.requires_booking from the booking status
    v_new_req_booking := CASE v_booking.status
        WHEN 'confirmed' THEN 'yes_done'
        ELSE 'yes'
    END;

    UPDATE locations
    SET requires_booking = v_new_req_booking
    WHERE location_id = p_location_id
      AND trip_id = p_trip_id;

    RETURN json_build_object(
        'id',                  v_booking.id,
        'location_id',         v_booking.location_id,
        'trip_id',             v_booking.trip_id,
        'status',              v_booking.status,
        'booking_time',        v_booking.booking_time,
        'party_size',          v_booking.party_size,
        'party_members',       v_booking.party_members,
        'booked_by_member_id', v_booking.booked_by_member_id,
        'booked_by_name',      v_booking.booked_by_name,
        'confirmation_code',   v_booking.confirmation_code,
        'booking_url',         v_booking.booking_url,
        'notes',               v_booking.notes,
        'price_amount',        v_booking.price_amount,
        'price_currency',      v_booking.price_currency,
        'booking_date_start',  v_booking.booking_date_start,
        'booking_date_end',    v_booking.booking_date_end,
        'created_at',          v_booking.created_at,
        'updated_at',          v_booking.updated_at
    );
END;
$$;

ALTER FUNCTION public.upsert_location_booking(
    uuid, uuid, uuid, varchar, time, integer, jsonb, uuid, text,
    varchar, text, text, decimal, varchar, date, date, text[]
) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.upsert_location_booking(
    uuid, uuid, uuid, varchar, time, integer, jsonb, uuid, text,
    varchar, text, text, decimal, varchar, date, date, text[]
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.upsert_location_booking(
    uuid, uuid, uuid, varchar, time, integer, jsonb, uuid, text,
    varchar, text, text, decimal, varchar, date, date, text[]
) TO service_role;


-- ------------------------------------------------------------
-- Idempotent clear: always leaves requires_booking = 'no'
-- ------------------------------------------------------------
CREATE FUNCTION public.clear_location_booking(
    p_user_id     uuid,
    p_trip_id     uuid,
    p_location_id uuid
)
RETURNS boolean
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
    v_deleted boolean;
BEGIN
    IF public.verify_member_access(p_trip_id, p_user_id, 'editor') IS NULL THEN
        RAISE EXCEPTION 'ACCESS_DENIED';
    END IF;

    PERFORM 1
    FROM locations
    WHERE location_id = p_location_id
      AND trip_id = p_trip_id
    FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'LOCATION_NOT_IN_TRIP';
    END IF;

    DELETE FROM location_bookings
    WHERE location_id = p_location_id
      AND trip_id = p_trip_id;
    v_deleted := FOUND;

    UPDATE locations
    SET requires_booking = 'no'
    WHERE location_id = p_location_id
      AND trip_id = p_trip_id;

    RETURN v_deleted;
END;
$$;

ALTER FUNCTION public.clear_location_booking(uuid, uuid, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.clear_location_booking(uuid, uuid, uuid)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.clear_location_booking(uuid, uuid, uuid) TO service_role;

-- PostgREST caches function signatures; reload so the new/changed RPCs are callable immediately.
NOTIFY pgrst, 'reload schema';
