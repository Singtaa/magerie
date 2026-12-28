#pragma once

#include "terminal/TerminalTypes.h"
#include "terminal/Pty.h"
#include "input/KeyboardEvent.h"
#include <cstdint>
#include <functional>
#include <map>
#include <memory>
#include <string>
#include <vector>

namespace magerie {

class TerminalSession;  // private to TerminalEngine.cpp (owns all vterm state)

// The terminal engine, over an injected PTY factory: the platforms differ
// only there (PosixPty on macOS, ConPty on Windows).
class TerminalEngine {
public:
    explicit TerminalEngine(std::unique_ptr<IPtyFactory> ptyFactory);
    ~TerminalEngine();

    // Publish (or clear, with an empty mcpUrl) the board-control environment
    // used by every session spawned from now on. Live sessions keep the
    // environment they were born with (the shell would not see a change).
    void SetBoardControl(const TerminalBoardControl& bc) { _boardControl = bc; }

    // Surfaced as magerie.terminal.isAvailable(); false renders the Terminal
    // node's graceful "unavailable" state.
    bool IsAvailable() const { return _ptyFactory != nullptr; }
    TerminalCapabilities Capabilities() const { return { IsAvailable() }; }

    // Spawn the user's default login shell in a new PTY. Returns the session
    // id, or "" on failure. cwd may be empty (home directory). There is
    // deliberately no command/argv parameter.
    std::string CreateSession(int cols, int rows, const std::string& cwd);
    bool ResizeSession(const std::string& id, int cols, int rows);
    // Terminate the child (SIGHUP via PTY close) and reap the session.
    void KillSession(const std::string& id);
    bool GetStatus(const std::string& id, TerminalStatus& out);
    // IPty::SecretInput for a session; -1 for an unknown one.
    int SecretInput(const std::string& id);

    // Render pull (TerminalElement, every frame)
    // Fill `out` with the attribute runs of screen row `row` (0-based).
    // Returns false when the session/row doesn't exist. `out` is cleared.
    bool GetRowRuns(const std::string& id, int row, std::vector<TerminalRun>& out);
    bool GetCursor(const std::string& id, int& row, int& col, bool& visible);

    // Scrollback viewing (#561 P2)
    // Rows currently scrolled back into history (0 = live screen). While
    // > 0, GetRowRuns serves history lines at the top of the viewport.
    int GetScrollOffset(const std::string& id);
    // Scroll by +rows into history / -rows toward live. Returns true when
    // the offset actually changed (false at the clamp edges, in the alt
    // screen, or for unknown sessions). Any key input snaps back to live.
    bool ScrollBy(const std::string& id, int rows);
    // True while the app is on the alternate screen (htop/vim): no
    // scrollback there; the element converts wheel to arrow keys instead.
    bool IsAltScreen(const std::string& id);

    // Plain text of the display-row range [startRow..endRow] with column
    // bounds on the first/last row (grid columns, inclusive). Rows are
    // VIEWPORT rows (honoring the scroll offset). Trailing blanks per row
    // are trimmed; rows join with '\n'. Selection copy reads through this.
    std::string GetTextRange(const std::string& id, int startRow, int startCol,
                                     int endRow, int endCol);

    // Native input path (TerminalElement only, never JS-bound)
    void KeyInput(const std::string& id, const KeyboardEvent& ev);
    // Mouse reporting (#561 P4). GetMouseMode mirrors the app's DECSET
    // request (0 = none, 1 = clicks, 2 = clicks+drag, 3 = all motion); the
    // element only forwards pointer events while it's non-zero (Shift held
    // = local selection escape hatch, the iTerm2 convention). vterm encodes
    // per whichever protocol the app negotiated (SGR 1006 etc.). button:
    // 1=left 2=middle 3=right, 4/5 = wheel up/down.
    int GetMouseMode(const std::string& id);
    void MouseButton(const std::string& id, int row, int col, int button,
                             bool pressed, uint32_t modifiers);
    void MouseMove(const std::string& id, int row, int col, uint32_t modifiers);
    // Bracketed paste of clipboard text (native Edit-menu path, #561 P2).
    void PasteText(const std::string& id, const std::string& utf8);

    // Main-thread frame pump (called from App::Update next to the video
    // tick): drain a bounded slice of pending PTY bytes into each session's
    // parser. Returns true when any visible content changed (respects DEC
    // 2026 synchronized-output holds).
    bool Tick();

    // Record Mode (src/core/record/): called on the main thread with the
    // bytes each Tick parses, per session, as the screen sees them. A take
    // keeps them so a replay plays the output without a shell. Null clears.
    using OutputTap = std::function<void(const std::string& sessionId, const uint8_t* data, size_t size)>;
    void SetOutputTap(OutputTap tap) { _outputTap = std::move(tap); }

    // Main thread: PTY bytes or an exit still wait for Tick (it parses a
    // bounded slice per call), so the main loop keeps ticking (App::WantsFrame).
    // Arrival itself wakes the loop from the reader thread.
    bool HasPending() const;

    // Shutdown: close PTYs and join reader threads. Must run BEFORE the task
    // queues are torn down (App::Shutdown ordering).
    void StopAll();

    // Test/introspection: tail of the bytes recently WRITTEN to the PTY
    // (key/mouse encodings, query replies). Lets pins assert the exact wire
    // bytes on every platform instead of relying on shell echo.
    std::string DebugGetRecentWrites(const std::string& id);

    // Test/introspection: the whole visible grid as newline-joined rows with
    // trailing blanks trimmed. Also the future MCP read surface.
    std::string DebugGetScreenText(const std::string& id);

    // Test/introspection: whether the session's shell ignores Ctrl+C (1),
    // handles it (0), or the concept does not apply (-1). See
    // IPty::DebugIgnoresCtrlC.
    int DebugShellIgnoresCtrlC(const std::string& id);

    // Test-only: the session's reaped shell's pid now names `pid`, a stand-in
    // for the OS reusing it (#1286). False for an unknown session or one whose
    // shell is not reaped. See IPty::DebugStandInPid.
    bool DebugStandInPid(const std::string& id, int pid);

    // Test/introspection: read (on = -1) or set (1 / 0) the app's own Ctrl+C
    // disposition; returns the state before the call, -1 where it does not
    // apply. See IPtyFactory::DebugSetAppIgnoresCtrlC.
    int DebugSetAppIgnoresCtrlC(int on);

    // Test/introspection: the exit codes of the shells this engine ended
    // (killSession, StopAll), oldest first, and clear the list. A shell that
    // failed to start because its console went away mid-start shows up here
    // (Windows: 0xC0000142, STATUS_DLL_INIT_FAILED).
    std::vector<int> DebugTakeReapedExitCodes();

    // Test/introspection: whether shells spawned from now on start with the
    // OS's critical-error pop-ups off (1 / 0 sets, -1 reads); returns the
    // state before the call, -1 where it does not apply. See
    // IPtyFactory::DebugSetQuietChildErrors.
    int DebugSetQuietChildErrors(int on);
    // IPtyFactory::DebugSetShellForTests.
    bool DebugSetShellForTests(const std::string& shell, const std::vector<std::string>& env);
    // IPtyFactory::DebugStartupCommandForTests.
    std::string DebugStartupCommandForTests(bool boardReady) const;

private:
    TerminalSession* Find(const std::string& id);
    // Stops a session and records its shell's exit code (DebugTakeReapedExitCodes).
    void StopAndRecord(TerminalSession& s);

    std::unique_ptr<IPtyFactory> _ptyFactory;
    TerminalBoardControl _boardControl;
    OutputTap _outputTap;
    std::map<std::string, std::unique_ptr<TerminalSession>> _sessions;
    uint64_t _nextId = 1;
    std::vector<int> _reapedExitCodes;   // the last kMaxReapedExitCodes, oldest first
};

// A new engine for an App: TerminalEngine over the platform's PTY factory
// (PosixPty on macOS, ConPty on Windows). The one spelling of
// PlatformServices' createTerminalEngine (runtime/PlatformServices.h); fails
// loudly before install.
std::unique_ptr<TerminalEngine> CreateTerminalEngine();

} // namespace magerie
