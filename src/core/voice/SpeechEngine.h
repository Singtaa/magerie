#pragma once

// Voice Notes' speech engine (docs/design/voice-notes.md section 6): audio in,
// timed words out. One per process (one mic), installed with the platform
// services: the Mac's is Apple's on-device transcriber (macOS 26,
// platform/apple/shared/AppleSpeechEngine.mm), Windows' is sherpa-onnx where
// the build has it (WindowsSpeechEngine.cpp); elsewhere, and
// on an older Mac, the null engine, which says why it cannot run.
//
// Results are JSON objects (kind volatile, final, level, cut, said, mic, using, error,
// done; the shape is the Mac library's, src/platform/apple/speech/MagerieSpeech.swift),
// times in ms since Start. They arrive on threads of the engine's own.

#include <functional>
#include <memory>
#include <string>
#include <vector>

namespace magerie {

// A mic of this computer.
struct SpeechMicInfo {
    std::string id;        // stays the same across restarts
    std::string name;      // as the system's sound settings say it
    bool isDefault = false;
    // Made by a program (Steam's streaming, a voice changer): silent unless that program feeds it.
    bool isVirtual = false;
    bool muted = false;
    double volume = 1;     // 0 to 1, as the system's sound settings have it
};

struct SpeechRequest {
    // The mic when "", else this wav, at real-time pace when `realtime`, so
    // a test can time acts against it.
    std::string wavPath;
    bool realtime = true;
    // False: the mic stays closed until Listen.
    bool listening = true;
    // The person's names ("Magerie", "OJPlay"), heard as written where the
    // engine can (the Mac's: section 6.3).
    std::vector<std::string> names;
    // The speech model's folder, for an engine that NeedsModel.
    std::string modelDir;
    // The mic the person picked (SpeechMicInfo::id); "": the system's default.
    std::string mic;
};

class ISpeechEngine {
public:
    virtual ~ISpeechEngine() = default;
    // "" when it can run here, else why not, in words for the person.
    virtual std::string Availability() = 0;
    // The mic's permission, without asking: "granted", "denied",
    // "undetermined", or "" when there is no mic engine.
    virtual std::string MicPermission() = 0;
    // The mics connected now, for an engine that lets one be picked. Opens none.
    virtual std::vector<SpeechMicInfo> Mics() { return {}; }
    // The running session hears this one from now on; "": the default.
    virtual void SetMic(const std::string&) {}
    // False when a session runs already or the engine cannot run.
    virtual bool Start(const SpeechRequest& request, std::function<void(const std::string& json)> onResult) = 0;
    // The audio ends now; the last words come final, then a done result.
    virtual void Stop() = 0;
    // Ends at once, no more results.
    virtual void Cancel() = 0;
    // Its model is an addon (Windows'): Start needs `modelDir`.
    virtual bool NeedsModel() { return false; }
    // A file of `modelDir` may be open: from Start until a session's model is
    // closed, a moment after Cancel returns. False with no model of ours.
    virtual bool HoldsFiles() { return false; }
    // Cuts the sound in two by `at` (the session's clock, ms), so the words
    // before it come at once, not at the speaker's next pause. `before`: just
    // there, before what is said next, or not at all when speech runs through
    // it; else where the word being said ends. A cut result
    // ({"kind":"cut","at","t"}) says where, {"kind":"said","at"} that every
    // word before it has been given out.
    virtual void Cut(double at, bool before) = 0;
    // Opens the running session's mic, or closes it at the first quiet moment.
    // The session and its clock go on, and the time between is skipped. An
    // engine with Mics() says which one it opened ({"kind":"using","id","name"}). A mic
    // result ({"kind":"mic","open","at"}) says when its first or last sound came.
    virtual void Listen(bool on) = 0;
};

// The process's engine (PlatformServices::speech), or the test voice; the one
// way to it.
ISpeechEngine& GetSpeech();

// Tests: this engine in place of the process's, until null. Main thread.
void SetSpeechForTests(std::unique_ptr<ISpeechEngine> engine);

// Tests and dev builds: from here on the engine reads this file in place of the
// mic (ScriptedSpeech.h); "" for the platform's own again. Not while a session runs.
void SetTestVoice(const std::string& path);

// An engine that never runs: Availability() says `why`.
std::unique_ptr<ISpeechEngine> MakeNullSpeechEngine(std::string why);

} // namespace magerie
