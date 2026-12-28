// GPL-3.0 (LICENSE) with added permissions: LICENSE-EXCEPTION.md
// Windows on-device inference: ONNX Runtime + DirectML (#355).
//
// Implements IInferenceRuntime from core/inference/InferenceRuntime.h: that
// header is the platform-agnostic seam (float32 row-major tensors,
// synchronous, called on a TaskQueue worker by InferenceBindings). The Apple
// sibling is src/platform/apple/shared/CoreMLRuntime.mm; behavior matches it:
// handle map under a mutex, load compiles, predict is compute-heavy.
//
// EP policy (validated by the #355 spike,
// docs/archive/on-device-inference-spike-2026-06-16.md "Windows half"):
//   - DirectML EP first (device 0), CPU EP fallback per model. The fallback
//     triggers on session-create failure AND on first-Run failure — Big-LaMa
//     creates a DML session fine and then dies inside its Fourier-conv block
//     at kernel launch (80070057), and fp32 transformer models can TDR the
//     device (887A0005); both land here and transparently rebuild on CPU.
//   - ORT_ENABLE_BASIC graph optimization everywhere: EXTENDED/ALL constant
//     folding breaks session create on some models (BiRefNet
//     /decoder/Split_33 ShapeInferenceError), DISABLE_ALL breaks the CPU EP.
//     Re-test both if the pinned ORT version in scripts/fetch-onnxruntime.ps1
//     is ever bumped.
//   - Models must have float32 inputs/outputs (the MLTensor contract).
//     fp16-weight models with fp32 I/O are fine.
//
// Only compiled when vendor/onnxruntime-dml/ exists (MAGERIE_ONNX_DML,
// mirroring the Sparkle / vpkc vendor pattern). Without it WinMain installs
// MakeNullInferenceRuntime(), which reports unavailable.

#ifdef MAGERIE_ONNX_DML

#include "platform/windows/WindowsOnnxRuntime.h"
#include "os/WinString.h"
#include "runtime/TestConfig.h"

#include <onnxruntime_cxx_api.h>
#include <dml_provider_factory.h>

#define WIN32_LEAN_AND_MEAN
#include <windows.h>

#include <cstdio>
#include <memory>
#include <mutex>
#include <string>
#include <unordered_map>
#include <vector>

namespace magerie {

namespace {

// Leaked singleton — a static Ort::Env destructor would run during CRT
// teardown after onnxruntime.dll may already be unloaded (same class of
// crash as the WIC factory atexit fault).
Ort::Env& GetEnv() {
    static Ort::Env* env = new Ort::Env(ORT_LOGGING_LEVEL_WARNING, "magerie");
    return *env;
}

struct ModelEntry {
    std::mutex m;  // serializes Run + the CPU-fallback rebuild
    std::unique_ptr<Ort::Session> session;
    std::wstring widePath;
    bool onCpu = false;
};

std::mutex gMapMutex;
std::unordered_map<uint64_t, std::shared_ptr<ModelEntry>> gModels;
uint64_t gNextHandle = 1;

std::shared_ptr<ModelEntry> FindEntry(uint64_t handle) {
    std::lock_guard<std::mutex> lock(gMapMutex);
    auto it = gModels.find(handle);
    return it == gModels.end() ? nullptr : it->second;
}

Ort::SessionOptions MakeOptions(bool useDml) {
    Ort::SessionOptions so;
    so.SetGraphOptimizationLevel(ORT_ENABLE_BASIC);
    // --light stays off the graphics card: the CPU provider.
    if (useDml && !magerie::g_testConfig.light) {
        // DML EP contract: memory pattern off, sequential execution.
        so.DisableMemPattern();
        so.SetExecutionMode(ORT_SEQUENTIAL);
        Ort::ThrowOnError(OrtSessionOptionsAppendExecutionProvider_DML(so, 0));
    }
    return so;
}

std::unique_ptr<Ort::Session> CreateSession(const std::wstring& path, bool useDml,
                                            std::string& error) {
    try {
        Ort::SessionOptions so = MakeOptions(useDml);
        return std::make_unique<Ort::Session>(GetEnv(), path.c_str(), so);
    } catch (const std::exception& e) {
        error = e.what();
        return nullptr;
    }
}

// Names + shapes for Describe. ORT reports symbolic dims as -1; the shipped
// artifacts are fixed-shape so JS ops (which read dims via describeModel)
// see concrete sizes.
void AppendIOInfo(Ort::Session& session, MLModelInfo& info) {
    Ort::AllocatorWithDefaultOptions alloc;
    size_t nIn = session.GetInputCount();
    for (size_t i = 0; i < nIn; i++) {
        MLTensor t;
        t.name = session.GetInputNameAllocated(i, alloc).get();
        t.shape = session.GetInputTypeInfo(i).GetTensorTypeAndShapeInfo().GetShape();
        info.inputs.push_back(std::move(t));
    }
    size_t nOut = session.GetOutputCount();
    for (size_t i = 0; i < nOut; i++) {
        MLTensor t;
        t.name = session.GetOutputNameAllocated(i, alloc).get();
        t.shape = session.GetOutputTypeInfo(i).GetTensorTypeAndShapeInfo().GetShape();
        info.outputs.push_back(std::move(t));
    }
}

MLPredictResult RunOnce(Ort::Session& session, const std::vector<MLTensor>& inputs) {
    Ort::MemoryInfo memInfo = Ort::MemoryInfo::CreateCpu(OrtArenaAllocator, OrtMemTypeDefault);

    std::vector<const char*> inNames;
    std::vector<Ort::Value> inValues;
    for (const MLTensor& t : inputs) {
        inNames.push_back(t.name.c_str());
        inValues.push_back(Ort::Value::CreateTensor<float>(
            memInfo, const_cast<float*>(t.data.data()), t.data.size(),
            t.shape.data(), t.shape.size()));
    }

    Ort::AllocatorWithDefaultOptions alloc;
    size_t nOut = session.GetOutputCount();
    std::vector<Ort::AllocatedStringPtr> outNamePtrs;
    std::vector<const char*> outNames;
    for (size_t i = 0; i < nOut; i++) {
        outNamePtrs.push_back(session.GetOutputNameAllocated(i, alloc));
        outNames.push_back(outNamePtrs.back().get());
    }

    std::vector<Ort::Value> outValues = session.Run(
        Ort::RunOptions{nullptr}, inNames.data(), inValues.data(), inValues.size(),
        outNames.data(), outNames.size());

    MLPredictResult result;
    for (size_t i = 0; i < outValues.size(); i++) {
        Ort::TensorTypeAndShapeInfo shapeInfo = outValues[i].GetTensorTypeAndShapeInfo();
        if (shapeInfo.GetElementType() != ONNX_TENSOR_ELEMENT_DATA_TYPE_FLOAT) {
            result.ok = false;
            result.outputs.clear();
            result.error = std::string("output '") + outNames[i] +
                           "' is not float32 (MLTensor contract)";
            return result;
        }
        MLTensor t;
        t.name = outNames[i];
        t.shape = shapeInfo.GetShape();
        const float* data = outValues[i].GetTensorData<float>();
        t.data.assign(data, data + shapeInfo.GetElementCount());
        result.outputs.push_back(std::move(t));
    }
    result.ok = true;
    return result;
}

} // namespace

namespace {

uint64_t LoadModelImpl(const std::string& path, std::string& error) {
    std::wstring widePath = os::Utf8ToWide(path);

    std::string dmlErr;
    bool onCpu = false;
    std::unique_ptr<Ort::Session> session = CreateSession(widePath, true, dmlErr);
    if (!session) {
        fprintf(stderr, "[onnx] DML session create failed for '%s': %s — retrying on CPU\n",
                path.c_str(), dmlErr.c_str());
        std::string cpuErr;
        session = CreateSession(widePath, false, cpuErr);
        if (!session) {
            error = "DML: " + dmlErr + "; CPU: " + cpuErr;
            return 0;
        }
        onCpu = true;
    }

    auto entry = std::make_shared<ModelEntry>();
    entry->session = std::move(session);
    entry->widePath = std::move(widePath);
    entry->onCpu = onCpu;

    std::lock_guard<std::mutex> lock(gMapMutex);
    uint64_t handle = gNextHandle++;
    gModels[handle] = std::move(entry);
    return handle;
}

MLModelInfo DescribeImpl(uint64_t handle) {
    MLModelInfo info;
    std::shared_ptr<ModelEntry> entry = FindEntry(handle);
    if (!entry) {
        info.error = "invalid model handle";
        return info;
    }
    std::lock_guard<std::mutex> lock(entry->m);
    try {
        AppendIOInfo(*entry->session, info);
        info.ok = true;
    } catch (const std::exception& e) {
        info.error = e.what();
    }
    return info;
}

MLPredictResult PredictImpl(uint64_t handle, const std::vector<MLTensor>& inputs) {
    MLPredictResult result;
    std::shared_ptr<ModelEntry> entry = FindEntry(handle);
    if (!entry) {
        result.error = "invalid model handle";
        return result;
    }

    std::lock_guard<std::mutex> lock(entry->m);
    try {
        return RunOnce(*entry->session, inputs);
    } catch (const std::exception& e) {
        if (entry->onCpu) {
            result.error = e.what();
            return result;
        }
        // DML run failed (LaMa's FFC MatMul, TDR device reset, ...). Rebuild
        // the session on the CPU EP and retry once; keep it on CPU after.
        fprintf(stderr, "[onnx] DML predict failed (%s) — rebuilding session on CPU\n",
                e.what());
        std::string cpuErr;
        std::unique_ptr<Ort::Session> cpu = CreateSession(entry->widePath, false, cpuErr);
        if (!cpu) {
            result.error = std::string("DML: ") + e.what() + "; CPU rebuild: " + cpuErr;
            return result;
        }
        entry->session = std::move(cpu);
        entry->onCpu = true;
        try {
            return RunOnce(*entry->session, inputs);
        } catch (const std::exception& e2) {
            result.error = std::string("DML: ") + e.what() + "; CPU: " + e2.what();
            return result;
        }
    }
}

void UnloadImpl(uint64_t handle) {
    std::shared_ptr<ModelEntry> entry;
    {
        std::lock_guard<std::mutex> lock(gMapMutex);
        auto it = gModels.find(handle);
        if (it == gModels.end()) return;
        entry = std::move(it->second);
        gModels.erase(it);
    }
    // Destroy the session outside the map lock (frees GPU resources); take
    // the entry lock so an in-flight predict finishes first.
    std::lock_guard<std::mutex> lock(entry->m);
    entry->session.reset();
}

} // namespace

namespace {

class OnnxInferenceRuntime final : public IInferenceRuntime {
public:
    bool Available() override { return true; }
    uint64_t LoadModel(const std::string& path, std::string& error) override { return LoadModelImpl(path, error); }
    MLModelInfo Describe(uint64_t handle) override { return DescribeImpl(handle); }
    MLPredictResult Predict(uint64_t handle, const std::vector<MLTensor>& inputs) override { return PredictImpl(handle, inputs); }
    void Unload(uint64_t handle) override { UnloadImpl(handle); }
};

} // namespace

std::unique_ptr<IInferenceRuntime> MakeOnnxInferenceRuntime() {
    return std::make_unique<OnnxInferenceRuntime>();
}

} // namespace magerie

#endif // MAGERIE_ONNX_DML
