#pragma once

#include "inference/InferenceRuntime.h"
#include <memory>

namespace magerie {

// ONNX Runtime + DirectML behind IInferenceRuntime (WindowsOnnxRuntime.cpp,
// compiled only with MAGERIE_ONNX_DML). WinMain makes the one instance and
// installs it (runtime/PlatformServices.h).
std::unique_ptr<IInferenceRuntime> MakeOnnxInferenceRuntime();

} // namespace magerie
