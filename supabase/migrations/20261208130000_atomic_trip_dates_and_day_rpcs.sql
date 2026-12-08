-- ============================================================================
-- Migration: atomic trip-date change + atomic day creation/generation (audit A2)
--
-- Before: the client changed trip dates with several independent calls
-- (POST /days/reconcile, then PATCH /trips/{id}); a failure in between left days
-- deleted/shifted under the old dates, and "empty day" was judged by the client
-- from a possibly stale tree. generate/create-day inserted days and then their
-- main option in a Python loop (non-atomic, N+1).
--
-- New functions (all SECURITY INVOKER, called only by the backend as service_role;
-- membership is verified INSIDE each function via verify_member_access, so the
-- endpoint needs no separate access round-trip):
--
--   change_trip_dates(...)            owner only; one transaction
--   generate_trip_days(trip, user)    editor+; idempotent
--   create_day_with_main_option(...)  editor+
--   generate_missing_trip_days(...)   internal helper (no access check; callers hold
--                                     the trip lock and have verified access)
--
-- Lock order everywhere: trips row -> trip_days rows -> day_options rows.
-- Error contract: RAISE EXCEPTION '<CODE>' (message); ids go in DETAIL.
--   ACCESS_DENIED, TRIP_NOT_FOUND, INVALID_RANGE, INVALID_MODE, TRIP_DATES_CONFLICT,
--   RECONCILE_REQUIRED (DETAIL = comma separated non-empty out-of-range day ids),
--   RECONCILE_STALE, DATES_REQUIRED (generate_trip_days only).
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Internal helper: insert the missing days for [p_start, p_end] together with
--    their main option (option_index = 1) in ONE statement. Idempotent: dates that
--    already have a day are skipped. Appends sort_order after the current max; the
--    caller re-sorts with reorder_days_by_date.
--    Caller must hold the trips row lock and have verified access.
--    Range is capped (731 days) so a typo'd end date cannot create millions of rows.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.generate_missing_trip_days(
    p_trip_id uuid,
    p_start   date,
    p_end     date
)
RETURNS integer
LANGUAGE plpgsql
SET search_path = public, pg_temp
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

REVOKE ALL ON FUNCTION public.generate_missing_trip_days(uuid, date, date)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.generate_missing_trip_days(uuid, date, date)
    TO service_role;

-- ----------------------------------------------------------------------------
-- 2. change_trip_dates
--
-- Parameters
--   p_expected_start/_end  what the client currently shows (compare-and-swap).
--                          NULL is a real value ("trip has no date"). Ignored when
--                          p_check_expected = false.
--   p_new_start/_end       requested dates (NULL clears). Ignored per side when
--                          p_set_start / p_set_end = false (the stored value is kept).
--   p_mode                 'auto'    delete EMPTY out-of-range days; RAISE
--                                    RECONCILE_REQUIRED if any out-of-range day has stops.
--                          'shift'   first shift every dated day by p_offset_days
--                                    (default new_start - expected_start), then clear the
--                                    date of any still-out-of-range day that has stops and
--                                    delete the empty ones.
--                          'per_day' p_delete_day_ids U p_keep_day_ids must equal the set of
--                                    non-empty out-of-range days (disjoint), else
--                                    RECONCILE_STALE. Deleted / date-cleared accordingly;
--                                    empty out-of-range days are deleted.
--   p_generate_missing     create missing days (+ main option) for the new range.
--   p_check_expected       false = skip compare-and-swap. Used by PATCH /trips/{id},
--                          whose clients do not send expected values. Everything else
--                          (owner check, orphan handling, locking) still applies.
--   p_trip_name            optional rename, written in the same transaction (NULL = keep).
--
-- Null-date rules (kept from the previous PATCH behaviour: dates are independent and
-- nullable): a day range exists only when BOTH effective new dates are non-NULL. If
-- either is NULL, no day is deleted, shifted-out or cleared (clearing a trip's dates never
-- silently destroys the itinerary); days keep their own dates. A reversed range (start >
-- end) is INVALID_RANGE. p_generate_missing needs a full range, else INVALID_RANGE.
--
-- Idempotent replay: if the stored dates already equal the effective new dates the
-- function returns status 'unchanged' (only applying p_trip_name if given) BEFORE the
-- CAS check, so a retried request whose first attempt committed succeeds.
--
-- Returns jsonb: {"status": "applied"|"unchanged",
--                 "trip": {"trip_id","trip_name","start_date","end_date"}}
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.change_trip_dates(
    p_trip_id          uuid,
    p_user_id          uuid,
    p_expected_start   date,
    p_expected_end     date,
    p_new_start        date,
    p_new_end          date,
    p_mode             text    DEFAULT 'auto',
    p_offset_days      integer DEFAULT NULL,
    p_delete_day_ids   uuid[]  DEFAULT '{}',
    p_keep_day_ids     uuid[]  DEFAULT '{}',
    p_generate_missing boolean DEFAULT false,
    p_check_expected   boolean DEFAULT true,
    p_set_start        boolean DEFAULT true,
    p_set_end          boolean DEFAULT true,
    p_trip_name        text    DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = public, pg_temp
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
    -- (1) owner check (single membership lookup; no separate round-trip needed)
    IF public.verify_member_access(p_trip_id, p_user_id, 'owner') IS NULL THEN
        RAISE EXCEPTION 'ACCESS_DENIED';
    END IF;

    IF p_mode IS NULL OR p_mode NOT IN ('auto', 'shift', 'per_day') THEN
        RAISE EXCEPTION 'INVALID_MODE';
    END IF;
    v_delete := COALESCE(p_delete_day_ids, '{}');
    v_keep   := COALESCE(p_keep_day_ids, '{}');

    -- (3) lock the trip row first (single lock order: trips -> trip_days -> day_options)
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

    -- (2) validate range
    IF v_new_start IS NOT NULL AND v_new_end IS NOT NULL AND v_new_start > v_new_end THEN
        RAISE EXCEPTION 'INVALID_RANGE';
    END IF;
    IF p_generate_missing AND (v_new_start IS NULL OR v_new_end IS NULL) THEN
        RAISE EXCEPTION 'INVALID_RANGE';
    END IF;

    -- (4) idempotent replay: dates already as requested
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

    -- (5) compare-and-swap on the dates the client's decision was based on
    IF p_check_expected
       AND (v_trip_start IS DISTINCT FROM p_expected_start
            OR v_trip_end IS DISTINCT FROM p_expected_end) THEN
        RAISE EXCEPTION 'TRIP_DATES_CONFLICT';
    END IF;

    -- (6) lock the trip's days (deterministic order)
    PERFORM 1
       FROM trip_days td
      WHERE td.trip_id = p_trip_id
      ORDER BY td.day_id
        FOR UPDATE;

    -- (7) shift mode: move every dated day first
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

    -- (8) out-of-range days, judged here under lock (never trusted from the client)
    IF v_new_start IS NOT NULL AND v_new_end IS NOT NULL THEN
        SELECT COALESCE(array_agg(td.day_id ORDER BY td.day_id), '{}'::uuid[])
          INTO v_orphans
          FROM trip_days td
         WHERE td.trip_id = p_trip_id
           AND td.date IS NOT NULL
           AND (td.date < v_new_start OR td.date > v_new_end);

        IF cardinality(v_orphans) > 0 THEN
            -- Lock their options: a concurrent INSERT into option_locations takes
            -- FOR KEY SHARE on the option row, so it waits for us and cannot sneak a
            -- stop into a day we are about to delete.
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

    -- (9) reconcile
    IF p_mode = 'auto' THEN
        IF cardinality(v_non_empty) > 0 THEN
            RAISE EXCEPTION 'RECONCILE_REQUIRED'
                USING DETAIL = array_to_string(v_non_empty, ',');
        END IF;
        v_delete := '{}';   -- id lists are only meaningful in per_day mode
        v_clear  := '{}';
    ELSIF p_mode = 'per_day' THEN
        -- delete U keep must equal non_empty, and delete / keep must be disjoint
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
    ELSE -- shift: remaining non-empty out-of-range days become "date pending"
        v_delete := '{}';
        v_clear  := v_non_empty;
    END IF;

    -- delete: chosen days (per_day) + every EMPTY out-of-range day (all modes)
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

    -- (10) write the trip
    UPDATE trips
       SET start_date  = v_new_start,
           end_date    = v_new_end,
           trip_name   = COALESCE(p_trip_name, trip_name),
           modified_at = now()
     WHERE trip_id = p_trip_id
    RETURNING trip_name INTO v_name;

    -- (11) optional day generation for the new range
    IF p_generate_missing THEN
        PERFORM public.generate_missing_trip_days(p_trip_id, v_new_start, v_new_end);
    END IF;

    -- (12) keep days sorted by date (dateless last)
    PERFORM public.reorder_days_by_date(p_trip_id);

    -- (13)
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

REVOKE ALL ON FUNCTION public.change_trip_dates(
    uuid, uuid, date, date, date, date, text, integer, uuid[], uuid[],
    boolean, boolean, boolean, boolean, text
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.change_trip_dates(
    uuid, uuid, date, date, date, date, text, integer, uuid[], uuid[],
    boolean, boolean, boolean, boolean, text
) TO service_role;

-- ----------------------------------------------------------------------------
-- 3. generate_trip_days: atomic + idempotent replacement for the Python loop
--    Returns jsonb array of all the trip's days ordered by sort_order, each with
--    day_id, trip_id, date, sort_order, created_at, active_option_id.
--    (The previous Python code never set active_option_id; neither does this.)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.generate_trip_days(
    p_trip_id uuid,
    p_user_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = public, pg_temp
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

    -- same cleanup as before generating: empty dateless leftovers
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

REVOKE ALL ON FUNCTION public.generate_trip_days(uuid, uuid)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.generate_trip_days(uuid, uuid) TO service_role;

-- ----------------------------------------------------------------------------
-- 4. create_day_with_main_option: day + its main option in one transaction.
--    The trip row lock serialises concurrent appends so sort_order stays gap/dup free.
--    Returns the day as jsonb (same keys as generate_trip_days elements).
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.create_day_with_main_option(
    p_trip_id uuid,
    p_user_id uuid,
    p_date    date DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = public, pg_temp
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

REVOKE ALL ON FUNCTION public.create_day_with_main_option(uuid, uuid, date)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_day_with_main_option(uuid, uuid, date)
    TO service_role;

-- PostgREST caches function signatures; reload so the new/changed RPCs are callable immediately.
NOTIFY pgrst, 'reload schema';

-- Perf: ON DELETE SET NULL on trip_days.active_option_id had no supporting index, so every
-- day_options row removed (change_trip_dates deleting N days) seq-scanned trip_days.
-- Measured on the throwaway cluster (100k trip_days rows): deleting 698 days took 2.76 s without
-- it and 12 ms with it.
CREATE INDEX IF NOT EXISTS idx_trip_days_active_option_id
    ON trip_days (active_option_id) WHERE active_option_id IS NOT NULL;
