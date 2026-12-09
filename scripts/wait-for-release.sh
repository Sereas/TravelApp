#!/usr/bin/env bash
# Waits until production serves a release that contains a commit's changes.
# Usage: bash scripts/wait-for-release.sh <commit-sha> [timeout-seconds]
#
# Each platform redeploys only when its own files change (Render build filter,
# Vercel ignored build step) and then deploys the pushed head. So, per platform,
# the expected change is the latest commit at or before <commit-sha> that touched
# its files, and the live release must contain it (be that commit or a descendant).
# Live releases come from /health ("release") and the X-Release response header.
# Exits 0 when both are live, 0 early if a newer push to main supersedes the commit
# (that push's own check covers it), 1 on timeout, 2 on bad input.

set -u

SHA="${1:?usage: wait-for-release.sh <commit-sha> [timeout-seconds]}"
TIMEOUT="${2:-1800}"
API="${API_URL:-https://travelapp-xgvf.onrender.com}"
WEB="${WEB_URL:-https://shtabtravel.vercel.app}"

# Keep in sync with the Render build filter (CLAUDE.md "Continuous Deployment").
backend_sha="$(git log -1 --format=%H "$SHA" -- backend Dockerfile .dockerignore requirements-prod.txt \
  ':!backend/tests' ':!backend/docs' ':!backend/scripts')"
frontend_sha="$(git log -1 --format=%H "$SHA" -- frontend)"
if [ -z "$backend_sha" ] || [ -z "$frontend_sha" ]; then
  echo "Cannot determine the expected releases for $SHA (shallow clone or unknown commit)."
  exit 2
fi
echo "Expecting backend to contain ${backend_sha:0:7}, frontend to contain ${frontend_sha:0:7}"

live_backend() {
  curl -s --max-time 30 "$API/health" \
    | python3 -c "import sys,json; print(json.load(sys.stdin).get('release',''))" 2>/dev/null
}
live_frontend() {
  curl -s -o /dev/null -D - --max-time 30 "$WEB/login" \
    | awk 'tolower($1)=="x-release:" {print $2}' | tr -d '\r'
}

# True when live release $2 contains commit $1. Fetches main first: the live
# release can be newer than this checkout.
contains() {
  local expected="$1" live="$2"
  [ -n "$live" ] || return 1
  git cat-file -e "$live^{commit}" 2>/dev/null || git fetch -q origin main 2>/dev/null || true
  git merge-base --is-ancestor "$expected" "$live" 2>/dev/null
}

deadline=$(( $(date +%s) + TIMEOUT ))
while :; do
  b="$(live_backend)"; f="$(live_frontend)"
  if contains "$backend_sha" "$b" && contains "$frontend_sha" "$f"; then
    echo "Production is serving the release (backend ${b:0:7}, frontend ${f:0:7})."
    exit 0
  fi
  git fetch -q origin main 2>/dev/null || true
  head="$(git rev-parse -q --verify origin/main 2>/dev/null || true)"
  if [ -n "$head" ] && [ "$head" != "$(git rev-parse "$SHA")" ] && git merge-base --is-ancestor "$SHA" "$head" 2>/dev/null; then
    echo "main has moved on to ${head:0:7}; its own production check covers this commit."
    exit 0
  fi
  if [ "$(date +%s)" -ge "$deadline" ]; then
    echo "Timed out: backend live ${b:-none} (needs ${backend_sha:0:7}), frontend live ${f:-none} (needs ${frontend_sha:0:7})."
    exit 1
  fi
  echo "  waiting: backend ${b:-none}, frontend ${f:-none}"
  sleep 30
done
