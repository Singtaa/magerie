#pragma once

// The pen-to-screen delay's numbers and its [pen-lat] line (MAGERIE_PEN_LATENCY).
// The platform follows each frame built during a gesture and hands one FrameTimes
// per frame here; the line's fields are read in
// src/platform/apple/shared/README.md "Pen-to-screen delay".
// Pinned by js/tests/pen-latency-line.test.tsx through
// magerie._penLatencyLineForTests.

#include <cstdint>
#include <string>
#include <vector>

namespace magerie::penlat {

// When the pointer moves a frame shows arrived, stamped by App::OnPointerEvent
// on the platform's clock and taken once per frame (App::TakePointerArrivals).
struct PointerArrivals { double newest = 0, oldest = 0, osNewest = 0; uint32_t count = 0, presses = 0, releases = 0; };

// One frame, every time in seconds on one clock (the Mac's host time).
struct FrameTimes {
    bool hasMove = false;  // it shows at least one new pointer move
    double arrival = 0;    // the newest move it shows reached App::OnPointerEvent
    double oldest = 0;     // the oldest move it shows
    double os = 0;         // the newest move's OS event time (0: not the OS's)
    double build = 0;      // the frame-loop pass began
    double commit = 0;     // the window frame was committed
    double gpuEnd = 0;     // its GPU work ended (0: not known)
    double shown = 0;      // on screen; 0 when it never showed
    bool reported = true;  // false: the drawable had not reported when the line printed
};

// The frames of one span (a second of a gesture, or its first second / its rest).
class Span {
public:
    void Add(const FrameTimes& f);
    // "<head> frames=... | ...": refreshSec is the display's refresh period,
    // for the missed-refresh and hitch counts.
    std::string Line(const std::string& head, double refreshSec) const;
    bool AnyShown() const { return !_delay.empty(); }
    int Samples() const { return _samples; }

private:
    int _frames = 0, _samples = 0, _dropped = 0, _pending = 0;
    std::vector<double> _shownAt;  // every frame that showed, for fps and gaps
    std::vector<double> _delay, _oldest, _wait, _build, _gpu, _show, _os;  // ms
};

}  // namespace magerie::penlat
