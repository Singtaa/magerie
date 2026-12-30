#include "voice/SpeechFloor.h"

#include <cmath>

namespace magerie {

namespace {
// Even noise up to this has a loudness of -90 dBFS. Louder, or under every
// sample, costs words from a quiet mic.
constexpr float kPeak = 5.48e-5f;
// Half a 16-bit step: under it a sample is as good as zero, as what a software
// noise filter leaves.
constexpr float kNothing = 1.0f / 65536;
}

const float* SpeechFloor::Fill(const float* samples, size_t count) {
    _sound.assign(samples, samples + count);
    for (float& sample : _sound) {
        // xorshift32, never 0
        _state ^= _state << 13;
        _state ^= _state >> 17;
        _state ^= _state << 5;
        if (std::abs(sample) < kNothing) sample = kPeak * static_cast<float>(static_cast<double>(_state) / 2147483648.0 - 1.0);
    }
    return _sound.data();
}

} // namespace magerie
