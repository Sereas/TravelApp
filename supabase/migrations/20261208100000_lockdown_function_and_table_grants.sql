-- S1: lock down every function and table in public to service_role only.
--
-- Why: Postgres grants EXECUTE to PUBLIC on every new function, and earlier migrations
-- rarely revoked it, so nearly every function in public was callable by anon and
-- authenticated through PostgREST (the anon key ships in the frontend bundle). Many were
-- SECURITY DEFINER with no caller check. `authenticated` also kept GRANT ALL on most
-- tables. The backend uses the service-role key exclusively and nothing in frontend/src
-- calls supabase.rpc() or the table API, so anon/authenticated need no grants in public.
--
-- Idempotent: every statement is safe to re-run.
-- Order: (a) functions, (b) tables/sequences, (c) default privileges,
--        (d) SECURITY DEFINER -> INVOKER, (e) assertion.

-- (a) Functions: nobody but service_role may EXECUTE anything in public.
--     Loops over every function/procedure/aggregate (not extension-owned) so overloads
--     and objects created outside migrations are covered too.
DO $lockdown_functions$
DECLARE
    r record;
BEGIN
    FOR r IN
        SELECT p.oid::regprocedure AS sig
        FROM pg_proc p
        JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public'
          AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e')
    LOOP
        EXECUTE format('REVOKE ALL ON ROUTINE %s FROM PUBLIC, anon, authenticated', r.sig);
        EXECUTE format('GRANT EXECUTE ON ROUTINE %s TO service_role', r.sig);
    END LOOP;
END
$lockdown_functions$;

-- (a2) search_path: pin it on every function that has none (older functions, e.g. the
--      get_itinerary_tree overloads re-created without SET). Neutral for INVOKER functions
--      that use unqualified public tables. A function we do not own is skipped with a WARNING.
DO $pin_search_path$
DECLARE
    r record;
BEGIN
    FOR r IN
        SELECT p.oid::regprocedure AS sig
        FROM pg_proc p
        JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public'
          AND p.prokind IN ('f', 'p', 'w')
          AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e')
          AND NOT EXISTS (SELECT 1 FROM unnest(COALESCE(p.proconfig, '{}')) c WHERE c LIKE 'search_path=%')
    LOOP
        BEGIN
            EXECUTE format('ALTER ROUTINE %s SET search_path = public, pg_temp', r.sig);
        EXCEPTION WHEN insufficient_privilege THEN
            RAISE WARNING 'search_path not pinned on %: %', r.sig, SQLERRM;
        END;
    END LOOP;
END
$pin_search_path$;

-- (b) Tables and sequences: the backend uses service_role only; the browser never
--     talks to PostgREST tables. RLS stays enabled and no policy is dropped.
REVOKE ALL ON ALL TABLES    IN SCHEMA public FROM anon, authenticated;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM anon, authenticated;
GRANT ALL ON ALL TABLES    IN SCHEMA public TO service_role;
GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO service_role;

-- (c) Default privileges for objects created in the future by the migration role.
--     The GLOBAL form (no IN SCHEMA) is required to remove the built-in
--     "EXECUTE to PUBLIC on new functions" default; a per-schema entry cannot.
--     As in 20260401100000_restrict_anon_rpc_grants.sql, altering defaults for roles
--     we are not a member of (supabase_admin) can be refused on managed Supabase, so each
--     statement is attempted separately and a refusal is a WARNING, not a failure.
--     The final ACL sweep + assertion (20261208990000) is the enforcement backstop.
DO $default_privileges$
DECLARE
    v_role text;
BEGIN
    FOREACH v_role IN ARRAY ARRAY['postgres', 'supabase_admin'] LOOP
        BEGIN
            EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC', v_role);
            EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM anon, authenticated', v_role);
            EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public REVOKE ALL ON TABLES FROM anon, authenticated', v_role);
            EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public REVOKE ALL ON SEQUENCES FROM anon, authenticated', v_role);
        EXCEPTION
            WHEN insufficient_privilege OR undefined_object THEN
                RAISE WARNING 'default privileges for role % not changed: %', v_role, SQLERRM;
        END;
    END LOOP;
END
$default_privileges$;

-- (d) Defense in depth: no SECURITY DEFINER function may remain in public.
--     Safe because service_role has BYPASSRLS and full table grants after (b); the
--     assertion below verifies BYPASSRLS. Reviewed bodies (schema.sql + migrations):
--     none of the definer functions reads auth.*, storage.*, vault.* or extension
--     functions at call time, so nothing is excluded. If one ever must stay definer,
--     add its name to the exclusion list here AND in 20261208990000_final_acl_sweep.sql.
DO $to_invoker$
DECLARE
    r record;
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role' AND rolbypassrls) THEN
        RAISE EXCEPTION 'service_role lacks BYPASSRLS; refusing to convert functions to SECURITY INVOKER';
    END IF;

    FOR r IN
        SELECT p.oid::regprocedure AS sig
        FROM pg_proc p
        JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public'
          AND p.prosecdef
          AND p.prokind IN ('f', 'p', 'w')
          AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e')
    LOOP
        EXECUTE format('ALTER ROUTINE %s SECURITY INVOKER', r.sig);
    END LOOP;
END
$to_invoker$;

-- (e) Post-condition: abort the migration if anything is still reachable.
DO $assert_locked_down$
DECLARE
    v_fn      text;
    v_tbl     text;
    v_seq     text;
    v_definer text;
    v_nopath  text;
BEGIN
    SELECT string_agg(p.oid::regprocedure::text || ' -> ' || ro.rolname, ', ')
      INTO v_fn
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    CROSS JOIN (SELECT rolname FROM pg_roles WHERE rolname IN ('anon', 'authenticated')) ro
    WHERE n.nspname = 'public'
      AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e')
      AND has_function_privilege(ro.rolname, p.oid, 'EXECUTE');

    SELECT string_agg(c.oid::regclass::text || ' -> ' || ro.rolname, ', ')
      INTO v_tbl
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    CROSS JOIN (SELECT rolname FROM pg_roles WHERE rolname IN ('anon', 'authenticated')) ro
    WHERE n.nspname = 'public'
      AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
      AND (   has_any_column_privilege(ro.rolname, c.oid, 'SELECT')
           OR has_any_column_privilege(ro.rolname, c.oid, 'INSERT')
           OR has_any_column_privilege(ro.rolname, c.oid, 'UPDATE')
           OR has_any_column_privilege(ro.rolname, c.oid, 'REFERENCES')
           OR has_table_privilege(ro.rolname, c.oid, 'DELETE')
           OR has_table_privilege(ro.rolname, c.oid, 'TRUNCATE')
           OR has_table_privilege(ro.rolname, c.oid, 'TRIGGER'));

    SELECT string_agg(c.oid::regclass::text || ' -> ' || ro.rolname, ', ')
      INTO v_seq
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    CROSS JOIN (SELECT rolname FROM pg_roles WHERE rolname IN ('anon', 'authenticated')) ro
    WHERE n.nspname = 'public'
      AND c.relkind = 'S'
      AND (   has_sequence_privilege(ro.rolname, c.oid, 'USAGE')
           OR has_sequence_privilege(ro.rolname, c.oid, 'SELECT')
           OR has_sequence_privilege(ro.rolname, c.oid, 'UPDATE'));

    SELECT string_agg(p.oid::regprocedure::text, ', ')
      INTO v_definer
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.prosecdef
      AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e');

    SELECT string_agg(p.oid::regprocedure::text, ', ')
      INTO v_nopath
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.prokind IN ('f', 'p', 'w')
      AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e')
      AND NOT EXISTS (SELECT 1 FROM unnest(COALESCE(p.proconfig, '{}')) c WHERE c LIKE 'search_path=%');

    IF v_fn IS NOT NULL OR v_tbl IS NOT NULL OR v_seq IS NOT NULL OR v_definer IS NOT NULL OR v_nopath IS NOT NULL THEN
        RAISE EXCEPTION E'ACL lockdown incomplete.\nfunctions reachable by anon/authenticated: %\ntables with anon/authenticated privileges: %\nsequences with anon/authenticated privileges: %\nSECURITY DEFINER functions remaining: %\nfunctions without search_path: %',
            COALESCE(v_fn, '-'), COALESCE(v_tbl, '-'), COALESCE(v_seq, '-'), COALESCE(v_definer, '-'), COALESCE(v_nopath, '-');
    END IF;
END
$assert_locked_down$;
