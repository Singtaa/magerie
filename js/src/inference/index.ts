// On-device inference runtime (#359).
// CoreML on Apple; ONNX Runtime + DirectML on Windows (#355).

export { isInferenceAvailable, loadModel, describeModel, predict, unloadModel } from "./runtime"
export type { MLTensorInput, MLTensorOutput, MLTensorSpec, MLModelInfo, RGBAImage } from "./types"
export { upscaleImageESRGAN } from "./ops/esrganUpscale"
export { bgRemoveBiRefNet } from "./ops/birefnetBgRemove"
export { inpaintImage } from "./ops/inpaint"
