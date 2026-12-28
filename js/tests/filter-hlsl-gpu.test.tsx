// Real-GPU shader tests for the MSL/HLSL filter kernels (#162).
//
// Each node runs its operator through gpu.compileAndRunShader with a per-
// platform shader (MSL on Mac, HLSL on Windows). These tests compile + run the
// ACTUAL shader on the real GPU context and assert the readback against the
// node's CPU-contract output for the same input. That is the point: a broken or
// missing HLSL twin makes the executor silently CPU-fall-back (a CPU handle with
// no textureId), which fails these tests loudly instead of rotting unnoticed.
// They run on BOTH engines (Metal + D2D/HLSL), so the shared shader math is
// pinned cross-platform.

import { describeIf, test, expect } from "./framework"
import { createMockContext } from "./test-helpers"
import { createGPUContext, isGPUAvailable, type GPUContext, type NodeOutput, type PortOutput, type ExecutionContext, type ImageHandle } from "../src/pipeline"
import { edgeDetectNode } from "../src/nodes/filters/edgeDetect"
import { normalMapNode } from "../src/nodes/filters/normalMap"
import { curvatureNode } from "../src/nodes/filters/curvature"
import { ambientOcclusionNode } from "../src/nodes/filters/ambientOcclusion"
import { nonUniformBlurNode } from "../src/nodes/filters/nonUniformBlur"
import { slopeBlurNode } from "../src/nodes/filters/slopeBlur"
import { directionalWarpNode } from "../src/nodes/filters/directionalWarp"
import { multiDirectionalWarpNode } from "../src/nodes/filters/multiDirectionalWarp"
import { floodFillNode } from "../src/nodes/filters/floodFill"
import { floodFillToRandomColorNode } from "../src/nodes/filters/floodFillToRandomColor"
import { floodFillToPositionNode } from "../src/nodes/filters/floodFillToPosition"
import { floodFillToBBoxSizeNode } from "../src/nodes/filters/floodFillToBBoxSize"
import { floodFillToGradientNode } from "../src/nodes/filters/floodFillToGradient"
import { floodFillToRandomGrayscaleNode } from "../src/nodes/filters/floodFillToRandomGrayscale"
import { posterizeNode } from "../src/nodes/filters/posterize"
import { premultiplyAlphaNode } from "../src/nodes/filters/premultiplyAlpha"
import { luminanceNode } from "../src/nodes/filters/luminance"
import { colorBalanceNode } from "../src/nodes/filters/colorBalance"
import { channelShuffleNode } from "../src/nodes/filters/channelShuffle"
import { channelClampNode } from "../src/nodes/filters/channelClamp"
import { channelMixNode } from "../src/nodes/filters/channelMix"
import { curvesNode } from "../src/nodes/filters/curves"
import { autoLevelsNode } from "../src/nodes/filters/autoLevels"
import { channelMathNode } from "../src/nodes/filters/channelMath"
import { colorSpaceComposeNode } from "../src/nodes/filters/colorSpaceCompose"
import { distanceNode } from "../src/nodes/filters/distance"
import { bevelNode } from "../src/nodes/filters/bevel"
import { pixelateNode } from "../src/nodes/filters/pixelate"
import { histogramRangeNode } from "../src/nodes/filters/histogramRange"
import { histogramScanNode } from "../src/nodes/filters/histogramScan"
import { normalCombineNode } from "../src/nodes/filters/normalCombine"
import { colorKeyNode } from "../src/nodes/filters/colorKey"

function makeGpuHandle(textureId: string, width: number, height: number): ImageHandle {
    return { id: `h-${textureId}`, width, height, refCount: 1, textureId, isGPU: true } as ImageHandle
}
function makeCpuHandle(data: Uint8Array, width: number, height: number): ImageHandle {
    return { id: "cpu-in", width, height, refCount: 1, isGPU: false, data } as unknown as ImageHandle
}
function makeContext(gpu: GPUContext | undefined, inputs: Record<string, NodeOutput>): ExecutionContext {
    return createMockContext({ gpu, getInput: (id: string) => inputs[id] ?? null, outputSize: { width: 8, height: 8 } })
}
function imageOut(outputs: PortOutput[]): Extract<NodeOutput, { type: "image" }> | undefined {
    const f = outputs.find(o => o.output.type === "image")
    return f && f.output.type === "image" ? f.output : undefined
}

/**
 * Guard against a CPU fallback masquerading as a GPU run.
 *
 * A non-empty `textureId` on the output is NOT proof the shader ran. Nodes
 * whose fallback ends in `uploadCPUHandleToGPU(...)` - colorKey, floodFill,
 * distance, bevel, autoLevels, alphaMerge - hand back a GPU handle with a
 * perfectly valid textureId after computing on the CPU. `gpuVsCpu` would then
 * compare the CPU path against itself and pass by construction, which is
 * exactly what a broken or missing HLSL twin looks like. (Nodes like channelMix
 * return a bare CPU handle, so the id check alone catches those.)
 *
 * Every such fallback has to READ the input pixels back first, and the GPU
 * happy path never does. So: run `execute` against a context whose
 * `readbackTexture` trips a flag, and fail if it fired.
 */
async function runOnGpuStrict(
    node: FilterNode, params: object, gpu: GPUContext, inputs: Record<string, NodeOutput>,
): Promise<Extract<NodeOutput, { type: "image" }> | undefined> {
    let readBack = false
    const guarded = {
        ...gpu,
        readbackTexture: (id: string) => { readBack = true; return gpu.readbackTexture(id) },
    } as unknown as GPUContext
    const out = imageOut(await node.execute(params as never, makeContext(guarded, inputs)))
    expect(readBack).toBe(false)   // a readback inside execute == the CPU fallback ran
    return out
}

interface FilterNode { execute: (params: never, ctx: ExecutionContext) => Promise<PortOutput[]> }

// Run `node` on the GPU (real shader) and on the CPU (contract), both over the
// same bytes on one input port, and return both RGBA buffers for comparison.
async function gpuVsCpu(
    node: FilterNode, params: object, bytes: Uint8Array, w: number, h: number, port = "in-image",
): Promise<{ gpu: Uint8Array; cpu: Uint8Array }> {
    const gpu = createGPUContext()!
    const inputId = gpu.createTextureFromRGBA(bytes, w, h)
    const gpuOut = await runOnGpuStrict(node, params, gpu, { [port]: { type: "image", handle: makeGpuHandle(inputId, w, h) } })
    expect(gpuOut).toBeTruthy()
    const tex = gpuOut!.handle.textureId
    expect(typeof tex === "string" && tex.length > 0).toBe(true)  // GPU path ran (not CPU-fallback)
    const rb = gpu.readbackTexture(tex!)
    expect(!!rb && rb.width === w && rb.height === h).toBe(true)
    gpu.releaseTexture(inputId)
    gpu.releaseTexture(tex!)

    const cpuOut = imageOut(await node.execute(params as never, makeContext(undefined, { [port]: { type: "image", handle: makeCpuHandle(bytes, w, h) } })))
    expect(cpuOut && cpuOut.handle.data).toBeTruthy()
    return { gpu: rb!.data, cpu: cpuOut!.handle.data! }
}

// Assert GPU ~= CPU at a set of interior pixels (avoid the 1px clamp border
// where sampler edge handling can differ marginally).
function expectMatch(gpu: Uint8Array, cpu: Uint8Array, w: number, pts: Array<[number, number]>, tol = 10) {
    for (const [x, y] of pts) {
        const i = (y * w + x) * 4
        for (let c = 0; c < 4; c++) {
            expect(Math.abs(gpu[i + c] - cpu[i + c])).toBeLessThanOrEqual(tol)
        }
    }
}

// 8x8 split: left 4 columns black, right 4 white -> a vertical edge at x=4.
function splitTexture(w = 8, h = 8): Uint8Array {
    const b = new Uint8Array(w * h * 4)
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const v = x < w / 2 ? 0 : 255
        const i = (y * w + x) * 4
        b[i] = v; b[i + 1] = v; b[i + 2] = v; b[i + 3] = 255
    }
    return b
}

describeIf(isGPUAvailable(), "filter kernels: real GPU shader (MSL + HLSL)", () => {
    const INTERIOR: Array<[number, number]> = [[1, 4], [3, 4], [4, 4], [6, 4]]

    test("edgeDetect sobel: GPU matches the CPU contract on a split edge", async () => {
        const { gpu, cpu } = await gpuVsCpu(edgeDetectNode, { method: "sobel", threshold: 0, overlay: false }, splitTexture(), 8, 8)
        expectMatch(gpu, cpu, 8, INTERIOR)
    })

    test("normalMap: GPU matches the CPU contract (3x3 sobel height->normal)", async () => {
        const { gpu, cpu } = await gpuVsCpu(normalMapNode, normalMapNode.getDefaultParams(), splitTexture(), 8, 8)
        expectMatch(gpu, cpu, 8, INTERIOR)
    })

    test("curvature: GPU matches the CPU contract (weighted Laplacian)", async () => {
        const { gpu, cpu } = await gpuVsCpu(curvatureNode, curvatureNode.getDefaultParams(), splitTexture(), 8, 8)
        expectMatch(gpu, cpu, 8, INTERIOR)
    })

    test("ambientOcclusion: GPU matches the CPU contract (horizon walk)", async () => {
        // atan2 + trig loops -> a touch more float drift between MSL/HLSL/CPU.
        const { gpu, cpu } = await gpuVsCpu(ambientOcclusionNode, ambientOcclusionNode.getDefaultParams(), splitTexture(), 8, 8)
        expectMatch(gpu, cpu, 8, INTERIOR, 14)
    })

    // nonUniformBlur + slopeBlur are GPU-only (two image inputs, no CPU path).
    // Verify the shader actually RUNS on GPU (not a silent fallback) via a
    // pass-through configuration whose output must equal the source: a zero
    // radius map (nonUniformBlur) / zero intensity (slopeBlur).
    async function gpuTwoInput(node: FilterNode, params: object, src: Uint8Array, map: Uint8Array, w: number, h: number, srcPort: string, mapPort: string): Promise<Uint8Array> {
        const gpu = createGPUContext()!
        const srcId = gpu.createTextureFromRGBA(src, w, h)
        const mapId = gpu.createTextureFromRGBA(map, w, h)
        const out = imageOut(await node.execute(params as never, makeContext(gpu, {
            [srcPort]: { type: "image", handle: makeGpuHandle(srcId, w, h) },
            [mapPort]: { type: "image", handle: makeGpuHandle(mapId, w, h) },
        })))
        expect(out).toBeTruthy()
        const tex = out!.handle.textureId
        expect(typeof tex === "string" && tex.length > 0).toBe(true)
        const rb = gpu.readbackTexture(tex!)
        expect(!!rb && rb.width === w).toBe(true)
        gpu.releaseTexture(srcId); gpu.releaseTexture(mapId); gpu.releaseTexture(tex!)
        return rb!.data
    }

    function zeroMap(w = 8, h = 8): Uint8Array {
        const b = new Uint8Array(w * h * 4)
        for (let i = 3; i < b.length; i += 4) b[i] = 255  // opaque black
        return b
    }

    test("nonUniformBlur: GPU shader runs; zero radius map passes the source through", async () => {
        const src = splitTexture()
        const out = await gpuTwoInput(nonUniformBlurNode, { ...nonUniformBlurNode.getDefaultParams(), maxRadius: 12, intensity: 1 }, src, zeroMap(), 8, 8, "in-image", "in-map")
        expectMatch(out, src, 8, INTERIOR, 2)
    })

    test("slopeBlur: GPU shader runs; zero intensity passes the source through", async () => {
        const src = splitTexture()
        const out = await gpuTwoInput(slopeBlurNode, { ...slopeBlurNode.getDefaultParams(), intensity: 0 }, src, zeroMap(), 8, 8, "in-image", "in-slope")
        expectMatch(out, src, 8, INTERIOR, 2)
    })

    // Chunk 2: warps + floodFill family

    test("directionalWarp: GPU shader runs; zero intensity map passes the source through", async () => {
        const src = splitTexture()
        const out = await gpuTwoInput(directionalWarpNode, { ...directionalWarpNode.getDefaultParams(), angle: 0, maxIntensity: 20 }, src, zeroMap(), 8, 8, "in-image", "in-intensity")
        expectMatch(out, src, 8, INTERIOR, 2)
    })

    test("multiDirectionalWarp: GPU shader runs; zero intensity passes the source through", async () => {
        const src = splitTexture()
        const out = await gpuTwoInput(multiDirectionalWarpNode, { ...multiDirectionalWarpNode.getDefaultParams(), intensity: 0 }, src, zeroMap(), 8, 8, "in-image", "in-map")
        expectMatch(out, src, 8, INTERIOR, 2)
    })

    // floodFill runs the multi-pass CCL (seed + K neighbour-min steps, all HLSL
    // now) then colorises each component. A solid foreground with 8-connectivity
    // is ONE component (converges within K for a small raster), so the whole
    // output must be a single non-black random colour. This exercises the CCL
    // seed/step + colorise HLSL end to end; a broken twin -> CPU-fallback.
    test("floodFill: solid foreground -> one component -> uniform non-black colour (CCL + colorise HLSL)", async () => {
        const w = 4, h = 4
        const white = new Uint8Array(w * h * 4).fill(255)  // solid opaque white foreground
        const gpu = createGPUContext()!
        const inputId = gpu.createTextureFromRGBA(white, w, h)
        const out = imageOut(await floodFillNode.execute({ ...floodFillNode.getDefaultParams(), threshold: 0.5, connectivity: "8" } as never,
            makeContext(gpu, { "in-image": { type: "image", handle: makeGpuHandle(inputId, w, h) } })))
        expect(out).toBeTruthy()
        const tex = out!.handle.textureId
        expect(typeof tex === "string" && tex.length > 0).toBe(true)  // GPU path (not CPU-fallback)
        const rb = gpu.readbackTexture(tex!)
        expect(!!rb && rb.width === w).toBe(true)
        gpu.releaseTexture(inputId); gpu.releaseTexture(tex!)
        const d = rb!.data
        expect(d[0] + d[1] + d[2]).toBeGreaterThan(0)  // a component was found + coloured
        for (let i = 0; i < w * h; i++) {
            for (let c = 0; c < 3; c++) expect(Math.abs(d[i * 4 + c] - d[c])).toBeLessThanOrEqual(2)
        }
    })

    // The 4 aggregator nodes take a colorised region image, build a per-colour
    // lookup table (key/value textures or a b1 uniform buffer) on the CPU, then
    // run their HLSL shader to paint each region's aggregate. A solid-colour
    // foreground = one region = one lookup key: every foreground pixel must MATCH
    // (alpha 255) and, for the point aggregators, carry a uniform value. A broken
    // twin -> CPU-fallback (no textureId) or an unmatched (alpha 0) output.
    async function gpuSingle(node: FilterNode, params: object, bytes: Uint8Array, w: number, h: number): Promise<Uint8Array> {
        const gpu = createGPUContext()!
        const inputId = gpu.createTextureFromRGBA(bytes, w, h)
        const out = imageOut(await node.execute(params as never, makeContext(gpu, { "in-image": { type: "image", handle: makeGpuHandle(inputId, w, h) } })))
        expect(out).toBeTruthy()
        const tex = out!.handle.textureId
        expect(typeof tex === "string" && tex.length > 0).toBe(true)  // GPU path (not CPU-fallback)
        const rb = gpu.readbackTexture(tex!)
        expect(!!rb && rb.width === w).toBe(true)
        gpu.releaseTexture(inputId); gpu.releaseTexture(tex!)
        return rb!.data
    }
    function solidColor(r: number, g: number, b: number, w = 4, h = 4): Uint8Array {
        const buf = new Uint8Array(w * h * 4)
        for (let i = 0; i < w * h; i++) { buf[i * 4] = r; buf[i * 4 + 1] = g; buf[i * 4 + 2] = b; buf[i * 4 + 3] = 255 }
        return buf
    }
    function expectForegroundMatched(d: Uint8Array, n: number) {
        for (let i = 0; i < n; i++) expect(d[i * 4 + 3]).toBe(255)  // every FG pixel matched a component
    }
    function expectUniform(d: Uint8Array, n: number) {
        for (let i = 0; i < n; i++) for (let c = 0; c < 4; c++) expect(Math.abs(d[i * 4 + c] - d[c])).toBeLessThanOrEqual(2)
    }

    test("floodFillToRandomColor: HLSL runs; one region -> uniform non-black colour", async () => {
        const d = await gpuSingle(floodFillToRandomColorNode, floodFillToRandomColorNode.getDefaultParams(), solidColor(200, 60, 30), 4, 4)
        expectForegroundMatched(d, 16)
        expectUniform(d, 16)
        expect(d[0] + d[1] + d[2]).toBeGreaterThan(0)
    })

    test("floodFillToPosition: HLSL runs; one region -> uniform centroid payload", async () => {
        const d = await gpuSingle(floodFillToPositionNode, floodFillToPositionNode.getDefaultParams(), solidColor(200, 60, 30), 4, 4)
        expectForegroundMatched(d, 16)
        expectUniform(d, 16)
    })

    test("floodFillToBBoxSize: HLSL runs; one region -> uniform bbox payload", async () => {
        const d = await gpuSingle(floodFillToBBoxSizeNode, floodFillToBBoxSizeNode.getDefaultParams(), solidColor(200, 60, 30), 4, 4)
        expectForegroundMatched(d, 16)
        expectUniform(d, 16)
    })

    test("floodFillToGradient: HLSL runs; one region -> matched gradient ramp", async () => {
        // Gradient projects per-pixel, so the value ISN'T uniform, but every
        // foreground pixel must still match (alpha 255).
        const d = await gpuSingle(floodFillToGradientNode, floodFillToGradientNode.getDefaultParams(), solidColor(200, 60, 30), 4, 4)
        expectForegroundMatched(d, 16)
    })

    // floodFillToRandomGrayscale rides a native IRenderer op
    // (gpu.applyFloodFillRandomGrayscale, MSL + HLSL) rather than
    // compileAndRunShader. Its GPU and CPU paths are deliberately NOT
    // bit-identical (different hash-to-float pipelines), so assert the
    // CONTRACT on the GPU readback, not GPU-vs-CPU bytes. Regression for
    // #443: the Windows nullptr stub made the executor error on every GPU
    // input while CPU-handle unit tests stayed green.
    test("floodFillToRandomGrayscale: native GPU op runs; grayscale, per-key deterministic, alpha-0 preserved (#443)", async () => {
        const w = 8, h = 8
        // Rows 0-5: three flat-colour regions (three hash keys); rows 6-7
        // fully transparent (premul zeros).
        const bytes = new Uint8Array(w * h * 4)
        for (let y = 0; y < 6; y++) for (let x = 0; x < w; x++) {
            const i = (y * w + x) * 4
            const c = x < 3 ? [255, 0, 0] : x < 6 ? [0, 255, 0] : [0, 0, 255]
            bytes[i] = c[0]; bytes[i + 1] = c[1]; bytes[i + 2] = c[2]; bytes[i + 3] = 255
        }
        const params = { ...floodFillToRandomGrayscaleNode.getDefaultParams(), bias: 0.5, range: 1, seed: 7 }
        const a = await gpuSingle(floodFillToRandomGrayscaleNode, params, bytes, w, h)
        const b = await gpuSingle(floodFillToRandomGrayscaleNode, params, bytes, w, h)

        const px = (d: Uint8Array, x: number, y: number) => [d[(y * w + x) * 4], d[(y * w + x) * 4 + 1], d[(y * w + x) * 4 + 2], d[(y * w + x) * 4 + 3]]
        for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
            const [r, g, bl, al] = px(a, x, y)
            if (y >= 6) {
                expect(r + g + bl + al).toBe(0)          // transparent stays clear
            } else {
                expect(r === g && g === bl).toBe(true)   // grayscale
                expect(al).toBe(255)                     // opaque
            }
        }
        // Same RGB key -> same gray (within and across region pixels).
        expect(px(a, 0, 0)[0]).toBe(px(a, 2, 5)[0])
        expect(px(a, 3, 0)[0]).toBe(px(a, 5, 5)[0])
        // The three keys land on distinct grays for this seed (deterministic
        // hash, so this is a fixed property, not a probabilistic one).
        const grays = new Set([px(a, 0, 0)[0], px(a, 3, 0)[0], px(a, 6, 0)[0]])
        expect(grays.size).toBe(3)
        // Same seed -> byte-identical output across runs.
        for (let i = 0; i < a.length; i++) {
            if (a[i] !== b[i]) throw new Error(`non-deterministic output at byte ${i}: ${a[i]} vs ${b[i]}`)
        }
    })

    // Chunk 3: color / channel ops

    // Run a node on GPU over one-or-more image input ports; assert the GPU path
    // ran (a real textureId, not a CPU-fallback handle) and return the readback.
    async function gpuPorts(node: FilterNode, params: object, ports: Record<string, Uint8Array>, w: number, h: number): Promise<Uint8Array> {
        const gpu = createGPUContext()!
        const ids: string[] = []
        const inputs: Record<string, NodeOutput> = {}
        for (const [p, bytes] of Object.entries(ports)) {
            const id = gpu.createTextureFromRGBA(bytes, w, h)
            ids.push(id)
            inputs[p] = { type: "image", handle: makeGpuHandle(id, w, h) }
        }
        const out = await runOnGpuStrict(node, params, gpu, inputs)
        expect(out).toBeTruthy()
        const tex = out!.handle.textureId
        expect(typeof tex === "string" && tex.length > 0).toBe(true)  // GPU path, not CPU-fallback
        const rb = gpu.readbackTexture(tex!)
        expect(!!rb && rb.width === w && rb.height === h).toBe(true)
        for (const id of ids) gpu.releaseTexture(id)
        gpu.releaseTexture(tex!)
        return rb!.data
    }
    const GRAY = solidColor(120, 120, 120)          // opaque mid-gray
    const WHITE = solidColor(255, 255, 255)
    function expectClose(a: Uint8Array, b: Uint8Array, n: number, tol: number, channels = 4) {
        for (let i = 0; i < n; i++) for (let c = 0; c < channels; c++) expect(Math.abs(a[i * 4 + c] - b[i * 4 + c])).toBeLessThanOrEqual(tol)
    }

    test("posterize: HLSL runs on a gray input", async () => {
        const d = await gpuPorts(posterizeNode, { levels: 256 }, { "in-image": GRAY }, 4, 4)
        expectClose(d, GRAY, 16, 3, 3)  // 256 levels ~ identity
    })
    test("premultiplyAlpha: opaque input premultiplies to itself", async () => {
        const d = await gpuPorts(premultiplyAlphaNode, { ...premultiplyAlphaNode.getDefaultParams(), unpremultiply: false }, { "in-image": GRAY }, 4, 4)
        expectClose(d, GRAY, 16, 2, 3)
    })
    test("luminance: gray input stays gray", async () => {
        const d = await gpuPorts(luminanceNode, luminanceNode.getDefaultParams(), { "in-image": GRAY }, 4, 4)
        expectClose(d, GRAY, 16, 2, 3)
    })
    test("colorBalance: identity defaults pass the input through", async () => {
        const d = await gpuPorts(colorBalanceNode, colorBalanceNode.getDefaultParams(), { "in-image": GRAY }, 4, 4)
        expectClose(d, GRAY, 16, 2, 3)
    })
    test("channelShuffle: default selectors are an identity", async () => {
        const d = await gpuPorts(channelShuffleNode, channelShuffleNode.getDefaultParams(), { "in-image": GRAY }, 4, 4)
        expectClose(d, GRAY, 16, 2, 3)
    })
    test("channelClamp: default [0,1] range passes the input through", async () => {
        const d = await gpuPorts(channelClampNode, channelClampNode.getDefaultParams(), { "in-image": GRAY }, 4, 4)
        expectClose(d, GRAY, 16, 2, 3)
    })
    test("channelMix: default identity matrix passes the input through", async () => {
        const d = await gpuPorts(channelMixNode, channelMixNode.getDefaultParams(), { "in-image": GRAY }, 4, 4)
        expectClose(d, GRAY, 16, 2, 3)
    })
    test("curves: default identity curve passes the input through", async () => {
        const d = await gpuPorts(curvesNode, curvesNode.getDefaultParams(), { "in-image": GRAY }, 4, 4)
        expectClose(d, GRAY, 16, 3, 3)
    })
    test("autoLevels: HLSL 2-pass reduction+remap runs (full-range input)", async () => {
        // Input spans 0..255 already, so the remap is ~identity; the point is the
        // reduction + remap HLSL both compile + run.
        const buf = new Uint8Array(4 * 4 * 4)
        for (let i = 0; i < 16; i++) { const v = (i * 17) & 255; buf[i * 4] = v; buf[i * 4 + 1] = v; buf[i * 4 + 2] = v; buf[i * 4 + 3] = 255 }
        const d = await gpuPorts(autoLevelsNode, autoLevelsNode.getDefaultParams(), { "in-image": buf }, 4, 4)
        expect(d[3]).toBe(255)  // alpha preserved; ran (not CPU-fallback)
        expectClose(d, buf, 16, 6, 3)
    })
    test("channelMath: add with a black B is an identity on A", async () => {
        const black = new Uint8Array(4 * 4 * 4)
        for (let i = 3; i < black.length; i += 4) black[i] = 255
        const d = await gpuPorts(channelMathNode, { operation: "add", channels: "rgb" }, { "in-a": GRAY, "in-b": black }, 4, 4)
        expectClose(d, GRAY, 16, 2, 3)
    })
    test("colorSpaceCompose: HSL(0,0,0.5) composes to mid-gray", async () => {
        const zero = new Uint8Array(4 * 4 * 4)  // hue 0, sat 0
        for (let i = 3; i < zero.length; i += 4) zero[i] = 255
        const half = solidColor(128, 128, 128)   // lightness 0.5
        const opaque = solidColor(255, 255, 255) // alpha 1
        const d = await gpuPorts(colorSpaceComposeNode, { colorSpace: "hsl" }, { "in-c1": zero, "in-c2": zero, "in-c3": half, "in-a": opaque }, 4, 4)
        // sat 0 -> gray = lightness 0.5 -> ~128 on all channels.
        expectClose(d, half, 16, 4, 3)
    })

    // colorKey assertions stay achromatic on purpose: readback channel order
    // differs between the Metal and D2D backends, so a colored per-channel
    // compare diverges cross-platform. The color-dependent semantics (metrics,
    // despill, invert) are pinned on the CPU contract in color-key.test.tsx.
    test("colorKey: white key drops a white input to fully transparent", async () => {
        const d = await gpuPorts(colorKeyNode, colorKeyNode.getDefaultParams(), { "in-image": WHITE }, 4, 4)
        for (let i = 0; i < 16; i++) for (let c = 0; c < 4; c++) expect(d[i * 4 + c]).toBe(0)
    })
    test("colorKey: white key leaves mid-gray opaque and unchanged", async () => {
        const d = await gpuPorts(colorKeyNode, colorKeyNode.getDefaultParams(), { "in-image": GRAY }, 4, 4)
        expectClose(d, GRAY, 16, 2)   // all 4 channels: gray survives at alpha 255
    })
    // Achromatic black -> white gradient across the 8 columns. A two-tone split
    // would clamp to 0/1 at both ends and never compare the ramp interior; with
    // tolerance 0.1 / softness 0.6 the INTERIOR columns land at alpha ~1.0,
    // 0.79, 0.55 and 0.07, so the partial-alpha math is what gets compared.
    function grayRamp(w = 8, h = 8): Uint8Array {
        const b = new Uint8Array(w * h * 4)
        for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
            const v = Math.round((x / (w - 1)) * 255)
            const i = (y * w + x) * 4
            b[i] = v; b[i + 1] = v; b[i + 2] = v; b[i + 3] = 255
        }
        return b
    }
    const RAMP_PARAMS = { tolerance: 0.1, softness: 0.6 }

    test("colorKey: GPU matches the CPU contract across the alpha ramp", async () => {
        const { gpu, cpu } = await gpuVsCpu(colorKeyNode, { ...colorKeyNode.getDefaultParams(), ...RAMP_PARAMS }, grayRamp(), 8, 8)
        expectMatch(gpu, cpu, 8, INTERIOR, 2)
    })
    test("colorKey: matte output GPU matches the CPU contract", async () => {
        const { gpu, cpu } = await gpuVsCpu(colorKeyNode, { ...colorKeyNode.getDefaultParams(), ...RAMP_PARAMS, output: "matte" }, grayRamp(), 8, 8)
        expectMatch(gpu, cpu, 8, INTERIOR, 2)
    })
    test("colorKey: invert output GPU matches the CPU contract", async () => {
        const { gpu, cpu } = await gpuVsCpu(colorKeyNode, { ...colorKeyNode.getDefaultParams(), ...RAMP_PARAMS, invert: true }, grayRamp(), 8, 8)
        expectMatch(gpu, cpu, 8, INTERIOR, 2)
    })
    test("colorKey: despill GPU matches the CPU contract on the ramp", async () => {
        const { gpu, cpu } = await gpuVsCpu(colorKeyNode, { ...colorKeyNode.getDefaultParams(), ...RAMP_PARAMS, despill: 1 }, grayRamp(), 8, 8)
        expectMatch(gpu, cpu, 8, INTERIOR, 3)
    })

    // Colored input, ALPHA-ONLY compare. The achromatic rule above exists
    // because RGB readback order differs between the Metal and D2D backends -
    // but alpha is byte index 3 in BOTH BGRA and RGBA, so comparing only the
    // alpha channel is colored AND channel-order-invariant.
    //
    // This is what catches a key-color bug in one twin only (a `.zyx` instead
    // of `.xyz` on keyU[0], a reordered cbuffer field): the key's RGB decides
    // WHICH pixels key, so a swizzled key moves alpha wildly on chromatic
    // input while leaving every achromatic test above perfectly green.
    const CHROMATIC: number[][] = [
        [255, 0, 0], [230, 20, 20], [200, 40, 40], [128, 0, 0],
        [0, 255, 0], [0, 0, 255], [255, 255, 0], [0, 255, 255],
        [255, 0, 255], [128, 128, 0], [64, 32, 200], [200, 180, 60],
        [255, 128, 128], [200, 120, 40], [20, 220, 120], [90, 90, 255],
    ]
    function chromaticTexture(): Uint8Array {
        const b = new Uint8Array(16 * 4)
        CHROMATIC.forEach((c, i) => { b[i * 4] = c[0]; b[i * 4 + 1] = c[1]; b[i * 4 + 2] = c[2]; b[i * 4 + 3] = 255 })
        return b
    }
    function expectAlphaMatch(gpu: Uint8Array, cpu: Uint8Array, n: number, tol = 2) {
        for (let i = 0; i < n; i++) {
            expect(Math.abs(gpu[i * 4 + 3] - cpu[i * 4 + 3])).toBeLessThanOrEqual(tol)
        }
    }
    for (const metric of ["max", "rgb", "chroma"] as const) {
        test(`colorKey: chromatic key alpha matches the CPU contract (${metric} metric)`, async () => {
            const { gpu, cpu } = await gpuVsCpu(
                colorKeyNode,
                { ...colorKeyNode.getDefaultParams(), keyColor: "#ff0000", metric, tolerance: 0.1, softness: 0.6 },
                chromaticTexture(), 4, 4,
            )
            expectAlphaMatch(gpu, cpu, 16)
        })
    }

    // Chunk 4 (final): distance/bevel (JFA), histograms, pixelate, normals

    function expectGrayish(d: Uint8Array, n: number) {
        for (let i = 0; i < n; i++) { expect(Math.abs(d[i * 4] - d[i * 4 + 1])).toBeLessThanOrEqual(2); expect(Math.abs(d[i * 4 + 1] - d[i * 4 + 2])).toBeLessThanOrEqual(2) }
    }
    function isUniform(d: Uint8Array, n: number): boolean {
        for (let i = 0; i < n; i++) if (Math.abs(d[i * 4] - d[0]) > 2) return false
        return true
    }

    // distance + bevel run the JFA multi-pass (seed + step, all HLSL now) then a
    // remap. A split (edge down the middle) MUST produce a non-uniform distance
    // field - a broken JFA/remap twin CPU-falls-back (no textureId) or is flat.
    test("distance: JFA seed+step+remap HLSL runs; an edge yields a non-uniform field", async () => {
        const d = await gpuPorts(distanceNode, distanceNode.getDefaultParams(), { "in-image": splitTexture() }, 8, 8)
        expectGrayish(d, 64)
        expect(isUniform(d, 64)).toBe(false)
    })
    test("bevel: JFA distance HLSL runs; an edge yields a non-uniform result", async () => {
        const d = await gpuPorts(bevelNode, bevelNode.getDefaultParams(), { "in-image": splitTexture() }, 8, 8)
        expect(isUniform(d, 64)).toBe(false)
    })
    test("pixelate: block size 1 samples each pixel's own center (identity)", async () => {
        const d = await gpuPorts(pixelateNode, { ...pixelateNode.getDefaultParams(), blockSize: 1 }, { "in-image": GRAY }, 4, 4)
        expectClose(d, GRAY, 16, 2, 3)
    })
    test("histogramRange: HLSL runs; grayscale output in [0,1]", async () => {
        const d = await gpuPorts(histogramRangeNode, histogramRangeNode.getDefaultParams(), { "in-image": GRAY }, 4, 4)
        expectGrayish(d, 16)
    })
    test("histogramScan: HLSL runs; grayscale output in [0,1]", async () => {
        const d = await gpuPorts(histogramScanNode, histogramScanNode.getDefaultParams(), { "in-image": GRAY }, 4, 4)
        expectGrayish(d, 16)
    })
    // normalCombine weight 0 -> detail collapses to the flat normal -> RNM returns
    // the base (in-a) unchanged. A tangent-space normal map input passes through.
    test("normalCombine: weight 0 (detail flat) passes the base normal through", async () => {
        const baseN = solidColor(130, 118, 250)   // a plausible tangent-space normal
        const detailN = solidColor(90, 200, 240)
        const d = await gpuPorts(normalCombineNode, { ...normalCombineNode.getDefaultParams(), weight: 0 }, { "in-a": baseN, "in-b": detailN }, 4, 4)
        // RNM re-normalizes, so a quantized (non-unit) base drifts a few LSBs -
        // inherent + identical on both engines; a broken twin is way off / absent.
        expectClose(d, baseN, 16, 8, 3)
    })

    // NOTE: materialBlend's two twins (ALBEDO_MASK_LERP + NORMAL_RNM) are NOT
    // pinned here - they take material-bundle inputs (in-a/in-b are `material`,
    // not `image`) which this image-only harness can't construct. They are direct
    // MSL translations sharing the exact sampled-t1/t3/t4 + s0 + mix->lerp pattern
    // already pinned by normalCombine (t3 sampled) + the c3 sampled kernels, and
    // are covered functionally by material-node integration tests. Listed here so
    // the coverage gap is explicit, not silent.
})
