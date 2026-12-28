#pragma once

// The app's sound in a replay's video, on the take's clock
// (docs/design/record-mode.md section 5). The sound plays on the wall clock;
// the video leaves out what was heard while the take's clock stood still (a
// gate's hold, TakeFrameClock.h), so the sound is cut there. A hard cut
// clicks on a held note or a hum (measured on a real take: -19 dBc at the
// cuts on a 440 Hz sine, about one a second), so each cut is joined with a
// 5.3 ms equal-power crossfade: the sound that ran on into the hold fades
// out over the sound after it (-58 dBc). It adds no length, and every
// sample after a cut stays at its take time.
//
// One a capture, on the capture's queue. Planar float samples in; the
// joined samples out, contiguous from the video's start.

#include <cstdint>
#include <deque>
#include <functional>
#include <string>
#include <vector>

namespace magerie {

class TakeFrameClock;

class TakeSoundJoin {
public:
    // The joined samples, in order: `planes[c]` holds `count` samples of
    // channel c, the next `count` of the video's sound.
    using Out = std::function<void(const std::vector<const float*>& planes, int64_t count)>;

    // `crossfade` false joins with a hard cut (tests only: the click it makes).
    TakeSoundJoin(int channels, double rate, bool crossfade = true);

    int Channels() const { return _channels; }
    double Rate() const { return _rate; }

    // A block of `count` samples from `hostNs` (the capture's clock).
    // False while the clock's notes do not reach its end: Add it again after
    // the next note. `endNs` > 0: the video ends there (the last note), and
    // the rest of the block is after the end.
    bool Add(const TakeFrameClock& clock, int64_t hostNs, const std::vector<const float*>& planes, int64_t count, const Out& out,
             int64_t endNs = 0);
    // The video ends: what waits for the samples after it goes out as it is.
    void Finish(const Out& out);

    int64_t Written() const { return _written; }
    // Where each join is in the sound written (tests).
    const std::vector<int64_t>& Joins() const { return _joins; }

    // The crossfade's length, samples (5.3 ms; 256 at 48 kHz).
    int64_t FadeSamples() const { return _fade; }

    // Tests only: a sine on the wall clock through one join, in blocks, by
    // a scripted clock {"rate","crossfade" (left out: the capture's
    // join),"freq","amp","wallMs","block",
    // "notes":[[hostMs,takeMs],...]} -> {"written","fade","lagMax" (the
    // most kept samples left waiting after an Add),"joins":[at],
    // "windows":[[the 512 samples around each join]]}.
    static std::string SineJsonForTests(const std::string& json);

private:
    struct Segment {
        int64_t start;  // in the raw stream, samples from its first
        int64_t length;
        bool kept;      // the take's clock moved through it
        double takeMs;  // the take's time at its start (kept)
    };
    void Process(const Out& out, bool ending);
    void Emit(const Out& out, int64_t rawFrom, int64_t count, int64_t mix);
    void EmitSilence(const Out& out, int64_t count);

    int _channels;
    double _rate;
    int64_t _fade;
    bool _crossfade;
    // The raw stream as it came, from sample _rawBase on, per channel: a
    // segment goes out once the fade's length after it is here too, and a
    // kept stretch still growing goes out up to a fade's length from the end
    // (the sound keeps pace with the frames between holds).
    std::vector<std::vector<float>> _raw;
    int64_t _rawBase = 0, _rawEnd = 0;
    std::deque<Segment> _segments;
    // A cut is open: the sound that ran on past it, per channel, mixed out
    // over the next kept segment's start.
    bool _cut = false;
    bool _join = false;  // a held segment went by since the last kept one
    std::vector<std::vector<float>> _runOn;
    bool _any = false;
    int64_t _written = 0;
    std::vector<int64_t> _joins;
    std::vector<std::vector<float>> _scratch;
};

}  // namespace magerie
