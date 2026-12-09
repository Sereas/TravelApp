#!/usr/bin/env bash
# Post-deploy check of production: backend (Render) and frontend (Vercel).
# Read-only, no credentials. Usage: bash scripts/verify-production.sh [expected-commit-sha]
#
# Exit 0 when every check passes, 1 otherwise.

set -u

API="${API_URL:-https://travelapp-xgvf.onrender.com}"
WEB="${WEB_URL:-https://shtabtravel.vercel.app}"
EXPECTED_SHA="${1:-}"

fail=0
pass() { printf '  \033[0;32m✓\033[0m %s\n' "$1"; }
bad() { printf '  \033[0;31m✗\033[0m %s\n' "$1"; fail=1; }

code() { curl -s -o /dev/null -w '%{http_code}' --max-time 60 "$@"; }

expect() { # expect <label> <wanted-status> <curl args...>
  local label="$1" want="$2"; shift 2
  local got; got="$(code "$@")"
  if [ "$got" = "$want" ]; then pass "$label ($got)"; else bad "$label: expected $want, got $got"; fi
}

echo "Backend: $API"
# Render's starter plan can be cold; /health is retried before anything else is judged.
for _ in 1 2 3 4 5 6; do [ "$(code "$API/health")" = 200 ] && break; sleep 10; done
expect "liveness /health" 200 "$API/health"
# A sleeping database can miss /ready's 2s timeout on the first query; its result is cached 5s.
for _ in 1 2 3; do [ "$(code "$API/ready")" = 200 ] && break; sleep 6; done
expect "readiness /ready (database reachable)" 200 "$API/ready"
expect "API docs disabled (/docs)" 404 "$API/docs"
expect "OpenAPI schema disabled (/openapi.json)" 404 "$API/openapi.json"
# A route that exists only in the current release: unauthenticated -> 401, missing -> 404.
expect "current release routes present (POST /trips/{id}/dates)" 401 \
  -X POST "$API/api/v1/trips/00000000-0000-0000-0000-000000000000/dates"
expect "authenticated route rejects anonymous calls (GET /trips)" 401 "$API/api/v1/trips"

preflight="$(curl -s -o /dev/null -D - --max-time 30 -X OPTIONS "$API/api/v1/trips" \
  -H "Origin: https://evil.example" -H "Access-Control-Request-Method: GET")"
if [ -z "$preflight" ]; then
  bad "CORS preflight request failed"
elif printf '%s' "$preflight" | grep -qi '^access-control-allow-origin'; then
  bad "CORS allows a foreign origin"
else
  pass "CORS refuses foreign origins"
fi

echo "Frontend: $WEB"
expect "login page" 200 "$WEB/login"
headers="$(curl -s -D - -o /dev/null --max-time 30 "$WEB/login")"
for h in content-security-policy strict-transport-security x-content-type-options referrer-policy; do
  if printf '%s' "$headers" | grep -qi "^$h:"; then pass "header $h"; else bad "missing header $h"; fi
done

if [ -n "$EXPECTED_SHA" ] && ! command -v vercel >/dev/null 2>&1; then
  bad "vercel CLI not installed: cannot check the production commit"
elif [ -n "$EXPECTED_SHA" ]; then
  live_sha="$(vercel api "/v9/projects/shtab_travel?teamId=sereas-projects" 2>/dev/null \
    | python3 -c "import sys,json; print(json.load(sys.stdin)['targets']['production']['meta'].get('githubCommitSha',''))" 2>/dev/null)"
  case "$live_sha" in
    "$EXPECTED_SHA"*|"") [ -n "$live_sha" ] && pass "Vercel production is at ${live_sha:0:7}" || bad "could not read Vercel production commit" ;;
    *) bad "Vercel production is at ${live_sha:0:7}, expected ${EXPECTED_SHA:0:7}" ;;
  esac
fi

if [ "$fail" = 0 ]; then echo "All production checks passed."; else echo "Production checks FAILED."; fi
exit "$fail"
