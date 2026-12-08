-- ============================================================================
-- A3 / H2: route revision + compare-and-swap persist; dedupe in cache upsert.
--
-- A3: route calculation reads the route + stops, waits on Google, then writes
--     the result. If an editor changed the stops or the transport mode in the
--     meantime, the stale result used to overwrite the newer plan. We add
--     option_routes.revision, bump it on every input change, and make
--     persist_route_segments refuse to write when the revision it was given
--     is no longer current.
-- H2: the same leg can occur twice in one route; the batch upsert then failed
--     with "ON CONFLICT DO UPDATE command cannot affect row a second time".
--     Duplicate cache_keys in one batch are now collapsed (last one wins).
--
-- Not executed anywhere yet (database paused) - desk-checked only.
-- ============================================================================

-- 1. Revision column ---------------------------------------------------------
ALTER TABLE option_routes
  ADD COLUMN IF NOT EXISTS revision bigint NOT NULL DEFAULT 0;

-- 2. Bump revision when the stops change -------------------------------------
-- Statement-level AFTER triggers with transition tables: one UPDATE per
-- statement, not per row. A trigger with transition tables can only be defined
-- for ONE event, hence three triggers and three functions (the transition
-- table names differ per event, so the bodies cannot be shared).
--
-- Coverage of cascades: when an option_location (or the option / route itself)
-- is deleted, the FK ON DELETE CASCADE deletes route_stops rows through an
-- internal DELETE statement; AFTER statement triggers fire for that statement
-- too, with the deleted rows in the transition table. So removing a stop via
-- the cascade bumps the revision of every affected route. When the whole
-- option_routes row is being deleted the parent row is already gone and the
-- UPDATE below simply matches zero rows.
--
-- Recursion: the UPDATE below touches option_routes only. It does not write
-- route_stops, so these triggers cannot re-fire. It does fire the BEFORE
-- UPDATE trigger on option_routes (section 3), which only bumps when
-- transport_mode changes - it does not here - so there is no loop either.
--
-- Locking: the bump takes a row lock on option_routes AFTER route_stops rows
-- were written. persist_route_segments locks option_routes first and never
-- touches route_stops, so the two cannot deadlock each other (no cycle).
-- Two stop mutators of the same route can only avoid a deadlock if they take
-- locks in the SAME order. The bump (this trigger) takes option_routes AFTER the
-- route_stops rows, so a mutator that locked option_routes first and the stops
-- second (update_route_with_stops) cycles with one that deleted stops first
-- (remove_location_from_option / delete_location_cascade as they were before
-- 20261208170000). The agreed order is: option_routes row (FOR UPDATE, ORDER BY
-- route_id) -> route_segments -> route_stops; 20261208170000 makes those two
-- functions follow it. Cascades that remove stops indirectly (deleting days,
-- options or locations through plain DELETEs) still lock stops first.

CREATE OR REPLACE FUNCTION bump_route_revision_after_stop_insert()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  UPDATE option_routes
  SET revision = revision + 1
  WHERE route_id IN (SELECT DISTINCT route_id FROM new_rows);
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION bump_route_revision_after_stop_delete()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  UPDATE option_routes
  SET revision = revision + 1
  WHERE route_id IN (SELECT DISTINCT route_id FROM old_rows);
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION bump_route_revision_after_stop_update()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  -- Both sides: route_id is part of the key and could in principle change.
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

DROP TRIGGER IF EXISTS trg_route_stops_revision_ins ON route_stops;
CREATE TRIGGER trg_route_stops_revision_ins
  AFTER INSERT ON route_stops
  REFERENCING NEW TABLE AS new_rows
  FOR EACH STATEMENT
  EXECUTE FUNCTION bump_route_revision_after_stop_insert();

DROP TRIGGER IF EXISTS trg_route_stops_revision_upd ON route_stops;
CREATE TRIGGER trg_route_stops_revision_upd
  AFTER UPDATE ON route_stops
  REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows
  FOR EACH STATEMENT
  EXECUTE FUNCTION bump_route_revision_after_stop_update();

DROP TRIGGER IF EXISTS trg_route_stops_revision_del ON route_stops;
CREATE TRIGGER trg_route_stops_revision_del
  AFTER DELETE ON route_stops
  REFERENCING OLD TABLE AS old_rows
  FOR EACH STATEMENT
  EXECUTE FUNCTION bump_route_revision_after_stop_delete();

-- 3. Bump revision when the transport mode changes ---------------------------
-- BEFORE UPDATE OF transport_mode: only fires when the column is in the SET
-- list. persist_route_segments updates duration/distance only, so it never
-- bumps the revision it just verified. A no-op "SET transport_mode = <same>"
-- (update_route_with_stops does COALESCE(p, transport_mode)) is filtered by
-- the IS DISTINCT FROM check.
CREATE OR REPLACE FUNCTION bump_route_revision_on_mode_change()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.transport_mode IS DISTINCT FROM OLD.transport_mode THEN
    NEW.revision := OLD.revision + 1;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_option_routes_revision_mode ON option_routes;
CREATE TRIGGER trg_option_routes_revision_mode
  BEFORE UPDATE OF transport_mode ON option_routes
  FOR EACH ROW
  EXECUTE FUNCTION bump_route_revision_on_mode_change();

-- 4. persist_route_segments: compare-and-swap on revision --------------------
-- Return type changes (void -> boolean) and a parameter is added, so the old
-- 4-arg function is dropped explicitly.
DROP FUNCTION IF EXISTS persist_route_segments(uuid, jsonb, integer, integer);

CREATE OR REPLACE FUNCTION persist_route_segments(
  p_route_id          uuid,
  p_segment_rows      jsonb,
  p_total_duration    integer,
  p_total_distance    integer,
  p_expected_revision bigint
)
RETURNS boolean
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_revision bigint;
BEGIN
  -- Lock the route row so a concurrent stop/mode change (which bumps the
  -- revision on this same row) either committed before we read, or waits
  -- until we finish.
  SELECT revision INTO v_revision
  FROM option_routes
  WHERE route_id = p_route_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'ROUTE_NOT_FOUND' USING ERRCODE = 'P0002';
  END IF;

  IF v_revision IS DISTINCT FROM p_expected_revision THEN
    -- Inputs changed while the result was being computed: drop it.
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

  -- Totals only: does not touch transport_mode, so the mode trigger stays quiet.
  UPDATE option_routes
  SET
    duration_seconds = p_total_duration,
    distance_meters  = p_total_distance
  WHERE route_id = p_route_id;

  RETURN true;
END;
$$;

-- 5. batch_upsert_segment_cache: collapse duplicate cache_keys ---------------
-- Same signature and return type. DISTINCT ON (cache_key) ordered by the
-- element position DESC keeps the LAST occurrence of each key.
CREATE OR REPLACE FUNCTION batch_upsert_segment_cache(p_rows jsonb)
RETURNS SETOF segment_cache
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  RETURN QUERY
  WITH dedup AS (
    SELECT DISTINCT ON (e.elem->>'cache_key') e.elem AS r
    FROM jsonb_array_elements(p_rows) WITH ORDINALITY AS e(elem, ord)
    ORDER BY e.elem->>'cache_key', e.ord DESC
  )
  INSERT INTO segment_cache (
    cache_key,
    transport_mode,
    origin_place_id,
    destination_place_id,
    origin_lat,
    origin_lng,
    destination_lat,
    destination_lng,
    distance_meters,
    duration_seconds,
    encoded_polyline,
    provider,
    raw_provider_response,
    status,
    error_message,
    error_type,
    error_code,
    provider_http_status,
    input_fingerprint,
    last_attempt_at,
    next_retry_at,
    cache_expires_at,
    retry_count,
    calculated_at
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

-- 6. Grants -------------------------------------------------------------------
REVOKE ALL ON FUNCTION persist_route_segments(uuid, jsonb, integer, integer, bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION persist_route_segments(uuid, jsonb, integer, integer, bigint) TO service_role;

REVOKE ALL ON FUNCTION batch_upsert_segment_cache(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION batch_upsert_segment_cache(jsonb) TO service_role;

REVOKE ALL ON FUNCTION bump_route_revision_after_stop_insert() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION bump_route_revision_after_stop_insert() TO service_role;

REVOKE ALL ON FUNCTION bump_route_revision_after_stop_delete() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION bump_route_revision_after_stop_delete() TO service_role;

REVOKE ALL ON FUNCTION bump_route_revision_after_stop_update() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION bump_route_revision_after_stop_update() TO service_role;

REVOKE ALL ON FUNCTION bump_route_revision_on_mode_change() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION bump_route_revision_on_mode_change() TO service_role;

-- PostgREST caches function signatures; reload so the new/changed RPCs are callable immediately.
NOTIFY pgrst, 'reload schema';
