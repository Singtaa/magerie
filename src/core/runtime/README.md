# Runtime

Process-level foundation utilities: the main loop's wake and pacing, where the user's data lives, per-process temp and cache folders, test-mode configuration, crash-test kill points, the agent runtime file and shell token, and the source stamp. One process has one of each; none belongs to an App.

**Layer:** foundation (layer 1, `docs/architecture.md` "Dependency direction, native"). It includes `fs/`, the generated build headers and the standard library, plus OS process calls (pid, kill, the executable path) behind `#if` until the os shim takes them (#926 A13), so any subsystem may include it. `scripts/check-native-layers.mjs` gates the direction.

## Files

### `PlatformServices.h` / `PlatformServices.cpp`

The process-wide platform services (#926 A13): file system, updater, dialogs, inference, clipboard, and the factories that make each App's video and terminal engines. Each entry point (`main.mm`, `WinMain.cpp`) builds them and calls `InstallPlatformServices` once, before any window, App or session; they are never deleted, so they outlive every App, static destructor and atexit handler (the static exit guard below included). `Platform()` before install fails loudly (throws under `--test`, aborts otherwise). Read only through the views `GetFileSystem()`, `GetUpdater()`, `GetDialogs()`, `GetInference()`, `GetClipboard()`, `CreateVideoEngine()`, `CreateTerminalEngine()`; `HasPlatform()` has one caller, the update-feed token; `scripts/check-platform-services.mjs` holds all three. Per-window things (renderer, text engine) stay per App.

### `BoardNames.h` / `BoardNames.cpp`

A new, empty window's default name, "Board N": the lowest number no board open on this machine has (this process's boards, every live Magerie's run-file `board=`, and claims other processes hold). A claim is an OS lock on `<agent dir>/board-names/<n>.lock`, so two apps starting at once never share a number; it lasts while the board keeps the name (`App::SetDocumentName` -> `NoteName`; `App`'s destructor -> `Forget`). JS: `magerie.document.claimBoardName(prefix)` (`js/src/document/boardNames.ts`); tests: `_boardNamesForTests`.

### `AgentRuntimeFile.h` / `AgentRuntimeFile.cpp`

One `~/.magerie/run/<pid>.info` per running process (flat `key=value`: pid, app (`Magerie`), version, start time, last window focus, agent server on/off, bound port + `http://127.0.0.1` URL, the bundle's `bin`), so a shell outside the app can find the live instance (H2, `docs/agent-access-research.md`). `OtherHeadlessWithUnsaved()` reads the others' files for the Windows updater, which must not end an agent's unsaved board (#1512). Process-level, not per-App. `EnableDefault()` at the first `InitializeJavaScript` (never under `--test`), `Publish()` from `App::SetMCPEndpointPort`, `NoteFocused()` from each platform's window-focus handler (re-publishes the last bound state, never turns publishing on), removal by a static exit guard; each publish prunes files whose pid is dead. A write that fails (on Windows any reader holding the file fails the replace, #857) is logged and retried by `AgentRuntimeFile::Tick` (run by `App::Update` / `App::Service`, its `Deadline()` folded into `App::NextDeadline`) on a backoff from 25 ms to 10 s until one lands; meanwhile an empty `<pid>.info.pending` beside the file tells readers it is behind (the CLI then says to try again, not that the server is off). Tests use `magerie.mcp._setRuntimeDirForTests(dir)` and `_noteFocusedAtForTests(ms)` (0 clears the stamp). `SetAdvertised(false)` (`magerie.mcp.setAdvertised`) makes a bound server read `server=off` plus `shells=on`, with no port or url: the Agent Server switch is off and only Terminal-node demand keeps it up (A0, `docs/agent-review.md`).

### `AgentLog.h` / `AgentLog.cpp`

The instance's recent log (headless slice 2, `docs/design/headless.md`): one process-level ring of the newest 2000 lines, each cut at 1 KB, of four kinds: `stderr` (fd 2 through `os/StderrTee.h`, from `AgentLog::Start()` in `App::InitializeJavaScript`), `console` (the JS console, which `JSRuntime` hands to `AgentLog::Console` and echoes to the original stream, so a warning is never read back in twice), `tool` (the MCP server's line per call: name, ok or error, ms) and `dialog` (`NoteSuppressedDialog` for one answered with nobody there, the person's answer for a real one). Every instance keeps the ring; a headless one also writes `~/.magerie/run/<pid>.log` (UTC `HH:MM:SS.mmmZ kind text`, rotated once at 8 MB, removed with the runtime file on a clean exit), named by the runtime file's `log=`. Thread-safe; nothing in it writes to stderr. JS: `magerie.agentLog` (`AgentLogBindings.cpp`), read by the `logs` tool. Test: `js/tests/agent-log.test.tsx`.

### `AgentShellToken.h` / `AgentShellToken.cpp`

The per-launch credential of this app's own Terminal-node shells (A0, agent plan item 16): 24 CSPRNG bytes, minted on first use, held only in process memory and in the shells' `MAGERIE_MCP_SHELL_TOKEN` (composed into `TerminalBoardControl` by `App::SetMCPEndpointPort`). JS never sees it; the transport asks `magerie.mcp.isShellAuthorization(header)` (constant-time). With the switch off it is the only credential the server takes.

### `TestTempDir.h` / `TestTempDir.cpp`

Under `--test`, `magerie.fs.tempDir` is `<platform temp dir>/magerie-test-<pid>`, created on first use (#697): concurrent test binaries building `join(tempDir, name + Date.now())` no longer pick the same file. Folders of dead pids are pruned when a new test process creates its own. The process deletes nothing at exit; `test.sh` / `test.ps1` remove a GREEN run's folders (the runner prints its own as `__TEST_TEMP_DIR__`), so only a failed run's files stay, until the next run. Normal launches are unchanged. On the Mac, `TempDir()` honours `$TMPDIR` before `NSTemporaryDirectory`.

### `TestEnvironment.h` / `TestEnvironment.cpp`

What a `--test` process hands every child it starts (#1424). `InstallPlatformServices` calls `Isolate` once under --test: it removes every variable that steers the `magerie` CLI to an instance (`RoutingVariables()`: a Terminal node's `MAGERIE_MCP_*`, `MAGERIE_TARGET` / `MAGERIE_INSTANCE` / `MAGERIE_INSTANCE_OWNER`, `MAGERIE_SESSION` and an agent shell's `CLAUDE_CODE_SESSION_ID`, `MAGERIE_HOST`, `MAGERIE_ROUTE`) and sets `MAGERIE_AGENT_DIR` to this run's own agent dir (`AppData::AgentDirFor(fs, true)`), which `magerie-route`, both launchers and both auth helpers read before `~/.magerie`. So a test shell's CLI lists, resolves and authenticates against this run's runtime files only, and a run behaves the same from an agent shell, a Scheduled Task or a Magerie Terminal node. #1424 as it happened: the Windows launcher dropped the router's verb when it had no option to pass, and every agent-started run hid it with the agent's session id. Uses `os::SetEnv` / `os::UnsetEnv`. Pinned by `js/tests/test-run-environment.test.tsx`.

### `ProcessCacheDir.h` / `ProcessCacheDir.cpp`

Per-process cache folders in a temp dir several processes share (a dev build beside the real one, test binaries). `For(base, name)` is `<base>/<name>/<pid>`, created, with the dead-pid folders beside it deleted on every call; `PruneDead(fs, parent, prefix)` is that sweep, which TestTempDir also uses for its `magerie-test-<pid>` folders. A live process's folder is never touched, however old its files. JS reaches it as `magerie.fs.processCacheDir(name)` (under `tempDir`, so the test dir under `--test`); the Timeline still cache (`js/src/app/useTimelineStills.ts`) is its first user.

### `AppDataDir.h` / `AppDataDir.cpp`

Where the user's Magerie data lives, kept apart between the real app and a dev launch. `AppData::IsDev(fs)` (read each call, never latched) is true for a dev build (the dev marker) whose bundle id is not the real one (`com.magerie.app`, which only `the staging script` stamps back, for staged builds); Windows has no bundle id, so the dev marker alone decides there. `Dir(fs)` is `~/.magerie` or `~/.magerie-dev` (settings.json, the User Library), `SessionDirName(fs)` is `magerie-session` or `magerie-session-dev` under the temp dir, and JS names drafts `magerie-draft-` or `magerie-dev-draft-` (`js/src/document/draft.ts`). `AgentDir(fs)` is `~/.magerie` for every build: agent discovery (`run/`, the MCP token and auth helper) is shared on purpose; `$MAGERIE_AGENT_DIR` outside --test, the folder the CLI side reads too (TestEnvironment below). Under --test it is `<TestTempDir>/agent` (`AgentDirFor(fs, testMode)`): a test run never reads or writes the person's own, whose README and auth helper a suite's agent server once rewrote to name its harness build (pinned by `js/tests/agent-dir-test-isolation.test.tsx`). `DataDirFor(fs, name, testMode)` is `<Dir>/<name>`, or `<TestTempDir>/<name>` under --test so no test touches a dev launch's data (#984): `SessionRoot`, `UserLibraryDir`, `WorkingRoot`. JS: `magerie.fs.appDataDir` (`ScriptDir(fs)`: `Dir`, or `<TestTempDir>/app-data` under --test, so no test resolves the person's own; a test that mounted the App made and scanned `~/.magerie-dev/takes`, #1403), `agentDir`, `appDataIsDev`, `userLibraryDir`; the rules as pure functions are `magerie._appDataIsDevForTests` and `magerie.fs._appDataDirForTests` / `_userLibraryDirForTests` / `_agentDirForTests`. Pinned by `js/tests/dev-app-data.test.tsx`; `scripts/check-harness-identity.mjs` fails a `.magerie` / session / draft name literal anywhere else in `src/` or `js/src/`.

### `RealDataGuard.h` / `RealDataGuard.cpp`

No test run reaches the person's own Magerie data from C++ (#1405, the native side of #1403's JS guard). Under --test, `InstallPlatformServices` wraps the platform file system: every call forwards, and each one naming a path in `<home>/.magerie`, `<home>/.magerie-dev` or the videos folder's `Magerie Takes` (added by `DialogBindings.cpp`, since `runtime` cannot reach the dialogs provider) is noted, at most 256 kept. Pure path arithmetic (`Join`, `Dirname`, `Basename`, `Extname`, the folder getters) is not. `magerie.fs._nativeRealDataTouchesForTests` takes the notes and `js/tests/framework/app-data-guard.ts` fails the test that made them. A caller that opens a file without the file system (`std::filesystem`, `fopen`, sqlite) is outside it. Pinned by `js/tests/dev-app-data.test.tsx`.

### `SessionLog.h` / `SessionLog.cpp`

The session log (#1079): a launch whose stderr would otherwise go nowhere writes its CRT and iostream output to `<SessionRoot>/logs/<pid>.log`. This file holds the folder (`Dir`), the name and the prune: before a run opens its log, `ToPrune` names the earlier runs to delete so the newest `kKeep` (5, the new one included) stay, within `kMaxTotalBytes` (64 MB); a name that is not `<digits>.log` is never touched. The platform opens and captures (Windows: `platform/windows/WindowsTestLog.cpp`, which also points `MAGERIE_SESSION_LOG` at it for the agent instance's `logPath`). Pinned by `js/tests/session-log.test.tsx` (`magerie._sessionLogsToPruneForTests`) and the golden path's session-log step.

### `CrashKillPoint.h` / `CrashKillPoint.cpp`

Crash-test kill points for `golden-path --crash`: `CrashKillPointForTests(point)` ends the process with SIGKILL (TerminateProcess on Windows) the first time it reaches `point` while `MAGERIE_TIMELAPSE_KILL_AT=<point>` and the `MAGERIE_TIMELAPSE_KILL_ARM` file exists. Shared by the canvas (timelapse segments, #778 layer files and their sweep) and the session (backup rotation), so neither calls into the other. The header lists every point.

### `MainLoop.h` / `MainLoop.cpp`
Frames only for drawing (display-link P2); the shape the Mac driver and the Windows frame loop (`WindowsFrameLoop.cpp`) share. Non-drawing work (agent requests, JS timers, terminal output) `Wake()`s the loop. `RegisterPendingProbe` and `ReportStall` (FRAME-DIAG) flag work that waited for a frame. API changes need both platform owners.

### `PenLatencyStats.h` / `PenLatencyStats.cpp`
The pen-to-screen delay's numbers and its `[pen-lat]` line (`MAGERIE_PEN_LATENCY`, off by default): `PointerArrivals` (what `App::OnPointerEvent` stamps), `FrameTimes` (one frame's times, which the Mac's `platform/apple/shared/PenLatency.mm` fills) and `Span` (the line). Std only, so the bindings and the platforms include it. How to read the line: `platform/apple/shared/README.md` "Pen-to-screen delay"; pinned by `js/tests/pen-latency-line.test.tsx`.

### `TestConfig.h` / `TestConfig.cpp`
Configuration for automated UI testing mode.

`--dev-ui` / `MAGERIE_DEV_UI=1` (the UI injection surface in a normal run) is honoured only by a development build: `IsDevBuild()` reads `MAGERIE_DEV_BUILD_ENABLED` from the generated `MagerieDevBuild.h` (template `MagerieDevBuild.h.in`, CMake option `MAGERIE_DEV_BUILD`, OFF by default). `run.sh` / `test.sh` / `run.ps1` / `test.ps1` configure ON; the release lanes configure OFF and then check the built executable, which carries exactly one marker string, `magerie:dev-build=0` or `=1` (a skipped build reuses whatever binary is on disk). A release build prints one stderr line and ignores the flag (agent plan item 20, A5 in `docs/agent-review.md`). `TestConfig.cpp` is the header's only includer, so flipping the option recompiles one file.

### `SourceStamp.h` / `SourceStamp.cpp`
`SourceStamp()`: the content hash of the native sources this binary was built from (#922 M18). `scripts/source-stamp.mjs` writes the generated `MagerieSourceStamp.h` every build (CMake target `SourceStamp`), rewriting it only when the hash changes; `SourceStamp.cpp` is its only includer and compiles it in as the literal `MAGERIE_SOURCE_STAMP=<16 hex>`, which `test.ps1 -NoBuild` / `test.sh --no-build` read back off the binary and refuse when it is not the tree's. JS reads it as `magerie.sourceStamp`.

**Usage** (TestConfig):
```cpp
// Parse CLI arguments at startup
magerie::g_testConfig = magerie::TestConfig::Parse(argc, argv);

if (magerie::g_testConfig.testMode) {
    // Set up exit callback
    magerie::g_testConfig.exitCallback = [](int code) {
        // Exit application with code
    };
}
```

**CLI Flags**:
- `--test` or `--test=<path>` - Enable test mode, load test-bundle.js
- `--headless` - Sets `headless` (offscreen rendering); parsed, not acted on by the platform layers today

**Exit Handling**:
The `magerie.exitApp(code)` JS function calls `g_testConfig.RequestExit(code)`, which triggers the platform's exit callback to terminate the app with the given exit code.

See [js/tests/README.md](../../../js/tests/README.md) for test framework documentation.
