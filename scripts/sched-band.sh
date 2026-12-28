#!/bin/bash
# The run-environment guard for the Mac's test runs (#772).
#
#   scripts/sched-band.sh <full|filtered> <pid> <command line to suggest>
#
# test.sh and golden-path.sh call it first thing with their own pid. Two
# checks, each: a full gate exits 1 with the fix, a filtered run warns and
# goes on. Not macOS: nothing to check.
#
# 1. The scheduler band. A process below pri 20 is in the darwin background
#    band (pri 4 for anything started from a background agent session):
#    timers coalesce, the display link runs at 5-18 Hz, and timing tests fail
#    or pass for the wrong reason. ps pri is the band, not the nice value:
#    nice 19 still reads 31.
# 2. Terminal. The runs' muted audio tap (scripts/app-audio-tap.m) needs the
#    System Audio Recording grant, which Terminal holds; run outside Terminal
#    (an agent session, even at pri 31; a launchd job) the tap is denied and
#    a step that records through it hangs (the golden path's loop step, 1b).
#    The check is a Terminal.app process among the run's ancestors, or the
#    runner app (scripts/runner-app/README.md) once a verified run gave it
#    its own grant: a MagerieRunner.app with its <app>.granted marker beside
#    it, or any MagerieRunner.app during that verify run (NP_RUNNER_VERIFY=1).
#    Don't replace it with a probe of the grant: none can stage the failing
#    split (the tap and the tapped app under different responsible
#    processes). Tried 2026-10-11, each the same from an agent session and
#    from Terminal: a global unmuted tap never clocks with nothing playing
#    (0 IO callbacks); TCCAccessPreflight(kTCCServiceAudioCapture) reads 0
#    both ways; a self-tap and a tap of a spawned child playing silence both
#    deliver buffers, because a process the probe starts shares its
#    responsible app and needs no grant to be tapped.
#
#   scripts/sched-band.sh terminal <pid>
#
# Exits 0 when one of those is among <pid>'s ancestors, quietly: test.sh
# starts the muted tap only there, where it holds its grant.
MODE="$1"
PID="$2"
SUGGEST="${3:-}"
[ "$(uname)" = "Darwin" ] || exit 0

under_terminal() {
    local p="$PID" comm
    while [ -n "$p" ] && [ "$p" -gt 1 ] 2>/dev/null; do
        comm="$(ps -o comm= -p "$p" 2>/dev/null)"
        case "$comm" in
            */Terminal.app/Contents/MacOS/Terminal) return 0 ;;
            */MagerieRunner.app/Contents/MacOS/MagerieRunner)
                if [ -e "${comm%/Contents/MacOS/MagerieRunner}.granted" ] || [ "${NP_RUNNER_VERIFY:-}" = 1 ]; then return 0; fi ;;
        esac
        p="$(ps -o ppid= -p "$p" 2>/dev/null | tr -d ' ')"
    done
    return 1
}
if [ "$MODE" = terminal ]; then under_terminal; exit $?; fi

RED='\033[0;31m'
YELLOW='\033[1;33m'
NC='\033[0m'
FIX="scripts/normal-prio.sh $SUGGEST"
VERDICT=0

PRI="$(ps -o pri= -p "$PID" 2>/dev/null | tr -d ' ')"
FLOOR=20
case "$PRI" in
    ''|*[!0-9]*) PRI="" ;;
esac
if [ -n "$PRI" ] && [ "$PRI" -lt "$FLOOR" ]; then
    if [ "$MODE" = full ]; then
        echo -e "${RED}✗ macOS is running this process at low priority ($PRI). Timing tests would be unreliable.${NC}"
        echo "  Run from Apple's Terminal app or use $FIX"
        VERDICT=1
    else
        echo -e "${YELLOW}⚠ Low priority ($PRI) makes timing and frame rates unreliable."
        echo -e "  For accurate timings use $FIX${NC}"
    fi
fi

if ! under_terminal; then
    if [ "$MODE" = full ]; then
        echo -e "${RED}✗ For a full run, open Apple's Terminal app and run $SUGGEST there.${NC}"
        echo "  Allow System Audio Recording when prompted so the tests can check playback."
        echo "  From this shell you can also run $FIX"
        VERDICT=1
    else
        echo -e "${YELLOW}⚠ Outside Apple's Terminal app, sound is disabled. Files that play audio will fail."
        echo -e "  Rerun those files in Terminal or use $FIX${NC}"
    fi
fi
exit $VERDICT
