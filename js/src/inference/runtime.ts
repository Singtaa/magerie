// On-device inference: native runtime wrapper.
//
// Promisifies the native inference binding and converts output ArrayBuffers
// to Float32Array. The backend is CoreML on Apple, ONNX Runtime + DirectML on
// Windows (#355); tests stub `magerie.inference`.

import type { MLModelInfo, MLTensorInput, MLTensorOutput } from "./types"

export function isInferenceAvailable(): boolean {
    return magerie.inference.isAvailable()
}

/** Compile (if needed) + load a model (`.mlpackage`/`.mlmodelc` on Apple,
 *  `.onnx` on Windows). Resolves the model handle. */
export function loadModel(path: string): Promise<number> {
    return new Promise((resolve, reject) => {
        magerie.inference.loadModel(path, r => {
            if (r.ok && typeof r.id === "number") resolve(r.id)
            else reject(new Error(r.error || "loadModel failed"))
        })
    })
}

/** Input/output names + shapes for a loaded model (synchronous metadata). */
export function describeModel(id: number): MLModelInfo {
    return magerie.inference.describe(id)
}

/** Run a forward pass. Resolves output tensors (data as Float32Array). */
export function predict(id: number, inputs: MLTensorInput[]): Promise<MLTensorOutput[]> {
    return new Promise((resolve, reject) => {
        magerie.inference.predict(id, inputs, r => {
            if (!r.ok) {
                reject(new Error(r.error || "predict failed"))
                return
            }
            const outputs: MLTensorOutput[] = (r.outputs ?? []).map(o => ({
                name: o.name,
                shape: o.shape,
                data: new Float32Array(o.data),
            }))
            resolve(outputs)
        })
    })
}

export function unloadModel(id: number): void {
    magerie.inference.unloadModel(id)
}
