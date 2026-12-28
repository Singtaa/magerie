#include "runtime/PenLatencyStats.h"
#include <algorithm>
#include <cstdio>

namespace magerie::penlat {

namespace {

double Q(std::vector<double> v, double p) {
    if (v.empty()) return 0;
    std::sort(v.begin(), v.end());
    return v[std::min(v.size() - 1, static_cast<size_t>(p * static_cast<double>(v.size())))];
}

}  // namespace

void Span::Add(const FrameTimes& f) {
    _frames++;
    if (!f.reported) { if (f.hasMove) { _samples++; _pending++; } return; }
    if (f.shown > 0) _shownAt.push_back(f.shown);
    if (!f.hasMove) return;
    _samples++;
    if (f.shown <= 0) { _dropped++; return; }
    _delay.push_back((f.shown - f.arrival) * 1000.0);
    _oldest.push_back((f.shown - f.oldest) * 1000.0);
    _wait.push_back((f.build - f.arrival) * 1000.0);
    _build.push_back((f.commit - f.build) * 1000.0);
    if (f.gpuEnd > 0) {
        _gpu.push_back((f.gpuEnd - f.commit) * 1000.0);
        _show.push_back((f.shown - f.gpuEnd) * 1000.0);
    }
    const double os = f.arrival - f.os;
    if (f.os > 0 && os >= 0 && os < 1.0) _os.push_back(os * 1000.0);
}

std::string Span::Line(const std::string& head, double refreshSec) const {
    // A gap between two shown frames of 1.5 refreshes or more missed a
    // refresh; over 2.5, the frame came more than two refreshes late.
    std::vector<double> at = _shownAt;
    std::sort(at.begin(), at.end());
    int missed = 0, hitches = 0;
    for (size_t i = 1; i < at.size(); i++) {
        const double gap = at[i] - at[i - 1];
        if (refreshSec > 0 && gap >= 1.5 * refreshSec) missed++;
        if (refreshSec > 0 && gap > 2.5 * refreshSec) hitches++;
    }
    const double fps = at.size() > 1 ? static_cast<double>(at.size() - 1) / (at.back() - at.front()) : 0;
    char buf[640];
    std::snprintf(buf, sizeof(buf),
        "%s frames=%d shown=%zu samples=%d dropped=%d pending=%d fps=%.1f missed=%d hitches=%d"
        " delay med=%.1f p90=%.1f max=%.1f oldest med=%.1f p90=%.1f max=%.1f"
        " | wait med=%.1f p90=%.1f build med=%.1f p90=%.1f gpu med=%.1f p90=%.1f max=%.1f show med=%.1f p90=%.1f"
        " | os n=%zu med=%.1f p90=%.1f",
        head.c_str(), _frames, at.size(), _samples, _dropped, _pending, fps, missed, hitches,
        Q(_delay, .5), Q(_delay, .9), Q(_delay, 1), Q(_oldest, .5), Q(_oldest, .9), Q(_oldest, 1),
        Q(_wait, .5), Q(_wait, .9), Q(_build, .5), Q(_build, .9), Q(_gpu, .5), Q(_gpu, .9), Q(_gpu, 1),
        Q(_show, .5), Q(_show, .9), _os.size(), Q(_os, .5), Q(_os, .9));
    return buf;
}

}  // namespace magerie::penlat
