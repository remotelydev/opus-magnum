#!/bin/bash
# Waits until the local preview has built one commit, and returns as soon as the answer is known.
#   apps/horarium/preview/wait.sh [sha] [timeout seconds]    (default: HEAD of this checkout, 540)
# Exit: 0 ready, 1 build failed, 2 still not ready after the timeout, 3 it was built but the preview
# has since moved to another commit. Also wakes the watcher, instead of waiting for its 2-minute timer.
set -u
here="$(cd "$(dirname "$0")" && pwd)"
sha="$(git -C "$here" rev-parse --verify -q "${1:-HEAD}^{commit}" || echo "${1:-}")"
[[ ${#sha} -ge 7 ]] || { echo "usage: wait.sh [sha] [timeout seconds]" >&2; exit 64; }
timeout="${2:-540}"

if [[ -z "${PREVIEW_STATE:-}" ]]; then
  case "$here" in
    */.preview/src/*) PREVIEW_STATE="${here%/src/*}" ;; # the watcher's own clone
    *) PREVIEW_STATE="$(dirname "$(git -C "$here" rev-parse --path-format=absolute --git-common-dir)")/.preview" ;;
  esac
fi
status="$PREVIEW_STATE/status.json"
log="$PREVIEW_STATE/watch.log"
[[ -f "$status" ]] || { echo "No $status: is the preview watcher installed?" >&2; exit 64; }

field() { sed -n "s/.*\"$1\":\"\([^\"]*\)\".*/\1/p" "$status"; }

# Does nothing while a run is already going. At most 3 times: each run asks the GitHub API once (60/hour).
kick() { launchctl kickstart "gui/$(id -u)/dev.opus-magnum.horarium-preview" >/dev/null 2>&1 || true; }

SECONDS=0
kicks=0
while :; do
  state="$(field state)"
  if [[ "$(field sha)" == "$sha"* ]]; then
    case "$state" in
      ok) cat "$status"; exit 0 ;;
      failed) cat "$status"; tail -n 40 "$log" 2>/dev/null; exit 1 ;;
    esac
  else
    # Built earlier and replaced since: the log has its "building" line, and another one after it.
    if awk -v s="@ ${sha:0:7})" '/ building / { if (seen) later = 1; if (index($0, s)) { seen = 1; later = 0 } } END { exit !later }' "$log" 2>/dev/null; then
      echo "${sha:0:7} was built, but the preview has moved on:"
      cat "$status"
      exit 3
    fi
    # Right after a push GitHub may still report the old head, so try again a little later.
    if ((kicks < 3 && SECONDS >= kicks * kicks * 15)); then
      kick
      kicks=$((kicks + 1))
    fi
  fi
  ((SECONDS >= timeout)) && break
  sleep 3
done
echo "Not ready after ${timeout}s:"
cat "$status"
exit 2
