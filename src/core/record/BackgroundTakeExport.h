#pragma once

// A take too big for this screen exports in a headless Magerie of its own
// (docs/design/record-mode.md, B1): the window cannot take the take's size,
// a headless app can. The child is this app's own executable with
// `--export-job=<dir>`: it reads `<dir>/job.json`, keeps all its state under
// `<dir>/data` (nothing of the person's: no runtime file, no agent server,
// no session, settings or recent files), writes the .mp4 the H1 way (a
// stepped offscreen capture) and quits. It says how it goes on its stdout,
// one `magerie-export: {json}` line an event, the events TakeExport sends
// ("started", "progress", "finished"). Its stdin is the parent: a `stop`
// line ends the video where the take is, as a click does in a window
// export; EOF (the parent quit, crashed or dropped the job) aborts it, the
// writer cancelling, so no file is left. Its stderr goes to `<dir>/log`.
// Main thread.

#include "os/Spawn.h"

#include <functional>
#include <memory>
#include <string>
#include <utility>
#include <vector>

namespace magerie {

struct BackgroundExportSpec {
    std::string exe;     // this app's executable
    std::string take;    // the .mgr
    std::string out;     // the .mp4
    std::string jobDir;  // made here, owned by the job, removed once the child is gone
    int width = 0, height = 0;  // the take's window at its start, points
    float scale = 1;            // the video's pixels a point
    int fps = 60;
    bool cursor = true, keys = true;
    // Set over the child's environment (tests: its HOME).
    std::vector<std::pair<std::string, std::string>> env;
};

class BackgroundTakeExport {
public:
    using Events = std::function<void(const std::string& json)>;

    // This platform's executable runs a background export's child
    // (PlatformServices::headlessExport).
    static bool Available();
    // Writes the job and starts the child; null with `error` when it could
    // not.
    static std::unique_ptr<BackgroundTakeExport> Start(const BackgroundExportSpec& spec, std::string* error);
    // The child's stdin closes, so it aborts if it still runs; a file it
    // was writing is removed. The job's folder goes once the child has.
    ~BackgroundTakeExport();
    BackgroundTakeExport(const BackgroundTakeExport&) = delete;
    BackgroundTakeExport& operator=(const BackgroundTakeExport&) = delete;

    // The child's events since the last call, each to `events`; a child
    // gone with no "finished" sends one that failed, saying why. True when
    // any came.
    bool Poll(const Events& events);
    // The video ends where the take is ("stop").
    void Stop();
    // The "finished" event went out.
    bool Finished() const { return _finished; }
    // The child has exited (reaped).
    bool Gone();
    long Pid() const { return _child ? _child->Pid() : 0; }
    // Tests only: the child's stdin closes, as when the parent goes.
    void CloseInputForTests() {
        if (_child) _child->CloseInput();
    }

private:
    BackgroundTakeExport() = default;
    void Line(const std::string& line, const Events& events);
    std::string LastLogLine() const;

    BackgroundExportSpec _spec;
    std::unique_ptr<os::ChildProcess> _child;
    std::string _pending;  // a line not ended yet
    bool _finished = false;
    bool _finishedOk = false;
    bool _gone = false;
    int _status = -1;
};

}  // namespace magerie
