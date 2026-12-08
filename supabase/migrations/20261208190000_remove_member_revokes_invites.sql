-- M7: removing a member must also turn off the trip's invite links.
--
-- Before: DELETE /trips/{id}/members/{member} hard-deleted the trip_members row (three
-- separate round-trips) while the multi-use 7-day invite links stayed active, so a removed
-- editor could simply re-accept the same link and rejoin.
--
-- After: remove_trip_member(p_trip_id, p_user_id, p_member_id) does it in one transaction:
--   * ACCESS_DENIED             caller is not an editor/owner of p_trip_id
--   * MEMBER_NOT_FOUND          p_member_id is not a trip_members row of THIS trip
--   * OWNER_CANNOT_BE_REMOVED   target is the owner
--   * FORBIDDEN                 caller is an editor removing someone other than themselves
--   * otherwise: when the caller removes SOMEONE ELSE, every active invitation of the trip
--     (revoked_at IS NULL) gets revoked_at = now(), then the member row is deleted.
--     An editor leaving voluntarily (target user = caller) does NOT revoke the links.
--   Returns {"removed": true, "invites_revoked": <count>}.
-- Locking: the active invitation rows are locked (ORDER BY id) before the member row.
-- accept_invitation takes no row lock on the invitation (plain read, then INSERT into
-- trip_members), so the two never wait on each other in a cycle and cannot deadlock. A
-- racing accept is equivalent to one serial order: accept-then-remove (the new member
-- stays, the link is revoked) or remove-then-accept (INVITE_REVOKED).
-- SECURITY INVOKER; callable by service_role only (service_role has table grants + BYPASSRLS).

CREATE OR REPLACE FUNCTION public.remove_trip_member(
    p_trip_id   uuid,
    p_user_id   uuid,
    p_member_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
    v_role    text;
    v_target  record;
    v_revoked integer := 0;
BEGIN
    -- 1. Caller must be an editor/owner of the trip (NULL role => not a member).
    v_role := public.verify_member_access(p_trip_id, p_user_id, 'editor');
    IF v_role IS NULL THEN
        RAISE EXCEPTION 'ACCESS_DENIED';
    END IF;

    -- 2. Load the target (scoped to this trip, so a foreign member id looks like "not found").
    --    Plain read first: the invitation rows must be locked before the member row.
    SELECT m.id, m.user_id, m.role
    INTO v_target
    FROM trip_members m
    WHERE m.id = p_member_id
      AND m.trip_id = p_trip_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'MEMBER_NOT_FOUND';
    END IF;

    -- 3. Same rules as the previous Python handler, in the same order.
    IF v_target.role = 'owner' THEN
        RAISE EXCEPTION 'OWNER_CANNOT_BE_REMOVED';
    END IF;
    IF v_role <> 'owner' AND v_target.user_id <> p_user_id THEN
        RAISE EXCEPTION 'FORBIDDEN';
    END IF;

    -- 4. Someone else is being removed: turn off every active invite link of the trip.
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

    -- 5. Lock + delete the member row (re-checks trip scope; a concurrent removal => not found).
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

ALTER FUNCTION public.remove_trip_member(uuid, uuid, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.remove_trip_member(uuid, uuid, uuid)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.remove_trip_member(uuid, uuid, uuid) TO service_role;

-- PostgREST caches function signatures; reload so the new RPC is callable immediately.
NOTIFY pgrst, 'reload schema';
