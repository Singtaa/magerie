// On-device inference — shape file.
//
// Thin typed surface over the native `magerie.inference` runtime (#359). Tensors
// are float32, row-major, with explicit shapes. Per-op pre/post-processing
// (normalize, tile, sigmoid) is built on top of this, per the spike decision.

export interface MLTensorInput {
    name: string
    shape: number[]
    data: Float32Array
}

export interface MLTensorOutput {
    name: string
    shape: number[]
    data: Float32Array
}

export interface MLTensorSpec {
    name: string
    shape: number[]
}

export interface MLModelInfo {
    ok: boolean
    inputs: MLTensorSpec[]
    outputs: MLTensorSpec[]
    error?: string
}

export interface RGBAImage {
    data: Uint8Array
    width: number
    height: number
}
