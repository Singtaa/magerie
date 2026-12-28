#!/bin/bash
# Golden path: build the app, then drive the REAL built app the way a person
# does (drop files, edit layers, undo/redo, Save As, File > Save, quit,
# reopen) and check the result. Run before every merge to main and before
# any build handed out to try, next to ./test.sh. A few minutes.
#
#   ./golden-path.sh            build (incremental) + run
#   ./golden-path.sh --no-build run against the current build/Magerie.app
#   ./golden-path.sh --keep     keep the scratch world (logs, the saved .mage); a failed
#                               run keeps its logs anyway, in build/golden-failures/
#   ./golden-path.sh --crash    kill the app mid-segment and mid-autosave, Restore, check the timelapse (#766)
#   ./golden-path.sh --crash --crash-repeat-b 20  step A, then step B (killed mid-autosave) 20 times
#   ./golden-path.sh --stale-frames  every launch checks idle frames against the scene (#760)
#   ./golden-path.sh --retain-check  every frame the board's kept picture stands in is compared with a full redraw (#1116)
#   ./golden-path.sh --drop-odoc 3   the 3rd launch with a file drops its open-document event, as #1022's
#                               macOS fault does (proves the gate; never a green verdict)
#
# It launches its own instance in the background (no focus change) with an
# isolated HOME, so your settings, recents and sessions are never touched.
# macOS; on Windows run .\golden-path.ps1 (the same scripts/golden-path.mjs).
set -e
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$SCRIPT_DIR"

# The verdict as data (scripts/run-verdict.mjs): golden-path.mjs writes it,
# and a stop before the run writes the stage it stopped in.
rm -f build/golden-verdict.json
STAGE="arguments"
trap 'st=$?; if [ $st -ne 0 ] && [ ! -f build/golden-verdict.json ]; then node scripts/run-verdict.mjs golden --out build/golden-verdict.json --reason "$STAGE" "message=golden-path.sh stopped (exit $st) before the run" && echo "verdict: build/golden-verdict.json" || true; fi' EXIT

BUILD=true
PASS=()
for a in "$@"; do
    case "$a" in
        --no-build) BUILD=false ;;
        *) PASS+=("$a") ;;
    esac
done
# golden-path.mjs owns the flag list: ask it first, so a typo or a removed
# flag (--draft, #855) is refused before anything builds.
node scripts/golden-path.mjs --check-args "${PASS[@]}" || exit 2

STAGE="platform"
if [ "$(uname)" != "Darwin" ]; then
    echo "golden-path: this wrapper is for macOS; on Windows run .\\golden-path.ps1."
    exit 2
fi

# Scheduler band (#772): a golden run is a full gate, and one in the darwin
# background band (pri 4, anything started from a background agent session)
# times the scheduler, not the app. Refuse with the fix (scripts/normal-prio.sh).
STAGE="run environment"
scripts/sched-band.sh full $$ "./golden-path.sh$(printf ' %q' "$@")" || exit 1

if [ "$BUILD" = true ]; then
    # js/node_modules in step with js/package-lock.json (npm ci when not).
    STAGE="js/node_modules"
    node scripts/ensure-js-deps.mjs || exit 1
    STAGE="C++ build"
    mkdir -p build
    (
        cd build
        # Same pins as ./run.sh, pinned every run as the build dir caches
        # them: the direct channel, a dev build (only a dev build honours the
        # --dev-ui surface this drives).
        # set -e does not reach inside this ( ) ||, so a failed configure
        # would build whatever was cached last (#822 item 20).
        cmake -DMAGERIE_STEAM_BUILD=OFF -DMAGERIE_EDGE_BUILD=0 -DMAGERIE_DEV_BUILD=ON .. > /dev/null || exit 1
        set -o pipefail
        # Bounded parallel compile at nice 10 (scripts/build-jobs.sh); nice
        # exits with cmake's status, so the subshell still fails on an error.
        nice -n 10 cmake --build . --parallel "$("$SCRIPT_DIR/scripts/build-jobs.sh")" 2>&1 | tail -3
    ) || { echo "golden-path: C++ build failed"; exit 1; }
    # The app ships the JS bundle cmake built from js/src (#1434): the golden
    # drives exactly what a bare build ships, bundle.bin included.
else
    # --no-build drives whatever binary is in build/: refuse one built from
    # other native sources than src/ holds now (scripts/source-stamp.mjs).
    STAGE="source stamp"
    node scripts/source-stamp.mjs --check build/Magerie.app/Contents/MacOS/Magerie --how --no-build || exit 1
fi

# Hold the display on for the run: a sleeping display draws nothing, and the
# window checks fail on it. The hold never wakes a sleeping display, and a
# locked Mac keeps its dark one (scripts/display-hold.sh, #1007); the window
# checks say to wake or unlock it.
# The hold waits on $$, which survives the exec below (same pid).
"$SCRIPT_DIR/scripts/display-hold.sh" --screen $$
# The lock's three signals as the hold read them, so a window check's red can
# be read against the console it ran on.
echo "▸ $("$SCRIPT_DIR/scripts/display-hold.sh" --signals)"
exec node scripts/golden-path.mjs "${PASS[@]}"
