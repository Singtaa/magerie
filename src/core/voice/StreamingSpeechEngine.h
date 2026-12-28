#pragma once

// The speech engine over a streaming decoder (Windows'): one thread a session
// loads the model while the sound waits, decodes, and lets the model go. No
// session, no thread and no model in memory. The computer's parts come in as
// SpeechEngineParts, so the tests run the same engine on parts of their own.

#include "voice/SpeechDecoder.h"
#include "voice/SpeechEngine.h"

#include <chrono>
#include <functional>
#include <memory>
#include <string>

namespace magerie {

constexpr int kSpeechMicRate = 16000;

// What a mic tells the engine, from its own thread.
struct SpeechMicSink {
    // Mono samples at kSpeechMicRate; `at`: when the first was heard.
    std::function<void(const float* samples, size_t count, std::chrono::steady_clock::time_point at)> audio;
    // No more sound from this mic, and why, for the person.
    std::function<void(const std::string& why)> lost;
};

// An open mic. Its end closes it; after that the sink is not called.
class ISpeechMic {
public:
    virtual ~ISpeechMic() = default;
    virtual SpeechMicInfo Which() const { return {}; }
};

struct SpeechEngineParts {
    std::function<std::string()> micPermission;
    std::function<std::vector<SpeechMicInfo>()> mics;
    // Null: `error` says why, for the person. The mic on the session's thread,
    // the model on one of its own, so the mic may open meanwhile. `id`: as SpeechRequest::mic.
    std::function<std::unique_ptr<ISpeechMic>(const std::string& id, SpeechMicSink sink, std::string& error)> openMic;
    std::function<std::unique_ptr<ISpeechDecoder>(const std::string& modelDir, std::string& error)> loadDecoder;
    // How long after a word begins the decoder gives its first token, ms.
    double lateMs = 0;
    // A mic that is lost is opened again (the one picked, or whichever is the default then), for this long.
    std::chrono::milliseconds reopenFor{5000};
};

std::unique_ptr<ISpeechEngine> MakeStreamingSpeechEngine(SpeechEngineParts parts);

} // namespace magerie
