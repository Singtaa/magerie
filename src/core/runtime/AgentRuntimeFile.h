#pragma once

#include "runtime/MainLoop.h"

#include <optional>
#include <string>
#include <vector>

namespace magerie {

// One file per running Magerie process, so a shell OUTSIDE the app (the
// `magerie` CLI in the user's own terminal) can find the live instance and its
// agent server without guessing: ~/.magerie/run/<pid>.info (H2,
// docs/agent-access-research.md). Not one shared file: a file each instance
// overwrites and none removes points clients at a stale port anybody could
// take.
//
// The format is flat `key=value` lines, readable by sh and PowerShell with no
// JSON parser:
//
//   pid=<process id>
//   app=Magerie                            (which product; item 24)
//   kind=headless                          (a --headless instance only)
//   agent=window                           (an --agent-window instance only)
//   name=<instance name>                   (when started with one)
//   owner=<session key>                    (a headless or agent window
//                                           instance a session started)
//   version=<app version>                  (when the build carries one)
//   started=<unix ms>
//   focused=<unix ms>                      (last time one of its windows
//                                           gained focus; absent before)
//   server=on | off
//   port=<bound port>                      (server=on only)
//   url=http://127.0.0.1:<port>/mcp        (server=on only)
//   shells=on                              (server=off, still bound for
//                                           this app's own Terminal-node
//                                           shells; no port, no url: A0)
//   bin=<bundle Resources/bin>             (the CLI + auth helper beside it)
//   log=<path>                             (a headless instance: its log,
//                                           ~/.magerie/run/<pid>.log,
//                                           runtime/AgentLog.h)
//   document=<path> | untitled             (one board: the document it has
//                                           open; a headless instance always
//                                           has one)
//   dirty=yes | no                         (one board: unsaved changes)
//   documents=<n>                          (several windows' boards: how many,
//   dirty=<n>                               and how many have unsaved changes)
//   window=<id> port=<p> focused=<ms> dirty=yes|no [board=<name>] document=<path>|untitled
//                                          (one line per window, in id order:
//                                           its own id, its own server's port
//                                           (0 = off), when it last gained
//                                           focus (0 = never) and its board.
//                                           document is last and runs to the
//                                           line's end, so a path may hold
//                                           spaces)
//
// Each window of a process is its own App with its own agent server on its
// own port, so the top-level port / url name ONE of them: the bound window
// focused last (older CLIs read only those). A reader that wants every
// window reads the window= lines (magerie-route, src/tools/route).
//
// An agent reads document and dirty before `magerie stop --discard`, so it
// knows what it would throw away.
//
// Written atomically at 0600 in a 0700 directory. Published at launch (server
// off) and on every server start / stop; removed on a clean exit. A crash
// leaves it behind, so readers must skip a file whose pid is not a live
// Magerie process, and every publish prunes files whose pid is dead.
//
// A write can fail: on Windows, replacing the file fails while any other
// handle has it open, whatever its share mode (#857: a reader holding it
// while the app binds its server would leave server=off for good, and the
// CLI would say the Agent Server is off). The write itself waits out a short hold
// (kHeldFileWaitMs, FileSystem.h, #866); a longer one fails it, and each
// failed write is logged and retried by Tick on a backoff (from
// kHeldFileWaitMs, doubling, at most 10 s apart) until one lands; a
// newer publish replaces what the retry writes. Meanwhile an empty
// <pid>.info.pending beside the file says it is behind, so a reader that sees
// server=off for a live pid can tell. Both go once a write lands.
//
// One file per process; one window= line per App in it. Disabled under
// --test unless a test points it at a scratch dir.
namespace AgentRuntimeFile {

// A board (an App: one window, or the headless board) joins the file under
// `windowId` ("w1", "w2", ...: App::AgentWindowId). Re-publishes.
void NoteBoard(const void* board, const std::string& windowId);

// That board's agent server is bound on `port`, or off (port 0). Whether the
// file SAYS so is SetAdvertised's call. Re-publishes; no-op while disabled.
void NoteEndpoint(const void* board, int port);

// Whether a bound server is advertised (default true). False while the Agent
// Server switch is off and only Terminal-node demand keeps the server up (A0,
// docs/agent-review.md): the file then reads server=off plus shells=on, with
// no port or url, so nothing outside the app is pointed at a server that
// serves only the app's own shells (AgentShellToken.h). Re-publishes at once.
void SetAdvertised(bool advertised);

// Delete this process's file. Also runs automatically on normal exit.
void Remove();

// Main thread, each loop pass (App::Update / App::Service): retries a write
// that failed, once its backoff has passed. Cheap when nothing is pending.
void Tick();

// Main thread. When Tick must next run: the next retry while a write is
// pending, nullopt otherwise (folded into App::NextDeadline, so an idle loop
// still wakes for it).
std::optional<mainloop::Clock::time_point> Deadline();

// One of this process's windows (`board`) gained focus: stamp `focused`, on
// the process and on that window's line, and re-publish, so the CLI can tell
// the window the user touched last (agent plan item 24; `frontmost`).
// Called from the platform focus handlers.
void NoteFocused(const void* board);

// Tests: stamp `focused` with `ms` and re-publish, as NoteFocused does;
// `board` null stamps the process alone.
void NoteFocusedAtForTests(long long ms, const void* board = nullptr);

// A board's document changed: its path ("" for an untitled one) or whether it
// has unsaved changes. `board` names it (its App); re-publishes when the line
// changes. ForgetBoard drops the board and its window line (its window
// closed).
void NoteDocument(const void* board, const std::string& path, bool dirty);
// The board's name (the title bar pill), written as board=<name, %XX-escaped>
// on its window= line, so `magerie --target Foobar` finds it.
void NoteName(const void* board, const std::string& name);
void ForgetBoard(const void* board);

// Enable at the default location (~/.magerie/run). Called once at launch,
// outside test mode.
void EnableDefault();

// Tests: publish under `dir` instead (never the user's ~/.magerie). An empty
// string removes the current file and disables publishing again.
void SetDirForTests(const std::string& dir);

// The pid of ANOTHER live Magerie process of this user (not this one; its
// executable is a Magerie) whose runtime file says its server
// is on `port`, or 0. Lets Settings tell "your other Magerie
// holds the port you asked for" apart from "a foreign
// program does" (A2, docs/agent-review.md): only the second can take a token.
long FindOtherInstanceOnPort(int port);

// The pid of another live Magerie of this user that has this file open,
// or 0 if no current runtime entry identifies one.
long FindOtherInstanceWithDocument(const std::string& path);

// The pids of this user's other live headless Magerie whose board has unsaved
// changes. They have no window to ask before something ends them (#1512).
std::vector<long> OtherHeadlessWithUnsaved();

} // namespace AgentRuntimeFile

} // namespace magerie
