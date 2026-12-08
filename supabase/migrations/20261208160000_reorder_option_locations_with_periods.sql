-- ============================================================================
-- Migration: reorder_option_locations also writes time_period (audit U1, contract C4)
--
-- Moving a stop into another time period must change sort_order AND time_period
-- together, in one statement. New optional argument p_time_periods is a jsonb object
-- {"<option_locations.id>": "morning|afternoon|evening|night"}; NULL = order only
-- (identical to the previous behaviour).
--
-- The old 2-argument signature is dropped so PostgREST has no overload ambiguity
-- (a call with only p_option_id/p_ol_ids resolves to the new function via the DEFAULT).
-- Now SECURITY INVOKER (service_role only); the backend verifies access beforehand.
--
-- Validation (defence in depth, the API validates too):
--   INVALID_TIME_PERIOD            map is not an object, or a value is not an allowed period
--   OPTION_LOCATION_NOT_IN_OPTION  a key is not an option_locations row of p_option_id
-- ============================================================================

DROP FUNCTION IF EXISTS public.reorder_option_locations(uuid, uuid[]);

CREATE FUNCTION public.reorder_option_locations(
    p_option_id    uuid,
    p_ol_ids       uuid[],
    p_time_periods jsonb DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SET search_path = public, pg_temp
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

REVOKE ALL ON FUNCTION public.reorder_option_locations(uuid, uuid[], jsonb)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reorder_option_locations(uuid, uuid[], jsonb)
    TO service_role;

-- PostgREST caches function signatures; reload so the new/changed RPCs are callable immediately.
NOTIFY pgrst, 'reload schema';
