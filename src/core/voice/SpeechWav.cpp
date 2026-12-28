#include "voice/SpeechWav.h"

#include "os/Files.h"

#include <algorithm>
#include <cstdint>
#include <cstring>

namespace magerie {

namespace {

uint32_t Little(const std::string& bytes, size_t at, int count) {
    uint32_t v = 0;
    for (int i = 0; i < count; ++i) v |= static_cast<uint32_t>(static_cast<unsigned char>(bytes[at + i])) << (8 * i);
    return v;
}

} // namespace

bool ReadSpeechWav(const std::string& path, SpeechAudio& out, std::string& error) {
    std::string bytes;
    if (!os::ReadFileBytes(path, bytes)) {
        error = "The sound file could not be read.";
        return false;
    }
    error = "The sound file is not a wav Voice Notes reads (16-bit or float).";
    if (bytes.size() < 12 || bytes.compare(0, 4, "RIFF") != 0 || bytes.compare(8, 4, "WAVE") != 0) return false;
    uint32_t format = 0, channels = 0, rate = 0, bits = 0;
    for (size_t at = 12; at + 8 <= bytes.size();) {
        const std::string id = bytes.substr(at, 4);
        const size_t body = at + 8;
        const size_t size = std::min<size_t>(Little(bytes, at + 4, 4), bytes.size() - body);
        if (id == "fmt " && size >= 16) {
            format = Little(bytes, body, 2);
            channels = Little(bytes, body + 2, 2);
            rate = Little(bytes, body + 4, 4);
            bits = Little(bytes, body + 14, 2);
            // WAVE_FORMAT_EXTENSIBLE: the real format opens its GUID.
            if (format == 0xFFFE && size >= 26) format = Little(bytes, body + 24, 2);
        } else if (id == "data") {
            const bool isFloat = format == 3 && bits == 32;
            if (!(isFloat || (format == 1 && bits == 16)) || channels == 0 || channels > 64 || rate < 8000 || rate > 384000) return false;
            const size_t wide = bits / 8;
            const size_t frames = size / (wide * channels);
            out.rate = static_cast<int>(rate);
            out.samples.assign(frames, 0);
            for (size_t f = 0; f < frames; ++f) {
                float sum = 0;
                for (uint32_t c = 0; c < channels; ++c) {
                    const uint32_t raw = Little(bytes, body + (f * channels + c) * wide, static_cast<int>(wide));
                    float v;
                    if (isFloat) std::memcpy(&v, &raw, 4);
                    else v = static_cast<float>(static_cast<int16_t>(raw)) / 32768.0f;
                    sum += v;
                }
                out.samples[f] = sum / static_cast<float>(channels);
            }
            error.clear();
            return true;
        }
        at = body + size + (size & 1);
    }
    return false;
}

} // namespace magerie
