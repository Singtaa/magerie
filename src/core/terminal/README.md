# core/terminal - PTY terminal sessions (#561)

Terminal domain for the Terminal node: PTY-backed shell sessions parsed by
vendored libvterm into a cell grid that `TerminalElement` paints. Research +
architecture: `docs/archive/reviews/terminal-node-research-2026-08-18.md` (rev 2).

## Shape

- **`TerminalEngine.h`**: the shape file, and the engine (#926 A7 folded the
  one-implementer `ITerminalEngine` into it). Everything outside this
  directory (TerminalElement, TerminalBindings, App) talks through it; no vterm
  type leaks past it. `CreateTerminalEngine()` (TerminalEngine.cpp) makes one through the factory the entry point installs with the platform services (`runtime/PlatformServices.h`, #926 A13): `MakePosixTerminalEngine` / `MakeConPtyTerminalEngine`, defined per platform beside
  the PTY factory it injects: the platforms differ only there.
- **`TerminalTypes.h`**: the POD types the engine and `Pty.h` share
  (runs, status, capabilities, board control) and the security posture.
- **`Pty.h`**: platform PTY abstraction (`IPty` / `IPtyFactory`). macOS:
  `platform/apple/shared/PosixPty.cpp` (forkpty). Windows:
  `platform/windows/ConPty.cpp` (ConPTY, #561 P3). Also carries the two
  board-control banner strings and `IPtyFactory::PrintsBoardBanner` (#618),
  and `IPty::SecretInput` (a password prompt reads: echo off in canonical
  mode; ConPTY cannot tell), which a take reads to keep no typed secret.
- **`TerminalEngine.{h,cpp}`**: platform-agnostic engine + session
  implementation (vterm wiring, reader thread, scrollback ring, DEC 2026
  hold). In the shared source list; libvterm builds under MSVC unpatched.
- **`libvterm/`**: vendored libvterm 0.3.3 + local patches (see
  `libvterm/PATCHES.md`; every change is marked `MAGERIE PATCH` in-source).

## Threading

The per-session reader thread ONLY appends raw PTY bytes to a mutex-guarded
queue (blocking once 1MB is queued, which is the flow control). All vterm
state lives on the main thread: `App::Update` calls `TerminalEngine::Tick()`
(next to the video tick), which drains a bounded 256KB slice per frame into
the parser and reports whether visible content changed. `StopAll()` must run
in `App::Shutdown` BEFORE the task queues are torn down. Record Mode's tap
(`SetOutputTap`, set by `app/AppRecord.cpp`) hears each slice Tick parses,
per session, so a take keeps the output.

## Security

There is NO JS write-bytes API, by design (see `core/os/README.md` for
the underlying rule): input originates only from `TerminalElement`'s native
key path (`KeyInput`/`PasteText`, not JS-bound). `CreateSession` spawns the
user's default login shell; `cwd` is the only caller-supplied knob. Any
future "send text to a terminal" feature needs an explicit authorization
design first (research doc section 5.4).

## Board control (#618)

Zero-setup AI access to the board from a Terminal-node shell, "Tier 0":
PATH only. When the MCP server is up, `App::SetMCPEndpointPort` composes a
`TerminalBoardControl` (bound URL, the bundle's `Resources/bin/magerie-mcp-auth`
helper, the `Resources/bin` dir) and hands it to the engine; every session
spawned from then on gets `MAGERIE_MCP_URL`, `MAGERIE_MCP_HELPER`,
`MAGERIE_MCP_PID` (the app's pid, naming its runtime file),
`MAGERIE_MCP_SHELL_TOKEN` (the per-launch shell credential,
`runtime/AgentShellToken.h`: the only one the server takes while the Agent
Server switch is off, A0) and that bin dir
first on PATH, behind its `agents` folder (the plain `claude` / `codex` shims, `TerminalBoardControl::agentsDir`) (inherited `MAGERIE_MCP_*` / PATH are replaced, never
duplicated). A live shell keeps the environment it was born with, so when the
server moves port the CLI reads the new URL from `~/.magerie/run/<pid>.info`
rather than the stale `MAGERIE_MCP_URL` (#694). The `magerie` launcher there (`assets/terminal/bin`) runs
`magerie claude` / `magerie codex` with the board attached and `magerie env`
for any other MCP client. Nothing is written to the user's shell profile or
harness config.

The user's start files still run, and could put another `magerie` ahead of
that PATH entry (an old install, an agent shim). So the bin dir goes first
again after them (#1444): zsh starts with `ZDOTDIR` at the bundle's
`Resources/shell/zsh`, whose files run the user's own and front the bin last;
bash starts with `--init-file` a file that reads the login files; fish gets a
constant `-C`; PowerShell's startup command does it after the profile
(`assets/terminal/shell/README.md`). The bin path rides in
`MAGERIE_SHELL_BIN`, cleared once used. Tests give the shell start files of
their own: `_shellForTests` (POSIX), `_commandLineForTests` (Windows: the
-Command, run after a scratch profile).

Naming: the launcher is `magerie`, not `mg`: macOS ships `/usr/bin/mg` (the
micro-emacs editor) and login shells run `path_helper`, which moves system
dirs ahead of our PATH entry, so a colliding name would silently lose.
Unique names survive the reordering; shadowing a system name never does.

The engine injects one dim banner line (constant text, queued as OUTPUT on
the same parse path as PTY bytes, never input) before the shell's first
output: ready ("ask your agent, or run magerie help"), or "unavailable" when the server failed
to bind. Tests recognise it by its "Magerie board control" prefix
(`terminal-shell.ts` `hasPrompt`) and must never treat it as the prompt.
On Windows the shell prints it instead (`IPtyFactory::PrintsBoardBanner`,
the text rides the constant `-Command` startup string): conhost owns the
pseudoconsole's screen and addresses cells absolutely, so a line only our
parser saw is invisible to it and the first prompt painted straight over an
injected banner, with the first command's echo glued to its remnants
(measured on hardware, #618 P3). Same words on both platforms, from one
constant in `Pty.h`.

Per session the engine stamps its own id ("term-3") into the copy of the
board control it spawns with, as `MAGERIE_TERMINAL_ID`: together with
`TERM_PROGRAM=Magerie` it is the machine-checkable "this shell is inside
Magerie" signal. There is deliberately no "agent connected" indicator: MCP
gives no reliable end-of-session signal, and a lit indicator after the agent
has gone is worse than none (review 2026-09-08).

The JS side keeps the server up while any shell runs (`js/src/board-control`
demand store, consumed by `app/useMCPServer`) and the Terminal node spawns
only after the provider publishes its outcome, because the environment is
read natively at spawn time. Windows: env plumbing is in `ConPty.cpp`
(`;`-joined PATH prepend, `MAGERIE_MCP_HELPER` points at the `.cmd`
helper); the launcher twins are `assets/terminal/bin/magerie.cmd` +
`magerie-launcher.ps1` + `magerie-mcp-auth.cmd` (see
`assets/terminal/README.md` for why the .cmd is a stub and why the helper
path is double-quoted there).

**A key is printable only when its string is exactly one codepoint.** Every
longer key string is a NAME ("Shift", "Control", "CapsLock", "Insert") and
writes nothing. Windows delivers WM_KEYDOWN for a bare modifier press (macOS
routes those to flagsChanged, so the Mac path never sees them); before #618
P3 the engine took the first letter of "Shift" as text and every shifted
character typed in a Terminal node arrived with an S in front of it. Pinned
by `terminal-p1.test.tsx` "a bare modifier keydown writes nothing".

**argv is a native constant, never data (#561 P4).** The rule the posture
actually rests on is that nothing DOCUMENT-controlled reaches the command
line - not that the command line must be empty. A platform may therefore pass
fixed, compile-time arguments when the shell needs them: Windows starts
PowerShell with `-NoLogo -NoExit -Command` and a constant that switches the
console to UTF-8, because a pseudoconsole inherits the system OEM code page
and non-ASCII output would otherwise reach the grid as `?`. No `.mage` file,
script node or JS binding can influence that string, so the trust boundary is
unchanged. Anything derived from user or document data still needs the
authorization design above.

**^C reaches the shell whatever launched Magerie (Windows).** Every Windows
process carries an "ignore Ctrl+C" bit that its children inherit, and a
launcher that starts Magerie with `CREATE_NEW_PROCESS_GROUP` (or that ignores
Ctrl+C itself) hands it the bit set. A shell spawned straight from that
Magerie never receives the CTRL_C_EVENT conhost raises for ^C, so nothing it
runs can be interrupted: P4's flood test failed under a background job runner
for exactly this reason while it passed from Explorer. `ConPty.cpp` therefore
clears the app's bit around `CreateProcessW` and restores it afterwards, under
a lock (the bit is process-wide). Pinned by `terminal-p1.test.tsx` "Ctrl+C
reaches the shell whatever launched Magerie", which sets the app's bit on
purpose (`debugSetAppIgnoresCtrlC`) so it is red without the fix in any
session. macOS has no twin: there ^C is a signal from the pty's line
discipline and nothing is inherited.

**The hang-up goes only to the shell the session still holds (#1286).** A
shell that exits is reaped by the reader thread at once, but its session lives
on until the node goes (deleted, its board closed, the app quit), and by then
the OS may have handed the shell's pid to any other process of the user's. An
unreaped child, live or a zombie, holds its pid; a reaped one names nothing.
So `PosixPty` signals its child (the SIGHUP on stop, the SIGKILL after the 2 s
grace) only while it has not reaped it, with every `waitpid` and every `kill`
under one lock, since the reader reaps while the main thread stops. Windows
holds the child by its process handle, so a reused pid cannot be reached.
Pinned by `terminal-pid-identity.test.tsx`: a test-only hook
(`_standInPidForTests`, `IPty::DebugStandInPid`) points a reaped session at a
stand-in stranger, another session's live shell, which must survive the stop.
The hook refuses a session that is not reaped, so it cannot aim a signal at a
live pid itself.
