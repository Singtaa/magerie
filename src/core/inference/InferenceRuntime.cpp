#include "inference/InferenceRuntime.h"
#include "runtime/PlatformServices.h"

namespace magerie {

namespace {

constexpr const char* kUnavailable = "CoreML is not available on this platform";

class NullInferenceRuntime final : public IInferenceRuntime {
public:
    bool Available() override { return false; }
    uint64_t LoadModel(const std::string&, std::string& error) override {
        error = kUnavailable;
        return 0;
    }
    MLModelInfo Describe(uint64_t) override {
        MLModelInfo info;
        info.error = kUnavailable;
        return info;
    }
    MLPredictResult Predict(uint64_t, const std::vector<MLTensor>&) override {
        MLPredictResult r;
        r.error = kUnavailable;
        return r;
    }
    void Unload(uint64_t) override {}
};

} // namespace

IInferenceRuntime& GetInference() {
    return *Platform().inference;
}

std::unique_ptr<IInferenceRuntime> MakeNullInferenceRuntime() {
    return std::make_unique<NullInferenceRuntime>();
}

} // namespace magerie
