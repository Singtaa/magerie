#pragma once

// A very quiet noise in place of the zeros in the sound a decoder gets, and only
// there: the level, the cuts and the words' times are read from the sound as heard.
// Over zeros (a noise filter, a Bluetooth headset, a made voice) the speech
// model writes words nobody said, most often "and".

#include <cstddef>
#include <cstdint>
#include <vector>

namespace magerie {

class SpeechFloor {
public:
    // The samples, every other one as it was; good until the next call. The same
    // sound gets the same noise in every session, however it is split.
    const float* Fill(const float* samples, size_t count);

private:
    uint32_t _state = 2463534242u;
    std::vector<float> _sound;
};

} // namespace magerie
