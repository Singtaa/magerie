#!/bin/bash
# Gives MagerieRunner.app the muted audio tap's grant (README.md here, "The
# grant"), with a person at the Mac: runs the golden path through the runner
# (NP_RUNNER_VERIFY=1). The first run makes macOS ask
# whether MagerieRunner may record system audio: Allow. The golden's loop step (1b) records through
# the tap and fails when the tap is denied, so only a green golden writes the grant marker
# (MagerieRunner.app.granted beside the app), and from then on normal-prio.sh runs through the
# runner, with no Terminal window.
#
#   scripts/runner-app/verify.sh [golden-path.sh args]      e.g. --no-build on a current build
set -u
VERIFY_START="$(date '+%Y-%m-%d %H:%M:%S')"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
RUNNER="${NP_RUNNER:-$HOME/Library/Application Support/Magerie/MagerieRunner.app}"
[ "$(uname)" = Darwin ] || { echo "runner-app: macOS only" >&2; exit 2; }
[ -x "$RUNNER/Contents/MacOS/MagerieRunner" ] || { echo "runner-app: no runner at $RUNNER; build it: scripts/runner-app/build.sh" >&2; exit 2; }
rm -f "$RUNNER.granted"
NP_RUNNER="$RUNNER" NP_RUNNER_VERIFY=1 "$ROOT/scripts/normal-prio.sh" --label runner-verify --cwd "$ROOT" ./golden-path.sh "$@"
s=$?
if [ "$s" -ne 0 ]; then
    echo "runner-app: the golden path through the runner exited $s, so no grant marker." >&2
    echo "  If macOS asked about recording system audio and MagerieRunner was not allowed: System Settings," >&2
    echo "  Privacy & Security, Screen & System Audio Recording, System Audio Recording Only: turn MagerieRunner on," >&2
    echo "  then run this again. Otherwise the golden's own output above says what failed." >&2
    exit "$s"
fi
# The runner's own launch must have checked in under the pid LaunchServices hinted (#1036).
if ! node "$ROOT/scripts/runner-app/hint-check.mjs" --since "$VERIFY_START"; then
    echo "runner-app: the runner left a launch hint in appleeventsd that it never checked in under, so no grant marker (#1036)." >&2
    exit 1
fi
{
    echo "verified $(date '+%F %T %Z'): golden-path.sh through the runner, green, at $(git -C "$ROOT" rev-parse --short=9 HEAD)"
    codesign -dvvv "$RUNNER" 2>&1 | grep '^CDHash='
} > "$RUNNER.granted"
echo "runner-app: granted; normal-prio.sh now runs through $RUNNER ($RUNNER.granted)"
