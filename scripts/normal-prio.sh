#!/bin/bash
# Run a command at normal scheduler priority, from anywhere (macOS).
#
#   scripts/normal-prio.sh [--label NAME] [--cwd DIR] [--] <command> [args...]
#   scripts/normal-prio.sh ./test.sh
#   ~/magerie/scripts/normal-prio.sh --cwd ~/gate-tree ./golden-path.sh --crash
#   NP_ENV='MAGERIE_FRAME_DIAG=1' scripts/normal-prio.sh ./golden-path.sh --no-build
#   NP_ENV='JS_PROFILE=0 MAGERIE_UPDATE_SPIKE_US' scripts/normal-prio.sh node bench.mjs
#
# A process started from a background agent session inherits the darwin
# background band (ps pri 4): timers coalesce (a 120 Hz timer fires ~12 Hz),
# the display link runs at 5-18 Hz, and a timing test measures the scheduler
# instead of the app (#772: video-fresh-session timed out in 2 of 3 runs at
# pri 4, passed 3 of 3 in 10-11 s at normal priority).
#
# This runs <command> in a new Terminal window, opened in the background
# (no focus change): a Terminal shell's band (pri 31), and Terminal stays
# the RESPONSIBLE app for privacy checks. That second part is why it is not
# a launchd job: under launchd (ProcessType Interactive also gives pri 31-37;
# Standard or `launchctl submit` give 20) the test runs' muted audio tap
# (scripts/app-audio-tap.m) asks for audio capture as gtimeout, which holds
# no grant, is denied, and the audio hangs. Terminal holds the grant.
#
# Or, with no window at all, through the runner app (scripts/runner-app/README.md):
# `open -g -n -a MagerieRunner.app --args <script>` runs the same script under
# an app with its own band and its own audio grant, so it needs neither wait
# below. Used once a verified run has granted it (NP_RUNNER, default
# ~/Library/Application Support/Magerie/MagerieRunner.app, with its
# MagerieRunner.app.granted marker beside it), and for that verify run
# (NP_RUNNER_VERIFY=1, which also reaches the command so the guards accept it).
#
# It blocks until the command ends, streams its output, and exits with its
# status. Stopping this script (Ctrl-C, kill) stops the command and its
# children (their process group). The command runs in DIR (default: the
# current directory) with a clean environment: PATH, HOME, USER, LANG and TMPDIR from here,
# nothing else (no MAGERIE_* variable leaks into a gate, and the Terminal
# shell's profile does not reach it); NP_ENV adds named ones: 'NAME=value'
# sets, a bare 'NAME' copies this shell's value. A flag set on the command
# line (`JS_PROFILE=0 scripts/normal-prio.sh ...`) does NOT reach the
# command, and a MAGERIE_* variable set here but not named in NP_ENV is
# refused (exit 2, nothing run), with the NP_ENV that would pass it: a
# dropped one measured the wrong thing twice (#793: a bench's sampler-off
# flag, every run with the sampler on; #770: an engine A/B's
# MAGERIE_STROKE_ENGINE=js, the native engine both times), and a warning on
# stderr was not enough. To leave one out on purpose: env -u NAME. Files, per label, in
# DIR/build/normal-prio/ (this checkout's build/ when DIR has none):
# <label>.out (the output), .command, .pid, .rc.
#
# Already inside Terminal or the granted runner (scripts/sched-band.sh
# terminal), or not on macOS, it runs the command directly. Priority alone
# is not enough: since 2026-10-11 agent sessions run at pri 31 too, and a
# command run straight from one keeps the agent as its responsible app, so
# the tap is still denied. The full gates refuse the background band:
# scripts/sched-band.sh.
set -u
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

NAME=""
RUN_DIR="$PWD"
while [ $# -gt 0 ]; do
    case "$1" in
        --label) NAME="$2"; shift 2 ;;
        --cwd) RUN_DIR="$(cd "$2" && pwd)" || { echo "normal-prio: no directory $2" >&2; exit 2; }; shift 2 ;;
        --) shift; break ;;
        *) break ;;
    esac
done
if [ $# -eq 0 ]; then
    echo "usage: [NP_ENV='NAME=value NAME ...'] scripts/normal-prio.sh [--label NAME] [--cwd DIR] [--] <command> [args...]" >&2
    echo "  the command runs with a clean environment: pass any other variable through NP_ENV" >&2
    exit 2
fi

RUNNER="${NP_RUNNER:-$HOME/Library/Application Support/Magerie/MagerieRunner.app}"
VERIFY="${NP_RUNNER_VERIFY:-}"
# NP_FORCE_WINDOW=1 takes the launch path even inside Terminal (check-normal-prio-idle.mjs, which
# a full run starts from Terminal), and so does the runner's verify run, which must run under it.
if [ "$(uname)" != "Darwin" ] || { [ "${NP_FORCE_WINDOW:-}" != 1 ] && [ "$VERIFY" != 1 ] && "$ROOT/scripts/sched-band.sh" terminal $$; }; then
    cd "$RUN_DIR" && exec "$@"
fi
VIA_RUNNER=""
if [ -x "$RUNNER/Contents/MacOS/MagerieRunner" ] && { [ -e "$RUNNER.granted" ] || [ "$VERIFY" = 1 ]; }; then
    VIA_RUNNER=1
elif [ "$VERIFY" = 1 ]; then
    echo "normal-prio: NP_RUNNER_VERIFY=1 but no runner at $RUNNER (scripts/runner-app/build.sh)" >&2
    exit 2
fi

[ -n "$NAME" ] || NAME="$(basename "$1")"
NAME="$(printf '%s' "$NAME" | tr -c 'A-Za-z0-9.-' '-')"
if [ -d "$RUN_DIR/build" ]; then DIR="$RUN_DIR/build/normal-prio"; else DIR="$ROOT/build/normal-prio"; fi
mkdir -p "$DIR"
SCRIPT="$DIR/$NAME.command"
OUT="$DIR/$NAME.out"
PIDF="$DIR/$NAME.pid"
RC="$DIR/$NAME.rc"
if [ -s "$PIDF" ] && ps -o command= -p "$(cat "$PIDF")" 2>/dev/null | grep -qF "$SCRIPT"; then
    echo "normal-prio: a run labelled $NAME is still going (pid $(cat "$PIDF")); pass --label" >&2
    exit 2
fi
rm -f "$RC" "$RC.tmp" "$PIDF"
: > "$OUT"

ENVS=(PATH="$PATH" HOME="$HOME" USER="$USER" LANG="${LANG:-en_US.UTF-8}" TMPDIR="${TMPDIR:-/tmp/}")
if [ -n "$VIA_RUNNER" ] && [ "$VERIFY" = 1 ]; then ENVS+=(NP_RUNNER_VERIFY=1); fi
for e in ${NP_ENV:-}; do
    case "$e" in
        *=*) ENVS+=("$e") ;;
        *) if [ -n "${!e+x}" ]; then ENVS+=("$e=${!e}"); fi ;;
    esac
done
# Refuse the MAGERIE_* variables this shell has that the clean environment
# would drop: a flag set on the command line must reach the command or stop
# the run, never be lost (check-normal-prio-idle.mjs pins it).
dropped=()
for v in $(compgen -e | grep '^MAGERIE_'); do
    case " ${NP_ENV:-} " in *" $v "*|*" $v="*) ;; *) dropped+=("$v") ;; esac
done
if [ ${#dropped[@]} -gt 0 ]; then
    echo "normal-prio: refused: ${dropped[*]} set here would not reach the command (clean environment). Pass it with NP_ENV='${dropped[*]}', or leave it out with env -u" >&2
    exit 2
fi

# The window's script: record its pid, run the command with the clean
# environment, keep the output, write the status atomically (the rc file
# this script waits on). Every value is %q-quoted for bash. The window's
# shell exits with the command's status. The Terminal profile is set to
# "When the shell exits: Close if the shell exited cleanly" (2026-10-11),
# and measured, every launcher window closes when its run ends, a red run's
# too (Terminal goes by the window's login process, which exits 0): the
# verdict is this script's exit status and <label>.out, not the window.
{
    echo "#!/bin/bash"
    echo "# scripts/normal-prio.sh run '$NAME'; this window closes when it ends."
    # Minimize this window at once (xterm's CSI 2 t, which Terminal honours): opened while Terminal
    # is the front app, a new window becomes its key window and takes the keys of whoever is typing
    # there (seen about 50 times). Minimized, the key window goes back to the one before.
    echo "[ -t 1 ] && printf '\\033[2t'"
    printf 'echo $$ > %q\n' "$PIDF"
    printf 'cd %q || { echo 99 > %q.tmp; mv %q.tmp %q; exit 99; }\n' "$RUN_DIR" "$RC" "$RC" "$RC"
    printf 'env -i'
    printf ' %q' "${ENVS[@]}" "$@"
    printf ' < /dev/null 2>&1 | tee %q\n' "$OUT"
    printf 's=${PIPESTATUS[0]}; echo $s > %q.tmp; mv %q.tmp %q; exit $s\n' "$RC" "$RC" "$RC"
} > "$SCRIPT"
chmod +x "$SCRIPT"

TAIL_PID=""
stop_run() {
    local pid pgid
    pid="$(cat "$PIDF" 2>/dev/null)"
    # Only our own run: the recorded pid must still be this .command script.
    if [ -n "$pid" ] && ps -o command= -p "$pid" 2>/dev/null | grep -qF "$SCRIPT"; then
        pgid="$(ps -o pgid= -p "$pid" | tr -d ' ')"
        if [ -n "$pgid" ] && [ "$pgid" -gt 1 ] && [ "$pgid" != "$(ps -o pgid= -p $$ | tr -d ' ')" ]; then
            kill -TERM -- "-$pgid" 2>/dev/null
        else
            kill -TERM "$pid" 2>/dev/null
        fi
    fi
}
cleanup() {
    if [ -n "$TAIL_PID" ]; then kill "$TAIL_PID" 2>/dev/null; fi
    TAIL_PID=""
}
trap 'cleanup' EXIT
trap 'stop_run; cleanup; exit 130' INT
trap 'stop_run; cleanup; exit 143' TERM

# No window while someone is at the Mac: wait until the keyboard, mouse and trackpad have been idle
# NP_IDLE_SECS (default 120) by ioreg's HIDIdleTime, checking every NP_IDLE_POLL seconds (default
# 5). An unreadable idle time counts as fresh input. The bridge until runs need no window.
hid_idle_secs() {
    local ns
    ns="$(ioreg -c IOHIDSystem -d 4 2>/dev/null | awk '/"HIDIdleTime"/ { print $NF; exit }')"
    case "$ns" in ''|*[!0-9]*) echo -1 ;; *) echo $((ns / 1000000000)) ;; esac
}
NEED_IDLE="${NP_IDLE_SECS:-120}"
IDLE_POLL="${NP_IDLE_POLL:-5}"
wait_idle() {
    local idle idle_from told
    idle="$(hid_idle_secs)"
    [ "$idle" -lt "$NEED_IDLE" ] || return 0
    idle_from=$SECONDS
    told=-1
    while [ "$idle" -lt "$NEED_IDLE" ]; do
        if [ $(((SECONDS - idle_from) / 60)) -ne "$told" ]; then
            told=$(((SECONDS - idle_from) / 60))
            echo "normal-prio: waiting for ${NEED_IDLE}s with no keyboard or mouse input before opening its Terminal window (idle ${idle}s, waited $((SECONDS - idle_from))s)" >&2
        fi
        sleep "$IDLE_POLL"
        idle="$(hid_idle_secs)"
    done
    echo "normal-prio: idle ${idle}s after $((SECONDS - idle_from))s" >&2
}
# Nor as a tab: a window opened while Terminal's front window is full screen joins it as a selected
# tab and takes its keys, which CSI 2 t cannot hand back. scripts/terminal-front-window.mjs
# reads Terminal's windows from the window server right before the open and says whether a new one
# would; while it says wait, it is asked again every NP_IDLE_POLL seconds, each time after the idle wait.
# The runner opens no window, so it waits for neither.
if [ -z "$VIA_RUNNER" ]; then
    wait_idle
    told_front=""
    until front="$(node "$ROOT/scripts/terminal-front-window.mjs")"; do
        front="${front:-scripts/terminal-front-window.mjs failed}"
        if [ "$front" != "$told_front" ]; then
            echo "normal-prio: not opening its Terminal window yet. $front" >&2
            told_front="$front"
        fi
        sleep "$IDLE_POLL"
        wait_idle
    done
    echo "normal-prio: opening its Terminal window. $front" >&2
    LAUNCH=(open -g -a Terminal "$SCRIPT")
else
    echo "normal-prio: running through $RUNNER, no window$([ "$VERIFY" = 1 ] && echo ", its verify run (NP_RUNNER_VERIFY=1)")" >&2
    LAUNCH=(open -g -n -a "$RUNNER" --args "$SCRIPT")
fi

tail -n +1 -f "$OUT" &
TAIL_PID=$!
if ! "${LAUNCH[@]}"; then
    echo "normal-prio: ${LAUNCH[*]} failed" >&2
    exit 98
fi
waited=0
while [ ! -s "$RC" ]; do
    sleep 1
    waited=$((waited + 1))
    if [ ! -s "$PIDF" ] && [ "$waited" -ge 60 ]; then
        echo "normal-prio: ${LAUNCH[*]} never started its script" >&2
        exit 98
    fi
done
# tail -f reads on a change notification; give it the last lines.
sleep 1
exit "$(cat "$RC")"
