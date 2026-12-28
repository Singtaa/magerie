#pragma once

#include <memory>
#include <optional>
#include <string>
#include <utility>
#include <vector>

// Bodies: os/posix/Spawn.cpp (posix_spawnp, a poll deadline drain, kill on
// timeout) and os/windows/Spawn.cpp (CreateProcessW, a PeekNamedPipe drain,
// TerminateProcess). Every string is UTF-8, on Windows too.

namespace magerie::os {

// Result of a synchronous child-process run.
struct ProcessResult {
    // True when the process was spawned at all (false: exe missing/spawn
    // failure/timeout before exit). `status` is only meaningful when true.
    bool ran = false;
    int status = -1;
    std::string out;
    std::string err;
};

// Run `exe` with `args` (argv semantics, no shell interpretation), capture
// stdout/stderr, and wait up to `timeoutMs` (then kill). BLOCKING: call from
// a worker thread (TaskQueue), never the main thread.
//
// INTERNAL utility - deliberately NOT exposed as a JS binding. Script nodes
// run user code against the full magerie.* surface (gated only by document
// trust, #281), so a generic exec binding would hand arbitrary process
// execution to trusted .mage documents. Purpose-specific consumers (MCP
// client registration, MCPBindings) validate their inputs and build argv
// themselves.
ProcessResult RunProcess(const std::string& exe,
                         const std::vector<std::string>& args,
                         int timeoutMs);

// One change to a child's environment: `name` set to `value`, or removed
// (nullopt). Names compare exactly on POSIX, ignoring case on Windows.
struct EnvChange {
    std::string name;
    std::optional<std::string> value;
};

// RunProcess with the child's environment this process's, `env` applied: a
// test's fixture profile reaches the child (Codex review medium 10), never
// only the executable lookup.
ProcessResult RunProcess(const std::string& exe,
                         const std::vector<std::string>& args,
                         int timeoutMs,
                         const std::vector<EnvChange>& env);

// A child process that runs on beside the caller: its stdin and stdout are
// pipes, read and written without blocking; its stderr goes to a file. No
// pipe end leaks into another child (a Terminal node's shell started later
// would hold it, and the EOF would never come).
// Never blocks the caller. Internal, like RunProcess: a caller exposes one
// checked operation (TakeExport's background export builds its own argv).
class ChildProcess {
public:
    virtual ~ChildProcess() = default;
    // The child's stdin: false once the pipe is closed or broken.
    virtual bool Write(const std::string& text) = 0;
    // Closes the child's stdin, so it reads EOF.
    virtual void CloseInput() = 0;
    // What the child wrote to stdout since the last call ("" if nothing).
    virtual std::string ReadOutput() = 0;
    // True once the child has exited (reaped), with its exit status (-1 for
    // a signal).
    virtual bool Exited(int* status) = 0;
    // Ends the child at once (SIGKILL / TerminateProcess).
    virtual void Kill() = 0;
    virtual long Pid() const = 0;
};

// Starts `exe` with `args` (argv semantics, no shell) and the caller's
// environment, each of `env`'s name=value set over it (an empty value
// removes the name), its stderr written to `stderrPath` (made or emptied).
// Main thread only, as every spawn in the app is (the terminals' among
// them): the pipe ends are inheritable for a moment (between pipe() and
// FD_CLOEXEC on the Mac, until CreateProcessW returns on Windows), so a
// spawn on another thread then could hold them open. Null when it could not start. Dropping the handle closes its stdin and leaves the child to
// exit on that EOF; it is reaped off the caller's thread, and killed if it
// still runs 5 s on.
std::unique_ptr<ChildProcess> StartProcess(const std::string& exe,
                                           const std::vector<std::string>& args,
                                           const std::vector<std::pair<std::string, std::string>>& env,
                                           const std::string& stderrPath);

// True when `path` names an existing executable regular file (used for CLI
// candidate resolution).
bool IsExecutableFile(const std::string& path);

// Windows only (no posix body): the first <dir>\<name><ext> over %PATH% and
// the .COM / .EXE / .BAT / .CMD entries of %PATHEXT%, in their order; "" if
// none. where.exe's search without the current directory and without a child
// process: into a pipe where.exe writes the OEM code page, which turns a
// Cyrillic or CJK folder into '?', and it lists an extensionless sh script
// (npm's) that CreateProcess cannot start.
std::string FindOnPath(const std::string& name);

} // namespace magerie::os
