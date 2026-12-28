#pragma once

// The loudness of each 10 ms of a session's sound, the last two minutes of it:
// longer than words stay open.

#include <cstddef>
#include <vector>

namespace magerie {

class SpeechLoudness {
public:
    static constexpr double kFrameMs = 10;

    explicit SpeechLoudness(int rate) : _rate(static_cast<size_t>(rate)) {}

    // Takes the samples up to the end of the frame they are in. How many it took.
    size_t Take(const float* samples, size_t count);

    // Whole frames since the start, those let go with them.
    size_t Frames() const { return _from + _rms.size(); }
    bool Kept(size_t frame) const { return frame >= _from && frame < Frames(); }
    double At(size_t frame) const { return _rms[frame - _from]; }
    // Louder than this is a voice: four times the room, the loudness a tenth of the frames stay under.
    double Voiced() const;

private:
    size_t _rate;
    std::vector<float> _rms;
    size_t _from = 0;       // the frames let go
    size_t _samples = 0;
    double _energy = 0;     // the open frame's
    size_t _inFrame = 0;
};

} // namespace magerie
