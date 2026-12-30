#pragma once

// Decoder output to the results Voice Notes reads (SpeechEngine.h's JSON):
// tokens to words with their times, the growing text, a final at each pause and
// each part's end (in talk with none, between two words). No thread and no clock
// of its own. A session may run for hours: what it keeps of the sound is bounded.

#include "voice/SpeechDecoder.h"
#include "voice/SpeechFloor.h"
#include "voice/SpeechLoudness.h"

#include <functional>
#include <string>
#include <utility>
#include <vector>

namespace magerie {

class SpeechResults {
public:
    // `lateMs`: how long after a word begins the decoder gives its first token.
    SpeechResults(ISpeechDecoder& decoder, int rate, double lateMs, std::function<void(const std::string& json)> send);

    // The next sample was heard at `ms` on the session's clock.
    void SetClock(double ms);
    void Feed(const float* samples, size_t count);
    // The words so far come final, and what comes next is decoded with nothing of them.
    void EndPart();
    // The words last shown come final, the decoder not asked (it failed).
    void Flush();

private:
    // begin and end in ms of audio.
    struct Word {
        std::string text;
        double begin = 0;
        double end = 0;
    };

    void Read();
    void Show();
    void CloseLong();
    void Final(size_t count, bool pause);
    long long Start(double begin, double end, double voiced) const;
    long long End(double begin, double end, double voiced) const;
    double HeardMs() const { return static_cast<double>(_samples) * 1000 / _rate; }
    long long OnClock(double ms) const;

    ISpeechDecoder& _decoder;
    const int _rate;
    const double _lateMs;
    std::function<void(const std::string&)> _send;
    // From .first ms of audio on, the session's clock is .second ahead.
    std::vector<std::pair<double, double>> _offsets;
    std::vector<Word> _words;     // the current sentence's, not final yet
    size_t _closed = 0;           // the current sentence's that are
    std::string _shown;           // the last volatile text
    int _seq = 0;
    SpeechLoudness _loud;
    SpeechFloor _floor;
    size_t _samples = 0;
    double _partFrom = 0;         // ms of audio
    bool _inPart = false;         // it has sound
    bool _partOver = false;       // the decoder needs its next part
};

} // namespace magerie
