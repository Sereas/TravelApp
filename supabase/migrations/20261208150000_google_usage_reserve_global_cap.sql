-- ============================================================================
-- Migration: reserve_google_usage — reserve-before-spend quota with a
-- project-wide daily ceiling (audit finding A4).
--
-- Why: bump_google_usage increments first and answers afterwards, a rejected
-- request still consumed a unit, and there was no ceiling across users.
-- reserve_google_usage checks BOTH the per-user cap and the project-wide cap
-- while holding row locks and only then increments both, so a refused
-- reservation consumes nothing.
--
-- Return value: 'ok' | 'user_cap' | 'global_cap'.
--
-- Cap semantics (match the existing per-user convention, where cap 0 blocked
-- everything): a cap that is NULL or <= 0 means "blocked" (fail closed) —
-- never "unlimited". `p_amount` must be >= 1.
--
-- Project-wide counter: a sentinel row with user_id
-- '00000000-0000-0000-0000-000000000000' per (date, endpoint).
-- google_api_usage.user_id has no foreign key (see 20260416000000), so the
-- sentinel is legal. Dashboards that SUM(count) per endpoint must exclude it
-- or they double-count.
--
-- Locking: rows are created with INSERT .. ON CONFLICT DO NOTHING and then
-- locked FOR UPDATE in a fixed order (user row, then project row), so
-- concurrent reservations serialise on the project row and cannot deadlock.
-- bump_google_usage is left in place (not dropped).
-- ============================================================================

CREATE OR REPLACE FUNCTION reserve_google_usage(
    p_user_id uuid,
    p_endpoint text,
    p_user_cap integer,
    p_global_cap integer,
    p_amount integer DEFAULT 1
) RETURNS text
LANGUAGE plpgsql
SET search_path = public, pg_temp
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

    -- NULL / <= 0 cap == blocked. Decide before touching any row.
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

    -- Fixed lock order: user row first, project row second.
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

COMMENT ON FUNCTION reserve_google_usage(uuid, text, integer, integer, integer) IS
    'Reserve p_amount billable Google calls BEFORE spending: checks the per-user and the project-wide (sentinel user_id 0000...) daily caps under row locks and increments both only if both allow it. Returns ok | user_cap | global_cap. A NULL or <= 0 cap blocks. Used by backend/app/core/google_guard.py::reserve_google_quota.';

-- Invoker function: the backend (service_role) needs table privileges.
GRANT SELECT, INSERT, UPDATE ON TABLE google_api_usage TO service_role;

REVOKE ALL ON FUNCTION reserve_google_usage(uuid, text, integer, integer, integer)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION reserve_google_usage(uuid, text, integer, integer, integer)
    TO service_role;

-- PostgREST caches function signatures; reload so the new/changed RPCs are callable immediately.
NOTIFY pgrst, 'reload schema';
