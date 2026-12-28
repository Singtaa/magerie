// Directional Warp "Both ways" on the real GPU. Off, a map pushes one way
// only (dir * map * intensity), so a noise-driven warp slides the whole
// layer; on, mid-grey is still and black and white push equal and opposite.
// Off must stay today's output: the byte-for-byte pin against the pre-sweep
// shader is kernel-sweep-b's directionalWarp rows (params.z = 0 is off).
//
// Source: a ramp along x (R = 8 * x), the same on every row. A shift by a
// whole number of pixels samples texel centres, so the result is exact.

import { describeIf, test, expect } from "./framework"
import { createMockContext } from "./test-helpers"
import { createGPUContext, isGPUAvailable, type GPUContext, type ImageHandle, type NodeOutput, type PortOutput } from "../src/pipeline"
import { directionalWarpNode } from "../src/nodes/filters/directionalWarp"

const W = 32, H = 8, SHIFT = 3
const INTERIOR_X = Array.from({ length: W - 2 * (SHIFT + 1) }, (_, i) => i + SHIFT + 1)

function ramp(): Uint8Array {
    const px = new Uint8Array(W * H * 4)
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        const i = (y * W + x) * 4
        px[i] = 8 * x; px[i + 1] = 0; px[i + 2] = 0; px[i + 3] = 255
    }
    return px
}

function flat(v: number): Uint8Array {
    const px = new Uint8Array(W * H * 4)
    for (let i = 0; i < px.length; i += 4) { px[i] = v; px[i + 1] = v; px[i + 2] = v; px[i + 3] = 255 }
    return px
}

// The red channel along row 3 after warping the ramp by a flat map.
async function warpRow(gpu: GPUContext, mapValue: number, bothWays: boolean): Promise<number[]> {
    const src = gpu.createTextureFromRGBA(ramp(), W, H)
    const map = gpu.createTextureFromRGBA(flat(mapValue), W, H)
    const handle = (id: string) => ({ id: `h-${id}`, width: W, height: H, refCount: 1, textureId: id, isGPU: true }) as ImageHandle
    const inputs: Record<string, NodeOutput> = {
        "in-image": { type: "image", handle: handle(src) },
        "in-intensity": { type: "image", handle: handle(map) },
    }
    const ctx = createMockContext({ gpu, getInput: (id: string) => inputs[id] ?? null, outputSize: { width: W, height: H } })
    const outputs: PortOutput[] = await directionalWarpNode.execute({ angle: 0, intensity: SHIFT, bothWays }, ctx)
    const out = outputs[0].output
    expect(out.type).toBe("image")
    const tex = out.type === "image" && out.handle.isGPU ? out.handle.textureId : ""
    const rb = gpu.readbackTexture(tex)!
    gpu.releaseTexture(src); gpu.releaseTexture(map); gpu.releaseTexture(tex)
    return Array.from({ length: W }, (_, x) => rb.data[(3 * W + x) * 4])
}

const at = (row: number[]) => INTERIOR_X.map(x => row[x])
const shifted = (by: number) => INTERIOR_X.map(x => 8 * (x + by))

describeIf(isGPUAvailable(), "directionalWarp Both ways: real GPU", () => {
    test("on: a mid-grey map moves nothing, at 128 and at 127", async () => {
        const gpu = createGPUContext()!
        expect(at(await warpRow(gpu, 128, true))).toEqual(shifted(0))
        expect(at(await warpRow(gpu, 127, true))).toEqual(shifted(0))
    })

    test("on: black and white move equal and opposite, a full intensity each", async () => {
        const gpu = createGPUContext()!
        const white = at(await warpRow(gpu, 255, true))
        const black = at(await warpRow(gpu, 0, true))
        expect(white).toEqual(shifted(SHIFT))
        expect(black).toEqual(shifted(-SHIFT))
        // Equal and opposite about the source.
        const src = shifted(0)
        expect(white.map((v, i) => v - src[i])).toEqual(black.map((v, i) => src[i] - v))
    })

    test("off: as today, white moves a full intensity and black stays", async () => {
        const gpu = createGPUContext()!
        expect(at(await warpRow(gpu, 255, false))).toEqual(shifted(SHIFT))
        expect(at(await warpRow(gpu, 0, false))).toEqual(shifted(0))
    })
})
