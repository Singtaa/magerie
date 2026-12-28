#pragma once

// The sound as it comes in, before any word is made of it: whether it is heard,
// its place on the session's clock, its level, and where it is cut in two for
// the talk key (docs/design/voice-notes.md section 10.2n; the Mac's are
// SpeechCut.swift and SpeechClock.swift). While closed nothing is kept, and the
// time between is skipped, not filled with silence. No thread and no lock of
// its own. Times are ms on the session's clock.

#include "voice/SpeechLoudness.h"

#include <cstddef>
#include <deque>
#include <functional>
#include <optional>
#include <string>
#include <vector>

namespace magerie {

class SpeechIntake {
public:
    struct Mark {
        enum class Kind {
            Clock,   // the next sample was heard at `ms`
            Cut,     // the sound is cut here, for the ask of `ms`
            Close,   // nobody listens from here on
        };
        Kind kind;
        size_t at;   // the batch's samples before it
        double ms;
    };
    // The sound heard since the last one, its marks in order.
    struct Batch {
        std::vector<float> sound;
        std::vector<Mark> marks;
    };

    // `tell` gets the results that wait for no word: level, mic and cut.
    SpeechIntake(int rate, std::function<void(std::string json)> tell);
    // Before the first sound.
    void SetRate(int rate);

    // Sound from `at` on is heard. Open already: it stays so, a Close forgotten.
    void Open(double at);
    // Shuts at the first quiet from `at` on, 1.5 s later whatever is said.
    void Close(double at);
    // Shuts now.
    void Shut();
    // Close was asked, and by now sound would have shut it: none comes.
    std::optional<double> ShutBy() const;
    bool IsOpen() const { return _open; }

    // ISpeechEngine::Cut. While nothing is heard it is answered at once.
    void Cut(double at, bool before);

    // Mono samples, the first heard at `at`. A gap in the times is silence.
    void Take(const float* samples, size_t count, double at);
    // The sound is over, without a mic result: every cut still asked for is here.
    void End();

    size_t Waiting() const { return _batch.sound.size(); }
    bool Marked() const { return !_batch.marks.empty(); }
    // All the samples heard so far.
    size_t Heard() const { return _heard; }
    Batch Drain();

private:
    struct Ask {
        double at;
        bool before;
    };

    void Hear(const float* samples, size_t count);
    void Level();
    void MoveClock(double ms);
    double HeardTo() const;
    double QuietRun(double voiced) const;
    std::optional<double> NextCut(double end, double quiet);
    void Answer(double asked, double t);
    void AnswerAll();

    std::function<void(std::string)> _tell;
    int _rate;
    SpeechLoudness _loud;
    Batch _batch;
    std::deque<Ask> _asks;
    size_t _heard = 0;
    double _ahead = 0;              // the clock, of the sound heard
    bool _open = false;
    bool _fresh = false;            // open, no sound yet
    double _openedAt = 0;
    std::optional<double> _closeFrom;
    size_t _stretchFrom = 0;        // the frame this opening's sound began at
    size_t _levelAt = 0;            // the frames the meter has shown
};

} // namespace magerie
