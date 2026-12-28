#pragma once

// A wav file in place of the mic, for the tests and MAGERIE_VOICE_WAV.

#include <string>
#include <vector>

namespace magerie {

struct SpeechAudio {
    int rate = 0;
    std::vector<float> samples;   // mono, -1 to 1
};

// 16-bit or float PCM of any rate, its channels averaged. False with `error`
// for the person when it cannot be read as one.
bool ReadSpeechWav(const std::string& path, SpeechAudio& out, std::string& error);

} // namespace magerie
