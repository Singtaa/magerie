#pragma once

// A test voice: a file of the engine's results in place of the mic, given out
// through the engine's own door, so a rehearsal hears words with the timings
// real speech gave (a word with no length, two that start at the same ms, a
// sentence that ends in a pause). Tests and dev builds only (VoiceBindings.cpp).
// The file and an example: src/core/voice/README.md, "Test voice".

#include "voice/SpeechEngine.h"

namespace magerie {

std::unique_ptr<ISpeechEngine> MakeScriptedSpeech(std::string path);

} // namespace magerie
