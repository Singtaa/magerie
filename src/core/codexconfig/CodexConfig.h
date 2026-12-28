#pragma once

// Codex's MCP entry for Magerie: one [mcp_servers.magerie] table in Codex's
// config.toml (~/.codex, or $CODEX_HOME), written from the Mac app menu's
// Connect Codex to Magerie. Codex's own `codex mcp add`
// has no http_headers_helper, so Magerie writes the table itself.
//
// The file is a person's: it is parsed whole before (not TOML: nothing is
// written, the parse error is said) and after (every key outside
// mcp_servers.magerie must read the same, or nothing is written). The edit
// is a text splice: only the lines of the magerie table and its
// [mcp_servers.magerie.*] sub-tables change, every other byte stays (line
// endings, a BOM, a missing final newline, comments). A magerie entry
// Magerie did not write (another URL, a command, an inline table) is named
// and left alone. The write goes through fs::UpdateFileIfUnchanged: a temp
// file beside it, then one rename, only while the file still holds what was
// read (an edit made meanwhile redoes the edit, never lost); a symlink's
// target is written, its mode kept.
//
// Blocking file I/O: run on a worker. Binding: scripting/bindings/MCPBindings.cpp.

#include <functional>
#include <string>

namespace magerie::codexconfig {

// What the table says.
struct Entry {
    std::string url;     // http://127.0.0.1:<port>/mcp
    std::string helper;  // the command Codex runs for the Authorization header
    // Whether another live Magerie serves the URL now in Magerie's table:
    // then the table is that instance's and stays (Kept; Codex review high
    // 3). Unset: never.
    std::function<bool(const std::string& url)> servedElsewhere;
};

enum class State {
    Written,      // connect: the table added or replaced
    Unchanged,    // connect: the table already said this; nothing written
    Kept,         // Magerie's table points at another live Magerie; left (both ways)
    Removed,      // disconnect: Magerie's table taken out
    NotThere,     // disconnect: no magerie entry; nothing written
    NoCodex,      // the Codex folder is missing: Codex is not installed
    Unparseable,  // config.toml is not TOML; nothing written
    Foreign,      // a magerie entry Magerie did not write; left alone
    Theirs,       // disconnect: Magerie's table holds keys of the person's; left
    Failed,       // a read or write failed, or the after-parse refused
};

// "written", "unchanged", ... (the binding's code for JS).
const char* StateCode(State state);

// An edit of config.toml's text, no files: `entry` null removes Magerie's
// table. `text` is the new file when `state` is Written or Removed. The
// table is Magerie's only with a loopback URL and exactly `ownHelper` (the
// helper command Magerie writes, HelperCommand); else it is Foreign. On a
// Connect over Magerie's table, only the url and helper lines change.
struct Edit {
    State state = State::Failed;
    std::string text;
    std::string detail;  // in words: the parse error, the foreign entry
};
// `servedElsewhere`: whether another live Magerie serves a URL (Kept), on
// Connect and on Disconnect alike (Codex re-review high 3). A Disconnect
// leaves a table holding keys of the person's (Theirs, named; low 11).
Edit EditConfig(const std::string& text, const Entry* entry, const std::string& ownHelper,
                const std::function<bool(const std::string& url)>& servedElsewhere = {});

// What a connect or disconnect did to the file.
struct Outcome {
    State state = State::Failed;
    std::string path;    // config.toml
    std::string detail;
};

// $CODEX_HOME (read wide on Windows), else ~/.codex.
std::string DefaultCodexDir();

// The helper command for http_headers_helper: the path quoted for the shell
// Codex runs it in (single quotes; `windows`: double quotes), as
// `magerie codex` passes it.
std::string HelperCommand(const std::string& helperPath, bool windows);

Outcome Connect(const std::string& codexDir, const Entry& entry);
// `ownHelper`: the helper command Magerie writes; a magerie table with
// another is someone else's and stays, as does one another live Magerie
// serves (`servedElsewhere`).
Outcome Disconnect(const std::string& codexDir, const std::string& ownHelper,
                   const std::function<bool(const std::string& url)>& servedElsewhere = {});

// Tests only: `text` is appended to config.toml once, after the next Connect
// or Disconnect reads it and before it writes: an edit by someone else (Codex,
// the person) landing in between. The write's own last windows have the fs
// seam (fs::RaceNextReplaceForTests). "" clears it.
void SetRaceForTests(const std::string& text);

} // namespace magerie::codexconfig
