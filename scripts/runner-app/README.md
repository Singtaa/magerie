# runner-app

MagerieRunner.app: a tiny macOS agent app that `scripts/normal-prio.sh` runs a command through, in place of a Terminal window.

## Why

A Mac test run from an agent session needs two things it cannot get there (`scripts/sched-band.sh`). It needs the app band, not the background band (pri 4, where timers coalesce). And it needs a responsible app that holds the System Audio Recording grant, for the muted audio tap (`scripts/app-audio-tap.m`). `normal-prio.sh` got both by opening a background Terminal window. Those windows took the keys of whoever was typing in Terminal, and they joined a full-screen Terminal window as a selected tab. The idle wait and the tab check keep them out of the way, but a run can then wait an hour while someone works.

The runner opens no window. LaunchServices starts it as its own app (`open -g -n -a MagerieRunner.app --args <script>`), so the script gets the app band (pri 31 below an app at 46, still 31 after App Nap's first minute, measured 24 Oct). The runner is the responsible app the tap asks for, with its own grant, as Terminal is. It is an agent app (`LSUIElement`): no Dock icon, no menu bar, no window, and the front app does not change.

## Files

- `main.m`: the app. It takes the script's path (LaunchServices may add a `-psn_` argument, which it skips), checks in as an app when LaunchServices launched it (below), holds a user-initiated activity so App Nap leaves the run alone, runs the script with `/bin/bash` with stdin, stdout and stderr on `/dev/null`, and exits with the script's status. The script is normal-prio.sh's `.command` file, which tees its own output and writes its own status file.
- `Info.plist`: `com.magerie.runner`, `LSUIElement`, and the audio capture usage text macOS shows when it asks.
- `hint-check.mjs --since "<local time>" [--bundle <id>]`: each launch hint appleeventsd got for the runner (or `<id>`) since then, and whether that pid checked in. Exits 1 on a stale hint or none. `verify.sh` runs it after its golden.
- `build.sh [--force]`: builds the app once, outside every checkout, at `~/Library/Application Support/Magerie/MagerieRunner.app` (`NP_RUNNER` overrides), signed ad hoc. The grant belongs to that build's signature, so a built copy is kept: `--force` rebuilds it, removes the grant marker, and the grant must be given again.
- `verify.sh [golden-path.sh args]`: gives the grant (below).

## Checking in (#1036)

`open` makes LaunchServices hint appleeventsd with the new process's pid before the app starts, and an app checks in under that pid on its first event. A runner that never checked in (Foundation only) left its hint behind on every launch: appleeventsd keeps it until it restarts, and refuses the first Apple event of the next app LaunchServices launches with that pid. A document opened that way never reaches the app, which is how a golden reopen came up untitled (#1022), and it can happen to any app on the Mac. So the runner starts AppKit and takes one event when its parent is launchd (a LaunchServices launch). As an agent app it still shows no Dock icon and takes no focus. A direct run (the `npidle` gate) has no hint and skips it.

## The grant

macOS asks once whether MagerieRunner may record system audio. The tap is denied until someone allows it, and a denied tap makes the golden path's loop step (1b) fail. So the grant needs a person at the Mac, unlocked, for one click:

1. A session builds the runner: `scripts/runner-app/build.sh`.
2. It runs `scripts/runner-app/verify.sh --no-build` in a checkout with a current build. This runs the golden path through the runner, with `NP_RUNNER_VERIFY=1` so the guards accept the runner before it has the grant.
3. macOS asks whether MagerieRunner may record system audio: the person clicks Allow. If the run ended red before the click, or no prompt came: System Settings, Privacy & Security, Screen & System Audio Recording, System Audio Recording Only, turn MagerieRunner on. Then step 2 again.
4. A green golden writes `MagerieRunner.app.granted` beside the app (the date, the commit, the build's CDHash). From then on `normal-prio.sh` runs through the runner, and `sched-band.sh` counts a granted runner among a run's ancestors as it counts Terminal.

Until the marker exists, nothing changes: `normal-prio.sh` opens its Terminal window as before. To go back to Terminal windows, delete the marker (or the app and the marker).

## Used by

- `scripts/normal-prio.sh`: the runner when the app and its marker exist (or in the verify run), with neither the idle wait nor the tab check; a Terminal window otherwise.
- `scripts/sched-band.sh`: a `MagerieRunner.app` with its marker among the run's ancestors holds the grant (`terminal` mode too, which `test.sh` asks before it starts the tap).
- `scripts/check-normal-prio-idle.mjs` (the `npidle` gate): builds `main.m` into two planted app folders, with and without a marker, and checks both scripts against them.

No dependencies beyond the Xcode command line tools (clang, codesign).
