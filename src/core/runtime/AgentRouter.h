#pragma once

#include <string>
#include <vector>

namespace magerie {

// Which running Magerie window a command outside the app means: the one copy
// of that rule (docs/design/driving-magerie.md). It reads the runtime files
// every Magerie process writes (~/.magerie/run/<pid>.info, AgentRuntimeFile.h)
// and nothing else: no network, no app state. Two users: magerie-route
// (src/tools/route), the small native tool the `magerie` CLI asks on every
// call, and the app itself (AgentRuntimeFile::FindOtherInstanceOnPort). Depends
// on os/Process.h only, so the tool stays small and starts in milliseconds.
namespace AgentRouter {

// One window of a process: its own agent server (0 = off).
struct Window {
    std::string id;          // "w1", "w2", ...; "" for a file from a build without window= lines
    int port = 0;
    long long focusedMs = 0;
    bool dirty = false;
    std::string board;       // the board's name, the title bar pill ("Board 3"); "" from an older build
    std::string document;    // a path, or "untitled"
    std::string url;         // the file's own url= (a file without window= lines); "" = the port's
};

// One live Magerie process, as its runtime file says.
struct Instance {
    long pid = 0;
    std::string kind;        // "window" or "headless"
    std::string name;        // a headless instance's --name, else ""
    std::string version;
    std::string owner;       // the session that started a headless one (owner=), else ""
    bool agentWindow = false; // agent=window: a window a session started (magerie start --window)
    std::string bin;         // its bundle's Resources/bin
    std::string log;
    bool serverOn = false;   // server=on
    bool shellsOnly = false; // shells=on: bound for its own Terminal-node shells only
    bool behind = false;     // a <pid>.info.pending beside it: the file is older than the app
    long long startedMs = 0;
    long long focusedMs = 0;
    std::vector<Window> windows;
};

// A window a command can reach: a live process whose server is on, and the
// window's own port.
struct Target {
    std::string id;          // "<pid>/<window>", "<pid>" for an older file, or a headless name
    long pid = 0;
    std::string window;
    std::string kind;
    std::string name;
    std::string version;
    std::string url;         // http://127.0.0.1:<port>/mcp
    int port = 0;
    std::string document;
    std::string board;       // the board's name ("Foobar"), what the person reads on screen
    bool dirty = false;
    bool frontmost = false;  // the window focused last, of every window running
    bool yours = false;      // a headless one this session started
    std::string bin;
    std::string owner;
    bool agentWindow = false; // a window a session started: it quits on stop, as a headless one does
};

// Every live Magerie of this user whose runtime file is in `runDir`. A file
// whose pid is gone, or now names another program, is skipped.
std::vector<Instance> ReadInstances(const std::string& runDir);

// The reachable windows, frontmost first then by pid and window id. `session`
// (may be "") marks the headless ones that session started as yours.
std::vector<Target> TargetsOf(const std::vector<Instance>& instances, const std::string& session);

// How a command reached its target. The app reads it from the request
// (`guard`), so the write rule lives with the tools that know they write.
enum class How {
    Named,          // --target named it
    Only,           // nothing named, and it is the only one running
    Home,           // nothing named, and this shell is in its Terminal node
    FrontmostRead,  // nothing named, several open: reads take the frontmost window, writes are refused
    Frontmost,      // --target frontmost: reads only
};

// A Terminal node's shell knows its own app and window (MAGERIE_MCP_PID,
// MAGERIE_WINDOW) and the URL it was spawned with (MAGERIE_MCP_URL).
struct Home {
    long pid = 0;
    std::string window;
    std::string url;
};

struct Resolved {
    int exitCode = 0;        // 0 = found; 2 usage, 3 not reachable, 4 name one (the CLI's exit codes)
    std::string error;       // what to tell the agent when exitCode != 0, with the fix
    Target target;
    How how = How::Named;
    size_t open = 0;         // how many targets are open
};

// The target `spec` names ("" = none), by: frontmost; a pid; <pid>/<window>;
// a headless name; else a name: the board's name or the document's path, file
// name or name without .mage, ignoring case, an exact match before a prefix
// before a part. Several matches at the first level that has any are refused.
// No target id contains ':', which a host part will use (design section 8).
Resolved Resolve(const std::vector<Instance>& instances, const std::string& spec, const Home& home, const std::string& session);

// `magerie list`: a short table (the default) or JSON.
std::string FormatList(const std::vector<Instance>& instances, const std::string& session, bool json);

// What `magerie run` adds on stderr after it ran on a headless Magerie of its
// own while another board is open (a person's window, or another headless
// Magerie): on exit 0, the open board did not change and the command that
// builds on it; on exit 22 (the script or a tool refused), that it ran on a
// new empty board, not the open one, and how to name it. "" for any other
// exit, or when nothing else is open. `self` is the run's own app (left
// out); `script` the script as the command named it; `exitCode` the run's.
std::string OffBoardNote(const std::vector<Instance>& instances, long self, const std::string& script, int exitCode);

// The lines `magerie-route resolve` prints for the CLI: key=value, one a line.
std::string FormatResolved(const Resolved& r);

const char* HowName(How how);

} // namespace AgentRouter
} // namespace magerie
