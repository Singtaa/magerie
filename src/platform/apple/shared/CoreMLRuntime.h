#pragma once

#include "inference/InferenceRuntime.h"
#include <memory>

namespace magerie {

// Native CoreML behind IInferenceRuntime (CoreMLRuntime.mm). main.mm makes
// the one instance and installs it (runtime/PlatformServices.h).
std::unique_ptr<IInferenceRuntime> MakeCoreMLInferenceRuntime();

} // namespace magerie
