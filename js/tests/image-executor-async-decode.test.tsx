// AGR P4.4b (#319): Image EXECUTOR async decode pre-pass.
//
// The sibling `async-image-decode.test.tsx` drives the `gpu.loadImageFromBytesAsync`
// binding directly. This file covers the layer above it: the Image node
// executor's pre-pass (image/definition.ts `executeWithLayers`) that, on the
// first execute after a doc load, decodes each layer's saved paint asset
// OFF-thread into the `paintCanvasTextureId:<layer>` cache before the
// synchronous composite — the path that actually keeps document-open decode
// off the frame budget for a paint-heavy doc (the #319 fixture).
//
// Behavioral signal for dedup (B12): two Image nodes whose layers reference the
// SAME assetRef resolve to the SAME texture id (cache hit / coalesced — not a
// second decode), while distinct refs mint distinct textures.

import { describeIf, test, expect, wallSleep, settle } from "./framework"
import { createMockContext } from "./test-helpers"
import { createGPUContext, isGPUAvailable } from "../src/pipeline"
import type { ExecutionContext, GPUContext } from "../src/pipeline"
import type { ImageParams } from "../src/node-types"
import { imageNode } from "../src/nodes/io/image"

type Gpu = NonNullable<ReturnType<typeof createGPUContext>>

// Build real PNG bytes for a w×h solid-color image by round-tripping a GPU
// texture through the PNG encoder.
function makePng(gpu: Gpu, w: number, h: number, r: number, g: number, b: number): ArrayBuffer {
    const rgba = new Uint8Array(w * h * 4)
    for (let i = 0; i < w * h; i++) {
        rgba[i * 4 + 0] = r
        rgba[i * 4 + 1] = g
        rgba[i * 4 + 2] = b
        rgba[i * 4 + 3] = 255
    }
    const texId = gpu.createTextureFromRGBA(rgba, w, h)
    const png = gpu.encodeTextureToPng!(texId)!
    gpu.releaseTexture(texId)
    return png.buffer.slice(png.byteOffset, png.byteOffset + png.byteLength)
}

// A minimal ExecutionContext over a real gpu, with an in-memory asset store
// backing readAsset and a state map backing get/setState. `gpu` is overridable
// so the fallback test can hand in a binding that lacks loadImageFromBytesAsync.
function makeContext(
    gpu: GPUContext | undefined,
    assets: Map<string, ArrayBuffer>,
): ExecutionContext {
    return createMockContext({ nodeId: "img-exec-test", readAsset: (ref: string) => assets.get(ref) ?? null, gpu })
}

// Build params for a painted Image node: default layers, a small canvas, and
// the bottom layer's saved-asset ref staged in instance state (as a real doc
// load does via restoreCanvasData). Returns params, the layer id, and a
// pre-seeded context so the caller can execute and then read state back.
function paintedNode(
    gpu: GPUContext | undefined,
    assets: Map<string, ArrayBuffer>,
    assetRef: string,
): { params: ImageParams; layerId: string; ctx: ExecutionContext } {
    const params = imageNode.getDefaultParams()
    params.canvasWidth = 64
    params.canvasHeight = 64
    const layerId = params.layers![0].id
    const ctx = makeContext(gpu, assets)
    ctx.setState(`canvasDataAssetId:${layerId}`, assetRef)
    return { params, layerId, ctx }
}

// Run the executor, pumping frames until its async decode pre-pass settles.
async function runExecutor(params: ImageParams, ctx: ExecutionContext): Promise<void> {
    let settled = false
    void imageNode.execute(params, ctx).then(() => { settled = true })
    await settle("imageNode.execute", () => settled)
}

describeIf(isGPUAvailable(), "AGR P4.4b: Image executor async decode (#319)", () => {
    test("pre-pass decodes a painted layer's saved asset into the texture cache", async () => {
        const gpu = createGPUContext()!
        const assets = new Map<string, ArrayBuffer>()
        const ref = "assets/exec-basic.png"
        assets.set(ref, makePng(gpu, 64, 64, 200, 100, 50))

        const { params, layerId, ctx } = paintedNode(gpu, assets, ref)
        await runExecutor(params, ctx)

        const texId = ctx.getState<string>(`paintCanvasTextureId:${layerId}`)
        expect(typeof texId).toBe("string")
        expect(gpu.hasTexture(texId!)).toBe(true)
        // Asset ref is consumed once decoded, so re-execute is a pure cache read.
        expect(ctx.getState(`canvasDataAssetId:${layerId}`)).toBe(undefined)

        gpu.releaseTexture(texId!)
    })

    test("two painted nodes sharing an assetRef resolve to one texture (B12 dedup)", async () => {
        const gpu = createGPUContext()!
        const assets = new Map<string, ArrayBuffer>()
        const ref = "assets/exec-shared.png"
        assets.set(ref, makePng(gpu, 64, 64, 10, 20, 30))

        const a = paintedNode(gpu, assets, ref)
        const b = paintedNode(gpu, assets, ref)
        // Distinct nodes ⇒ distinct layer ids, same asset ref.
        expect(a.layerId).not.toBe(b.layerId)

        await runExecutor(a.params, a.ctx)
        await runExecutor(b.params, b.ctx)

        const texA = a.ctx.getState<string>(`paintCanvasTextureId:${a.layerId}`)
        const texB = b.ctx.getState<string>(`paintCanvasTextureId:${b.layerId}`)
        expect(typeof texA).toBe("string")
        // Same id ⇒ served from the decode cache, asset decoded once across nodes.
        expect(texB).toBe(texA)

        gpu.releaseTexture(texA!)
        gpu.releaseTexture(texB!)
    })

    test("distinct assetRefs decode into distinct textures", async () => {
        const gpu = createGPUContext()!
        const assets = new Map<string, ArrayBuffer>()
        const refA = "assets/exec-distinct-a.png"
        const refB = "assets/exec-distinct-b.png"
        assets.set(refA, makePng(gpu, 64, 64, 1, 2, 3))
        assets.set(refB, makePng(gpu, 64, 64, 4, 5, 6))

        const a = paintedNode(gpu, assets, refA)
        const b = paintedNode(gpu, assets, refB)
        await runExecutor(a.params, a.ctx)
        await runExecutor(b.params, b.ctx)

        const texA = a.ctx.getState<string>(`paintCanvasTextureId:${a.layerId}`)
        const texB = b.ctx.getState<string>(`paintCanvasTextureId:${b.layerId}`)
        expect(typeof texA).toBe("string")
        expect(typeof texB).toBe("string")
        expect(texB).not.toBe(texA)

        gpu.releaseTexture(texA!)
        gpu.releaseTexture(texB!)
    })

    test("falls back to synchronous decode when the async binding is absent", async () => {
        const gpu = createGPUContext()!
        // A binding without loadImageFromBytesAsync exercises the mock-safe
        // sync fallback the executor keeps for unit-test gpu mocks.
        const gpuNoAsync = { ...gpu, loadImageFromBytesAsync: undefined } as unknown as GPUContext
        const assets = new Map<string, ArrayBuffer>()
        const ref = "assets/exec-fallback.png"
        assets.set(ref, makePng(gpu, 64, 64, 90, 90, 90))

        const { params, layerId, ctx } = paintedNode(gpuNoAsync, assets, ref)
        await runExecutor(params, ctx)

        const texId = ctx.getState<string>(`paintCanvasTextureId:${layerId}`)
        expect(typeof texId).toBe("string")
        expect(gpu.hasTexture(texId!)).toBe(true)

        gpu.releaseTexture(texId!)
    })
})
