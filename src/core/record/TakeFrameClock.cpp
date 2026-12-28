#include "record/TakeFrameClock.h"

#include "json/Json.h"

#include <algorithm>
#include <cmath>
#include <cstdio>

namespace magerie {

TakeFrameClock::TakeFrameClock(int fps) : _fps(fps > 0 ? fps : 60) {}

void TakeFrameClock::Note(int64_t hostNs, double takeMs) {
    std::lock_guard<std::mutex> lock(_mutex);
    if (!_points.empty()) {
        const Point& last = _points.back();
        if (hostNs < last.hostNs) return;
        takeMs = std::max(takeMs, last.takeMs);
    }
    // The take began before its first note when the second finds it further
    // on than the wall went since: the play started a frame or so before the
    // capture heard of it, and the video keeps that time (#1252). The take
    // ran at the wall's pace from its start, so the start moves back to it,
    // and the sound heard since the play goes in at its take time as the
    // pictures do (#1472). Without it the sound began that much early and
    // ended that much short.
    if (_points.size() == 1) {
        Point& start = _points.front();
        const int64_t ranNs = static_cast<int64_t>(std::llround((takeMs - start.takeMs) * 1e6));
        if (ranNs > hostNs - start.hostNs) start.hostNs = _startNs = hostNs - ranNs;
    }
    if (_points.empty()) _startNs = hostNs;
    _points.push_back({hostNs, std::max(0.0, takeMs)});
    // A long take notes every frame: keep the last half minute or so, the
    // capture asks only about the last moments.
    if (_points.size() > 4096) _points.erase(_points.begin(), _points.begin() + 2048);
}

std::optional<double> TakeFrameClock::TakeAtLocked(int64_t hostNs) const {
    if (_points.empty()) return std::nullopt;
    if (hostNs <= _points.front().hostNs) return _points.front().takeMs;
    if (hostNs > _points.back().hostNs) return std::nullopt;
    // The first note at or after hostNs, and the one before it.
    auto after = std::lower_bound(_points.begin(), _points.end(), hostNs, [](const Point& p, int64_t t) { return p.hostNs < t; });
    if (after->hostNs == hostNs) return after->takeMs;
    const Point& before = *(after - 1);
    const double wallMs = static_cast<double>(hostNs - before.hostNs) / 1e6;
    return std::min(after->takeMs, before.takeMs + wallMs);
}

std::optional<double> TakeFrameClock::TakeAt(int64_t hostNs) const {
    std::lock_guard<std::mutex> lock(_mutex);
    return TakeAtLocked(hostNs);
}

double TakeFrameClock::LastTakeMs() const {
    std::lock_guard<std::mutex> lock(_mutex);
    return _points.empty() ? 0 : _points.back().takeMs;
}

int64_t TakeFrameClock::LastHostNs() const {
    std::lock_guard<std::mutex> lock(_mutex);
    return _points.empty() ? 0 : _points.back().hostNs;
}

int64_t TakeFrameClock::StartHostNs() const {
    std::lock_guard<std::mutex> lock(_mutex);
    return _startNs;
}

int64_t TakeFrameClock::Slots(double takeMs) {
    // n / fps < takeMs / 1000 for n from _next: up to ceil(takeMs * fps / 1000).
    // A frame within a microsecond of a slot's time is at it, not after it.
    const double edge = takeMs * _fps / 1000.0;
    const int64_t end = std::max<int64_t>(0, static_cast<int64_t>(std::ceil(edge - 1e-3 * _fps / 1000.0)));
    const int64_t n = std::max<int64_t>(0, end - _next);
    _next += n;
    return n;
}

void TakeFrameClock::Frame(int64_t hostNs, uint64_t id) {
    std::lock_guard<std::mutex> lock(_mutex);
    _queued.push_back({hostNs, id});
}

void TakeFrameClock::Place(const Show& show, const Release& release) {
    std::unique_lock<std::mutex> lock(_mutex);
    while (!_queued.empty()) {
        const std::optional<double> at = TakeAtLocked(_queued.front().hostNs);
        if (!at) break;
        const uint64_t id = _queued.front().id;
        _queued.pop_front();
        // The output frames before this frame's take time show the frame
        // before it (or this one, when it is the first).
        const int64_t n = Slots(*at);
        const uint64_t shown = _current.value_or(id);
        const std::optional<uint64_t> old = _current;
        _current = id;
        lock.unlock();
        if (n > 0) show(shown, n);
        if (old) release(*old);
        lock.lock();
    }
}

void TakeFrameClock::Finish(double endMs, const Show& show, const Release& release) {
    std::unique_lock<std::mutex> lock(_mutex);
    std::deque<Queued> queued;
    queued.swap(_queued);
    // The frames before the end take their places; the rest are past it.
    std::vector<uint64_t> past;
    for (const Queued& q : queued) {
        const std::optional<double> at = TakeAtLocked(q.hostNs);
        if (!at || *at >= endMs) {
            past.push_back(q.id);
            continue;
        }
        const int64_t n = Slots(*at);
        const uint64_t shown = _current.value_or(q.id);
        const std::optional<uint64_t> old = _current;
        _current = q.id;
        lock.unlock();
        if (n > 0) show(shown, n);
        if (old) release(*old);
        lock.lock();
    }
    int64_t n = Slots(endMs);
    if (_next == 0 && n == 0) n = Slots(1000.0 / _fps);  // one frame at least
    const std::optional<uint64_t> last = _current;
    _current.reset();
    lock.unlock();
    if (last && n > 0) show(*last, n);
    if (last) release(*last);
    for (uint64_t id : past) release(id);
}

bool TakeFrameClock::Moving(int64_t hostNs, int64_t ns, std::vector<Run>* runs) const {
    runs->clear();
    if (ns <= 0) return true;
    std::lock_guard<std::mutex> lock(_mutex);
    const int64_t end = hostNs + ns;
    if (_points.empty() || end > _points.back().hostNs) return false;
    // Between two notes the take moves for as long as its time went on,
    // from the first, then holds to the second.
    auto it = std::upper_bound(_points.begin(), _points.end(), hostNs, [](int64_t t, const Point& p) { return t < p.hostNs; });
    size_t i = it == _points.begin() ? 0 : static_cast<size_t>(it - _points.begin()) - 1;
    for (; i + 1 < _points.size() && _points[i].hostNs < end; i++) {
        const Point& a = _points[i];
        const Point& b = _points[i + 1];
        const int64_t moveEnd = std::min(b.hostNs, a.hostNs + static_cast<int64_t>(std::llround((b.takeMs - a.takeMs) * 1e6)));
        const int64_t from = std::max(hostNs, a.hostNs), to = std::min(end, moveEnd);
        if (to <= from) continue;
        const double takeMs = a.takeMs + static_cast<double>(from - a.hostNs) / 1e6;
        if (!runs->empty() && runs->back().offsetNs + runs->back().ns == from - hostNs) {
            runs->back().ns += to - from;
        } else {
            runs->push_back({from - hostNs, to - from, takeMs});
        }
    }
    return true;
}

std::string TakeFrameClock::StepsJsonForTests(const std::string& text) {
    json::Value in;
    if (!json::Parse(text, in) || !in.IsObject()) return "null";
    TakeFrameClock clock(static_cast<int>(in.NumberOr("fps", 60)));
    std::vector<std::pair<uint64_t, int64_t>> shown;
    std::vector<uint64_t> released;
    std::string audio;
    const Show show = [&](uint64_t id, int64_t count) {
        if (!shown.empty() && shown.back().first == id) shown.back().second += count;
        else shown.emplace_back(id, count);
    };
    const Release release = [&](uint64_t id) { released.push_back(id); };
    const auto ns = [](double ms) { return static_cast<int64_t>(std::llround(ms * 1e6)); };
    const auto num = [](double v) {
        char buf[48];
        std::snprintf(buf, sizeof(buf), "%.6g", v);
        return std::string(buf);
    };
    const json::Value* steps = in.FindArray("steps");
    for (const json::Value& step : steps ? steps->AsArray() : std::vector<json::Value>()) {
        const json::Value* pair = nullptr;
        if ((pair = step.FindArray("note")) && pair->AsArray().size() >= 2) {
            clock.Note(ns(pair->AsArray()[0].AsNumber()), pair->AsArray()[1].AsNumber());
        } else if ((pair = step.FindArray("frame")) && pair->AsArray().size() >= 2) {
            clock.Frame(ns(pair->AsArray()[0].AsNumber()), static_cast<uint64_t>(pair->AsArray()[1].AsNumber()));
        } else if ((pair = step.FindArray("audio")) && pair->AsArray().size() >= 2) {
            std::vector<Run> runs;
            const auto& a = pair->AsArray();
            if (!audio.empty()) audio += ",";
            if (!clock.Moving(ns(a[0].AsNumber()), ns(a[1].AsNumber()), &runs)) {
                audio += "null";
            } else {
                audio += "[";
                for (size_t i = 0; i < runs.size(); i++) {
                    audio += (i ? ",[" : "[") + num(runs[i].offsetNs / 1e6) + "," + num(runs[i].ns / 1e6) + "," + num(runs[i].takeMs) + "]";
                }
                audio += "]";
            }
        } else if (const json::Value* end = step.Find("finish"); end && end->IsNumber()) {
            clock.Finish(end->AsNumber(), show, release);
            continue;
        }
        clock.Place(show, release);
    }
    std::string out = "{\"shown\":[";
    for (size_t i = 0; i < shown.size(); i++) {
        out += (i ? ",[" : "[") + std::to_string(shown[i].first) + "," + std::to_string(shown[i].second) + "]";
    }
    out += "],\"written\":" + std::to_string(clock.Written()) + ",\"released\":[";
    for (size_t i = 0; i < released.size(); i++) out += (i ? "," : "") + std::to_string(released[i]);
    out += "],\"audio\":[" + audio + "]}";
    return out;
}

}  // namespace magerie
