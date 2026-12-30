#pragma once

// A streaming speech decoder as the engine uses it: samples in, the tokens of
// the current sentence out. The sound comes in parts, each decoded with nothing
// of the one before it. The Windows app's is sherpa-onnx
// (platform/windows/WindowsSpeechDecoder.cpp); the tests' follows a script.
// One thread at a time; any call may throw std::exception.

#include <cstddef>
#include <string>
#include <vector>

namespace magerie {

// A piece of a word. A leading space opens a word (sherpa-onnx
// writes the model's own mark for it, a low bar, as a space).
struct SpeechToken {
    std::string text;
    double ms = 0;   // of audio, from the part's first sample to where it was decoded
};

class ISpeechDecoder {
public:
    virtual ~ISpeechDecoder() = default;
    // Mono samples, -1 to 1, one rate for the whole session. Never a run of zeros.
    virtual void Accept(const float* samples, size_t count, int rate) = 0;
    // The part is over: decodes what is left of it. `tail` is quiet that was not
    // heard, at the same rate, for a decoder that needs sound after a last word.
    virtual void Finish(const float* tail, size_t count) = 0;
    // After Finish, before the next part's first sample.
    virtual void NextPart() = 0;
    // The current sentence's tokens so far, in order.
    virtual std::vector<SpeechToken> Tokens() = 0;
    // The speaker paused: the sentence is over.
    virtual bool AtPause() = 0;
    virtual void NextSentence() = 0;
};

} // namespace magerie
