# js/src/inference/

Typed JS wrapper over the native on-device inference runtime (#359).

- **Mac:** CoreML.framework. Chosen over the ONNX-RT CoreML EP by the spike
  (#347): native CoreML compiled Real-ESRGAN in ~2.5 s and runs ~178 ms/1 MP,
  where the EP could not compile the models at all.
- **Windows:** ONNX Runtime + DirectML (#355), loading `.onnx` artifacts.
  DML EP first, automatic per-model CPU-EP fallback (session-create OR
  first-run failure: Big-LaMa's Fourier convs crash DML and land on CPU at
  ~1.5 s/512² fill). Requires `vendor/onnxruntime-dml/`
  (`scripts/fetch-onnxruntime.ps1`); without it `isInferenceAvailable()` is
  false and the addon AI nodes stay gated.

The native binding is `magerie.inference`, typed in `magerie-services.d.ts`;
test mocks stub that name (`stubNative(magerie, "inference", ...)`).

## API

```ts
import { isInferenceAvailable, loadModel, describeModel, predict, unloadModel } from "./inference"

if (isInferenceAvailable()) {
    const id = await loadModel("/path/to/model.mlpackage")   // compiles + loads
    const info = describeModel(id)                            // input/output names + shapes
    const [out] = await predict(id, [{ name: "input", shape: [1, 3, 256, 256], data: floats }])
    // out.data is a Float32Array of out.shape (e.g. [1, 3, 1024, 1024] for x4 upscale)
    unloadModel(id)
}
```

Tensors are **float32, row-major, explicit shapes**. `loadModel` / `predict` run
on a background thread; the wrapper returns Promises.

## Scope

This is the generic tensor runtime (`runtime.ts`; shapes in `types.ts`: `MLTensorInput`, `MLTensorOutput`, `MLTensorSpec`, `MLModelInfo`, and `RGBAImage`, the ops' image). Per-op pre/post-processing lives in
`ops/` and is re-exported from `index.ts` as `upscaleImageESRGAN(modelId, rgba)`, `bgRemoveBiRefNet(modelId, rgba)`, `inpaintImage(modelId, rgba, mask)` over the `RGBAImage` shape; the three on-device `addon:*` model nodes (`nodes/addon/modelNode.ts`, `bundledInpaint.ts`) are the only app callers (plus the `examples/ai/esrgan-upscale.tsx` prototype): BiRefNet/U2Net ImageNet-normalize + sigmoid into alpha; Real-ESRGAN
[0,1] NCHW + tiled x4 stitch; inpaint (`inpaint.ts`, #360) which dilates the hole,
crops a window around the fill mask, predicts, and composites the filled region
back with a feathered seam. The inpaint op is model-agnostic (image + mask in,
image out): it detects the model signature and feeds either Big-LaMa (EA default;
two inputs, image [0,1] + mask 1=hole; output [0,1]) or MI-GAN (one 4-channel
`cat([known-0.5, image*known])` input; output [-1,1]). Big-LaMa converts via
coremltools 9.0's native `torch.fft` support (see #360). These are on-device models only; the product has no hosted-model AI.

## Native

- `src/core/inference/InferenceRuntime.{h,cpp}`: cross-platform contract (`IInferenceRuntime`) + the Null runtime.
- `src/platform/apple/shared/CoreMLRuntime.mm`: CoreML impl (compile/load/predict/unload).
- `src/platform/windows/WindowsOnnxRuntime.cpp`: ONNX Runtime + DirectML impl (#355).
- `src/core/scripting/bindings/InferenceBindings.cpp`: the `magerie.inference` binding.
