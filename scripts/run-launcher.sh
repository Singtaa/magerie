#!/bin/bash
# scripts/run-launcher.sh <pid>: what launched <pid>, in a few words, for
# test.sh's run context (#1313). Two runners do not give the same frames:
# the lane's direct launch and normal-prio's MagerieRunner launch differed
# by 4-5 frames/s on one board, cause unknown, so a perf table compares
# arms from one runner only, and each run says which it was.
#
# Walks <pid>'s ancestors up to the first launcher it knows:
#   lane job <id>                      scripts/lane/lane.mjs (its run --wait or its worker)
#   normal-prio, MagerieRunner         scripts/normal-prio.sh through the runner app
#   normal-prio, a Terminal window     scripts/normal-prio.sh through its .command window
#   an agent session                   a Claude Code shell
#   Terminal                           a Terminal shell
#   another shell (<top command>)      none of those
PID="${1:-$PPID}"
[ "$(uname)" = "Darwin" ] || { echo "a shell"; exit 0; }

p="$PID"
np=""
top=""
while [ -n "$p" ] && [ "$p" -gt 1 ] 2>/dev/null; do
    args="$(ps -o args= -p "$p" 2>/dev/null)"
    comm="$(ps -o comm= -p "$p" 2>/dev/null)"
    top="${comm##*/}"
    case "$args" in
        *"lane.mjs run "*|*"lane.mjs _worker "*) echo "lane job ${LANE_JOB_ID:-?} (needs ${LANE_JOB_NEEDS:-none})"; exit 0 ;;
        */normal-prio/*.command*) np=1 ;;
    esac
    case "$comm" in
        */MagerieRunner.app/Contents/MacOS/MagerieRunner) echo "normal-prio, MagerieRunner"; exit 0 ;;
        */Terminal.app/Contents/MacOS/Terminal)
            if [ -n "$np" ]; then echo "normal-prio, a Terminal window"; else echo "Terminal"; fi
            exit 0 ;;
        claude|"claude "*|*/claude) echo "an agent session"; exit 0 ;;
    esac
    p="$(ps -o ppid= -p "$p" 2>/dev/null | tr -d ' ')"
done
echo "another shell (${top:-unknown})"
