#!/usr/bin/env bash
# Keeps private working files out of git: research notes, reports, security
# audits and findings. This repository is public.
#
# Reads file paths (one per line) on stdin; exits 1 and lists offenders if any match.
# Keep in sync with the "Private working files" block in .gitignore.
set -euo pipefail

# Matched case-insensitively.
PRIVATE_RE='^(reports|research_notes|backlog|audits?|security[-_]?audits?|private|scratch)/|(^|/)research_notes/|(^|/)[^/]*(audit|findings|pentest)[^/]*\.(md|pdf|html|txt|docx|xlsx|pptx)$|\.pdf$'

offenders="$(grep -Ei "$PRIVATE_RE" || true)"
if [ -n "$offenders" ]; then
  echo "✗ Private working files must never be committed or pushed (public repo):" >&2
  echo "$offenders" | sed 's/^/    /' >&2
  echo "  Remove them from the commit (git rm --cached <path>) and keep them local." >&2
  exit 1
fi
