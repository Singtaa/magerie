#pragma once

#include "scripting/JSRuntime.h"

#include <memory>

namespace magerie {

class LinkServer;
class HeldCallback;

// Per-runtime: the App Link's listener (`magerie.voice.link`), which goes
// with its window's runtime.
struct VoiceLinkBindingState {
    static constexpr const char* kName = "VoiceLinkBindingState";
    std::unique_ptr<LinkServer> server;
    std::shared_ptr<HeldCallback> events;

    // Both out of line: LinkServer is complete only in VoiceBindings.cpp.
    VoiceLinkBindingState();
    ~VoiceLinkBindingState();
    void Stop();
};

// Registers `magerie.voice.*`, Voice Notes' speech engine (voice/SpeechEngine.h,
// docs/design/voice-notes.md): availability, the mic's permission, start and
// stop a session, and the session's clock, which the results' times and the
// board acts JS notes share. Results reach JS on the main thread, through a
// held callback (a reload drops them). Also the notes' folders to delete when
// the window's script ends (dropAtClose), and whether a run is still there.
class VoiceBindings {
public:
    static void Register(JSRuntime& runtime, JSValue& magerieNS);
};

} // namespace magerie
