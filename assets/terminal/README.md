# assets/terminal

Files the Terminal node ships inside the app bundle (`Resources/bin`, copied
by CMake on both platforms). The PTY environment prepends that directory to
PATH, so a Magerie shell has these commands on PATH; any other shell runs them
by full path (the CLI finds the app through `~/.magerie/run`). Nothing here is ever written to the user's own profile or config
(#618, Tier 0 "PATH-only" decision).

A shell's own start files run after the app sets PATH, so an rc file that
fronts another `magerie` would shadow the bundle's. `shell/` holds the zsh and
bash start files that run the user's own, then put `Resources/bin` first again
(#1444; Mac only, copied to `Resources/shell`). Windows does the same in
PowerShell's startup command (`src/platform/windows/ConPty.cpp`).

The agent dir (`run/`, `mcp-token`, `ssh/`) is `~/.magerie`
(`%USERPROFILE%\.magerie`), or `MAGERIE_AGENT_DIR` when that is set: the
launchers, the auth helpers and `magerie-route` all read it, and an app
outside `--test` publishes there too. A `--test` process sets it to its own
for every child (`src/core/runtime/TestEnvironment.h`, #1424), so a test
shell's CLI never sees a Magerie the person has open. A test that points the
CLI at a scratch home names its agent dir as well (`agentDirOf` in
`js/tests/terminal-cli-harness.tsx`).

- `bin/magerie`: the board CLI + launcher. `magerie board` / `tools` / `call` /
  `read` / `resources` / `ui` drive the board over `POST /cli` (plain text, curl only;
  exit code = status, 22 = tool error); `magerie claude` / `magerie codex` exec
  the harness with the board attached over MCP; `magerie env` prints the
  variables for any other MCP client; `magerie help` is written for agents.
  Forwards user arguments untouched; passes no permission flags.
- `bin/magerie-mcp-auth`: per-connection auth helper (same contract as the
  `~/.magerie/mcp-auth-helper.sh` that #531 registers for external Claude
  Code sessions). Reads `~/.magerie/mcp-token` (`$MAGERIE_AGENT_DIR/mcp-token`
  when set).

- `bin/agents/claude`, `bin/agents/codex` (and the `.cmd` twins): shims, so a
  person typing plain `claude` / `codex` in a Terminal node gets the board
  too (cold runs: a plain `claude -p` never noticed Magerie). The Terminal's
  PATH starts with `bin/agents`, then `bin`; the install hook only puts `bin`
  on the user PATH, so no shell outside Magerie sees them. Each runs
  `magerie __agent claude|codex`: the launcher finds the real command further
  down PATH (skipping any file marked `MAGERIE-AGENT-SHIM`; none found is
  exit 127, no loop), attaches the board as `magerie claude` does, and with
  no board to reach, or `MAGERIE_AGENT_SHIM=off`, runs the plain command.
  Arguments and the exit code pass through. The server name stays `magerie`,
  Connect's name, so the run's entry replaces a registered one instead of
  adding a second server. The full path of the real command skips the shim.
  A shell profile that prepends its own dir ahead of these (a zsh login
  shell's `path_helper`, an rc line) puts the real command first.
  Pinned by `js/tests/terminal-agent-shim.test.tsx`.

Windows twins (#618 P3), same PATH-only contract:

- `bin/magerie.cmd`: what PATH + PATHEXT resolve `magerie` to in pwsh,
  Windows PowerShell and cmd. A stub on purpose: it hands the argument tail
  (`%*`, quotes preserved) to `magerie-launcher.ps1` under
  `-NoProfile -ExecutionPolicy Bypass -File`, so the user's script policy
  never sees a .ps1 on PATH and spaces in arguments survive. Falls back to
  `powershell.exe` when `pwsh` is absent (the launcher is 5.1-compatible).
  Its last line leaves batch mode first (a `goto` to no label), so Ctrl+C
  ends the command, with no "Terminate batch job (Y/N)?".
- `bin/magerie-launcher.ps1`: the launcher body, the board verbs included.
  `board` / `tools` / `call` / `read` / `resources` POST `/cli` through
  .NET `HttpClient` (never throws on a 4xx, so the 422 body reaches stdout
  the same way on both PowerShell editions) and write the answer to stdout
  as raw UTF-8 bytes (no console code page in the loop). The `call` /
  `read` operands are cut from the process's raw command line (Win32
  `GetCommandLineW`): the `.cmd` hands its argument tail to `pwsh -File`
  verbatim, and that second parse would strip every bare quote from inline
  JSON. Stdin piped from the 5.1 edition arrives with a UTF-8 BOM; it is
  stripped. `Get-RouteArgs` returns its list with the unary comma
  (`return ,$list`): a one-element array comes back from a function as a
  bare string, and splatting a string hands `magerie-route` no argument at
  all, so every call with no option (no session id: any shell but an
  agent's) was refused with usage, exit 2 (#1424). Inline JSON is still subject to cmd's metacharacters
  (`& | < > ^`); JSON containing them goes through `@file` or `-`.
  `magerie claude` writes the
  `--mcp-config` JSON to a per-run temp file (URL + helper PATH only, never
  the token) instead of passing it inline, because inline JSON has to
  survive pwsh argument passing, an npm `.cmd` shim's `%*` and the CRT
  parser. The helper path is DOUBLE-quoted: both harnesses hand it to
  cmd.exe on Windows, where the POSIX launcher's single quotes are literal.
- `bin/magerie-mcp-auth.cmd`: the helper, the body of
  `buildAuthHelperScript(true)` in `js/src/mcp/transport.ts` plus one step
  first: in a Terminal-node shell it sends `MAGERIE_MCP_SHELL_TOKEN` (A0; so
  does the POSIX `magerie-mcp-auth`). Otherwise reads
  `%USERPROFILE%\.magerie\mcp-token` (`%MAGERIE_AGENT_DIR%\mcp-token` when set). `App::SetMCPEndpointPort` points
  `MAGERIE_MCP_HELPER` at this file on Windows.

What the harness executes for the helper, measured on the #618 P3 live
checkpoint: Claude Code 2.1.263 runs `headersHelper` as
`cmd.exe /d /s /c ""<helper path>""` (the `/s` form strips the outer quote
pair and keeps ours), which is why the launcher double-quotes the path. A
`magerie claude` session, interactive (`/exit`) or `-p`, never sent the MCP
DELETE on this box, so its MCP session stays open after the agent exits until
the shell exits or the server restarts (the title-pill indicator this once lit
was removed in `920402b2` for exactly this reason). Eviction is FIFO over the
session cap only, there is no idle timeout.

The board-control banner is drawn by the shell on Windows (it rides the
constant `-Command` startup string), not injected by the engine: conhost owns
the pseudoconsole screen and paints over anything the parser saw on its own.
See `IPtyFactory::PrintsBoardBanner`.

The copy into the bundle (`magerie_bundle_copy(Launcher_*)` in
`CMakeLists.txt`, #982) reruns on the next `cmake --build` whenever a file
here is edited, added or removed.
