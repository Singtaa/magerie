#pragma once

// A take's readable layer (docs/design/record-mode.md section 2): the lines
// of take_timeline and timeline.md, built from the take's stored rows. Built
// when a take is finished (Stop, or a crashed take recovered); nothing of it
// is kept while a take runs.

#include <string>
#include <vector>

namespace magerie {

class TakeReader;

struct TakeTimelineLine {
    double t = 0;
    double tEnd = 0;
    std::string kind;
    std::string text;  // as take_timeline holds it
    int count = 1;
};

struct TakeTimeline {
    // In time order, up to the end (the Stop line included).
    std::vector<TakeTimelineLine> lines;
    std::string markdown;  // timeline.md
};

// The lines of the take `reader` reads, which ended at `endMs`. `title` names
// the take in timeline.md, `startWallClock` is when it started.
TakeTimeline BuildTakeTimeline(TakeReader& reader, double endMs, const std::string& title, const std::string& startWallClock);

} // namespace magerie
