#pragma once

#include <cstdio>
#include <cstdlib>

#import <QuartzCore/QuartzCore.h>

namespace magerie {

inline bool FrameLogOn(const char* name) {
    const char* e = std::getenv(name);
    return e && *e && e[0] != '0';
}

/** MAGERIE_PRESENT_LOG=1: one "[PRESENT] <ms>" line per rendered frame
 *  (CACurrentMediaTime), so a paced stroke's frame rate and longest gap between
 *  presents can be read off stderr. */
inline void LogPresent() {
    static const bool on = FrameLogOn("MAGERIE_PRESENT_LOG");
    if (on) std::fprintf(stderr, "[PRESENT] %.3f\n", CACurrentMediaTime() * 1000.0);
}

// MAGERIE_TICK_LOG=1: what became of each vsync, so a refresh with no frame can
// be told apart: never delivered, or delivered with nothing to draw just before
// an input made something (#1489). All in CACurrentMediaTime ms, [PRESENT]'s
// clock (docs/debugging.md):
//   [TICK] <vsync> +<pass> drew, waited <ms>   the frame it became, and how
//                                              long its first change had waited
//   [TICK] <vsync> +<pass> clean               no frame wanted, so far
//   [TICK] <vsync> +<pass> empty               a frame ran (a held button wants
//                                              one) and had nothing to draw
//   [TICK] <vsync> dirty +<ms>                 the first change after either
//   [TICK] <vsync> +<pass> drew owed, waited <ms>  drawn in that same refresh
//                                              after all (RefreshTurn.h)
class TickLog {
public:
    static bool On() {
        static const bool on = FrameLogOn("MAGERIE_TICK_LOG");
        return on;
    }

    /** Called on each run-loop pass, before its vsync is acted on (`frameTick`:
     *  it has one; the last came at `vsync`) and at its end. `want`: a frame is
     *  wanted; `changed`: there is something to draw; `run`: a frame runs now,
     *  and Ran() says what became of it. */
    void Note(bool frameTick, double vsync, bool want, bool changed, bool run) {
        const double now = CACurrentMediaTime();
        // After an empty frame the wish alone goes on; only a change is news.
        if (_wantedSince == 0 && (_empty ? changed : want)) {
            _wantedSince = now;
            if (_nothingAt > 0) std::fprintf(stderr, "[TICK] %.3f dirty +%.3f\n", _nothingAt * 1000.0, (now - _nothingAt) * 1000.0);
            _nothingAt = 0;
        }
        if (run) {
            _run = {vsync, now, _wantedSince > 0 ? now - _wantedSince : 0, frameTick};
        } else if (frameTick) {
            std::fprintf(stderr, "[TICK] %.3f +%.3f clean\n", vsync * 1000.0, (now - vsync) * 1000.0);
            _nothingAt = vsync;
            _empty = false;
        }
    }

    void Ran(bool drew) {
        const double at = _run.vsync * 1000.0, pass = (_run.at - _run.vsync) * 1000.0;
        if (drew) std::fprintf(stderr, "[TICK] %.3f +%.3f drew%s, waited %.3f\n", at, pass, _run.tick ? "" : " owed", _run.waited * 1000.0);
        else std::fprintf(stderr, "[TICK] %.3f +%.3f empty\n", at, pass);
        _nothingAt = drew ? 0 : _run.vsync;
        _empty = !drew;
        _wantedSince = 0;
    }

private:
    struct Run { double vsync = 0, at = 0, waited = 0; bool tick = false; };
    Run _run;                  // the frame running now
    double _wantedSince = 0;   // undrawn work first seen, 0 for none
    double _nothingAt = 0;     // the last vsync, if nothing was drawn in it
    bool _empty = false;       // the last frame had nothing to draw
};

}  // namespace magerie
