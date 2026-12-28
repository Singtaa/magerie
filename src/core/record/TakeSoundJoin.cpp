#include "record/TakeSoundJoin.h"

#include "json/Json.h"
#include "record/TakeFrameClock.h"

#include <algorithm>
#include <cmath>
#include <cstdio>

namespace magerie {

namespace {

constexpr double kFadeMs = 16000.0 / 3000.0;  // 5.33 ms: 256 samples at 48 kHz
constexpr double kHalfPi = 1.57079632679489661923;

}  // namespace

TakeSoundJoin::TakeSoundJoin(int channels, double rate, bool crossfade)
    : _channels(std::max(1, channels)),
      _rate(rate > 0 ? rate : 48000),
      _fade(std::max<int64_t>(1, static_cast<int64_t>(std::llround(_rate * kFadeMs / 1000.0)))),
      _crossfade(crossfade),
      _raw(_channels),
      _runOn(_channels),
      _scratch(_channels) {}

bool TakeSoundJoin::Add(const TakeFrameClock& clock, int64_t hostNs, const std::vector<const float*>& planes, int64_t count, const Out& out,
                        int64_t endNs) {
    if (count <= 0 || planes.empty()) return true;
    std::vector<TakeFrameClock::Run> runs;
    const int64_t ns = static_cast<int64_t>(std::llround(static_cast<double>(count) * 1e9 / _rate));
    if (!clock.Moving(hostNs, ns, &runs)) {
        if (endNs <= 0) return false;
        // The video ends inside the block (or before it): what the take's
        // clock moved through up to the end.
        runs.clear();
        if (endNs > hostNs && !clock.Moving(hostNs, endNs - hostNs, &runs)) runs.clear();
    }
    const int64_t base = _rawEnd;
    for (int c = 0; c < _channels; c++) {
        const float* p = planes[std::min<size_t>(c, planes.size() - 1)];
        _raw[c].insert(_raw[c].end(), p, p + count);
    }
    _rawEnd += count;
    // The block as segments, kept and held in turn; one that goes on where
    // the last one waiting ends joins it.
    auto push = [&](int64_t from, int64_t to, bool kept, double takeMs) {
        if (to <= from) return;
        if (!_segments.empty()) {
            Segment& last = _segments.back();
            if (last.kept == kept && last.start + last.length == base + from) {
                last.length += to - from;
                return;
            }
        }
        _segments.push_back({base + from, to - from, kept, takeMs});
    };
    const auto sample = [this, count](int64_t offsetNs) {
        return std::min(count, static_cast<int64_t>(std::llround(static_cast<double>(offsetNs) * _rate / 1e9)));
    };
    int64_t cursor = 0;
    for (const auto& run : runs) {
        const int64_t first = std::max(cursor, sample(run.offsetNs));
        const int64_t last = sample(run.offsetNs + run.ns);
        push(cursor, first, false, 0);
        push(first, last, true, run.takeMs + static_cast<double>(first - sample(run.offsetNs)) * 1000.0 / _rate);
        cursor = std::max(cursor, last);
    }
    push(cursor, count, false, 0);
    Process(out, false);
    return true;
}

void TakeSoundJoin::Finish(const Out& out) {
    Process(out, true);
    _segments.clear();
    for (auto& raw : _raw) raw.clear();
    _rawBase = _rawEnd;
    _cut = false;
    _join = false;
}

void TakeSoundJoin::Process(const Out& out, bool ending) {
    while (!_segments.empty()) {
        const Segment s = _segments.front();
        // A segment goes out with the fade's length after it here: a cut's
        // run-on, or the next segment joining it.
        if (!ending && s.start + s.length + _fade > _rawEnd) {
            // A kept stretch still growing goes out up to a fade's length
            // from the end, so the sound keeps pace with the frames between
            // holds (a writer that interleaves holds the frames back for it).
            // The same samples: its tail stays for the join after it.
            const int64_t ready = _rawEnd - _fade - s.start;
            if (!s.kept || ready < _fade || _segments.size() > 1) break;
            _segments.front() = {s.start, ready, true, s.takeMs};
            _segments.insert(_segments.begin() + 1, {s.start + ready, s.length - ready, true, s.takeMs + static_cast<double>(ready) * 1000.0 / _rate});
            continue;
        }
        _segments.pop_front();
        if (!s.kept) {
            if (!_any) continue;  // before the take's start
            _join = true;
            if (_crossfade && !_cut) {
                // What ran on past the cut, the held samples and beyond.
                _cut = true;
                const int64_t n = std::min(_fade, _rawEnd - s.start);
                for (int c = 0; c < _channels; c++) {
                    const auto from = _raw[c].begin() + (s.start - _rawBase);
                    _runOn[c].assign(from, from + n);
                }
            }
            continue;
        }
        int64_t from = s.start, length = s.length;
        // At its take time: right after the sound already written when that
        // is within a ms of it (the rounding of the cuts).
        const int64_t at = static_cast<int64_t>(std::llround(s.takeMs * _rate / 1000.0));
        const int64_t snap = static_cast<int64_t>(_rate / 1000.0);
        if (at > _written + snap) {
            EmitSilence(out, at - _written);
            _cut = false;
        } else if (at < _written - snap) {
            const int64_t skip = std::min(length, _written - at);
            from += skip;
            length -= skip;
        }
        if (_join) {
            _joins.push_back(_written);
            _join = false;
        }
        const int64_t mix = _cut ? std::min({_fade, length, static_cast<int64_t>(_runOn[0].size())}) : 0;
        Emit(out, from, length, mix);
        _cut = false;
        _any = true;
    }
    // The raw stream before the first segment waiting is done with.
    const int64_t keep = _segments.empty() ? _rawEnd : _segments.front().start;
    if (keep > _rawBase) {
        for (auto& raw : _raw) raw.erase(raw.begin(), raw.begin() + (keep - _rawBase));
        _rawBase = keep;
    }
}

void TakeSoundJoin::Emit(const Out& out, int64_t rawFrom, int64_t count, int64_t mix) {
    if (count <= 0) return;
    std::vector<const float*> planes(_channels);
    for (int c = 0; c < _channels; c++) {
        const float* src = _raw[c].data() + (rawFrom - _rawBase);
        if (mix <= 0) {
            planes[c] = src;
            continue;
        }
        // Equal power: the run-on fades out as the sound after the hold
        // fades in.
        std::vector<float>& dst = _scratch[c];
        dst.assign(src, src + count);
        for (int64_t i = 0; i < mix; i++) {
            const double t = (static_cast<double>(i) + 0.5) / static_cast<double>(mix) * kHalfPi;
            dst[i] = static_cast<float>(_runOn[c][i] * std::cos(t) + src[i] * std::sin(t));
        }
        planes[c] = dst.data();
    }
    out(planes, count);
    _written += count;
}

void TakeSoundJoin::EmitSilence(const Out& out, int64_t count) {
    if (count <= 0) return;
    std::vector<const float*> planes(_channels);
    for (int c = 0; c < _channels; c++) {
        _scratch[c].assign(static_cast<size_t>(count), 0.0f);
        planes[c] = _scratch[c].data();
    }
    out(planes, count);
    _written += count;
}

std::string TakeSoundJoin::SineJsonForTests(const std::string& text) {
    json::Value in;
    if (!json::Parse(text, in) || !in.IsObject()) return "null";
    const double rate = in.NumberOr("rate", 48000);
    const double freq = in.NumberOr("freq", 440), amp = in.NumberOr("amp", 0.5);
    const int64_t block = std::max<int64_t>(16, static_cast<int64_t>(in.NumberOr("block", 480)));
    const double wallMs = in.NumberOr("wallMs", 1000);
    TakeFrameClock clock(60);
    const json::Value* notes = in.FindArray("notes");
    for (const json::Value& n : notes ? notes->AsArray() : std::vector<json::Value>()) {
        if (n.IsArray() && n.AsArray().size() >= 2) {
            clock.Note(static_cast<int64_t>(std::llround(n.AsArray()[0].AsNumber() * 1e6)), n.AsArray()[1].AsNumber());
        }
    }
    // The capture's join unless the script asks for a hard cut.
    TakeSoundJoin join = in.Find("crossfade") ? TakeSoundJoin(1, rate, in.BoolOr("crossfade", true)) : TakeSoundJoin(1, rate);
    std::vector<float> written;
    const Out out = [&](const std::vector<const float*>& planes, int64_t count) { written.insert(written.end(), planes[0], planes[0] + count); };
    const int64_t total = static_cast<int64_t>(wallMs * rate / 1000.0);
    std::vector<float> samples(static_cast<size_t>(block));
    // The most kept samples left waiting after an Add (a held stretch waits
    // for its hold by design): how far the sound trails the frames.
    int64_t lagMax = 0;
    for (int64_t at = 0; at < total; at += block) {
        const int64_t n = std::min(block, total - at);
        for (int64_t i = 0; i < n; i++) samples[i] = static_cast<float>(amp * std::sin(2 * 3.14159265358979323846 * freq * static_cast<double>(at + i) / rate));
        const int64_t hostNs = static_cast<int64_t>(std::llround(static_cast<double>(at) * 1e9 / rate));
        join.Add(clock, hostNs, {samples.data()}, n, out, clock.LastHostNs());
        int64_t kept = 0;
        for (const Segment& w : join._segments) kept += w.kept ? w.length : 0;
        lagMax = std::max(lagMax, kept);
    }
    join.Finish(out);
    char num[32];
    std::string json = "{\"written\":" + std::to_string(join.Written()) + ",\"fade\":" + std::to_string(join.FadeSamples()) +
                       ",\"lagMax\":" + std::to_string(lagMax) + ",\"joins\":[";
    for (size_t i = 0; i < join.Joins().size(); i++) json += (i ? "," : "") + std::to_string(join.Joins()[i]);
    json += "],\"windows\":[";
    for (size_t i = 0; i < join.Joins().size(); i++) {
        json += i ? ",[" : "[";
        const int64_t mid = join.Joins()[i];
        for (int64_t k = mid - 256; k < mid + 256; k++) {
            const float v = k >= 0 && k < static_cast<int64_t>(written.size()) ? written[k] : 0.0f;
            std::snprintf(num, sizeof(num), "%.6g", v);
            json += (k > mid - 256 ? "," : "") + std::string(num);
        }
        json += "]";
    }
    return json + "]}";
}

}  // namespace magerie
