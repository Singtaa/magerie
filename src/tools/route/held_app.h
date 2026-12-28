// What `magerie-route run` asks the OS for: the headless app as this
// process's own child, held by its stdin pipe (WindowsHeadlessHost.cpp
// WatchParent), and the waits on it. held_app_windows.cpp is the body; POSIX
// has a stub, since the Mac's sh launcher does its own run.
#pragma once

#include <memory>
#include <string>
#include <vector>

namespace magerie::route {

class HeldApp {
public:
    virtual ~HeldApp() = default;
    virtual long Pid() const = 0;
    // True once it has ended, waiting up to ms.
    virtual bool Exited(int ms) = 0;
    // Waits up to ms for it to end or for `dir` to change (a runtime file
    // written or replaced). True when it ended.
    virtual bool WaitExitOrDirChange(const std::string& dir, int ms) = 0;
    // This end of the pipe closed: the app quits, or ends itself 15 s on.
    virtual void ClosePipe() = 0;
};

// Starts `exe` with `args` (each quoted as needed), stdin the read end of a
// pipe this process holds, stdout and stderr to the two files. Only those
// three handles are inherited. Null and `error` set when it could not start.
std::unique_ptr<HeldApp> StartHeldApp(const std::string& exe, const std::vector<std::string>& args,
                                      const std::string& errPath, const std::string& outPath, std::string& error);

// This process's arguments in UTF-8 (Windows' argv is the ANSI code page).
std::vector<std::string> Utf8Args(int argc, char** argv);

// `path` made absolute against the current directory, normalized.
std::string AbsolutePath(const std::string& path);

}  // namespace magerie::route
