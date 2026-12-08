CREATE SCHEMA public;

ALTER SCHEMA public OWNER TO pg_database_owner;

COMMENT ON SCHEMA public IS 'standard public schema';

CREATE FUNCTION public.accept_invitation(p_token_hash text, p_user_id uuid, p_user_email text) RETURNS TABLE(trip_id uuid, role text)
    LANGUAGE plpgsql
    SET search_path TO 'public'
    AS $$
DECLARE
    v_inv record;
BEGIN
    SELECT i.id, i.trip_id, i.role, i.invited_by,
           i.revoked_at, i.expires_at
    INTO v_inv
    FROM trip_invitations i
    WHERE i.token_hash = p_token_hash;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'INVITE_NOT_FOUND';
    END IF;
    IF v_inv.revoked_at IS NOT NULL THEN
        RAISE EXCEPTION 'INVITE_REVOKED';
    END IF;
    IF v_inv.expires_at < now() THEN
        RAISE EXCEPTION 'INVITE_EXPIRED';
    END IF;

    IF EXISTS (
        SELECT 1 FROM trip_members
        WHERE trip_members.trip_id = v_inv.trip_id
          AND trip_members.user_id = p_user_id
    ) THEN
        RAISE EXCEPTION 'ALREADY_MEMBER:%', v_inv.trip_id::text;
    END IF;

    INSERT INTO trip_members (trip_id, user_id, email, role, invited_by)
    VALUES (v_inv.trip_id, p_user_id, p_user_email, v_inv.role, v_inv.invited_by);

    RETURN QUERY SELECT v_inv.trip_id, v_inv.role;
END;
$$;

ALTER FUNCTION public.accept_invitation(p_token_hash text, p_user_id uuid, p_user_email text) OWNER TO postgres;

CREATE TABLE public.option_locations (
    option_id uuid NOT NULL,
    location_id uuid NOT NULL,
    sort_order integer NOT NULL,
    time_period character varying(20) NOT NULL,
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    CONSTRAINT option_locations_time_period_check CHECK (((time_period)::text = ANY ((ARRAY['morning'::character varying, 'afternoon'::character varying, 'evening'::character varying, 'night'::character varying])::text[])))
);

ALTER TABLE public.option_locations OWNER TO postgres;

CREATE FUNCTION public.batch_insert_option_locations(p_option_id uuid, p_location_ids uuid[], p_sort_orders integer[], p_time_periods text[]) RETURNS SETOF public.option_locations
    LANGUAGE sql
    SET search_path TO 'public'
    AS $$
    INSERT INTO option_locations (option_id, location_id, sort_order, time_period)
    SELECT p_option_id, unnest(p_location_ids), unnest(p_sort_orders), unnest(p_time_periods)
    RETURNING *;
$$;

ALTER FUNCTION public.batch_insert_option_locations(p_option_id uuid, p_location_ids uuid[], p_sort_orders integer[], p_time_periods text[]) OWNER TO postgres;

CREATE TABLE public.segment_cache (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    origin_place_id text,
    destination_place_id text,
    origin_lat double precision,
    origin_lng double precision,
    destination_lat double precision,
    destination_lng double precision,
    transport_mode text NOT NULL,
    cache_key text NOT NULL,
    distance_meters integer,
    duration_seconds integer,
    encoded_polyline text,
    provider text DEFAULT 'google'::text NOT NULL,
    raw_provider_response jsonb,
    status text DEFAULT 'success'::text NOT NULL,
    error_message text,
    calculated_at timestamp with time zone DEFAULT now() NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    input_fingerprint text,
    error_type text,
    error_code text,
    provider_http_status integer,
    last_attempt_at timestamp with time zone,
    next_retry_at timestamp with time zone,
    cache_expires_at timestamp with time zone,
    retry_count integer DEFAULT 0 NOT NULL,
    CONSTRAINT segment_cache_status_check CHECK ((status = ANY (ARRAY['success'::text, 'retryable_error'::text, 'config_error'::text, 'input_error'::text, 'no_route'::text]))),
    CONSTRAINT segment_cache_transport_mode_check CHECK ((transport_mode = ANY (ARRAY['walk'::text, 'drive'::text, 'transit'::text])))
);

ALTER TABLE public.segment_cache OWNER TO postgres;

COMMENT ON TABLE public.segment_cache IS 'Reusable cache of route segment results (Google Routes API); keyed by origin/dest place_id + transport_mode';

COMMENT ON COLUMN public.segment_cache.input_fingerprint IS 'Hash of origin/dest place_id + lat/lng + mode; cache invalid when fingerprint changes';

COMMENT ON COLUMN public.segment_cache.next_retry_at IS 'Earliest time to retry on user view (no auto-retry)';

COMMENT ON COLUMN public.segment_cache.cache_expires_at IS 'For success rows: TRANSIT TTL; NULL = indefinite (WALK/DRIVE)';

CREATE FUNCTION public.batch_upsert_segment_cache(p_rows jsonb) RETURNS SETOF public.segment_cache
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
BEGIN
  RETURN QUERY
  WITH dedup AS (
    SELECT DISTINCT ON (e.elem->>'cache_key') e.elem AS r
    FROM jsonb_array_elements(p_rows) WITH ORDINALITY AS e(elem, ord)
    ORDER BY e.elem->>'cache_key', e.ord DESC
  )
  INSERT INTO segment_cache (
    cache_key, transport_mode, origin_place_id, destination_place_id,
    origin_lat, origin_lng, destination_lat, destination_lng,
    distance_meters, duration_seconds, encoded_polyline, provider,
    raw_provider_response, status, error_message, error_type, error_code,
    provider_http_status, input_fingerprint, last_attempt_at, next_retry_at,
    cache_expires_at, retry_count, calculated_at
  )
  SELECT
    (r->>'cache_key')::text,
    (r->>'transport_mode')::text,
    (r->>'origin_place_id')::text,
    (r->>'destination_place_id')::text,
    (r->>'origin_lat')::double precision,
    (r->>'origin_lng')::double precision,
    (r->>'destination_lat')::double precision,
    (r->>'destination_lng')::double precision,
    (r->>'distance_meters')::integer,
    (r->>'duration_seconds')::integer,
    (r->>'encoded_polyline')::text,
    COALESCE((r->>'provider')::text, 'google'),
    (r->'raw_provider_response')::jsonb,
    (r->>'status')::text,
    (r->>'error_message')::text,
    (r->>'error_type')::text,
    (r->>'error_code')::text,
    (r->>'provider_http_status')::integer,
    (r->>'input_fingerprint')::text,
    (r->>'last_attempt_at')::timestamptz,
    (r->>'next_retry_at')::timestamptz,
    (r->>'cache_expires_at')::timestamptz,
    COALESCE((r->>'retry_count')::integer, 0),
    COALESCE((r->>'calculated_at')::timestamptz, now())
  FROM dedup
  ON CONFLICT (cache_key) DO UPDATE SET
    transport_mode        = EXCLUDED.transport_mode,
    origin_place_id       = EXCLUDED.origin_place_id,
    destination_place_id  = EXCLUDED.destination_place_id,
    origin_lat            = EXCLUDED.origin_lat,
    origin_lng            = EXCLUDED.origin_lng,
    destination_lat       = EXCLUDED.destination_lat,
    destination_lng       = EXCLUDED.destination_lng,
    distance_meters       = EXCLUDED.distance_meters,
    duration_seconds      = EXCLUDED.duration_seconds,
    encoded_polyline      = EXCLUDED.encoded_polyline,
    provider              = EXCLUDED.provider,
    raw_provider_response = EXCLUDED.raw_provider_response,
    status                = EXCLUDED.status,
    error_message         = EXCLUDED.error_message,
    error_type            = EXCLUDED.error_type,
    error_code            = EXCLUDED.error_code,
    provider_http_status  = EXCLUDED.provider_http_status,
    input_fingerprint     = EXCLUDED.input_fingerprint,
    last_attempt_at       = EXCLUDED.last_attempt_at,
    next_retry_at         = EXCLUDED.next_retry_at,
    cache_expires_at      = EXCLUDED.cache_expires_at,
    retry_count           = EXCLUDED.retry_count,
    calculated_at         = EXCLUDED.calculated_at
  RETURNING *;
END;
$$;

ALTER FUNCTION public.batch_upsert_segment_cache(p_rows jsonb) OWNER TO postgres;

CREATE FUNCTION public.bump_google_usage(p_user_id uuid, p_endpoint text, p_daily_cap integer) RETURNS boolean
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
    new_count integer;
BEGIN
    INSERT INTO google_api_usage (user_id, date, endpoint, count)
    VALUES (p_user_id, CURRENT_DATE, p_endpoint, 1)
    ON CONFLICT (user_id, date, endpoint) DO UPDATE
        SET count = google_api_usage.count + 1
    RETURNING count INTO new_count;
    RETURN new_count <= p_daily_cap;
END;
$$;

ALTER FUNCTION public.bump_google_usage(p_user_id uuid, p_endpoint text, p_daily_cap integer) OWNER TO postgres;

COMMENT ON FUNCTION public.bump_google_usage(p_user_id uuid, p_endpoint text, p_daily_cap integer) IS 'Atomically increment per-user per-day per-endpoint counter and return whether the post-increment count is within the caller-supplied cap. Used by backend/app/core/google_guard.py::bump_google_quota.';

CREATE FUNCTION public.bump_route_revision_after_stop_delete() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
BEGIN
  UPDATE option_routes
  SET revision = revision + 1
  WHERE route_id IN (SELECT DISTINCT route_id FROM old_rows);
  RETURN NULL;
END;
$$;

ALTER FUNCTION public.bump_route_revision_after_stop_delete() OWNER TO postgres;

CREATE FUNCTION public.bump_route_revision_after_stop_insert() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
BEGIN
  UPDATE option_routes
  SET revision = revision + 1
  WHERE route_id IN (SELECT DISTINCT route_id FROM new_rows);
  RETURN NULL;
END;
$$;

ALTER FUNCTION public.bump_route_revision_after_stop_insert() OWNER TO postgres;

CREATE FUNCTION public.bump_route_revision_after_stop_update() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
BEGIN
  UPDATE option_routes
  SET revision = revision + 1
  WHERE route_id IN (
    SELECT route_id FROM new_rows
    UNION
    SELECT route_id FROM old_rows
  );
  RETURN NULL;
END;
$$;

ALTER FUNCTION public.bump_route_revision_after_stop_update() OWNER TO postgres;

CREATE FUNCTION public.bump_route_revision_on_mode_change() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
BEGIN
  IF NEW.transport_mode IS DISTINCT FROM OLD.transport_mode THEN
    NEW.revision := OLD.revision + 1;
  END IF;
  RETURN NEW;
END;
$$;

ALTER FUNCTION public.bump_route_revision_on_mode_change() OWNER TO postgres;

CREATE FUNCTION public.change_trip_dates(p_trip_id uuid, p_user_id uuid, p_expected_start date, p_expected_end date, p_new_start date, p_new_end date, p_mode text DEFAULT 'auto'::text, p_offset_days integer DEFAULT NULL::integer, p_delete_day_ids uuid[] DEFAULT '{}'::uuid[], p_keep_day_ids uuid[] DEFAULT '{}'::uuid[], p_generate_missing boolean DEFAULT false, p_check_expected boolean DEFAULT true, p_set_start boolean DEFAULT true, p_set_end boolean DEFAULT true, p_trip_name text DEFAULT NULL::text) RETURNS jsonb
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
    v_trip_start date;
    v_trip_end   date;
    v_name       text;
    v_new_start  date;
    v_new_end    date;
    v_offset     integer;
    v_orphans    uuid[] := '{}';
    v_non_empty  uuid[] := '{}';
    v_empty      uuid[] := '{}';
    v_delete     uuid[];
    v_keep       uuid[];
    v_clear      uuid[];
BEGIN
    IF public.verify_member_access(p_trip_id, p_user_id, 'owner') IS NULL THEN
        RAISE EXCEPTION 'ACCESS_DENIED';
    END IF;

    IF p_mode IS NULL OR p_mode NOT IN ('auto', 'shift', 'per_day') THEN
        RAISE EXCEPTION 'INVALID_MODE';
    END IF;
    v_delete := COALESCE(p_delete_day_ids, '{}');
    v_keep   := COALESCE(p_keep_day_ids, '{}');

    SELECT t.start_date, t.end_date, t.trip_name
      INTO v_trip_start, v_trip_end, v_name
      FROM trips t
     WHERE t.trip_id = p_trip_id
       FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'TRIP_NOT_FOUND';
    END IF;

    v_new_start := CASE WHEN p_set_start THEN p_new_start ELSE v_trip_start END;
    v_new_end   := CASE WHEN p_set_end   THEN p_new_end   ELSE v_trip_end   END;

    IF v_new_start IS NOT NULL AND v_new_end IS NOT NULL AND v_new_start > v_new_end THEN
        RAISE EXCEPTION 'INVALID_RANGE';
    END IF;
    IF p_generate_missing AND (v_new_start IS NULL OR v_new_end IS NULL) THEN
        RAISE EXCEPTION 'INVALID_RANGE';
    END IF;

    IF v_trip_start IS NOT DISTINCT FROM v_new_start
       AND v_trip_end IS NOT DISTINCT FROM v_new_end THEN
        IF p_trip_name IS NOT NULL AND p_trip_name IS DISTINCT FROM v_name THEN
            UPDATE trips
               SET trip_name = p_trip_name, modified_at = now()
             WHERE trip_id = p_trip_id;
            v_name := p_trip_name;
        END IF;
        RETURN jsonb_build_object(
            'status', 'unchanged',
            'trip', jsonb_build_object(
                'trip_id',    p_trip_id,
                'trip_name',  v_name,
                'start_date', v_trip_start,
                'end_date',   v_trip_end
            )
        );
    END IF;

    IF p_check_expected
       AND (v_trip_start IS DISTINCT FROM p_expected_start
            OR v_trip_end IS DISTINCT FROM p_expected_end) THEN
        RAISE EXCEPTION 'TRIP_DATES_CONFLICT';
    END IF;

    PERFORM 1
       FROM trip_days td
      WHERE td.trip_id = p_trip_id
      ORDER BY td.day_id
        FOR UPDATE;

    IF p_mode = 'shift' THEN
        v_offset := COALESCE(p_offset_days, v_new_start - p_expected_start);
        IF v_offset IS NULL OR ABS(v_offset) > 36500 THEN
            RAISE EXCEPTION 'INVALID_RANGE';
        END IF;
        IF v_offset <> 0 THEN
            UPDATE trip_days
               SET date = date + v_offset
             WHERE trip_id = p_trip_id
               AND date IS NOT NULL;
        END IF;
    END IF;

    IF v_new_start IS NOT NULL AND v_new_end IS NOT NULL THEN
        SELECT COALESCE(array_agg(td.day_id ORDER BY td.day_id), '{}'::uuid[])
          INTO v_orphans
          FROM trip_days td
         WHERE td.trip_id = p_trip_id
           AND td.date IS NOT NULL
           AND (td.date < v_new_start OR td.date > v_new_end);

        IF cardinality(v_orphans) > 0 THEN
            PERFORM 1
               FROM day_options o
              WHERE o.day_id = ANY (v_orphans)
              ORDER BY o.option_id
                FOR UPDATE;

            SELECT COALESCE(array_agg(u.day_id ORDER BY u.day_id), '{}'::uuid[])
              INTO v_non_empty
              FROM unnest(v_orphans) AS u(day_id)
             WHERE EXISTS (
                       SELECT 1
                         FROM day_options o
                         JOIN option_locations ol ON ol.option_id = o.option_id
                        WHERE o.day_id = u.day_id
                   );

            SELECT COALESCE(array_agg(u.day_id ORDER BY u.day_id), '{}'::uuid[])
              INTO v_empty
              FROM unnest(v_orphans) AS u(day_id)
             WHERE NOT (u.day_id = ANY (v_non_empty));
        END IF;
    END IF;

    IF p_mode = 'auto' THEN
        IF cardinality(v_non_empty) > 0 THEN
            RAISE EXCEPTION 'RECONCILE_REQUIRED'
                USING DETAIL = array_to_string(v_non_empty, ',');
        END IF;
        v_delete := '{}';
        v_clear  := '{}';
    ELSIF p_mode = 'per_day' THEN
        IF v_delete && v_keep
           OR EXISTS (
                  SELECT x.id FROM unnest(v_delete || v_keep) AS x(id)
                  EXCEPT
                  SELECT n.id FROM unnest(v_non_empty) AS n(id)
              )
           OR EXISTS (
                  SELECT n.id FROM unnest(v_non_empty) AS n(id)
                  EXCEPT
                  SELECT x.id FROM unnest(v_delete || v_keep) AS x(id)
              ) THEN
            RAISE EXCEPTION 'RECONCILE_STALE';
        END IF;
        v_clear := v_keep;
    ELSE
        v_delete := '{}';
        v_clear  := v_non_empty;
    END IF;

    IF cardinality(v_delete) + cardinality(v_empty) > 0 THEN
        DELETE FROM trip_days
         WHERE trip_id = p_trip_id
           AND day_id = ANY (v_delete || v_empty);
    END IF;

    IF cardinality(v_clear) > 0 THEN
        UPDATE trip_days
           SET date = NULL
         WHERE trip_id = p_trip_id
           AND day_id = ANY (v_clear);
    END IF;

    UPDATE trips
       SET start_date  = v_new_start,
           end_date    = v_new_end,
           trip_name   = COALESCE(p_trip_name, trip_name),
           modified_at = now()
     WHERE trip_id = p_trip_id
    RETURNING trip_name INTO v_name;

    IF p_generate_missing THEN
        PERFORM public.generate_missing_trip_days(p_trip_id, v_new_start, v_new_end);
    END IF;

    PERFORM public.reorder_days_by_date(p_trip_id);

    RETURN jsonb_build_object(
        'status', 'applied',
        'trip', jsonb_build_object(
            'trip_id',    p_trip_id,
            'trip_name',  v_name,
            'start_date', v_new_start,
            'end_date',   v_new_end
        )
    );
END;
$$;

ALTER FUNCTION public.change_trip_dates(p_trip_id uuid, p_user_id uuid, p_expected_start date, p_expected_end date, p_new_start date, p_new_end date, p_mode text, p_offset_days integer, p_delete_day_ids uuid[], p_keep_day_ids uuid[], p_generate_missing boolean, p_check_expected boolean, p_set_start boolean, p_set_end boolean, p_trip_name text) OWNER TO postgres;

CREATE FUNCTION public.clear_location_booking(p_user_id uuid, p_trip_id uuid, p_location_id uuid) RETURNS boolean
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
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

ALTER FUNCTION public.clear_location_booking(p_user_id uuid, p_trip_id uuid, p_location_id uuid) OWNER TO postgres;

CREATE FUNCTION public.create_day_with_main_option(p_trip_id uuid, p_user_id uuid, p_date date DEFAULT NULL::date) RETURNS jsonb
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
    v_next   integer;
    v_day_id uuid;
    v_locked uuid;
BEGIN
    IF public.verify_member_access(p_trip_id, p_user_id, 'editor') IS NULL THEN
        RAISE EXCEPTION 'ACCESS_DENIED';
    END IF;

    SELECT t.trip_id INTO v_locked
      FROM trips t
     WHERE t.trip_id = p_trip_id
       FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'TRIP_NOT_FOUND';
    END IF;

    SELECT COALESCE(MAX(td.sort_order), -1) + 1
      INTO v_next
      FROM trip_days td
     WHERE td.trip_id = p_trip_id;

    INSERT INTO trip_days (trip_id, date, sort_order)
    VALUES (p_trip_id, p_date, v_next)
    RETURNING day_id INTO v_day_id;

    INSERT INTO day_options (day_id, option_index)
    VALUES (v_day_id, 1);

    RETURN (
        SELECT jsonb_build_object(
                   'day_id',           td.day_id,
                   'trip_id',          td.trip_id,
                   'date',             td.date,
                   'sort_order',       td.sort_order,
                   'created_at',       td.created_at,
                   'active_option_id', td.active_option_id
               )
          FROM trip_days td
         WHERE td.day_id = v_day_id
    );
END;
$$;

ALTER FUNCTION public.create_day_with_main_option(p_trip_id uuid, p_user_id uuid, p_date date) OWNER TO postgres;

CREATE FUNCTION public.create_route_with_stops(p_option_id uuid, p_transport_mode character varying, p_label character varying, p_option_location_ids uuid[]) RETURNS json
    LANGUAGE plpgsql
    SET search_path TO 'public'
    AS $$
DECLARE
  v_route_id  uuid;
  v_max_order int;
BEGIN
  IF EXISTS (
      SELECT 1 FROM unnest(p_option_location_ids) AS t(ol_id)
      WHERE NOT EXISTS (
          SELECT 1 FROM option_locations ol
          WHERE ol.id = t.ol_id AND ol.option_id = p_option_id
      )
  ) THEN
      RAISE EXCEPTION 'INVALID_OPTION_LOCATION_IDS';
  END IF;

  SELECT COALESCE(MAX(sort_order), -1) + 1 INTO v_max_order
  FROM option_routes WHERE option_id = p_option_id;

  INSERT INTO option_routes (option_id, transport_mode, label, sort_order)
  VALUES (p_option_id, p_transport_mode, p_label, v_max_order)
  RETURNING route_id INTO v_route_id;

  INSERT INTO route_stops (route_id, option_location_id, stop_order)
  SELECT v_route_id, ol_id, idx - 1
  FROM unnest(p_option_location_ids) WITH ORDINALITY AS t(ol_id, idx);

  RETURN json_build_object(
    'route_id',              v_route_id,
    'option_id',             p_option_id,
    'transport_mode',        p_transport_mode,
    'label',                 p_label,
    'sort_order',            v_max_order,
    'option_location_ids',   p_option_location_ids
  );
END;
$$;

ALTER FUNCTION public.create_route_with_stops(p_option_id uuid, p_transport_mode character varying, p_label character varying, p_option_location_ids uuid[]) OWNER TO postgres;

CREATE FUNCTION public.create_trip_with_owner(p_trip_name character varying, p_start_date date DEFAULT NULL::date, p_end_date date DEFAULT NULL::date, p_user_id uuid DEFAULT NULL::uuid, p_user_email text DEFAULT NULL::text) RETURNS uuid
    LANGUAGE plpgsql
    SET search_path TO 'public'
    AS $$
DECLARE
    v_trip_id uuid;
BEGIN
    INSERT INTO trips (trip_name, start_date, end_date, user_id)
    VALUES (p_trip_name, p_start_date, p_end_date, p_user_id)
    RETURNING trip_id INTO v_trip_id;

    INSERT INTO trip_members (trip_id, user_id, email, role, invited_by)
    VALUES (v_trip_id, p_user_id, p_user_email, 'owner', p_user_id);

    RETURN v_trip_id;
END;
$$;

ALTER FUNCTION public.create_trip_with_owner(p_trip_name character varying, p_start_date date, p_end_date date, p_user_id uuid, p_user_email text) OWNER TO postgres;

CREATE FUNCTION public.delete_days_batch(p_trip_id uuid, p_day_ids uuid[]) RETURNS void
    LANGUAGE plpgsql
    SET search_path TO 'public'
    AS $$
BEGIN
  DELETE FROM trip_days
  WHERE trip_id = p_trip_id AND day_id = ANY(p_day_ids);

  PERFORM reorder_days_by_date(p_trip_id);
END;
$$;

ALTER FUNCTION public.delete_days_batch(p_trip_id uuid, p_day_ids uuid[]) OWNER TO postgres;

CREATE FUNCTION public.delete_empty_dateless_days(p_trip_id uuid) RETURNS void
    LANGUAGE plpgsql
    SET search_path TO 'public'
    AS $$
BEGIN
  DELETE FROM trip_days
  WHERE trip_id = p_trip_id
    AND date IS NULL
    AND NOT EXISTS (
      SELECT 1
      FROM day_options do2
      JOIN option_locations ol ON ol.option_id = do2.option_id
      WHERE do2.day_id = trip_days.day_id
    );
END;
$$;

ALTER FUNCTION public.delete_empty_dateless_days(p_trip_id uuid) OWNER TO postgres;

CREATE FUNCTION public.delete_location_cascade(p_trip_id uuid, p_location_id uuid) RETURNS void
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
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

    SELECT array_agg(DISTINCT rs.route_id)
    INTO v_affected_routes
    FROM route_stops rs
    JOIN option_locations ol ON ol.id = rs.option_location_id
    WHERE ol.location_id = p_location_id;

    IF v_affected_routes IS NOT NULL THEN
        PERFORM 1
        FROM option_routes r
        WHERE r.route_id = ANY (v_affected_routes)
        ORDER BY r.route_id
        FOR UPDATE;
    END IF;

    DELETE FROM locations
    WHERE location_id = p_location_id AND trip_id = p_trip_id;

    IF v_affected_routes IS NOT NULL THEN
        FOREACH v_route_id IN ARRAY v_affected_routes LOOP
            IF NOT EXISTS (SELECT 1 FROM option_routes WHERE route_id = v_route_id) THEN
                CONTINUE;
            END IF;

            SELECT COUNT(*) INTO v_stop_count
            FROM route_stops WHERE route_id = v_route_id;

            IF v_stop_count < 2 THEN
                DELETE FROM option_routes WHERE route_id = v_route_id;
            ELSE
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

ALTER FUNCTION public.delete_location_cascade(p_trip_id uuid, p_location_id uuid) OWNER TO postgres;

CREATE FUNCTION public.generate_missing_trip_days(p_trip_id uuid, p_start date, p_end date) RETURNS integer
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
    v_base  integer;
    v_count integer;
BEGIN
    IF p_start IS NULL OR p_end IS NULL OR p_start > p_end OR (p_end - p_start) > 730 THEN
        RAISE EXCEPTION 'INVALID_RANGE';
    END IF;

    SELECT COALESCE(MAX(td.sort_order), -1) + 1
      INTO v_base
      FROM trip_days td
     WHERE td.trip_id = p_trip_id;

    WITH missing AS (
        SELECT p_start + g.i                       AS d,
               ROW_NUMBER() OVER (ORDER BY g.i) - 1 AS rn
          FROM generate_series(0, p_end - p_start) AS g(i)
         WHERE NOT EXISTS (
                   SELECT 1
                     FROM trip_days td
                    WHERE td.trip_id = p_trip_id
                      AND td.date = p_start + g.i
               )
    ),
    new_days AS (
        INSERT INTO trip_days (trip_id, date, sort_order)
        SELECT p_trip_id, m.d, v_base + m.rn
          FROM missing m
        RETURNING day_id
    ),
    new_options AS (
        INSERT INTO day_options (day_id, option_index)
        SELECT nd.day_id, 1
          FROM new_days nd
        RETURNING option_id
    )
    SELECT COUNT(*) INTO v_count FROM new_options;

    RETURN v_count;
END;
$$;

ALTER FUNCTION public.generate_missing_trip_days(p_trip_id uuid, p_start date, p_end date) OWNER TO postgres;

CREATE FUNCTION public.generate_trip_days(p_trip_id uuid, p_user_id uuid) RETURNS jsonb
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
    v_start date;
    v_end   date;
BEGIN
    IF public.verify_member_access(p_trip_id, p_user_id, 'editor') IS NULL THEN
        RAISE EXCEPTION 'ACCESS_DENIED';
    END IF;

    SELECT t.start_date, t.end_date
      INTO v_start, v_end
      FROM trips t
     WHERE t.trip_id = p_trip_id
       FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'TRIP_NOT_FOUND';
    END IF;
    IF v_start IS NULL OR v_end IS NULL THEN
        RAISE EXCEPTION 'DATES_REQUIRED';
    END IF;
    IF v_start > v_end THEN
        RAISE EXCEPTION 'INVALID_RANGE';
    END IF;

    PERFORM public.delete_empty_dateless_days(p_trip_id);
    PERFORM public.generate_missing_trip_days(p_trip_id, v_start, v_end);
    PERFORM public.reorder_days_by_date(p_trip_id);

    RETURN (
        SELECT COALESCE(
                   jsonb_agg(
                       jsonb_build_object(
                           'day_id',           td.day_id,
                           'trip_id',          td.trip_id,
                           'date',             td.date,
                           'sort_order',       td.sort_order,
                           'created_at',       td.created_at,
                           'active_option_id', td.active_option_id
                       )
                       ORDER BY td.sort_order, td.day_id
                   ),
                   '[]'::jsonb
               )
          FROM trip_days td
         WHERE td.trip_id = p_trip_id
    );
END;
$$;

ALTER FUNCTION public.generate_trip_days(p_trip_id uuid, p_user_id uuid) OWNER TO postgres;

CREATE FUNCTION public.get_invite_preview(p_token_hash text) RETURNS TABLE(trip_name character varying, expires_at timestamp with time zone, inv_status text)
    LANGUAGE sql STABLE
    SET search_path TO 'public'
    AS $$
    SELECT
        CASE
            WHEN i.revoked_at IS NOT NULL THEN NULL
            WHEN i.expires_at < now()     THEN NULL
            ELSE t.trip_name
        END AS trip_name,
        i.expires_at,
        CASE
            WHEN i.revoked_at IS NOT NULL THEN 'revoked'
            WHEN i.expires_at < now()     THEN 'expired'
            ELSE 'active'
        END AS inv_status
    FROM trip_invitations i
    LEFT JOIN trips t ON t.trip_id = i.trip_id
    WHERE i.token_hash = p_token_hash
    LIMIT 1;
$$;

ALTER FUNCTION public.get_invite_preview(p_token_hash text) OWNER TO postgres;

CREATE FUNCTION public.get_itinerary_routes(p_option_ids uuid[]) RETURNS TABLE(route_id uuid, option_id uuid, label text, transport_mode text, duration_seconds integer, distance_meters integer, sort_order integer, stop_option_location_ids json, segments json)
    LANGUAGE sql STABLE
    SET search_path TO 'public'
    AS $$
    SELECT
        r.route_id,
        r.option_id,
        r.label::text,
        r.transport_mode::text,
        r.duration_seconds,
        r.distance_meters,
        r.sort_order,
        COALESCE(stops.ids,  '[]'::json) AS stop_option_location_ids,
        COALESCE(segs.data,  '[]'::json) AS segments
    FROM option_routes r
    LEFT JOIN LATERAL (
        SELECT json_agg(s.option_location_id ORDER BY s.stop_order) AS ids
        FROM route_stops s
        WHERE s.route_id = r.route_id
    ) stops ON true
    LEFT JOIN LATERAL (
        SELECT json_agg(
            json_build_object(
                'segment_order',    rs.segment_order,
                'duration_seconds', sc.duration_seconds,
                'distance_meters',  sc.distance_meters,
                'encoded_polyline', sc.encoded_polyline
            )
            ORDER BY rs.segment_order
        ) AS data
        FROM route_segments rs
        LEFT JOIN segment_cache sc ON sc.id = rs.segment_cache_id
        WHERE rs.route_id = r.route_id
    ) segs ON true
    WHERE r.option_id = ANY(p_option_ids)
    ORDER BY r.sort_order;
$$;

ALTER FUNCTION public.get_itinerary_routes(p_option_ids uuid[]) OWNER TO postgres;

CREATE FUNCTION public.get_itinerary_tree(p_trip_id uuid, p_user_id uuid) RETURNS TABLE(day_id uuid, day_date date, day_sort_order integer, day_created_at timestamp with time zone, day_active_option_id uuid, option_id uuid, option_index integer, option_starting_city character varying, option_ending_city character varying, option_created_by character varying, option_created_at timestamp with time zone, ol_id uuid, location_id uuid, ol_sort_order integer, time_period text, loc_name text, loc_city text, loc_address text, loc_google_link text, loc_category text, loc_note text, loc_working_hours text, loc_requires_booking text, loc_photo_url text, loc_user_image_url text, loc_user_image_crop jsonb, loc_attribution_name text, loc_attribution_uri text, loc_useful_link text, loc_latitude double precision, loc_longitude double precision, booking_id uuid, booking_status character varying, booking_time time without time zone, booking_party_size integer, booking_confirmation_code character varying, booking_booked_by_name text, booking_date_start date, booking_date_end date, booking_price_amount numeric, booking_price_currency character varying)
    LANGUAGE sql STABLE
    SET search_path TO 'public', 'pg_temp'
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
$$;

ALTER FUNCTION public.get_itinerary_tree(p_trip_id uuid, p_user_id uuid) OWNER TO postgres;

CREATE FUNCTION public.get_option_routes(p_option_id uuid) RETURNS json
    LANGUAGE sql STABLE
    SET search_path TO 'public'
    AS $$
    SELECT COALESCE(
        json_agg(
            json_build_object(
                'route_id',              r.route_id,
                'option_id',             r.option_id,
                'label',                 r.label,
                'transport_mode',        r.transport_mode,
                'duration_seconds',      r.duration_seconds,
                'distance_meters',       r.distance_meters,
                'sort_order',            r.sort_order,
                'option_location_ids',   COALESCE(stops.ids, '[]'::json)
            )
            ORDER BY r.sort_order
        ),
        '[]'::json
    )
    FROM option_routes r
    LEFT JOIN LATERAL (
        SELECT json_agg(s.option_location_id ORDER BY s.stop_order) AS ids
        FROM route_stops s
        WHERE s.route_id = r.route_id
    ) stops ON true
    WHERE r.option_id = p_option_id;
$$;

ALTER FUNCTION public.get_option_routes(p_option_id uuid) OWNER TO postgres;

CREATE FUNCTION public.get_shared_trip_data(p_share_token text) RETURNS json
    LANGUAGE plpgsql STABLE
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  c_notes          CONSTANT boolean := true;
  c_user_images    CONSTANT boolean := true;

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

ALTER FUNCTION public.get_shared_trip_data(p_share_token text) OWNER TO postgres;

CREATE FUNCTION public.guard_option_location_same_trip() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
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

ALTER FUNCTION public.guard_option_location_same_trip() OWNER TO postgres;

CREATE FUNCTION public.guard_route_stop_same_option() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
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

ALTER FUNCTION public.guard_route_stop_same_option() OWNER TO postgres;

CREATE FUNCTION public.list_user_trips(p_user_id uuid) RETURNS TABLE(trip_id uuid, trip_name character varying, start_date date, end_date date, created_at timestamp with time zone, role text)
    LANGUAGE sql STABLE
    SET search_path TO 'public'
    AS $$
    SELECT
        t.trip_id,
        t.trip_name,
        t.start_date,
        t.end_date,
        t.created_at,
        m.role
    FROM trips t
    JOIN trip_members m ON m.trip_id = t.trip_id
    WHERE m.user_id = p_user_id
    ORDER BY t.created_at DESC;
$$;

ALTER FUNCTION public.list_user_trips(p_user_id uuid) OWNER TO postgres;

CREATE FUNCTION public.move_option_to_day(p_option_id uuid, p_source_day_id uuid, p_target_day_id uuid) RETURNS void
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
BEGIN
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

    UPDATE trip_days
    SET active_option_id = NULL
    WHERE day_id = p_source_day_id
      AND active_option_id = p_option_id;

    UPDATE day_options
    SET option_index = 0
    WHERE option_id = p_option_id;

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

    IF NOT EXISTS (
        SELECT 1 FROM day_options
        WHERE day_id = p_source_day_id AND option_id != p_option_id
    ) THEN
        INSERT INTO day_options (day_id, option_index)
        VALUES (p_source_day_id, 1);
    END IF;

    UPDATE day_options
    SET option_index = -option_index
    WHERE day_id = p_target_day_id;

    UPDATE day_options
    SET option_index = (-option_index) + 1
    WHERE day_id = p_target_day_id AND option_index < 0;

    UPDATE day_options
    SET day_id = p_target_day_id, option_index = 1
    WHERE option_id = p_option_id;
END;
$$;

ALTER FUNCTION public.move_option_to_day(p_option_id uuid, p_source_day_id uuid, p_target_day_id uuid) OWNER TO postgres;

CREATE FUNCTION public.persist_route_segments(p_route_id uuid, p_segment_rows jsonb, p_total_duration integer, p_total_distance integer, p_expected_revision bigint) RETURNS boolean
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  v_revision bigint;
BEGIN
  SELECT revision INTO v_revision
  FROM option_routes
  WHERE route_id = p_route_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'ROUTE_NOT_FOUND' USING ERRCODE = 'P0002';
  END IF;

  IF v_revision IS DISTINCT FROM p_expected_revision THEN
    RETURN false;
  END IF;

  DELETE FROM route_segments WHERE route_id = p_route_id;

  INSERT INTO route_segments (route_id, segment_order, from_location_id, to_location_id, segment_cache_id)
  SELECT
    p_route_id,
    (r->>'segment_order')::integer,
    (r->>'from_location_id')::uuid,
    (r->>'to_location_id')::uuid,
    (r->>'segment_cache_id')::uuid
  FROM jsonb_array_elements(p_segment_rows) AS r;

  UPDATE option_routes
  SET
    duration_seconds = p_total_duration,
    distance_meters  = p_total_distance
  WHERE route_id = p_route_id;

  RETURN true;
END;
$$;

ALTER FUNCTION public.persist_route_segments(p_route_id uuid, p_segment_rows jsonb, p_total_duration integer, p_total_distance integer, p_expected_revision bigint) OWNER TO postgres;

CREATE FUNCTION public.reconcile_clear_dates(p_trip_id uuid, p_day_ids uuid[]) RETURNS void
    LANGUAGE plpgsql
    SET search_path TO 'public'
    AS $$
BEGIN
  -- Delete days from p_day_ids that have NO option_locations (empty)
  DELETE FROM trip_days
  WHERE trip_id = p_trip_id
    AND day_id = ANY(p_day_ids)
    AND NOT EXISTS (
      SELECT 1
      FROM day_options do2
      JOIN option_locations ol ON ol.option_id = do2.option_id
      WHERE do2.day_id = trip_days.day_id
    );

  -- Clear date on remaining days from p_day_ids (they have content)
  UPDATE trip_days
  SET date = NULL
  WHERE trip_id = p_trip_id
    AND day_id = ANY(p_day_ids);

  -- Reorder all days by date
  PERFORM reorder_days_by_date(p_trip_id);
END;
$$;

ALTER FUNCTION public.reconcile_clear_dates(p_trip_id uuid, p_day_ids uuid[]) OWNER TO postgres;

CREATE FUNCTION public.remove_location_from_option(p_option_id uuid, p_ol_id uuid) RETURNS void
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
    v_route_id    uuid;
    v_stop_count  integer;
    v_affected_routes uuid[];
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM option_locations
        WHERE id = p_ol_id AND option_id = p_option_id
    ) THEN
        RAISE EXCEPTION 'OPTION_LOCATION_NOT_FOUND';
    END IF;

    SELECT array_agg(DISTINCT rs.route_id)
    INTO v_affected_routes
    FROM route_stops rs
    WHERE rs.option_location_id = p_ol_id;

    IF v_affected_routes IS NOT NULL THEN
        PERFORM 1
        FROM option_routes r
        WHERE r.route_id = ANY (v_affected_routes)
        ORDER BY r.route_id
        FOR UPDATE;
    END IF;

    DELETE FROM option_locations WHERE id = p_ol_id;

    IF v_affected_routes IS NOT NULL THEN
        FOREACH v_route_id IN ARRAY v_affected_routes LOOP
            SELECT COUNT(*) INTO v_stop_count
            FROM route_stops WHERE route_id = v_route_id;

            IF v_stop_count < 2 THEN
                DELETE FROM option_routes WHERE route_id = v_route_id;
            ELSE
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

                UPDATE option_routes
                SET duration_seconds = NULL, distance_meters = NULL
                WHERE route_id = v_route_id;
            END IF;
        END LOOP;
    END IF;
END;
$$;

ALTER FUNCTION public.remove_location_from_option(p_option_id uuid, p_ol_id uuid) OWNER TO postgres;

CREATE FUNCTION public.remove_trip_member(p_trip_id uuid, p_user_id uuid, p_member_id uuid) RETURNS jsonb
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
    v_role    text;
    v_target  record;
    v_revoked integer := 0;
BEGIN
    v_role := public.verify_member_access(p_trip_id, p_user_id, 'editor');
    IF v_role IS NULL THEN
        RAISE EXCEPTION 'ACCESS_DENIED';
    END IF;

    SELECT m.id, m.user_id, m.role
    INTO v_target
    FROM trip_members m
    WHERE m.id = p_member_id
      AND m.trip_id = p_trip_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'MEMBER_NOT_FOUND';
    END IF;

    IF v_target.role = 'owner' THEN
        RAISE EXCEPTION 'OWNER_CANNOT_BE_REMOVED';
    END IF;
    IF v_role <> 'owner' AND v_target.user_id <> p_user_id THEN
        RAISE EXCEPTION 'FORBIDDEN';
    END IF;

    IF v_target.user_id <> p_user_id THEN
        WITH locked AS (
            SELECT i.id
            FROM trip_invitations i
            WHERE i.trip_id = p_trip_id
              AND i.revoked_at IS NULL
            ORDER BY i.id
            FOR UPDATE
        ),
        revoked AS (
            UPDATE trip_invitations i
            SET revoked_at = now()
            FROM locked
            WHERE i.id = locked.id
            RETURNING i.id
        )
        SELECT count(*)::integer INTO v_revoked FROM revoked;
    END IF;

    PERFORM 1
    FROM trip_members m
    WHERE m.id = p_member_id
      AND m.trip_id = p_trip_id
    FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'MEMBER_NOT_FOUND';
    END IF;

    DELETE FROM trip_members
    WHERE id = p_member_id
      AND trip_id = p_trip_id;

    RETURN jsonb_build_object('removed', true, 'invites_revoked', v_revoked);
END;
$$;

ALTER FUNCTION public.remove_trip_member(p_trip_id uuid, p_user_id uuid, p_member_id uuid) OWNER TO postgres;

CREATE FUNCTION public.reorder_day_options(p_day_id uuid, p_option_ids uuid[]) RETURNS void
    LANGUAGE sql
    SET search_path TO 'public'
    AS $$
    UPDATE day_options
    SET option_index = t.pos
    FROM (
        SELECT unnest(p_option_ids) AS option_id,
               generate_subscripts(p_option_ids, 1) AS pos
    ) t
    WHERE day_options.option_id = t.option_id
      AND day_options.day_id = p_day_id;
$$;

ALTER FUNCTION public.reorder_day_options(p_day_id uuid, p_option_ids uuid[]) OWNER TO postgres;

CREATE FUNCTION public.reorder_days_by_date(p_trip_id uuid) RETURNS void
    LANGUAGE plpgsql
    SET search_path TO 'public'
    AS $$
BEGIN
  UPDATE trip_days td
  SET sort_order = ranked.new_order
  FROM (
    SELECT day_id,
           ROW_NUMBER() OVER (
             ORDER BY date ASC NULLS LAST, sort_order ASC
           ) - 1 AS new_order
    FROM trip_days
    WHERE trip_id = p_trip_id
  ) ranked
  WHERE td.day_id = ranked.day_id
    AND td.sort_order IS DISTINCT FROM ranked.new_order;
END;
$$;

ALTER FUNCTION public.reorder_days_by_date(p_trip_id uuid) OWNER TO postgres;

CREATE FUNCTION public.reorder_option_locations(p_option_id uuid, p_ol_ids uuid[], p_time_periods jsonb DEFAULT NULL::jsonb) RETURNS void
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
BEGIN
    IF p_time_periods IS NOT NULL THEN
        IF jsonb_typeof(p_time_periods) <> 'object' THEN
            RAISE EXCEPTION 'INVALID_TIME_PERIOD';
        END IF;

        IF EXISTS (
            SELECT 1
              FROM jsonb_each(p_time_periods) AS e(key, value)
             WHERE jsonb_typeof(e.value) <> 'string'
                OR (e.value #>> '{}') NOT IN ('morning', 'afternoon', 'evening', 'night')
        ) THEN
            RAISE EXCEPTION 'INVALID_TIME_PERIOD';
        END IF;

        IF EXISTS (
            SELECT 1
              FROM jsonb_object_keys(p_time_periods) AS k(key)
             WHERE NOT EXISTS (
                       SELECT 1
                         FROM option_locations ol
                        WHERE ol.id::text = k.key
                          AND ol.option_id = p_option_id
                   )
        ) THEN
            RAISE EXCEPTION 'OPTION_LOCATION_NOT_IN_OPTION';
        END IF;
    END IF;

    UPDATE option_locations ol
       SET sort_order  = t.ord - 1,
           time_period = COALESCE(p_time_periods ->> (t.ol_id::text), ol.time_period)
      FROM unnest(p_ol_ids) WITH ORDINALITY AS t(ol_id, ord)
     WHERE ol.id = t.ol_id
       AND ol.option_id = p_option_id;
END;
$$;

ALTER FUNCTION public.reorder_option_locations(p_option_id uuid, p_ol_ids uuid[], p_time_periods jsonb) OWNER TO postgres;

CREATE FUNCTION public.reorder_trip_days(p_trip_id uuid, p_day_ids uuid[]) RETURNS void
    LANGUAGE sql
    SET search_path TO 'public'
    AS $$
    UPDATE trip_days
    SET sort_order = t.pos - 1
    FROM (
        SELECT unnest(p_day_ids) AS day_id,
               generate_subscripts(p_day_ids, 1) AS pos
    ) t
    WHERE trip_days.day_id = t.day_id
      AND trip_days.trip_id = p_trip_id;
$$;

ALTER FUNCTION public.reorder_trip_days(p_trip_id uuid, p_day_ids uuid[]) OWNER TO postgres;

CREATE FUNCTION public.reserve_google_usage(p_user_id uuid, p_endpoint text, p_user_cap integer, p_global_cap integer, p_amount integer DEFAULT 1) RETURNS text
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
    v_day date := (now() AT TIME ZONE 'utc')::date;
    v_global_id constant uuid := '00000000-0000-0000-0000-000000000000';
    v_user_count integer;
    v_global_count integer;
BEGIN
    IF p_amount IS NULL OR p_amount < 1 THEN
        RAISE EXCEPTION 'p_amount must be >= 1' USING ERRCODE = '22023';
    END IF;

    IF p_user_cap IS NULL OR p_user_cap <= 0 THEN
        RETURN 'user_cap';
    END IF;
    IF p_global_cap IS NULL OR p_global_cap <= 0 THEN
        RETURN 'global_cap';
    END IF;

    INSERT INTO google_api_usage (user_id, date, endpoint, count)
    VALUES (p_user_id, v_day, p_endpoint, 0)
    ON CONFLICT (user_id, date, endpoint) DO NOTHING;

    INSERT INTO google_api_usage (user_id, date, endpoint, count)
    VALUES (v_global_id, v_day, p_endpoint, 0)
    ON CONFLICT (user_id, date, endpoint) DO NOTHING;

    SELECT count INTO v_user_count
    FROM google_api_usage
    WHERE user_id = p_user_id AND date = v_day AND endpoint = p_endpoint
    FOR UPDATE;

    SELECT count INTO v_global_count
    FROM google_api_usage
    WHERE user_id = v_global_id AND date = v_day AND endpoint = p_endpoint
    FOR UPDATE;

    IF v_user_count + p_amount > p_user_cap THEN
        RETURN 'user_cap';
    END IF;
    IF v_global_count + p_amount > p_global_cap THEN
        RETURN 'global_cap';
    END IF;

    UPDATE google_api_usage
    SET count = count + p_amount
    WHERE date = v_day
      AND endpoint = p_endpoint
      AND user_id IN (p_user_id, v_global_id);

    RETURN 'ok';
END;
$$;

ALTER FUNCTION public.reserve_google_usage(p_user_id uuid, p_endpoint text, p_user_cap integer, p_global_cap integer, p_amount integer) OWNER TO postgres;

COMMENT ON FUNCTION public.reserve_google_usage(p_user_id uuid, p_endpoint text, p_user_cap integer, p_global_cap integer, p_amount integer) IS 'Reserve p_amount billable Google calls BEFORE spending: checks the per-user and the project-wide (sentinel user_id 0000...) daily caps under row locks and increments both only if both allow it. Returns ok | user_cap | global_cap. A NULL or <= 0 cap blocks. Used by backend/app/core/google_guard.py::reserve_google_quota.';

CREATE FUNCTION public.set_updated_at() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public'
    AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

ALTER FUNCTION public.set_updated_at() OWNER TO postgres;

CREATE FUNCTION public.shift_day_dates(p_trip_id uuid, p_offset_days integer) RETURNS void
    LANGUAGE plpgsql
    SET search_path TO 'public'
    AS $$
BEGIN
  UPDATE trip_days
  SET date = date + make_interval(days => p_offset_days)
  WHERE trip_id = p_trip_id AND date IS NOT NULL;

  PERFORM reorder_days_by_date(p_trip_id);
END;
$$;

ALTER FUNCTION public.shift_day_dates(p_trip_id uuid, p_offset_days integer) OWNER TO postgres;

CREATE TABLE public.trip_days (
    day_id uuid DEFAULT gen_random_uuid() NOT NULL,
    trip_id uuid NOT NULL,
    date date,
    sort_order integer NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    active_option_id uuid
);

ALTER TABLE public.trip_days OWNER TO postgres;

CREATE FUNCTION public.update_day_with_option_check(p_day_id uuid, p_trip_id uuid, p_date date, p_set_date boolean, p_sort_order integer, p_set_sort_order boolean, p_active_option_id uuid, p_set_active_option boolean) RETURNS SETOF public.trip_days
    LANGUAGE plpgsql
    SET search_path TO 'public'
    AS $$
BEGIN
  -- Verify day belongs to this trip (also acts as 404 guard).
  IF NOT EXISTS (
    SELECT 1 FROM trip_days WHERE day_id = p_day_id AND trip_id = p_trip_id
  ) THEN
    RAISE EXCEPTION 'DAY_NOT_FOUND' USING ERRCODE = 'P0002';
  END IF;

  -- If caller wants to set active_option_id to a non-NULL value,
  -- verify the option actually belongs to this day.
  IF p_set_active_option AND p_active_option_id IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1 FROM day_options
      WHERE option_id = p_active_option_id AND day_id = p_day_id
    ) THEN
      RAISE EXCEPTION 'INVALID_ACTIVE_OPTION_ID' USING ERRCODE = 'P0002';
    END IF;
  END IF;

  RETURN QUERY
  UPDATE trip_days
  SET
    date             = CASE WHEN p_set_date          THEN p_date             ELSE date             END,
    sort_order       = CASE WHEN p_set_sort_order     THEN p_sort_order       ELSE sort_order       END,
    active_option_id = CASE WHEN p_set_active_option  THEN p_active_option_id ELSE active_option_id END
  WHERE day_id = p_day_id
    AND trip_id = p_trip_id
  RETURNING *;
END;
$$;

ALTER FUNCTION public.update_day_with_option_check(p_day_id uuid, p_trip_id uuid, p_date date, p_set_date boolean, p_sort_order integer, p_set_sort_order boolean, p_active_option_id uuid, p_set_active_option boolean) OWNER TO postgres;

CREATE TABLE public.day_options (
    option_id uuid DEFAULT gen_random_uuid() NOT NULL,
    day_id uuid NOT NULL,
    option_index integer NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    starting_city character varying(255),
    ending_city character varying(255),
    created_by character varying(255)
);

ALTER TABLE public.day_options OWNER TO postgres;

CREATE FUNCTION public.update_option_with_conflict_check(p_option_id uuid, p_day_id uuid, p_option_index integer, p_set_option_index boolean, p_starting_city character varying, p_set_starting_city boolean, p_ending_city character varying, p_set_ending_city boolean, p_created_by character varying, p_set_created_by boolean) RETURNS SETOF public.day_options
    LANGUAGE plpgsql
    SET search_path TO 'public'
    AS $$
BEGIN
  -- Verify option belongs to this day (also acts as 404 guard).
  IF NOT EXISTS (
    SELECT 1 FROM day_options WHERE option_id = p_option_id AND day_id = p_day_id
  ) THEN
    RAISE EXCEPTION 'OPTION_NOT_FOUND' USING ERRCODE = 'P0002';
  END IF;

  -- If caller wants to set option_index, check for collision with another option in the same day.
  IF p_set_option_index AND p_option_index IS NOT NULL THEN
    IF EXISTS (
      SELECT 1 FROM day_options
      WHERE day_id = p_day_id
        AND option_index = p_option_index
        AND option_id <> p_option_id
    ) THEN
      RAISE EXCEPTION 'OPTION_INDEX_CONFLICT' USING ERRCODE = 'P0001';
    END IF;
  END IF;

  RETURN QUERY
  UPDATE day_options
  SET
    option_index   = CASE WHEN p_set_option_index    THEN p_option_index    ELSE option_index   END,
    starting_city  = CASE WHEN p_set_starting_city   THEN p_starting_city   ELSE starting_city  END,
    ending_city    = CASE WHEN p_set_ending_city      THEN p_ending_city     ELSE ending_city    END,
    created_by     = CASE WHEN p_set_created_by       THEN p_created_by      ELSE created_by     END
  WHERE option_id = p_option_id
    AND day_id = p_day_id
  RETURNING *;
END;
$$;

ALTER FUNCTION public.update_option_with_conflict_check(p_option_id uuid, p_day_id uuid, p_option_index integer, p_set_option_index boolean, p_starting_city character varying, p_set_starting_city boolean, p_ending_city character varying, p_set_ending_city boolean, p_created_by character varying, p_set_created_by boolean) OWNER TO postgres;

CREATE FUNCTION public.update_route_with_stops(p_route_id uuid, p_option_id uuid, p_transport_mode text DEFAULT NULL::text, p_label text DEFAULT NULL::text, p_option_location_ids uuid[] DEFAULT NULL::uuid[]) RETURNS TABLE(route_id uuid, option_id uuid, label text, transport_mode text, duration_seconds integer, distance_meters integer, sort_order integer)
    LANGUAGE plpgsql
    SET search_path TO 'public'
    AS $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM option_routes r
        WHERE r.route_id = p_route_id AND r.option_id = p_option_id
    ) THEN
        RAISE EXCEPTION 'ROUTE_NOT_FOUND';
    END IF;

    UPDATE option_routes r SET
        transport_mode = COALESCE(p_transport_mode, r.transport_mode),
        label          = COALESCE(p_label, r.label)
    WHERE r.route_id = p_route_id;

    IF p_option_location_ids IS NOT NULL THEN
        IF EXISTS (
            SELECT 1 FROM unnest(p_option_location_ids) AS t(ol_id)
            WHERE NOT EXISTS (
                SELECT 1 FROM option_locations ol
                WHERE ol.id = t.ol_id AND ol.option_id = p_option_id
            )
        ) THEN
            RAISE EXCEPTION 'INVALID_OPTION_LOCATION_IDS';
        END IF;

        DELETE FROM route_segments rs WHERE rs.route_id = p_route_id;
        DELETE FROM route_stops s WHERE s.route_id = p_route_id;
        INSERT INTO route_stops (route_id, option_location_id, stop_order)
        SELECT p_route_id, ol_id, idx - 1
        FROM unnest(p_option_location_ids) WITH ORDINALITY AS t(ol_id, idx);
        UPDATE option_routes r SET
            duration_seconds = NULL,
            distance_meters  = NULL
        WHERE r.route_id = p_route_id;
    END IF;

    RETURN QUERY
    SELECT r.route_id, r.option_id, r.label::text, r.transport_mode::text,
           r.duration_seconds, r.distance_meters, r.sort_order
    FROM option_routes r
    WHERE r.route_id = p_route_id;
END;
$$;

ALTER FUNCTION public.update_route_with_stops(p_route_id uuid, p_option_id uuid, p_transport_mode text, p_label text, p_option_location_ids uuid[]) OWNER TO postgres;

CREATE FUNCTION public.upsert_location_booking(p_user_id uuid, p_location_id uuid, p_trip_id uuid, p_status character varying DEFAULT NULL::character varying, p_booking_time time without time zone DEFAULT NULL::time without time zone, p_party_size integer DEFAULT NULL::integer, p_party_members jsonb DEFAULT NULL::jsonb, p_booked_by_member_id uuid DEFAULT NULL::uuid, p_booked_by_name text DEFAULT NULL::text, p_confirmation_code character varying DEFAULT NULL::character varying, p_booking_url text DEFAULT NULL::text, p_notes text DEFAULT NULL::text, p_price_amount numeric DEFAULT NULL::numeric, p_price_currency character varying DEFAULT NULL::character varying, p_booking_date_start date DEFAULT NULL::date, p_booking_date_end date DEFAULT NULL::date, p_clear_fields text[] DEFAULT '{}'::text[]) RETURNS json
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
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

ALTER FUNCTION public.upsert_location_booking(p_user_id uuid, p_location_id uuid, p_trip_id uuid, p_status character varying, p_booking_time time without time zone, p_party_size integer, p_party_members jsonb, p_booked_by_member_id uuid, p_booked_by_name text, p_confirmation_code character varying, p_booking_url text, p_notes text, p_price_amount numeric, p_price_currency character varying, p_booking_date_start date, p_booking_date_end date, p_clear_fields text[]) OWNER TO postgres;

CREATE FUNCTION public.verify_member_access(p_trip_id uuid, p_user_id uuid, p_min_role text DEFAULT 'editor'::text, p_day_id uuid DEFAULT NULL::uuid, p_option_id uuid DEFAULT NULL::uuid) RETURNS text
    LANGUAGE sql STABLE
    SET search_path TO 'public'
    AS $$
    SELECT m.role
    FROM trip_members m
    WHERE m.trip_id = p_trip_id
      AND m.user_id = p_user_id
      AND CASE p_min_role
            WHEN 'editor' THEN m.role IN ('owner', 'editor')
            WHEN 'owner'  THEN m.role = 'owner'
            ELSE FALSE
          END
      AND (
          p_day_id IS NULL
          OR EXISTS (
              SELECT 1 FROM trip_days d
              WHERE d.day_id = p_day_id
                AND d.trip_id = p_trip_id
          )
      )
      AND (
          p_option_id IS NULL
          OR EXISTS (
              SELECT 1 FROM day_options o
              WHERE o.option_id = p_option_id
                AND o.day_id = p_day_id
          )
      )
    LIMIT 1;
$$;

ALTER FUNCTION public.verify_member_access(p_trip_id uuid, p_user_id uuid, p_min_role text, p_day_id uuid, p_option_id uuid) OWNER TO postgres;

CREATE FUNCTION public.verify_resource_chain(p_trip_id uuid, p_user_id uuid, p_day_id uuid DEFAULT NULL::uuid, p_option_id uuid DEFAULT NULL::uuid) RETURNS boolean
    LANGUAGE sql STABLE
    SET search_path TO 'public'
    AS $$
    SELECT EXISTS (
        SELECT 1 FROM trips t
        WHERE t.trip_id = p_trip_id
          AND t.user_id = p_user_id
          AND (
              p_day_id IS NULL
              OR EXISTS (
                  SELECT 1 FROM trip_days d
                  WHERE d.day_id = p_day_id
                    AND d.trip_id = p_trip_id
              )
          )
          AND (
              p_option_id IS NULL
              OR EXISTS (
                  SELECT 1 FROM day_options o
                  WHERE o.option_id = p_option_id
                    AND o.day_id = p_day_id
              )
          )
    );
$$;

ALTER FUNCTION public.verify_resource_chain(p_trip_id uuid, p_user_id uuid, p_day_id uuid, p_option_id uuid) OWNER TO postgres;

CREATE TABLE public.google_api_usage (
    user_id uuid NOT NULL,
    date date DEFAULT CURRENT_DATE NOT NULL,
    endpoint text NOT NULL,
    count integer DEFAULT 0 NOT NULL
);

ALTER TABLE public.google_api_usage OWNER TO postgres;

COMMENT ON TABLE public.google_api_usage IS 'Per-user per-day counter for Google-billing endpoints. Bumped atomically via bump_google_usage RPC; enforces daily cap via the RPC''s returned boolean. Accessed only through the SECURITY DEFINER RPC — no direct reads.';

COMMENT ON COLUMN public.google_api_usage.count IS 'Monotonic counter for (user_id, date, endpoint). Never decremented — housekeeping should DELETE rows older than ~32 days in a future migration.';

CREATE TABLE public.location_bookings (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    location_id uuid NOT NULL,
    trip_id uuid NOT NULL,
    status character varying(20) DEFAULT 'pending'::character varying NOT NULL,
    booking_time time without time zone,
    party_size integer,
    party_members jsonb,
    booked_by_member_id uuid,
    booked_by_name text,
    confirmation_code character varying(100),
    booking_url text,
    notes text,
    price_amount numeric(10,2),
    price_currency character varying(3),
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    booking_date_start date,
    booking_date_end date,
    CONSTRAINT chk_booking_date_order CHECK (((booking_date_end IS NULL) OR (booking_date_end >= booking_date_start))),
    CONSTRAINT chk_booking_date_range CHECK (((booking_date_end IS NULL) OR (booking_date_start IS NOT NULL))),
    CONSTRAINT location_bookings_party_size_check CHECK (((party_size IS NULL) OR (party_size > 0))),
    CONSTRAINT location_bookings_price_amount_check CHECK (((price_amount IS NULL) OR (price_amount >= (0)::numeric))),
    CONSTRAINT location_bookings_status_check CHECK (((status)::text = ANY ((ARRAY['pending'::character varying, 'confirmed'::character varying, 'cancelled'::character varying])::text[])))
);

ALTER TABLE public.location_bookings OWNER TO postgres;

COMMENT ON TABLE public.location_bookings IS 'One booking per location. Locations are already trip-scoped (each has its own trip_id), so UNIQUE(location_id) is sufficient.';

CREATE TABLE public.locations (
    location_id uuid DEFAULT gen_random_uuid() NOT NULL,
    trip_id uuid NOT NULL,
    name character varying NOT NULL,
    note text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    latitude double precision,
    longitude double precision,
    address character varying,
    google_link character varying,
    added_by_user_id uuid,
    city character varying(255),
    working_hours text,
    requires_booking character varying(20),
    category character varying(50),
    google_place_id text,
    google_source_type text,
    added_by_email text,
    user_image_url text,
    useful_link text,
    user_image_crop jsonb,
    CONSTRAINT locations_category_check CHECK (((category IS NULL) OR ((category)::text = ANY ((ARRAY['Accommodation'::character varying, 'Bar'::character varying, 'Beach'::character varying, 'Café'::character varying, 'Church'::character varying, 'City'::character varying, 'Event'::character varying, 'Excursion'::character varying, 'Hiking'::character varying, 'Historic site'::character varying, 'Market'::character varying, 'Museum'::character varying, 'Nature'::character varying, 'Nightlife'::character varying, 'Park'::character varying, 'Parking'::character varying, 'Restaurant'::character varying, 'Shopping'::character varying, 'Spa / Wellness'::character varying, 'Transport'::character varying, 'Viewpoint'::character varying, 'Walking around'::character varying, 'Other'::character varying])::text[])))),
    CONSTRAINT locations_requires_booking_check CHECK (((requires_booking IS NULL) OR ((requires_booking)::text = ANY ((ARRAY['no'::character varying, 'yes'::character varying, 'yes_done'::character varying])::text[]))))
);

ALTER TABLE public.locations OWNER TO postgres;

COMMENT ON TABLE public.locations IS 'Locations belonging to a trip; access via trip ownership (RLS). MVP Core Trip Planning.';

COMMENT ON COLUMN public.locations.latitude IS 'Optional latitude (WGS84) for map display';

COMMENT ON COLUMN public.locations.longitude IS 'Optional longitude (WGS84) for map display';

COMMENT ON COLUMN public.locations.address IS 'Optional human-readable address (e.g. for sharing, print).';

COMMENT ON COLUMN public.locations.google_link IS 'Optional Google Maps place URL (validated when set).';

COMMENT ON COLUMN public.locations.added_by_user_id IS 'User who added the location (auth.users.id); email resolved at display time.';

COMMENT ON COLUMN public.locations.city IS 'Optional city name.';

COMMENT ON COLUMN public.locations.working_hours IS 'Optional working hours (free text).';

COMMENT ON COLUMN public.locations.requires_booking IS 'Requires booking: no | yes | yes_done (display as No, Yes, Yes (done)).';

COMMENT ON COLUMN public.locations.category IS 'Optional category; only predefined values allowed.';

COMMENT ON COLUMN public.locations.useful_link IS 'Optional user-supplied URL (booking, menu, video, etc). Validated as http/https in Python.';

CREATE TABLE public.option_routes (
    route_id uuid DEFAULT gen_random_uuid() NOT NULL,
    option_id uuid NOT NULL,
    label character varying(255),
    transport_mode character varying(20) DEFAULT 'walk'::character varying NOT NULL,
    duration_seconds integer,
    distance_meters integer,
    sort_order integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    revision bigint DEFAULT 0 NOT NULL,
    CONSTRAINT option_routes_transport_mode_check CHECK (((transport_mode)::text = ANY ((ARRAY['walk'::character varying, 'drive'::character varying, 'transit'::character varying])::text[])))
);

ALTER TABLE public.option_routes OWNER TO postgres;

CREATE TABLE public.place_detail_cache (
    google_place_id text NOT NULL,
    name text NOT NULL,
    formatted_address text,
    city text,
    latitude double precision,
    longitude double precision,
    google_types text[] DEFAULT '{}'::text[] NOT NULL,
    suggested_category text,
    photo_resource_name text,
    cached_at timestamp with time zone DEFAULT now() NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT place_detail_cache_latitude_check CHECK (((latitude IS NULL) OR ((latitude >= ('-90'::integer)::double precision) AND (latitude <= (90)::double precision)))),
    CONSTRAINT place_detail_cache_longitude_check CHECK (((longitude IS NULL) OR ((longitude >= ('-180'::integer)::double precision) AND (longitude <= (180)::double precision))))
);

ALTER TABLE public.place_detail_cache OWNER TO postgres;

COMMENT ON TABLE public.place_detail_cache IS 'Cached Google Place Details responses keyed by google_place_id. Global cache shared across all users/trips. Avoids redundant Place Details Pro API calls ($17/1000).';

COMMENT ON COLUMN public.place_detail_cache.google_types IS 'Raw Google place type tags (e.g. restaurant, museum). Stored so suggested_category can be re-derived if mapping logic changes.';

COMMENT ON COLUMN public.place_detail_cache.photo_resource_name IS 'Google Places photo resource (e.g. places/X/photos/Y). May expire; failure to fetch is handled gracefully by ensure_place_photo.';

COMMENT ON COLUMN public.place_detail_cache.cached_at IS 'Timestamp of the Google API call that populated this row. Enables future TTL-based invalidation.';

CREATE TABLE public.place_photos (
    google_place_id text NOT NULL,
    storage_path text NOT NULL,
    photo_url text NOT NULL,
    width_px integer,
    height_px integer,
    attribution_name text,
    attribution_uri text,
    photo_resource text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE public.place_photos OWNER TO postgres;

COMMENT ON TABLE public.place_photos IS 'Cached Google Places photos stored in Supabase Storage, keyed by google_place_id';

CREATE TABLE public.route_segments (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    route_id uuid NOT NULL,
    segment_order integer NOT NULL,
    from_location_id uuid NOT NULL,
    to_location_id uuid NOT NULL,
    segment_cache_id uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE public.route_segments OWNER TO postgres;

COMMENT ON TABLE public.route_segments IS 'Links a route to cached segments; one row per leg (stop_i -> stop_i+1)';

CREATE TABLE public.route_stops (
    route_id uuid NOT NULL,
    stop_order integer DEFAULT 0 NOT NULL,
    option_location_id uuid NOT NULL
);

ALTER TABLE public.route_stops OWNER TO postgres;

CREATE TABLE public.trip_invitations (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    trip_id uuid NOT NULL,
    token_hash text NOT NULL,
    role text DEFAULT 'editor'::text NOT NULL,
    invited_by uuid NOT NULL,
    expires_at timestamp with time zone DEFAULT (now() + '7 days'::interval) NOT NULL,
    revoked_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    token text,
    CONSTRAINT trip_invitations_role_check CHECK ((role = 'editor'::text))
);

ALTER TABLE public.trip_invitations OWNER TO postgres;

CREATE TABLE public.trip_members (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    trip_id uuid NOT NULL,
    user_id uuid NOT NULL,
    email text,
    role text DEFAULT 'editor'::text NOT NULL,
    invited_by uuid NOT NULL,
    joined_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT trip_members_role_check CHECK ((role = ANY (ARRAY['owner'::text, 'editor'::text])))
);

ALTER TABLE public.trip_members OWNER TO postgres;

CREATE TABLE public.trip_shares (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    trip_id uuid NOT NULL,
    share_token text DEFAULT encode(extensions.gen_random_bytes(24), 'hex'::text) NOT NULL,
    created_by uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    expires_at timestamp with time zone,
    is_active boolean DEFAULT true NOT NULL
);

ALTER TABLE public.trip_shares OWNER TO postgres;

CREATE TABLE public.trips (
    trip_id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid DEFAULT auth.uid() NOT NULL,
    trip_name character varying,
    destination_country character varying[],
    start_date date,
    end_date date,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    modified_at timestamp with time zone,
    status character varying,
    members bigint[]
);

ALTER TABLE public.trips OWNER TO postgres;

ALTER TABLE ONLY public.day_options
    ADD CONSTRAINT day_options_day_id_option_index_key UNIQUE (day_id, option_index);

ALTER TABLE ONLY public.day_options
    ADD CONSTRAINT day_options_pkey PRIMARY KEY (option_id);

ALTER TABLE ONLY public.google_api_usage
    ADD CONSTRAINT google_api_usage_pkey PRIMARY KEY (user_id, date, endpoint);

ALTER TABLE ONLY public.location_bookings
    ADD CONSTRAINT location_bookings_location_id_key UNIQUE (location_id);

ALTER TABLE ONLY public.location_bookings
    ADD CONSTRAINT location_bookings_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.locations
    ADD CONSTRAINT locations_pkey PRIMARY KEY (location_id);

ALTER TABLE ONLY public.option_locations
    ADD CONSTRAINT option_locations_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.option_routes
    ADD CONSTRAINT option_routes_pkey PRIMARY KEY (route_id);

ALTER TABLE ONLY public.place_detail_cache
    ADD CONSTRAINT place_detail_cache_pkey PRIMARY KEY (google_place_id);

ALTER TABLE ONLY public.place_photos
    ADD CONSTRAINT place_photos_pkey PRIMARY KEY (google_place_id);

ALTER TABLE ONLY public.route_segments
    ADD CONSTRAINT route_segments_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.route_segments
    ADD CONSTRAINT route_segments_route_order_unique UNIQUE (route_id, segment_order);

ALTER TABLE ONLY public.route_stops
    ADD CONSTRAINT route_stops_pkey PRIMARY KEY (route_id, stop_order);

ALTER TABLE ONLY public.segment_cache
    ADD CONSTRAINT segment_cache_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.trip_days
    ADD CONSTRAINT trip_days_pkey PRIMARY KEY (day_id);

ALTER TABLE ONLY public.trip_invitations
    ADD CONSTRAINT trip_invitations_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.trip_invitations
    ADD CONSTRAINT trip_invitations_token_hash_key UNIQUE (token_hash);

ALTER TABLE ONLY public.trip_members
    ADD CONSTRAINT trip_members_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.trip_members
    ADD CONSTRAINT trip_members_trip_id_user_id_key UNIQUE (trip_id, user_id);

ALTER TABLE ONLY public.trip_shares
    ADD CONSTRAINT trip_shares_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.trip_shares
    ADD CONSTRAINT trip_shares_share_token_key UNIQUE (share_token);

ALTER TABLE ONLY public.trips
    ADD CONSTRAINT trips_pkey PRIMARY KEY (trip_id);

CREATE INDEX idx_day_options_day_id ON public.day_options USING btree (day_id);

CREATE INDEX idx_google_api_usage_date ON public.google_api_usage USING btree (date);

CREATE INDEX idx_location_bookings_trip_id ON public.location_bookings USING btree (trip_id);

CREATE INDEX idx_locations_google_place_id ON public.locations USING btree (google_place_id) WHERE (google_place_id IS NOT NULL);

CREATE INDEX idx_locations_trip_id ON public.locations USING btree (trip_id);

CREATE INDEX idx_option_locations_location_id ON public.option_locations USING btree (location_id);

CREATE INDEX idx_option_locations_option_id ON public.option_locations USING btree (option_id);

CREATE INDEX idx_option_locations_option_location ON public.option_locations USING btree (option_id, location_id);

CREATE INDEX idx_option_routes_option_id ON public.option_routes USING btree (option_id);

CREATE INDEX idx_route_segments_route_id ON public.route_segments USING btree (route_id);

CREATE INDEX idx_route_stops_option_location_id ON public.route_stops USING btree (option_location_id);

CREATE INDEX idx_route_stops_route_id ON public.route_stops USING btree (route_id);

CREATE INDEX idx_trip_days_active_option_id ON public.trip_days USING btree (active_option_id) WHERE (active_option_id IS NOT NULL);

CREATE INDEX idx_trip_days_trip_id ON public.trip_days USING btree (trip_id);

CREATE INDEX idx_trip_invitations_active ON public.trip_invitations USING btree (token_hash) WHERE (revoked_at IS NULL);

CREATE INDEX idx_trip_invitations_trip_id ON public.trip_invitations USING btree (trip_id);

CREATE INDEX idx_trip_members_trip_id ON public.trip_members USING btree (trip_id);

CREATE INDEX idx_trip_members_user_id ON public.trip_members USING btree (user_id);

CREATE INDEX idx_trip_shares_token ON public.trip_shares USING btree (share_token) WHERE (is_active = true);

CREATE INDEX idx_trip_shares_trip_id ON public.trip_shares USING btree (trip_id);

CREATE INDEX idx_trips_user_id ON public.trips USING btree (user_id);

CREATE INDEX route_segments_segment_cache_id_idx ON public.route_segments USING btree (segment_cache_id);

CREATE UNIQUE INDEX segment_cache_cache_key_key ON public.segment_cache USING btree (cache_key);

CREATE INDEX segment_cache_calculated_at_idx ON public.segment_cache USING btree (calculated_at);

CREATE INDEX segment_cache_input_fingerprint_idx ON public.segment_cache USING btree (input_fingerprint) WHERE (input_fingerprint IS NOT NULL);

CREATE INDEX segment_cache_next_retry_at_idx ON public.segment_cache USING btree (next_retry_at) WHERE (next_retry_at IS NOT NULL);

CREATE TRIGGER route_segments_updated_at BEFORE UPDATE ON public.route_segments FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TRIGGER segment_cache_updated_at BEFORE UPDATE ON public.segment_cache FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TRIGGER trg_location_bookings_updated_at BEFORE UPDATE ON public.location_bookings FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TRIGGER trg_option_locations_same_trip BEFORE INSERT OR UPDATE OF location_id, option_id ON public.option_locations FOR EACH ROW EXECUTE FUNCTION public.guard_option_location_same_trip();

CREATE TRIGGER trg_option_routes_revision_mode BEFORE UPDATE OF transport_mode ON public.option_routes FOR EACH ROW EXECUTE FUNCTION public.bump_route_revision_on_mode_change();

CREATE TRIGGER trg_route_stops_revision_del AFTER DELETE ON public.route_stops REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION public.bump_route_revision_after_stop_delete();

CREATE TRIGGER trg_route_stops_revision_ins AFTER INSERT ON public.route_stops REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public.bump_route_revision_after_stop_insert();

CREATE TRIGGER trg_route_stops_revision_upd AFTER UPDATE ON public.route_stops REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public.bump_route_revision_after_stop_update();

CREATE TRIGGER trg_route_stops_same_option BEFORE INSERT OR UPDATE OF route_id, option_location_id ON public.route_stops FOR EACH ROW EXECUTE FUNCTION public.guard_route_stop_same_option();

ALTER TABLE ONLY public.day_options
    ADD CONSTRAINT day_options_day_id_fkey FOREIGN KEY (day_id) REFERENCES public.trip_days(day_id) ON DELETE CASCADE;

ALTER TABLE ONLY public.location_bookings
    ADD CONSTRAINT location_bookings_booked_by_member_id_fkey FOREIGN KEY (booked_by_member_id) REFERENCES public.trip_members(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.location_bookings
    ADD CONSTRAINT location_bookings_location_id_fkey FOREIGN KEY (location_id) REFERENCES public.locations(location_id) ON DELETE CASCADE;

ALTER TABLE ONLY public.location_bookings
    ADD CONSTRAINT location_bookings_trip_id_fkey FOREIGN KEY (trip_id) REFERENCES public.trips(trip_id) ON DELETE CASCADE;

ALTER TABLE ONLY public.locations
    ADD CONSTRAINT locations_trip_id_fkey FOREIGN KEY (trip_id) REFERENCES public.trips(trip_id) ON DELETE CASCADE;

ALTER TABLE ONLY public.option_locations
    ADD CONSTRAINT option_locations_location_id_fkey FOREIGN KEY (location_id) REFERENCES public.locations(location_id) ON DELETE CASCADE;

ALTER TABLE ONLY public.option_locations
    ADD CONSTRAINT option_locations_option_id_fkey FOREIGN KEY (option_id) REFERENCES public.day_options(option_id) ON DELETE CASCADE;

ALTER TABLE ONLY public.option_routes
    ADD CONSTRAINT option_routes_option_id_fkey FOREIGN KEY (option_id) REFERENCES public.day_options(option_id) ON DELETE CASCADE;

ALTER TABLE ONLY public.route_segments
    ADD CONSTRAINT route_segments_route_id_fkey FOREIGN KEY (route_id) REFERENCES public.option_routes(route_id) ON DELETE CASCADE;

ALTER TABLE ONLY public.route_segments
    ADD CONSTRAINT route_segments_segment_cache_id_fkey FOREIGN KEY (segment_cache_id) REFERENCES public.segment_cache(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.route_stops
    ADD CONSTRAINT route_stops_option_location_id_fkey FOREIGN KEY (option_location_id) REFERENCES public.option_locations(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.route_stops
    ADD CONSTRAINT route_stops_route_id_fkey FOREIGN KEY (route_id) REFERENCES public.option_routes(route_id) ON DELETE CASCADE;

ALTER TABLE ONLY public.trip_days
    ADD CONSTRAINT trip_days_active_option_id_fkey FOREIGN KEY (active_option_id) REFERENCES public.day_options(option_id) ON DELETE SET NULL;

ALTER TABLE ONLY public.trip_days
    ADD CONSTRAINT trip_days_trip_id_fkey FOREIGN KEY (trip_id) REFERENCES public.trips(trip_id) ON DELETE CASCADE;

ALTER TABLE ONLY public.trip_invitations
    ADD CONSTRAINT trip_invitations_trip_id_fkey FOREIGN KEY (trip_id) REFERENCES public.trips(trip_id) ON DELETE CASCADE;

ALTER TABLE ONLY public.trip_members
    ADD CONSTRAINT trip_members_trip_id_fkey FOREIGN KEY (trip_id) REFERENCES public.trips(trip_id) ON DELETE CASCADE;

ALTER TABLE ONLY public.trip_shares
    ADD CONSTRAINT trip_shares_trip_id_fkey FOREIGN KEY (trip_id) REFERENCES public.trips(trip_id) ON DELETE CASCADE;

ALTER TABLE ONLY public.trips
    ADD CONSTRAINT trips_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;

CREATE POLICY "Enable delete for users based on user_id" ON public.trips FOR DELETE TO authenticated USING ((( SELECT auth.uid() AS uid) = user_id));

CREATE POLICY "Enable insert for users based on user_id" ON public.trips FOR INSERT TO authenticated WITH CHECK ((( SELECT auth.uid() AS uid) = user_id));

CREATE POLICY "Enable users to view their own data only" ON public.trips FOR SELECT TO authenticated USING ((( SELECT auth.uid() AS uid) = user_id));

CREATE POLICY "Update only user_id's" ON public.trips FOR UPDATE TO authenticated USING ((( SELECT auth.uid() AS uid) = user_id)) WITH CHECK ((( SELECT auth.uid() AS uid) = user_id));

ALTER TABLE public.day_options ENABLE ROW LEVEL SECURITY;

CREATE POLICY day_options_delete_own_trip ON public.day_options FOR DELETE USING ((EXISTS ( SELECT 1
   FROM (public.trip_days d
     JOIN public.trips t ON ((t.trip_id = d.trip_id)))
  WHERE ((d.day_id = day_options.day_id) AND (t.user_id = ( SELECT auth.uid() AS uid))))));

CREATE POLICY day_options_insert_own_trip ON public.day_options FOR INSERT WITH CHECK ((EXISTS ( SELECT 1
   FROM (public.trip_days d
     JOIN public.trips t ON ((t.trip_id = d.trip_id)))
  WHERE ((d.day_id = day_options.day_id) AND (t.user_id = ( SELECT auth.uid() AS uid))))));

CREATE POLICY day_options_select_own_trip ON public.day_options FOR SELECT USING ((EXISTS ( SELECT 1
   FROM (public.trip_days d
     JOIN public.trips t ON ((t.trip_id = d.trip_id)))
  WHERE ((d.day_id = day_options.day_id) AND (t.user_id = ( SELECT auth.uid() AS uid))))));

CREATE POLICY day_options_update_own_trip ON public.day_options FOR UPDATE USING ((EXISTS ( SELECT 1
   FROM (public.trip_days d
     JOIN public.trips t ON ((t.trip_id = d.trip_id)))
  WHERE ((d.day_id = day_options.day_id) AND (t.user_id = ( SELECT auth.uid() AS uid))))));

ALTER TABLE public.google_api_usage ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.location_bookings ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.locations ENABLE ROW LEVEL SECURITY;

CREATE POLICY locations_delete_own_trip ON public.locations FOR DELETE USING ((EXISTS ( SELECT 1
   FROM public.trips
  WHERE ((trips.trip_id = locations.trip_id) AND (trips.user_id = ( SELECT auth.uid() AS uid))))));

CREATE POLICY locations_insert_own_trip ON public.locations FOR INSERT WITH CHECK ((EXISTS ( SELECT 1
   FROM public.trips
  WHERE ((trips.trip_id = locations.trip_id) AND (trips.user_id = ( SELECT auth.uid() AS uid))))));

CREATE POLICY locations_select_own_trip ON public.locations FOR SELECT USING ((EXISTS ( SELECT 1
   FROM public.trips
  WHERE ((trips.trip_id = locations.trip_id) AND (trips.user_id = ( SELECT auth.uid() AS uid))))));

CREATE POLICY locations_update_own_trip ON public.locations FOR UPDATE USING ((EXISTS ( SELECT 1
   FROM public.trips
  WHERE ((trips.trip_id = locations.trip_id) AND (trips.user_id = ( SELECT auth.uid() AS uid)))))) WITH CHECK ((EXISTS ( SELECT 1
   FROM public.trips
  WHERE ((trips.trip_id = locations.trip_id) AND (trips.user_id = ( SELECT auth.uid() AS uid))))));

ALTER TABLE public.option_locations ENABLE ROW LEVEL SECURITY;

CREATE POLICY option_locations_delete_own_trip ON public.option_locations FOR DELETE USING ((EXISTS ( SELECT 1
   FROM ((public.day_options o
     JOIN public.trip_days d ON ((d.day_id = o.day_id)))
     JOIN public.trips t ON ((t.trip_id = d.trip_id)))
  WHERE ((o.option_id = option_locations.option_id) AND (t.user_id = ( SELECT auth.uid() AS uid))))));

CREATE POLICY option_locations_insert_own_trip ON public.option_locations FOR INSERT WITH CHECK ((EXISTS ( SELECT 1
   FROM ((public.day_options o
     JOIN public.trip_days d ON ((d.day_id = o.day_id)))
     JOIN public.trips t ON ((t.trip_id = d.trip_id)))
  WHERE ((o.option_id = option_locations.option_id) AND (t.user_id = ( SELECT auth.uid() AS uid))))));

CREATE POLICY option_locations_select_own_trip ON public.option_locations FOR SELECT USING ((EXISTS ( SELECT 1
   FROM ((public.day_options o
     JOIN public.trip_days d ON ((d.day_id = o.day_id)))
     JOIN public.trips t ON ((t.trip_id = d.trip_id)))
  WHERE ((o.option_id = option_locations.option_id) AND (t.user_id = ( SELECT auth.uid() AS uid))))));

CREATE POLICY option_locations_update_own_trip ON public.option_locations FOR UPDATE USING ((EXISTS ( SELECT 1
   FROM ((public.day_options o
     JOIN public.trip_days d ON ((d.day_id = o.day_id)))
     JOIN public.trips t ON ((t.trip_id = d.trip_id)))
  WHERE ((o.option_id = option_locations.option_id) AND (t.user_id = ( SELECT auth.uid() AS uid))))));

ALTER TABLE public.option_routes ENABLE ROW LEVEL SECURITY;

CREATE POLICY option_routes_delete ON public.option_routes FOR DELETE USING ((EXISTS ( SELECT 1
   FROM ((public.day_options o
     JOIN public.trip_days d ON ((d.day_id = o.day_id)))
     JOIN public.trips t ON ((t.trip_id = d.trip_id)))
  WHERE ((o.option_id = option_routes.option_id) AND (t.user_id = ( SELECT auth.uid() AS uid))))));

CREATE POLICY option_routes_insert ON public.option_routes FOR INSERT WITH CHECK ((EXISTS ( SELECT 1
   FROM ((public.day_options o
     JOIN public.trip_days d ON ((d.day_id = o.day_id)))
     JOIN public.trips t ON ((t.trip_id = d.trip_id)))
  WHERE ((o.option_id = option_routes.option_id) AND (t.user_id = ( SELECT auth.uid() AS uid))))));

CREATE POLICY option_routes_select ON public.option_routes FOR SELECT USING ((EXISTS ( SELECT 1
   FROM ((public.day_options o
     JOIN public.trip_days d ON ((d.day_id = o.day_id)))
     JOIN public.trips t ON ((t.trip_id = d.trip_id)))
  WHERE ((o.option_id = option_routes.option_id) AND (t.user_id = ( SELECT auth.uid() AS uid))))));

CREATE POLICY option_routes_update ON public.option_routes FOR UPDATE USING ((EXISTS ( SELECT 1
   FROM ((public.day_options o
     JOIN public.trip_days d ON ((d.day_id = o.day_id)))
     JOIN public.trips t ON ((t.trip_id = d.trip_id)))
  WHERE ((o.option_id = option_routes.option_id) AND (t.user_id = ( SELECT auth.uid() AS uid))))));

ALTER TABLE public.place_detail_cache ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.place_photos ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.route_segments ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.route_stops ENABLE ROW LEVEL SECURITY;

CREATE POLICY route_stops_delete ON public.route_stops FOR DELETE USING ((EXISTS ( SELECT 1
   FROM (((public.option_routes r
     JOIN public.day_options o ON ((o.option_id = r.option_id)))
     JOIN public.trip_days d ON ((d.day_id = o.day_id)))
     JOIN public.trips t ON ((t.trip_id = d.trip_id)))
  WHERE ((r.route_id = route_stops.route_id) AND (t.user_id = ( SELECT auth.uid() AS uid))))));

CREATE POLICY route_stops_insert ON public.route_stops FOR INSERT WITH CHECK ((EXISTS ( SELECT 1
   FROM (((public.option_routes r
     JOIN public.day_options o ON ((o.option_id = r.option_id)))
     JOIN public.trip_days d ON ((d.day_id = o.day_id)))
     JOIN public.trips t ON ((t.trip_id = d.trip_id)))
  WHERE ((r.route_id = route_stops.route_id) AND (t.user_id = ( SELECT auth.uid() AS uid))))));

CREATE POLICY route_stops_select ON public.route_stops FOR SELECT USING ((EXISTS ( SELECT 1
   FROM (((public.option_routes r
     JOIN public.day_options o ON ((o.option_id = r.option_id)))
     JOIN public.trip_days d ON ((d.day_id = o.day_id)))
     JOIN public.trips t ON ((t.trip_id = d.trip_id)))
  WHERE ((r.route_id = route_stops.route_id) AND (t.user_id = ( SELECT auth.uid() AS uid))))));

ALTER TABLE public.segment_cache ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.trip_days ENABLE ROW LEVEL SECURITY;

CREATE POLICY trip_days_delete_own_trip ON public.trip_days FOR DELETE USING ((EXISTS ( SELECT 1
   FROM public.trips t
  WHERE ((t.trip_id = trip_days.trip_id) AND (t.user_id = ( SELECT auth.uid() AS uid))))));

CREATE POLICY trip_days_insert_own_trip ON public.trip_days FOR INSERT WITH CHECK ((EXISTS ( SELECT 1
   FROM public.trips t
  WHERE ((t.trip_id = trip_days.trip_id) AND (t.user_id = ( SELECT auth.uid() AS uid))))));

CREATE POLICY trip_days_select_own_trip ON public.trip_days FOR SELECT USING ((EXISTS ( SELECT 1
   FROM public.trips t
  WHERE ((t.trip_id = trip_days.trip_id) AND (t.user_id = ( SELECT auth.uid() AS uid))))));

CREATE POLICY trip_days_update_own_trip ON public.trip_days FOR UPDATE USING ((EXISTS ( SELECT 1
   FROM public.trips t
  WHERE ((t.trip_id = trip_days.trip_id) AND (t.user_id = ( SELECT auth.uid() AS uid))))));

ALTER TABLE public.trip_invitations ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.trip_members ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.trip_shares ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.trips ENABLE ROW LEVEL SECURITY;

GRANT USAGE ON SCHEMA public TO postgres;
GRANT USAGE ON SCHEMA public TO anon;
GRANT USAGE ON SCHEMA public TO authenticated;
GRANT USAGE ON SCHEMA public TO service_role;

REVOKE ALL ON FUNCTION public.accept_invitation(p_token_hash text, p_user_id uuid, p_user_email text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.accept_invitation(p_token_hash text, p_user_id uuid, p_user_email text) TO service_role;

GRANT ALL ON TABLE public.option_locations TO service_role;

REVOKE ALL ON FUNCTION public.batch_insert_option_locations(p_option_id uuid, p_location_ids uuid[], p_sort_orders integer[], p_time_periods text[]) FROM PUBLIC;
GRANT ALL ON FUNCTION public.batch_insert_option_locations(p_option_id uuid, p_location_ids uuid[], p_sort_orders integer[], p_time_periods text[]) TO service_role;

GRANT ALL ON TABLE public.segment_cache TO service_role;

REVOKE ALL ON FUNCTION public.batch_upsert_segment_cache(p_rows jsonb) FROM PUBLIC;
GRANT ALL ON FUNCTION public.batch_upsert_segment_cache(p_rows jsonb) TO service_role;

REVOKE ALL ON FUNCTION public.bump_google_usage(p_user_id uuid, p_endpoint text, p_daily_cap integer) FROM PUBLIC;
GRANT ALL ON FUNCTION public.bump_google_usage(p_user_id uuid, p_endpoint text, p_daily_cap integer) TO service_role;

REVOKE ALL ON FUNCTION public.bump_route_revision_after_stop_delete() FROM PUBLIC;
GRANT ALL ON FUNCTION public.bump_route_revision_after_stop_delete() TO service_role;

REVOKE ALL ON FUNCTION public.bump_route_revision_after_stop_insert() FROM PUBLIC;
GRANT ALL ON FUNCTION public.bump_route_revision_after_stop_insert() TO service_role;

REVOKE ALL ON FUNCTION public.bump_route_revision_after_stop_update() FROM PUBLIC;
GRANT ALL ON FUNCTION public.bump_route_revision_after_stop_update() TO service_role;

REVOKE ALL ON FUNCTION public.bump_route_revision_on_mode_change() FROM PUBLIC;
GRANT ALL ON FUNCTION public.bump_route_revision_on_mode_change() TO service_role;

REVOKE ALL ON FUNCTION public.change_trip_dates(p_trip_id uuid, p_user_id uuid, p_expected_start date, p_expected_end date, p_new_start date, p_new_end date, p_mode text, p_offset_days integer, p_delete_day_ids uuid[], p_keep_day_ids uuid[], p_generate_missing boolean, p_check_expected boolean, p_set_start boolean, p_set_end boolean, p_trip_name text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.change_trip_dates(p_trip_id uuid, p_user_id uuid, p_expected_start date, p_expected_end date, p_new_start date, p_new_end date, p_mode text, p_offset_days integer, p_delete_day_ids uuid[], p_keep_day_ids uuid[], p_generate_missing boolean, p_check_expected boolean, p_set_start boolean, p_set_end boolean, p_trip_name text) TO service_role;

REVOKE ALL ON FUNCTION public.clear_location_booking(p_user_id uuid, p_trip_id uuid, p_location_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.clear_location_booking(p_user_id uuid, p_trip_id uuid, p_location_id uuid) TO service_role;

REVOKE ALL ON FUNCTION public.create_day_with_main_option(p_trip_id uuid, p_user_id uuid, p_date date) FROM PUBLIC;
GRANT ALL ON FUNCTION public.create_day_with_main_option(p_trip_id uuid, p_user_id uuid, p_date date) TO service_role;

REVOKE ALL ON FUNCTION public.create_route_with_stops(p_option_id uuid, p_transport_mode character varying, p_label character varying, p_option_location_ids uuid[]) FROM PUBLIC;
GRANT ALL ON FUNCTION public.create_route_with_stops(p_option_id uuid, p_transport_mode character varying, p_label character varying, p_option_location_ids uuid[]) TO service_role;

REVOKE ALL ON FUNCTION public.create_trip_with_owner(p_trip_name character varying, p_start_date date, p_end_date date, p_user_id uuid, p_user_email text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.create_trip_with_owner(p_trip_name character varying, p_start_date date, p_end_date date, p_user_id uuid, p_user_email text) TO service_role;

REVOKE ALL ON FUNCTION public.delete_days_batch(p_trip_id uuid, p_day_ids uuid[]) FROM PUBLIC;
GRANT ALL ON FUNCTION public.delete_days_batch(p_trip_id uuid, p_day_ids uuid[]) TO service_role;

REVOKE ALL ON FUNCTION public.delete_empty_dateless_days(p_trip_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.delete_empty_dateless_days(p_trip_id uuid) TO service_role;

REVOKE ALL ON FUNCTION public.delete_location_cascade(p_trip_id uuid, p_location_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.delete_location_cascade(p_trip_id uuid, p_location_id uuid) TO service_role;

REVOKE ALL ON FUNCTION public.generate_missing_trip_days(p_trip_id uuid, p_start date, p_end date) FROM PUBLIC;
GRANT ALL ON FUNCTION public.generate_missing_trip_days(p_trip_id uuid, p_start date, p_end date) TO service_role;

REVOKE ALL ON FUNCTION public.generate_trip_days(p_trip_id uuid, p_user_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.generate_trip_days(p_trip_id uuid, p_user_id uuid) TO service_role;

REVOKE ALL ON FUNCTION public.get_invite_preview(p_token_hash text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.get_invite_preview(p_token_hash text) TO service_role;

REVOKE ALL ON FUNCTION public.get_itinerary_routes(p_option_ids uuid[]) FROM PUBLIC;
GRANT ALL ON FUNCTION public.get_itinerary_routes(p_option_ids uuid[]) TO service_role;

REVOKE ALL ON FUNCTION public.get_itinerary_tree(p_trip_id uuid, p_user_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.get_itinerary_tree(p_trip_id uuid, p_user_id uuid) TO service_role;

REVOKE ALL ON FUNCTION public.get_option_routes(p_option_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.get_option_routes(p_option_id uuid) TO service_role;

REVOKE ALL ON FUNCTION public.get_shared_trip_data(p_share_token text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.get_shared_trip_data(p_share_token text) TO service_role;

REVOKE ALL ON FUNCTION public.guard_option_location_same_trip() FROM PUBLIC;
GRANT ALL ON FUNCTION public.guard_option_location_same_trip() TO service_role;

REVOKE ALL ON FUNCTION public.guard_route_stop_same_option() FROM PUBLIC;
GRANT ALL ON FUNCTION public.guard_route_stop_same_option() TO service_role;

REVOKE ALL ON FUNCTION public.list_user_trips(p_user_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.list_user_trips(p_user_id uuid) TO service_role;

REVOKE ALL ON FUNCTION public.move_option_to_day(p_option_id uuid, p_source_day_id uuid, p_target_day_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.move_option_to_day(p_option_id uuid, p_source_day_id uuid, p_target_day_id uuid) TO service_role;

REVOKE ALL ON FUNCTION public.persist_route_segments(p_route_id uuid, p_segment_rows jsonb, p_total_duration integer, p_total_distance integer, p_expected_revision bigint) FROM PUBLIC;
GRANT ALL ON FUNCTION public.persist_route_segments(p_route_id uuid, p_segment_rows jsonb, p_total_duration integer, p_total_distance integer, p_expected_revision bigint) TO service_role;

REVOKE ALL ON FUNCTION public.reconcile_clear_dates(p_trip_id uuid, p_day_ids uuid[]) FROM PUBLIC;
GRANT ALL ON FUNCTION public.reconcile_clear_dates(p_trip_id uuid, p_day_ids uuid[]) TO service_role;

REVOKE ALL ON FUNCTION public.remove_location_from_option(p_option_id uuid, p_ol_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.remove_location_from_option(p_option_id uuid, p_ol_id uuid) TO service_role;

REVOKE ALL ON FUNCTION public.remove_trip_member(p_trip_id uuid, p_user_id uuid, p_member_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.remove_trip_member(p_trip_id uuid, p_user_id uuid, p_member_id uuid) TO service_role;

REVOKE ALL ON FUNCTION public.reorder_day_options(p_day_id uuid, p_option_ids uuid[]) FROM PUBLIC;
GRANT ALL ON FUNCTION public.reorder_day_options(p_day_id uuid, p_option_ids uuid[]) TO service_role;

REVOKE ALL ON FUNCTION public.reorder_days_by_date(p_trip_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.reorder_days_by_date(p_trip_id uuid) TO service_role;

REVOKE ALL ON FUNCTION public.reorder_option_locations(p_option_id uuid, p_ol_ids uuid[], p_time_periods jsonb) FROM PUBLIC;
GRANT ALL ON FUNCTION public.reorder_option_locations(p_option_id uuid, p_ol_ids uuid[], p_time_periods jsonb) TO service_role;

REVOKE ALL ON FUNCTION public.reorder_trip_days(p_trip_id uuid, p_day_ids uuid[]) FROM PUBLIC;
GRANT ALL ON FUNCTION public.reorder_trip_days(p_trip_id uuid, p_day_ids uuid[]) TO service_role;

REVOKE ALL ON FUNCTION public.reserve_google_usage(p_user_id uuid, p_endpoint text, p_user_cap integer, p_global_cap integer, p_amount integer) FROM PUBLIC;
GRANT ALL ON FUNCTION public.reserve_google_usage(p_user_id uuid, p_endpoint text, p_user_cap integer, p_global_cap integer, p_amount integer) TO service_role;

REVOKE ALL ON FUNCTION public.set_updated_at() FROM PUBLIC;
GRANT ALL ON FUNCTION public.set_updated_at() TO service_role;

REVOKE ALL ON FUNCTION public.shift_day_dates(p_trip_id uuid, p_offset_days integer) FROM PUBLIC;
GRANT ALL ON FUNCTION public.shift_day_dates(p_trip_id uuid, p_offset_days integer) TO service_role;

GRANT ALL ON TABLE public.trip_days TO service_role;

REVOKE ALL ON FUNCTION public.update_day_with_option_check(p_day_id uuid, p_trip_id uuid, p_date date, p_set_date boolean, p_sort_order integer, p_set_sort_order boolean, p_active_option_id uuid, p_set_active_option boolean) FROM PUBLIC;
GRANT ALL ON FUNCTION public.update_day_with_option_check(p_day_id uuid, p_trip_id uuid, p_date date, p_set_date boolean, p_sort_order integer, p_set_sort_order boolean, p_active_option_id uuid, p_set_active_option boolean) TO service_role;

GRANT ALL ON TABLE public.day_options TO service_role;

REVOKE ALL ON FUNCTION public.update_option_with_conflict_check(p_option_id uuid, p_day_id uuid, p_option_index integer, p_set_option_index boolean, p_starting_city character varying, p_set_starting_city boolean, p_ending_city character varying, p_set_ending_city boolean, p_created_by character varying, p_set_created_by boolean) FROM PUBLIC;
GRANT ALL ON FUNCTION public.update_option_with_conflict_check(p_option_id uuid, p_day_id uuid, p_option_index integer, p_set_option_index boolean, p_starting_city character varying, p_set_starting_city boolean, p_ending_city character varying, p_set_ending_city boolean, p_created_by character varying, p_set_created_by boolean) TO service_role;

REVOKE ALL ON FUNCTION public.update_route_with_stops(p_route_id uuid, p_option_id uuid, p_transport_mode text, p_label text, p_option_location_ids uuid[]) FROM PUBLIC;
GRANT ALL ON FUNCTION public.update_route_with_stops(p_route_id uuid, p_option_id uuid, p_transport_mode text, p_label text, p_option_location_ids uuid[]) TO service_role;

REVOKE ALL ON FUNCTION public.upsert_location_booking(p_user_id uuid, p_location_id uuid, p_trip_id uuid, p_status character varying, p_booking_time time without time zone, p_party_size integer, p_party_members jsonb, p_booked_by_member_id uuid, p_booked_by_name text, p_confirmation_code character varying, p_booking_url text, p_notes text, p_price_amount numeric, p_price_currency character varying, p_booking_date_start date, p_booking_date_end date, p_clear_fields text[]) FROM PUBLIC;
GRANT ALL ON FUNCTION public.upsert_location_booking(p_user_id uuid, p_location_id uuid, p_trip_id uuid, p_status character varying, p_booking_time time without time zone, p_party_size integer, p_party_members jsonb, p_booked_by_member_id uuid, p_booked_by_name text, p_confirmation_code character varying, p_booking_url text, p_notes text, p_price_amount numeric, p_price_currency character varying, p_booking_date_start date, p_booking_date_end date, p_clear_fields text[]) TO service_role;

REVOKE ALL ON FUNCTION public.verify_member_access(p_trip_id uuid, p_user_id uuid, p_min_role text, p_day_id uuid, p_option_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.verify_member_access(p_trip_id uuid, p_user_id uuid, p_min_role text, p_day_id uuid, p_option_id uuid) TO service_role;

REVOKE ALL ON FUNCTION public.verify_resource_chain(p_trip_id uuid, p_user_id uuid, p_day_id uuid, p_option_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.verify_resource_chain(p_trip_id uuid, p_user_id uuid, p_day_id uuid, p_option_id uuid) TO service_role;

GRANT ALL ON TABLE public.google_api_usage TO service_role;

GRANT ALL ON TABLE public.location_bookings TO service_role;

GRANT ALL ON TABLE public.locations TO service_role;

GRANT ALL ON TABLE public.option_routes TO service_role;

GRANT ALL ON TABLE public.place_detail_cache TO service_role;

GRANT ALL ON TABLE public.place_photos TO service_role;

GRANT ALL ON TABLE public.route_segments TO service_role;

GRANT ALL ON TABLE public.route_stops TO service_role;

GRANT ALL ON TABLE public.trip_invitations TO service_role;

GRANT ALL ON TABLE public.trip_members TO service_role;

GRANT ALL ON TABLE public.trip_shares TO service_role;

GRANT ALL ON TABLE public.trips TO service_role;

ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON SEQUENCES TO postgres;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON SEQUENCES TO service_role;

ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public GRANT ALL ON SEQUENCES TO postgres;
ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public GRANT ALL ON SEQUENCES TO anon;
ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public GRANT ALL ON SEQUENCES TO authenticated;
ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public GRANT ALL ON SEQUENCES TO service_role;

ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON FUNCTIONS TO postgres;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON FUNCTIONS TO service_role;

ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public GRANT ALL ON FUNCTIONS TO postgres;
ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public GRANT ALL ON FUNCTIONS TO anon;
ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public GRANT ALL ON FUNCTIONS TO authenticated;
ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public GRANT ALL ON FUNCTIONS TO service_role;

ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON TABLES TO postgres;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON TABLES TO service_role;

ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public GRANT ALL ON TABLES TO postgres;
ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public GRANT ALL ON TABLES TO anon;
ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public GRANT ALL ON TABLES TO authenticated;
ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public GRANT ALL ON TABLES TO service_role;
