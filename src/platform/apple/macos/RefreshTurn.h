#pragma once

namespace magerie {

// Whether a frame runs now, so that each refresh of the display shows one
// picture at most and misses none it could have shown.
//
// The one rule, for zoom, pan and drag alike: a refresh is used up by a picture
// drawn in it, not by having come. Input arrives on a clock of its own, and when
// it runs just behind the display's, every change would miss its refresh by a
// hair and wait for the next (#1489). So a refresh with no picture stays open for
// the first half of its period, and the first change in that time is drawn then.
// Later than that, the next refresh shows the change as soon.
//
// A refresh has no picture when nothing was wanted as it came (a zoom, a pan), or
// when a frame ran in it and changed nothing (a held button wants a frame on
// every refresh, moved or not). After that empty frame only a change to draw runs
// another: the bare wish would run them without end.
class RefreshTurn {
public:
    /** Main thread, on each run-loop pass and again once a service pass has run.
     *  `tick`: a refresh has come since the last call, at `vsync`; `want`: a
     *  frame is wanted; `changed`: there is something to draw. True: run a frame
     *  now, then call Ran(). Times in seconds. */
    bool Take(bool tick, double vsync, double period, double now, bool want, bool changed) {
        if (tick) {
            _openAt = vsync;
            _ran = false;
            return want;
        }
        if (_openAt == 0 || !(_ran ? changed : want)) return false;
        const bool inTime = now - _openAt < period * kOpenShare;
        if (!inTime) _openAt = 0;
        return inTime;
    }

    /** The frame Take() asked for has run; `drew`: it drew a picture. */
    void Ran(bool drew) {
        _ran = true;
        if (drew) _openAt = 0;
    }

private:
    static constexpr double kOpenShare = 0.5;
    double _openAt = 0;   // the refresh with no picture yet, 0 for none
    bool _ran = false;    // a frame ran in it
};

}  // namespace magerie
