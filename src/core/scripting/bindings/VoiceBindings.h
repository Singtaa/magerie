#pragma once

#include "scripting/JSRuntime.h"

namespace magerie {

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
