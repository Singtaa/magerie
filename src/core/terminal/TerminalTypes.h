#pragma once

#include "Types.h"
#include <cstdint>
#include <string>
#include <vector>

namespace magerie {

// Terminal domain (#561): PTY-backed terminal sessions for the Terminal node.
//
// Architecture (docs/archive/reviews/terminal-node-research-2026-08-18.md rev 2):
// libvterm (vendored, ./libvterm/) parses VT bytes into a cell grid; a
// dedicated reader thread per session feeds raw PTY bytes into a queue; the
// main-thread Tick() pump drains a bounded amount per frame into the parser.
// TerminalElement pulls render data through TerminalEngine each frame; no
// vterm types leak past it.
//
// SECURITY (see research doc §5 + core/os/README.md): there is NO
// write-bytes entry point on the JS surface. KeyInput/PasteText are called
// from TerminalElement's NATIVE key path only and are not bound to JS.
// Sessions spawn the user's default login shell with a fixed argv; cwd is the
// only knob. Script nodes can at most open an idle shell.

// Per-capability availability, IVideoEngine pattern.
struct TerminalCapabilities {
    bool sessions = false;  // create/resize/kill PTY sessions + render pull
};

// One run of consecutive same-attribute cells on a screen row, resolved to
// concrete colors (reverse-video already applied). Produced by the engine,
// consumed by TerminalElement's two-pass painter.
struct TerminalRun {
    std::string text;    // UTF-8; empty cells materialize as spaces
    int startCol = 0;    // grid column of the first cell
    int widthCols = 0;   // total cell width of the run (wide chars count 2)
    // Per-cluster structure for grid-exact drawing (one entry per vterm
    // cell): UTF-8 byte length of the cluster inside `text`, and the grid
    // cells it occupies (1 or 2). Feeds ITextEngine::DrawMonospaceCells so
    // mixed-width content (CJK, fallback symbols) pins to its columns.
    std::vector<uint16_t> clusterBytes;
    std::vector<uint8_t> clusterCells;
    Color fg = Color::White();
    Color bg = Color(0, 0, 0, 1);
    bool bold = false;
    bool italic = false;
    bool underline = false;
    bool strikethrough = false;
};

struct TerminalStatus {
    bool running = false;
    int exitCode = -1;
    int cols = 0;
    int rows = 0;
    std::string title;   // OSC 0/2 window title, empty until the app sets one
    int secretInput = -1;  // IPty::SecretInput: 1 a password prompt, 0 not, -1 cannot tell
};

// Board-control environment for spawned shells (#618). Composed by
// App from the bound MCP port and the bundle's Resources dir, NEVER from JS
// or document data (the #561 posture: nothing document-controlled reaches
// the child's argv or environment). Empty mcpUrl = board control off; the
// PTY factories then inject nothing and the banner says so.
struct TerminalBoardControl {
    std::string mcpUrl;      // http://127.0.0.1:<port>/mcp, "" when off
    std::string helperPath;  // Resources/bin/magerie-mcp-auth
    std::string binDir;      // Resources/bin, prepended to PATH
    // Resources/shell (#1444): zsh and bash start files that run the user's
    // own, then put binDir first again, so an rc file's PATH cannot shadow
    // the bundle's `magerie`. Bundle resources, never document data. Empty on
    // Windows, where PowerShell's startup command does the same.
    std::string shellDir;
    // Resources/bin/agents, ahead of binDir on PATH: the claude / codex shims
    // that run `magerie claude|codex` (a person's plain `claude` in a
    // Terminal reaches this board). Only a Terminal shell's PATH holds it;
    // the install's PATH entry is binDir, so claude elsewhere is untouched.
    // Always binDir + "/agents": the start files front it from
    // MAGERIE_SHELL_BIN alone.
    std::string agentsDir;
    // This process's pid (MAGERIE_MCP_PID): names the app's runtime file,
    // ~/.magerie/run/<pid>.info. A shell's environment is fixed at spawn,
    // so when the server later moves port the CLI reads the live URL from
    // that file instead of the stale MAGERIE_MCP_URL (#694).
    std::string appPid;
    // This board's window id (MAGERIE_MCP_WINDOW, "w2"): App::AgentWindowId.
    // With the pid it names the shell's own window among the runtime file's
    // window= lines, so a bare `magerie` in a Terminal node reaches its own
    // window (docs/design/driving-magerie.md).
    std::string windowId;
    // This app's per-launch shell credential (MAGERIE_MCP_SHELL_TOKEN, A0):
    // the only one its server accepts while the Agent Server switch is off
    // and Terminal nodes alone keep it up. See runtime/AgentShellToken.h.
    std::string shellToken;
    // Per-spawn: the engine's own session id ("term-3"), filled in by
    // CreateSession, never by a caller. Reaches the shell as
    // MAGERIE_TERMINAL_ID: the machine-checkable "which Magerie shell is
    // this" signal (TERM_PROGRAM=Magerie says "a Magerie shell" at all).
    // Engine-generated, so nothing document-controlled is involved.
    std::string terminalId;
};

} // namespace magerie
