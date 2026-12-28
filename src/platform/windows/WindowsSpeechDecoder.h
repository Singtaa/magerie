#pragma once

#include "voice/SpeechDecoder.h"

#include <memory>
#include <string>

namespace magerie {

// How long after a word begins its first token comes, ms: the median of 73
// words with known times (docs/design/voice-notes.md 15.2).
constexpr double kSherpaLateMs = 370;

// sherpa-onnx's streaming recognizer on the zipformer model in `modelDir`,
// one CPU thread. Null: `error` says why, for the person. The files are closed
// when the decoder goes. Compiled only with MAGERIE_SHERPA_ONNX.
std::unique_ptr<ISpeechDecoder> LoadSherpaDecoder(const std::string& modelDir, std::string& error);

} // namespace magerie
