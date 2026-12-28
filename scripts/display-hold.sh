#!/bin/bash
# Holds the Mac awake while a run goes (test.sh, golden-path.sh); twin of
# display-hold.ps1. The one definition of "the console is locked" for those
# runs.
#   display-hold.sh <pid>           the system hold alone until <pid> exits
#   display-hold.sh --screen <pid>  a run that needs the screen; returns at once
#   display-hold.sh --locked        exit 0 when the console is locked
#   display-hold.sh --signals       the lock's three signals and the answer, one line
#
# -i always: a laptop on battery idle-sleeps under full load, and the test in
# flight "takes" the sleep as wall time (#704, #706).
# --screen adds -d while the console is unlocked: a sleeping display has no
# vsync, so vsync cases skip and frame-paced files hang (#927). Only the runs
# that need it ask: a full test.sh run (its shard 1), --shard 1/N alone, and
# the golden path. Filtered and shard 2-4 runs hold -i alone, whatever the
# lock reads: holding the display on is what keeps an unattended Mac from
# ever locking (#1007).
# Never -u. It relights a sleeping display and restarts the screen lock's
# delay, and a run started while the display sleeps (nobody there) must
# leave it dark (#1007: filtered runs relit it three times in one night).
# Locked, or MAGERIE_DISPLAY_DARK=1 (an overnight runner's switch once the
# lock has engaged, so a brief unlock in the night can't bring -d back for
# the runs after it): -i alone, --screen or not.

# Locked: IOConsoleLocked, or the console session's screen lock flag
# (IOConsoleUsers' CGSSessionScreenIsLocked on the kCGSSessionOnConsoleKey
# entry) while loginwindow is the front app. Each signal alone has been wrong
# one way: on 24 Oct 14:26-14:31 the lock screen was up (loginwindow in
# front, the person idle 974 s) with IOConsoleLocked false, so a full ran its
# screen tests locked; and the flag read true that night while someone was at
# the Mac. The front app breaks the tie: while the lock screen is up it is
# loginwindow, and while someone works it is not. Another user's locked
# session behind fast user switching is not this console's lock.
lock_signals() {
    local root n i
    SIG_CONSOLE=false SIG_SCREEN=false
    SIG_FRONT=$(lsappinfo info -only name "$(lsappinfo front 2>/dev/null)" 2>/dev/null | sed -n 's/^"[^"]*"="\(.*\)"$/\1/p')
    root=$(ioreg -n Root -d1 -a 2>/dev/null) || return 0
    [ "$(plutil -extract IOConsoleLocked raw -o - - <<< "$root" 2>/dev/null)" = true ] && SIG_CONSOLE=true
    n=$(plutil -extract IOConsoleUsers raw -o - - <<< "$root" 2>/dev/null) || return 0
    for ((i = 0; i < n; i++)); do
        [ "$(plutil -extract "IOConsoleUsers.$i.kCGSSessionOnConsoleKey" raw -o - - <<< "$root" 2>/dev/null)" = true ] || continue
        [ "$(plutil -extract "IOConsoleUsers.$i.CGSSessionScreenIsLocked" raw -o - - <<< "$root" 2>/dev/null)" = true ] && SIG_SCREEN=true
    done
}
locked() {
    lock_signals
    [ "$SIG_CONSOLE" = true ] || { [ "$SIG_SCREEN" = true ] && [ "$SIG_FRONT" = loginwindow ]; }
}

if [ "${1:-}" = "--locked" ]; then
    locked
    exit
fi
if [ "${1:-}" = "--signals" ]; then
    if locked; then answer=locked; else answer=unlocked; fi
    echo "console $answer (IOConsoleLocked $SIG_CONSOLE, screen lock flag $SIG_SCREEN, front ${SIG_FRONT:-unknown})"
    exit 0
fi
screen=false
if [ "${1:-}" = "--screen" ]; then
    screen=true
    shift
fi
command -v caffeinate > /dev/null || exit 0
# Outlives this script, never the caller's job: a bare `wait` there never waits on it.
if [ "$screen" = true ] && [ "${MAGERIE_DISPLAY_DARK:-}" != 1 ] && ! locked; then
    caffeinate -i -d -w "$1" > /dev/null 2>&1 &
else
    caffeinate -i -w "$1" > /dev/null 2>&1 &
fi
