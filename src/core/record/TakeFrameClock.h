#pragma once

// A replay's video on the take's clock (docs/design/record-mode.md section
// 5): the .mp4 runs as long as the take, whatever the gates held. The
// player's clock stops while a gate holds (the board catching up); the
// window capture's frames come on the wall clock. This maps one onto the
// other. The frame loop notes the take's time against the capture's clock
// each frame (Note); the capture hands in each frame it got (Frame), and
// Place says which output frames show which captured frame.
//
// Output frame n shows at n / fps of take time, and is the newest captured
// frame whose take time is at or before n / fps. Wall time spent in a hold
// makes no output frames. The app's sound is cut the same way (Moving): a
// sample heard while the take's clock stood still is left out.
//
// Shared by the platforms' captures, so the step test (record-export-clock)
// pins the one placing they all use. Note from the main thread, the rest
// from the capture's queue (one mutex).

#include <cstdint>
#include <deque>
#include <functional>
#include <mutex>
#include <optional>
#include <string>
#include <vector>

namespace magerie {

class TakeFrameClock {
public:
    explicit TakeFrameClock(int fps);

    int Fps() const { return _fps; }

    // The take's time `takeMs` (ms from the video's start) at the capture's
    // clock `hostNs`. Times only go forward; the first note is the start,
    // or the second places it earlier: the take ran from 0 at the wall's pace.
    void Note(int64_t hostNs, double takeMs);
    // The take's time at `hostNs` once the notes reach it; nullopt while
    // they do not yet (ask again after the next note). Before the first
    // note, the first note's time. Between two notes the take runs at the
    // wall's pace until it reaches the later note's time, then waits there
    // (a hold).
    std::optional<double> TakeAt(int64_t hostNs) const;
    // The last noted take time (the video's end once the play stopped).
    double LastTakeMs() const;
    // The capture's clock at the last note (0 before one).
    int64_t LastHostNs() const;
    // The capture's clock at the take's start: the first note, moved back
    // when the second finds the take began before it (Note; 0 before one).
    int64_t StartHostNs() const;

    // A captured frame, `id` the capture's handle for it (ids rise).
    void Frame(int64_t hostNs, uint64_t id);
    // Place every queued frame the notes reach: show(id, count) writes the
    // next `count` output frames with frame `id`; release(id) says a frame
    // is shown no more (superseded, or past the end). Place again after a
    // later note or frame.
    using Show = std::function<void(uint64_t id, int64_t count)>;
    using Release = std::function<void(uint64_t id)>;
    void Place(const Show& show, const Release& release);
    // The video ends at take time `endMs` (at least one frame): the queued
    // frames before it are placed, the output frames to it are written, and
    // every frame is released.
    void Finish(double endMs, const Show& show, const Release& release);

    // Output frames written so far, and the take time of the next.
    int64_t Written() const { return _next; }
    double NextSlotMs() const { return static_cast<double>(_next) * 1000.0 / _fps; }

    // The stretches of a block of sound the take's clock moved through: a
    // block from `hostNs` lasting `ns`; each run is {its start from the
    // block's, its length, the take's time at its start}, exact to the
    // nanosecond, so the samples kept add up to the take's time. False while
    // the notes do not reach the block's end; true with no runs for a block
    // wholly in a hold (or before the first note).
    struct Run {
        int64_t offsetNs;
        int64_t ns;
        double takeMs;
    };
    bool Moving(int64_t hostNs, int64_t ns, std::vector<Run>* runs) const;

    // Tests only: a scripted capture through one clock, steps
    // {"fps":60,"steps":[{"note":[hostMs,takeMs]} | {"frame":[hostMs,id]} |
    // {"audio":[hostMs,ms]} | {"finish":endMs}, ...]}, placing after each
    // step -> {"shown":[[id,count],...],"written","released":[ids],
    // "audio":[[[offsetMs,ms,takeMs],...] | null, ...]}.
    static std::string StepsJsonForTests(const std::string& json);

private:
    struct Point {
        int64_t hostNs;
        double takeMs;
    };
    struct Queued {
        int64_t hostNs;
        uint64_t id;
    };
    std::optional<double> TakeAtLocked(int64_t hostNs) const;
    // How many unwritten output frames show before take time `takeMs`; it
    // counts them written.
    int64_t Slots(double takeMs);

    int _fps;
    mutable std::mutex _mutex;
    std::vector<Point> _points;  // the notes, oldest first, trimmed as frames pass
    int64_t _startNs = 0;  // StartHostNs: the oldest points go on a long take
    std::deque<Queued> _queued;  // frames whose take time the notes do not reach yet
    std::optional<uint64_t> _current;  // the newest placed frame: the next output frames show it
    int64_t _next = 0;
};

}  // namespace magerie
