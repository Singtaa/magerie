# inference/

On-device local-model inference runtime. This is the ONLY AI in the product:
no hosted-model calls, no BYOK; models are download-only addons (#473).

- **Shape file:** `InferenceRuntime.h`: `MLTensor`, `MLModelInfo`, `MLPredictResult` and the interface `IInferenceRuntime` (`Available`, `LoadModel`, `Describe`, `Predict`, `Unload`), reached through `GetInference()`, one of the platform services the entry point installs (`runtime/PlatformServices.h`, #926 A13).
- **`InferenceRuntime.cpp`**: `GetInference()` and `MakeNullInferenceRuntime()` (`Available() == false`), which an entry point installs only by explicit choice: Windows without a vendored ONNX Runtime.
- **Apple:** `src/platform/apple/shared/CoreMLRuntime.mm` (`MakeCoreMLInferenceRuntime`): native CoreML (`.mlpackage` / `.mlmodelc`); the #347 spike chose it over the ONNX-RT CoreML EP. Downloaded models must be de-quarantined first (`fs/Quarantine.h`, #343).
- **Windows:** `src/platform/windows/WindowsOnnxRuntime.cpp`: ONNX Runtime + DirectML (#355), compiled only when `vendor/onnxruntime-dml/` is populated (`MAGERIE_ONNX_DML`; fetch with `scripts/fetch-onnxruntime.ps1`), otherwise the stubs report unavailable.
- **Binding:** `src/core/scripting/bindings/InferenceBindings.cpp` exposes `magerie.inference.{isAvailable, loadModel, describe, predict, unloadModel}`; every call runs on a `TaskQueue` worker and returns through a callback.
- **Per-op pre/post-processing** (normalize, tile, sigmoid, mask dilation) is JS in `js/src/inference/ops/`; the hot per-pixel loops moved native to `core/imaging/`.

Gotchas: all runtime functions are synchronous and compute-heavy - never call them on the main thread. Tensors are dense float32 row-major; shapes travel as `int64_t`.
