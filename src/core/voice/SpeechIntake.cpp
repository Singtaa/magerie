#include "voice/SpeechIntake.h"

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <utility>

namespace magerie {

namespace {

// The Mac's numbers (SpeechCut.swift). Quiet this long is no stop inside a word.
constexpr double kQuietMs = 80;
// The key went down as the word before it ended: its quiet may start this much later.
constexpr double kLateMs = 120;
// A word still being said at the key's up, or at a Close, is waited for this long.
constexpr double kWaitMs = 1500;
// After that a mic with no sound at all is closed too.
constexpr double kNoSoundMs = 500;

constexpr size_t kLevelFrames = 10;
// The sound skipped at least this much: the gap is filled with silence, so the
// words after it keep their time. A longer one (the computer slept) is filled
// so far, then the clock moves on.
constexpr double kGapMs = 50;
constexpr double kLongestGapMs = 60000;

template <typename... Args>
std::string Json(const char* format, Args... args) {
    char json[128];
    std::snprintf(json, sizeof json, format, args...);
    return json;
}

} // namespace

SpeechIntake::SpeechIntake(int rate, std::function<void(std::string)> tell) : _tell(std::move(tell)), _rate(rate), _loud(rate) {}

void SpeechIntake::SetRate(int rate) {
    _rate = rate;
    _loud = SpeechLoudness(rate);
}

void SpeechIntake::Open(double at) {
    _closeFrom.reset();
    if (_open) return;
    _open = _fresh = true;
    _openedAt = at;
}

void SpeechIntake::Close(double at) {
    if (_open && !_closeFrom) _closeFrom = at;
}

void SpeechIntake::Shut() {
    if (!_open) return;
    AnswerAll();
    _open = false;
    _closeFrom.reset();
    _batch.marks.push_back({Mark::Kind::Close, _batch.sound.size(), HeardTo()});
    if (!_fresh) _tell(Json("{\"kind\":\"mic\",\"open\":false,\"at\":%.3f}", HeardTo()));
}

std::optional<double> SpeechIntake::ShutBy() const {
    if (!_closeFrom) return std::nullopt;
    return *_closeFrom + kWaitMs + kNoSoundMs;
}

void SpeechIntake::Cut(double at, bool before) {
    if (_open) _asks.push_back({at, before});
    else Answer(at, at);
}

void SpeechIntake::End() {
    AnswerAll();
    _open = false;
    _closeFrom.reset();
}

SpeechIntake::Batch SpeechIntake::Drain() { return std::exchange(_batch, {}); }

void SpeechIntake::Take(const float* samples, size_t count, double at) {
    if (!_open) return;
    // Said before it opened: sound that was on its way, or a test's file read behind the clock.
    if (at < _openedAt) {
        const size_t early = std::min(count, static_cast<size_t>(std::ceil((_openedAt - at) * _rate / 1000)));
        samples += early;
        count -= early;
        at = _openedAt;
    }
    if (count == 0) return;
    if (_fresh) {
        _fresh = false;
        // Never back: a word may not come before the one it follows.
        MoveClock(std::max(at, HeardTo()));
        _stretchFrom = _levelAt = _loud.Frames();
        _tell(Json("{\"kind\":\"mic\",\"open\":true,\"at\":%.3f}", HeardTo()));
        while (!_asks.empty() && _asks.front().at <= HeardTo()) {
            Answer(_asks.front().at, HeardTo());
            _asks.pop_front();
        }
    } else if (const double gap = at - HeardTo(); gap >= kGapMs) {
        const double filled = std::min(gap, kLongestGapMs);
        const std::vector<float> silence(static_cast<size_t>(filled * _rate / 1000), 0.0f);
        Hear(silence.data(), silence.size());
        if (gap > filled && _open) MoveClock(HeardTo() + gap - filled);
    }
    Hear(samples, count);
}

void SpeechIntake::Hear(const float* samples, size_t count) {
    // How loud a voice is, is worked out only while a quiet is waited for.
    const bool waits = !_asks.empty() || _closeFrom;
    const double voiced = waits ? _loud.Voiced() : 0;
    double quiet = waits ? QuietRun(voiced) : 0;
    for (size_t i = 0; i < count && _open;) {
        const size_t frame = _loud.Frames();
        const size_t took = _loud.Take(samples + i, count - i);
        _batch.sound.insert(_batch.sound.end(), samples + i, samples + i + took);
        _heard += took;
        i += took;
        if (_loud.Frames() == frame) continue;
        Level();
        if (!waits) continue;
        quiet = _loud.At(frame) < voiced ? quiet + SpeechLoudness::kFrameMs : 0;
        const double end = HeardTo();
        if (const auto asked = NextCut(end, quiet)) Answer(*asked, end);
        if (_closeFrom && end >= *_closeFrom && (quiet >= kQuietMs || end > *_closeFrom + kWaitMs)) Shut();
    }
}

// Ten times a second the loudest of the last ten frames.
void SpeechIntake::Level() {
    const size_t frames = _loud.Frames();
    if (frames - _levelAt < kLevelFrames) return;
    double loudest = 0;
    for (size_t f = frames - kLevelFrames; f < frames; ++f) loudest = std::max(loudest, _loud.At(f));
    _levelAt = frames;
    _tell(Json("{\"kind\":\"level\",\"rms\":%.5f,\"t\":%lld}", loudest, std::llround(HeardTo())));
}

// The next sample is heard at `ms`.
void SpeechIntake::MoveClock(double ms) {
    _ahead += ms - HeardTo();
    _batch.marks.push_back({Mark::Kind::Clock, _batch.sound.size(), ms});
}

double SpeechIntake::HeardTo() const { return _ahead + static_cast<double>(_heard) * 1000 / _rate; }

// How long it has been quiet, of the sound of this opening.
double SpeechIntake::QuietRun(double voiced) const {
    double run = 0;
    for (size_t f = _loud.Frames(); f > _stretchFrom && _loud.Kept(f - 1) && _loud.At(f - 1) < voiced; --f) run += SpeechLoudness::kFrameMs;
    return run;
}

// A frame is over at `end`, the last `quiet` ms of the sound quiet. Not null:
// cut after it, for the ask of that time. Never into a word, but for a key let
// go in speech that runs on past kWaitMs.
std::optional<double> SpeechIntake::NextCut(double end, double quiet) {
    while (!_asks.empty() && end >= _asks.front().at) {
        const Ask ask = _asks.front();
        // The next one's time has come too: it is cut at that.
        if (_asks.size() > 1 && end >= _asks[1].at) {
            _asks.pop_front();
            continue;
        }
        if (quiet >= kQuietMs && (!ask.before || end - quiet < ask.at + kLateMs)) {
            _asks.pop_front();
            return ask.at;
        }
        if (end <= ask.at + (ask.before ? kLateMs + kQuietMs : kWaitMs)) return std::nullopt;
        _asks.pop_front();
        // Its words are waited for: they come, whoever else is talking.
        if (!ask.before) return ask.at;
    }
    return std::nullopt;
}

void SpeechIntake::Answer(double asked, double t) {
    _tell(Json("{\"kind\":\"cut\",\"at\":%.3f,\"t\":%.3f}", asked, t));
    _batch.marks.push_back({Mark::Kind::Cut, _batch.sound.size(), asked});
}

void SpeechIntake::AnswerAll() {
    for (const Ask& ask : std::exchange(_asks, {})) {
        // Speech ran through that key's down: it is not cut there (NextCut).
        if (!ask.before || ask.at >= HeardTo()) Answer(ask.at, HeardTo());
    }
}

} // namespace magerie
