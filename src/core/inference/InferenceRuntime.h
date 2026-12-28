#pragma once

#include <cstdint>
#include <memory>
#include <string>
#include <vector>

// On-device inference runtime: CoreML on Apple, ONNX Runtime + DirectML on
// Windows, behind one interface (#926 A13). Loads a model and runs
// tensor-in / tensor-out prediction. The spike (#347) chose native CoreML
// over the ONNX-RT CoreML EP. Per-op pre/post-processing (normalize, tile,
// sigmoid) lives in JS over this generic surface. Issue: #359; Windows #355.
//
// All methods are synchronous and MUST run on a background (TaskQueue) thread
// (load compiles the model, predict is compute-heavy). The binding marshals.

namespace magerie {

/** A dense float32 tensor (row-major). `data` is empty for metadata-only use. */
struct MLTensor {
    std::string name;
    std::vector<int64_t> shape;
    std::vector<float> data;
};

struct MLModelInfo {
    bool ok = false;
    std::string error;
    std::vector<MLTensor> inputs;   // shapes only (data empty)
    std::vector<MLTensor> outputs;  // shapes only (data empty)
};

struct MLPredictResult {
    bool ok = false;
    std::string error;
    std::vector<MLTensor> outputs;  // with data
};

class IInferenceRuntime {
public:
    virtual ~IInferenceRuntime() = default;

    /** True when a real runtime is in this build (the Null one: false). */
    virtual bool Available() = 0;

    /** Compile (if needed) + load the model at `path`. A non-zero handle on
     *  success, 0 on failure (with `error` set). */
    virtual uint64_t LoadModel(const std::string& path, std::string& error) = 0;

    /** Input/output names + shapes for a loaded model. ok=false if handle invalid. */
    virtual MLModelInfo Describe(uint64_t handle) = 0;

    /** Run a forward pass. `inputs` carry data; result carries output data. */
    virtual MLPredictResult Predict(uint64_t handle, const std::vector<MLTensor>& inputs) = 0;

    /** Release a loaded model. No-op on an unknown handle. */
    virtual void Unload(uint64_t handle) = 0;
};

// The process's runtime: the one spelling of PlatformServices' inference
// (runtime/PlatformServices.h). Fails loudly before install.
IInferenceRuntime& GetInference();

// For an entry point whose build has no runtime (Windows without a vendored
// ONNX Runtime): Available() is false and every call reports why. An
// explicit choice, never a default.
std::unique_ptr<IInferenceRuntime> MakeNullInferenceRuntime();

} // namespace magerie
