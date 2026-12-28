#pragma once

#include <cstddef>
#include <cstdint>
#include <memory>
#include <string>

#include "terminal/TerminalTypes.h"  // TerminalBoardControl

namespace magerie {

// Platform PTY abstraction consumed by TerminalSession. One instance = one
// spawned child on one pseudo-terminal. Implementations: PosixPty
// (platform/apple/shared/, forkpty), ConPTY (platform/windows/, #561 P3).
//
// Threading contract: Read() is called ONLY from the session's reader thread
// and may block. Write()/Resize()/CloseAndTerminate() are called from the
// main thread. CloseAndTerminate() must cause a blocked Read() to return 0/-1
// promptly (closing the master fd does this on POSIX).
class IPty {
public:
    virtual ~IPty() = default;

    // Blocking read of up to `len` bytes. Returns bytes read, 0 on EOF
    // (child exited / pty closed), <0 on unrecoverable error.
    virtual ptrdiff_t Read(uint8_t* buf, size_t len) = 0;

    // Write all `len` bytes (loops over partial writes). Returns false on
    // unrecoverable error.
    virtual bool Write(const uint8_t* data, size_t len) = 0;

    virtual bool Resize(int cols, int rows) = 0;

    // Close the master side and terminate the child (SIGHUP semantics).
    // Idempotent. After this, WaitExit() must return promptly.
    virtual void CloseAndTerminate() = 0;

    // Reap the child and return its exit code (called from the reader thread
    // after Read() reports EOF, or after CloseAndTerminate()).
    virtual int WaitExit() = 0;

    // Test/introspection: whether the child ignores Ctrl+C. 1 = it ignores
    // it, 0 = it handles it, -1 = the concept does not apply (POSIX: ^C is a
    // signal raised by the pty's line discipline; there is no inherited
    // per-process bit). Windows: see ConPty.cpp, "Ctrl+C disposition".
    virtual int DebugIgnoresCtrlC() const { return -1; }

    // Test-only (#1286): once the child is reaped, the pid it had names
    // `pid` from here on, as if the OS had handed it to another process (a
    // test cannot make a real pid come round again). True when it took;
    // false, changing nothing, while the child is unreaped, so it can never
    // aim a signal at a live pid; false where the child is held by a handle,
    // not a pid (Windows).
    virtual bool DebugStandInPid(int pid) { (void)pid; return false; }

    // Whether what is typed now is a secret: 1 while the line discipline
    // has echo off in canonical mode (a password prompt: sudo, ssh,
    // read -s), 0 otherwise, -1 when the platform cannot tell (ConPTY does
    // not show the child's console mode). A line editor (zsh, readline,
    // vim) turns echo off too, but leaves canonical mode: that is not one.
    // Main thread.
    virtual int SecretInput() const { return -1; }
};

class IPtyFactory {
public:
    virtual ~IPtyFactory() = default;

    // Spawn the USER'S DEFAULT LOGIN SHELL (fixed argv — no command
    // parameter, see the security note in TerminalTypes.h) at the given grid size.
    // cwd empty = home directory. `bc` (#618) adds MAGERIE_MCP_URL,
    // MAGERIE_MCP_HELPER, MAGERIE_MCP_PID, MAGERIE_MCP_SHELL_TOKEN and a PATH prepend of bc.agentsDir and bc.binDir to the inherited
    // environment when bc.mcpUrl is non-empty; any inherited MAGERIE_MCP_*
    // is stripped first so a dev shell's values never leak in. Returns
    // nullptr on failure.
    virtual std::unique_ptr<IPty> SpawnDefaultShell(int cols, int rows,
                                                    const std::string& cwd,
                                                    const TerminalBoardControl& bc) = 0;

    // True when the spawned shell prints the board-control banner itself, so
    // the engine must NOT inject it into the session's parse queue. POSIX
    // (default): the shell's first output simply follows whatever the parser
    // already holds, so injection is exact. ConPTY: conhost owns the screen
    // and addresses every cell absolutely; it knows nothing about bytes the
    // parser saw on its own, so the shell's prompt paints OVER an injected
    // banner and the echo of the first command lands glued to its remnants
    // (measured on hardware, #618 P3). Windows therefore carries the banner
    // in the shell's constant startup command instead.
    virtual bool PrintsBoardBanner() const { return false; }

    // Test/introspection: this process's own Ctrl+C disposition, the one a
    // spawned child inherits. on = 1 / 0 sets it (ignore / handle), -1 only
    // reads it. Returns the state BEFORE the call (1 ignores, 0 handles), or
    // -1 where the concept does not apply (POSIX).
    virtual int DebugSetAppIgnoresCtrlC(int on) { (void)on; return -1; }

    // Test-only: whether a child spawned from now on starts with the OS's
    // critical-error pop-ups off. On = 1 / 0 sets it, -1 only reads it.
    // Returns the state BEFORE the call (1 off, 0 on), or -1 where there is
    // no such pop-up (POSIX). Windows: the app's own error mode, which a
    // child inherits; a shell that fails to start then exits with its status
    // code instead of raising "<shell> - Application Error" on the desktop,
    // so a pin can count the failures without a red run piling pop-ups onto
    // the screen of the person at the machine. Never set outside a test: a
    // user's program run in the terminal would lose its own error dialogs.
    virtual int DebugSetQuietChildErrors(int on) { (void)on; return -1; }

    // Test-only (#1444): the shell a spawn from now on starts in place of the
    // user's login shell, and changes to the environment it inherits ("K=V"
    // sets K, a bare "K" removes it), so a test can give a shell start files
    // of its own without touching the user's. An empty shell and no changes
    // put things back. False where it is not supported (Windows).
    virtual bool DebugSetShellForTests(const std::string& shell, const std::vector<std::string>& env) {
        (void)shell; (void)env;
        return false;
    }

    // Test-only (#1444): the startup command a spawned shell runs (Windows:
    // PowerShell's -Command), so a test can run it after a profile of its
    // own. A constant, no path in it. "" where there is none (POSIX).
    virtual std::string DebugStartupCommandForTests(bool boardReady) const {
        (void)boardReady;
        return {};
    }
};

// The two banner lines (#618). Shared between the engine (POSIX injection)
// and a PTY factory that prints them through the shell (Windows). Constant
// text; nothing document-controlled.
constexpr const char kBoardBannerReadyText[] =
    "Magerie board control ready: ask your agent, or run magerie help";
constexpr const char kBoardBannerOffText[] =
    "Magerie board control unavailable: the agent server could not start";

// Windows embeds both lines verbatim in a PowerShell single-quoted string
// and a cmd `echo` (ConPty.cpp BuildCommandLine), and widens them by byte
// copy. So: printable ASCII only, and none of ' & | < > ^ % " (a quote or a
// shell metacharacter would break every Windows Terminal node's startup).
// Checked here so the Mac build catches it too.
constexpr bool IsShellSafeBannerText(const char* s) {
    for (; *s; ++s) {
        const char c = *s;
        if (c < 0x20 || c > 0x7e) return false;
        if (c == '\'' || c == '&' || c == '|' || c == '<' || c == '>' || c == '^' || c == '%' || c == '"') return false;
    }
    return true;
}
static_assert(IsShellSafeBannerText(kBoardBannerReadyText), "board banner must be shell-safe ASCII (see above)");
static_assert(IsShellSafeBannerText(kBoardBannerOffText), "board banner must be shell-safe ASCII (see above)");

} // namespace magerie
