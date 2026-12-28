#include "voice/SpeechLoudness.h"

#include <algorithm>
#include <cmath>

namespace magerie {

namespace {
constexpr size_t kKept = 12000;
}

size_t SpeechLoudness::Take(const float* samples, size_t count) {
    // Frame edges are counted from the start, so a rate that is no multiple of
    // 100 does not drift.
    const size_t edge = ((Frames() + 1) * _rate + 99) / 100;
    const size_t took = std::min(count, edge - _samples);
    for (size_t i = 0; i < took; ++i) _energy += static_cast<double>(samples[i]) * samples[i];
    _samples += took;
    _inFrame += took;
    if (_samples < edge) return took;
    _rms.push_back(static_cast<float>(std::sqrt(_energy / static_cast<double>(_inFrame))));
    _energy = 0;
    _inFrame = 0;
    // Let go in runs, so not every call moves the rest.
    if (_rms.size() >= kKept + 1000) {
        const size_t old = _rms.size() - kKept;
        _rms.erase(_rms.begin(), _rms.begin() + static_cast<std::ptrdiff_t>(old));
        _from += old;
    }
    return took;
}

double SpeechLoudness::Voiced() const {
    if (_rms.empty()) return 0;
    std::vector<float> frames = _rms;
    const auto tenth = frames.begin() + static_cast<std::ptrdiff_t>(frames.size() / 10);
    std::nth_element(frames.begin(), tenth, frames.end());
    return std::max(static_cast<double>(*tenth) * 4, 0.01);
}

} // namespace magerie
