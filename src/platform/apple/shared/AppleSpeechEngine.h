#pragma once

// The Mac's speech engine for Voice Notes: libMagerieSpeech.dylib (Apple's
// on-device transcriber, src/platform/apple/speech/), loaded with dlopen from
// the app's Frameworks folder. The library is built for macOS 26: on an older
// Mac, or a build without it, the engine is the null one and says why.

#include "voice/SpeechEngine.h"

#include <memory>

namespace magerie {

std::unique_ptr<ISpeechEngine> MakeAppleSpeechEngine();

} // namespace magerie
