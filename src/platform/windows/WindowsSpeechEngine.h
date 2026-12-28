#pragma once

#include "voice/SpeechEngine.h"

#include <memory>

namespace magerie {

// Voice Notes on Windows: the default mic (WASAPI, shared) into sherpa-onnx.
// Compiled only with MAGERIE_SHERPA_ONNX; WinMain installs it
// (runtime/PlatformServices.h).
std::unique_ptr<ISpeechEngine> MakeWindowsSpeechEngine();

} // namespace magerie
