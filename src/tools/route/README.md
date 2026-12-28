# route: which running Magerie a shell command means

`magerie-route` answers one question for the `magerie` CLI
(`assets/terminal/bin/magerie`, `magerie-launcher.ps1`): of every Magerie
window and headless instance running, which one this command reaches. The
rule lives once, in `src/core/runtime/AgentRouter` (the app uses the same
code); this file is its command line (`main.cpp`). Design:
docs/design/driving-magerie.md.

```
magerie-route list [--json] [--session KEY]
magerie-route resolve [--target SPEC] [--session KEY] [--home-pid P] [--home-window W] [--home-url U]
magerie-route call < request
magerie-route run <script> [-o file] [-- args]        (Windows)
magerie-route off-board --self PID --script S [--exit N]
```

- `list` prints one line per reachable window (target id, kind, document,
  then `unsaved`, `frontmost`, `yours` when they apply), or JSON.
- `resolve` prints `key=value` lines (`url`, `target`, `pid`, `window`,
  `kind`, `document`, `bin`, `how`, `open`) and exits 0. Otherwise it says why
  on stderr and exits 2 (usage), 3 (not reachable: none running, no match,
  the Agent Server off) or 4 (name one: several match).
- `how` says how the target was reached (`named`, `only`, `home`,
  `frontmost-read`, `frontmost`). The CLI forwards it to the app as the
  request's `guard`, and the app refuses a change it cannot be sure of
  (js/src/mcp/transport.ts).
- `call` is the far end of `magerie --host` (`call.cpp`): one request on
  stdin, one reply on stdout.
- `run` is `magerie run` on Windows with no PowerShell between (`run.cpp`):
  `magerie.cmd` hands it `run` first. It starts a headless Magerie as its
  own child, held by its stdin pipe (`held_app_windows.cpp`), wakes on the
  run folder's change rather than a poll, posts the script, then closes
  the pipe, which quits the app at once with no save (not quit_app, which
  waits 0.25 s for its reply), and waits for it. About
  1.3 s faster a run. Anything else (`--host`, a target,
  `--types`, a usage error) exits 120 with nothing printed, and
  `magerie.cmd` runs the launcher, which handles or explains it. POSIX
  declines too (`held_app_posix.cpp`): the sh launcher runs its own.
- `off-board` prints, on stderr, the line `magerie run` adds after it
  ran on a headless Magerie of its own (PID) while another board is open
  (a person's window, or another headless Magerie): on exit 0 the open
  board did not change and the command that builds on it; on exit 22 it
  ran on a new empty board, not the open one, and how to name it
  (`AgentRouter::OffBoardNote`). Nothing on other exits or when nothing
  else is open. `run` above
  calls the rule itself; both launchers ask for it here, so the wording has
  one home. Pinned by `js/tests/terminal-cli-run-off-board.test.tsx`.

It reads `~/.magerie/run/*.info` (`%USERPROFILE%\.magerie\run` on Windows;
`$MAGERIE_AGENT_DIR/run` when that is set, as for the launchers and the auth
helpers) and nothing else. A `--test` process sets `MAGERIE_AGENT_DIR` to its
own agent dir for every child (`src/core/runtime/TestEnvironment.h`, #1424),
so a test never sees a Magerie the person has open. It is a native
tool, not part of the sh script, so the rule has one spelling on both
platforms, and it starts in a few milliseconds, where running the full app
binary for the same answer took 490 ms.

Shipped beside the app executable: `Contents/MacOS/magerie-route` (signed by
`scripts/sign.sh`), `magerie-route.exe` beside `Magerie.exe` (allow-listed in
`scripts/windows-payload.ps1`, signed with the payload by Velopack).

Depends on: `src/core/runtime/AgentRouter.cpp`, `src/core/os` (`Process`,
`WinString` on Windows).
