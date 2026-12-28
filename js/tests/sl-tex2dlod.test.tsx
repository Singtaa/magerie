// tex2Dlod reads a real mip chain (kernel.ts SL_SAMPLE_LOD, mipChain.ts).
//
// The chain is built only for an input a program reads at a level: linear
// light, premultiplied, RGBA16F, each level the box average of the one
// above, read trilinearly. The reference here does the same in JavaScript
// from the stored bytes: decode to linear, premultiply, halve by 2 x 2
// averages, bilinear at the two levels around `lod`, blend, unpremultiply,
// then encode and premultiply as the kernel's write does. Within 2/255.
//
// Then the executor: a program with no tex2Dlod builds nothing, a chain is
// kept while its input's content revision holds and rebuilt (the old one
// freed) when it moves or is unknown, and a chain is released with its node.

// @js-twin generators/sl/kernel
// @js-twin generators/sl/mipChain
// Cross-platform fixture: the chain is Metal generateMipmapsForTexture on the
// Mac and D3D11 GenerateMips on Windows, and both are held to one reference.

import { describe, describeIf, test, expect, beforeEach } from "./framework"
import { createGPUContext, isGPUAvailable, NativePipelineEngine } from "../src/pipeline"
import type { GPUContext } from "../src/pipeline"
import type { ExecutableNode } from "../src/pipeline/types"
import { compileSL } from "../src/sl"
import { slKernel } from "../src/nodes/generators/sl"
import { slMipChain } from "../src/nodes/generators/sl/mipChain"
import { executeSL } from "../src/nodes/generators/sl/execute"
import { createGPUImageHandle } from "../src/nodes/imageHandles"
import { createMockContext } from "./test-helpers"

const SRC = 8
const OUT = 16
const TOLERANCE = 2

const LOD_PROGRAM = `uniform float lod = 1;
texture2D t;
float4 main() { return tex2Dlod(t, uv, lod); }
`

/** The input, straight: a colour ramp with a transparent block and a
 *  half-transparent column, so a level that averaged straight colour (or
 *  gamma) instead of premultiplied linear would be visibly off. */
function straightTexel(x: number, y: number): number[] {
    const a = x < 2 && y < 4 ? 0 : x === 7 ? 128 : 255
    return [32 * x + 16, 32 * y + 16, (x + y) % 2 === 0 ? 200 : 40, a]
}

/** Stored bytes: premultiplied, sRGB, as Magerie keeps an image. */
function inputBytes(): Uint8Array {
    const bytes = new Uint8Array(SRC * SRC * 4)
    for (let y = 0; y < SRC; y++) {
        for (let x = 0; x < SRC; x++) {
            const [r, g, b, a] = straightTexel(x, y)
            const i = (y * SRC + x) * 4
            bytes[i] = Math.round((r * a) / 255)
            bytes[i + 1] = Math.round((g * a) / 255)
            bytes[i + 2] = Math.round((b * a) / 255)
            bytes[i + 3] = a
        }
    }
    return bytes
}

const decode = (c: number) => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4))
const encode = (c: number) => {
    const s = Math.min(1, Math.max(0, c))
    return s <= 0.0031308 ? s * 12.92 : 1.055 * Math.pow(s, 1 / 2.4) - 0.055
}

type Level = { size: number; texels: number[][] }

/** Level 0 as the chain stores it (linear premultiplied), then every level
 *  down to 1 x 1 by 2 x 2 box averages. */
function referenceChain(bytes: Uint8Array): Level[] {
    const texels: number[][] = []
    for (let i = 0; i < SRC * SRC; i++) {
        const a = bytes[i * 4 + 3] / 255
        const straight = [0, 1, 2].map(c => (a > 0 ? bytes[i * 4 + c] / 255 / a : 0))
        texels.push([...straight.map(c => decode(c) * a), a])
    }
    const levels: Level[] = [{ size: SRC, texels }]
    while (levels[levels.length - 1].size > 1) {
        const up = levels[levels.length - 1]
        const size = up.size / 2
        const next: number[][] = []
        for (let y = 0; y < size; y++) {
            for (let x = 0; x < size; x++) {
                const four = [[0, 0], [1, 0], [0, 1], [1, 1]].map(([dx, dy]) => up.texels[(2 * y + dy) * up.size + 2 * x + dx])
                next.push([0, 1, 2, 3].map(c => four.reduce((s, t) => s + t[c], 0) / 4))
            }
        }
        levels.push({ size, texels: next })
    }
    return levels
}

const lerp4 = (a: number[], b: number[], f: number) => a.map((v, i) => v + (b[i] - v) * f)

function bilinear(level: Level, u: number, v: number): number[] {
    const s = level.size
    const px = u * s - 0.5
    const py = (1 - v) * s - 0.5
    const bx = Math.floor(px)
    const by = Math.floor(py)
    const at = (x: number, y: number) => level.texels[Math.min(s - 1, Math.max(0, y)) * s + Math.min(s - 1, Math.max(0, x))]
    const top = lerp4(at(bx, by), at(bx + 1, by), px - bx)
    const bottom = lerp4(at(bx, by + 1), at(bx + 1, by + 1), px - bx)
    return lerp4(top, bottom, py - by)
}

/** The stored byte the kernel writes for pixel (x, y) at `lod`. */
function referencePixel(chain: Level[], x: number, y: number, lod: number): number[] {
    const u = (x + 0.5) / OUT
    const v = 1 - (y + 0.5) / OUT
    const l = Math.min(chain.length - 1, Math.max(0, lod))
    const l0 = Math.floor(l)
    const f = l - l0
    const c = f > 0 ? lerp4(bilinear(chain[l0], u, v), bilinear(chain[l0 + 1], u, v), f) : bilinear(chain[l0], u, v)
    const a = Math.min(1, Math.max(0, c[3]))
    if (c[3] <= 0) return [0, 0, 0, 0]
    return [...[0, 1, 2].map(i => encode(c[i] / c[3]) * a * 255), a * 255]
}

/** The first few pixels off the reference by more than the tolerance. */
function mismatches(data: Uint8Array, chain: Level[], lod: number): string[] {
    const bad: string[] = []
    for (let y = 0; y < OUT; y++) {
        for (let x = 0; x < OUT; x++) {
            const want = referencePixel(chain, x, y, lod)
            for (let c = 0; c < 4; c++) {
                const got = data[(y * OUT + x) * 4 + c]
                if (Math.abs(got - want[c]) > TOLERANCE && bad.length < 5) {
                    bad.push(`lod ${lod} (${x}, ${y}) ${"RGBA"[c]}: ${got}, expected ${want[c].toFixed(1)}`)
                }
            }
        }
    }
    return bad
}

function compileLod(source = LOD_PROGRAM) {
    const compiled = compileSL(source)
    if (!compiled.ok) throw new Error(compiled.error.message)
    const built = slKernel(compiled.program)
    if (!built.ok) throw new Error(built.error)
    return { program: compiled.program, built }
}

describe("tex2Dlod: only a read at a level asks for a chain", () => {
    test("tex2Dlod's slot is listed; a plain tex2D, even inside a branch, is not", () => {
        expect(compileLod().built.lodSlots).toEqual([0])
        // The package turns a sample in branching flow into level "0.0"; that
        // stays a plain sample and builds nothing.
        const branchy = compileLod(`texture2D t;
float4 main() {
    float4 c = float4(0, 0, 0, 1);
    if (uv.x > 0.5) { c = tex2D(t, uv); }
    return c;
}
`)
        expect(branchy.built.lodSlots).toEqual([])
        // No chain slot is declared (the prelude names SL_MIP##_i either way).
        expect(/#define SL_MIP\d/.test(branchy.built.kernel.forPlatform())).toBe(false)
        expect(/#define SL_MIP0 /.test(compileLod().built.kernel.forPlatform())).toBe(true)
    })
})

describeIf(isGPUAvailable(), "tex2Dlod: the chain is linear, premultiplied and box-filtered", () => {
    test("levels 0, 1, 2.5 and past the last each read what the reference does", () => {
        const gpu = createGPUContext()!
        const bytes = inputBytes()
        const chain = referenceChain(bytes)
        const input = gpu.createTextureFromRGBA(bytes, SRC, SRC)
        const mip = slMipChain(gpu, { textureId: input, width: SRC, height: SRC })
        try {
            expect(mip !== "").toBe(true)
            const { built } = compileLod()
            const bad: string[] = []
            for (const lod of [0, 1, 2.5, 9]) {
                const result = gpu.compileAndRunShader(built.kernel.forPlatform(), "", OUT, OUT, 0, 0, 0, 0, [input, mip], [lod, 0, 0, 0])
                if (!result || !result.textureId) throw new Error(`lod ${lod}: ${result?.error ?? "no result"}`)
                const read = gpu.readbackTexture(result.textureId)
                gpu.releaseTexture(result.textureId)
                if (!read) throw new Error("no readback")
                bad.push(...mismatches(read.data, chain, lod))
            }
            // Liveness: level 1 differs from level 0 somewhere, so a read that
            // ignored the level could not pass.
            const differs = [...Array(OUT * OUT).keys()].some(i => {
                const p0 = referencePixel(chain, i % OUT, Math.floor(i / OUT), 0)
                const p1 = referencePixel(chain, i % OUT, Math.floor(i / OUT), 1)
                return p0.some((c, k) => Math.abs(c - p1[k]) > 8)
            })
            expect(differs).toBe(true)
            expect(bad).toEqual([])
        } finally {
            gpu.releaseTexture(input)
            if (mip) gpu.releaseTexture(mip)
        }
    })
})

// Between two levels the blend is premultiplied, as within one. The package
// blends a fractional level itself, from two whole-level reads that come back
// straight (onejs-sl 0.8.0); up to 0.9.1 it lerped them as they came, so where
// one level is transparent and the other is not, the colour went toward
// black: red 29 at alpha 40 here, a dark fringe on every semi-transparent
// edge. 0.9.2 weighs each by its alpha. A pure red image keeps red = alpha in
// every stored pixel only when the blend is premultiplied.
describeIf(isGPUAvailable(), "tex2Dlod: a fractional level keeps a transparent edge's colour", () => {
    test("pure red with a transparent right half, read at level 0.5: red = alpha everywhere", () => {
        const gpu = createGPUContext()!
        const bytes = new Uint8Array(SRC * SRC * 4)
        for (let i = 0; i < SRC * SRC; i++) if (i % SRC < 5) bytes.set([255, 0, 0, 255], i * 4)
        const input = gpu.createTextureFromRGBA(bytes, SRC, SRC)
        const mip = slMipChain(gpu, { textureId: input, width: SRC, height: SRC })
        try {
            expect(mip !== "").toBe(true)
            const result = gpu.compileAndRunShader(compileLod().built.kernel.forPlatform(), "", OUT, OUT, 0, 0, 0, 0, [input, mip], [0.5, 0, 0, 0])
            if (!result || !result.textureId) throw new Error(result?.error ?? "no result")
            const read = gpu.readbackTexture(result.textureId)
            gpu.releaseTexture(result.textureId)
            if (!read) throw new Error("no readback")
            const edge: string[] = []
            let translucent = 0
            for (let i = 0; i < OUT * OUT; i++) {
                const [r, , , a] = read.data.slice(i * 4, i * 4 + 4)
                if (a > 0 && a < 255) translucent++
                if (Math.abs(r - a) > TOLERANCE && edge.length < 4) edge.push(`pixel (${i % OUT}, ${Math.floor(i / OUT)}): red ${r}, alpha ${a}`)
            }
            // Liveness: the edge is there, so a fringe would have a place to show.
            expect(translucent > 0).toBe(true)
            expect(edge).toEqual([])
        } finally {
            gpu.releaseTexture(input)
            if (mip) gpu.releaseTexture(mip)
        }
    })
})

/** The GPU with `buildMipChain` and `releaseTexture` counted. */
function countingGPU(gpu: GPUContext) {
    const log = { built: [] as string[], released: [] as string[] }
    const counted: GPUContext = {
        ...gpu,
        buildMipChain: (id: string, authored?: string[]) => {
            const chain = gpu.buildMipChain!(id, authored)
            log.built.push(chain)
            return chain
        },
        releaseTexture: (id: string) => {
            log.released.push(id)
            gpu.releaseTexture(id)
        },
    }
    return { counted, log }
}

/** Swap the canvas content-revision lookup for a test's own. */
function withRevision(rev: () => number, body: () => void): void {
    const canvas = magerie.canvas as unknown as { contentRevisionForTexture: (id: string) => number }
    const real = canvas.contentRevisionForTexture
    canvas.contentRevisionForTexture = () => rev()
    try {
        // Liveness: the stub is what the executor will read.
        expect(canvas.contentRevisionForTexture("any")).toBe(rev())
        body()
    } finally {
        canvas.contentRevisionForTexture = real
    }
}

describeIf(isGPUAvailable(), "tex2Dlod: the Shader node keeps a chain only while its input holds", () => {
    let gpu: GPUContext
    let input: string

    beforeEach(() => {
        gpu = createGPUContext()!
        input = gpu.createTextureFromRGBA(inputBytes(), SRC, SRC)
    })

    function run(counted: GPUContext, context: ReturnType<typeof createMockContext>, code: string): Uint8Array {
        const outputs = executeSL({ code, width: OUT, height: OUT, inputValues: { lod: [1] } }, context)
        const out = outputs[0].output
        if (out.type !== "image" || !out.handle.isGPU) throw new Error("no image")
        const read = counted.readbackTexture(out.handle.textureId)
        counted.releaseTexture(out.handle.textureId)
        if (!read) throw new Error("no readback")
        return read.data
    }

    function contextFor(counted: GPUContext) {
        return createMockContext({
            gpu: counted,
            outputSize: { width: OUT, height: OUT },
            getInput: (port: string) => (port === "in-t" ? { type: "image", handle: createGPUImageHandle("test", input, SRC, SRC) } : null),
        })
    }

    test("a program with no tex2Dlod builds no chain and keeps nothing", () => {
        const { counted, log } = countingGPU(gpu)
        const context = contextFor(counted)
        const data = run(counted, context, "texture2D t;\nfloat4 main() { return tex2D(t, uv); }\n")
        // Liveness: the node drew its input.
        expect(data.some(b => b > 0)).toBe(true)
        expect(log.built).toEqual([])
        expect(context.getState("mipChainSlots")).toBe(undefined)
        gpu.releaseTexture(input)
    })

    test("the node's picture at level 1 is the reference's", () => {
        const { counted } = countingGPU(gpu)
        const context = contextFor(counted)
        withRevision(() => -1, () => {
            const data = run(counted, context, LOD_PROGRAM)
            expect(mismatches(data, referenceChain(inputBytes()), 1)).toEqual([])
        })
        const kept = context.getState<string>("mipChainTextureId:0")!
        gpu.releaseTexture(kept)
        gpu.releaseTexture(input)
    })

    test("an unchanged revision reuses the chain; a new one rebuilds and frees the old", () => {
        const { counted, log } = countingGPU(gpu)
        const context = contextFor(counted)
        let rev = 7
        withRevision(() => rev, () => {
            run(counted, context, LOD_PROGRAM)
            run(counted, context, LOD_PROGRAM)
            expect(log.built.length).toBe(1)
            const first = log.built[0]
            expect(magerie.gpu!.hasTexture(first)).toBe(true)
            rev = 8
            run(counted, context, LOD_PROGRAM)
            expect(log.built.length).toBe(2)
            expect(magerie.gpu!.hasTexture(first)).toBe(false)
            expect(context.getState<string>("mipChainTextureId:0")).toBe(log.built[1])
        })
        gpu.releaseTexture(log.built[1])
        gpu.releaseTexture(input)
    })

    test("an input with no revision (a video frame, a pipeline output) is rebuilt every run", () => {
        const { counted, log } = countingGPU(gpu)
        const context = contextFor(counted)
        withRevision(() => -1, () => {
            run(counted, context, LOD_PROGRAM)
            run(counted, context, LOD_PROGRAM)
        })
        expect(log.built.length).toBe(2)
        expect(magerie.gpu!.hasTexture(log.built[0])).toBe(false)
        gpu.releaseTexture(log.built[1])
        gpu.releaseTexture(input)
    })

    test("an edit that stops reading at a level frees the kept chain", () => {
        const { counted, log } = countingGPU(gpu)
        const context = contextFor(counted)
        withRevision(() => 3, () => {
            run(counted, context, LOD_PROGRAM)
            expect(log.built.length).toBe(1)
            run(counted, context, "texture2D t;\nfloat4 main() { return tex2D(t, uv); }\n")
        })
        expect(magerie.gpu!.hasTexture(log.built[0])).toBe(false)
        expect(context.getState("mipChainSlots")).toBe(undefined)
        expect(context.getState("mipChainTextureId:0")).toBe(undefined)
        gpu.releaseTexture(input)
    })
})

describeIf(isGPUAvailable(), "tex2Dlod: a chain goes with its node", () => {
    test("removeNode releases a Shader node's kept chain", () => {
        const engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 })
        const node = {
            id: "sl1",
            type: "sl",
            label: "sl1",
            inputs: [],
            outputs: [{ id: "out-image", name: "Image", type: "image" }],
            params: { code: LOD_PROGRAM, width: null, height: null },
        } as unknown as ExecutableNode
        engine.setGraph([node], [])
        const chain = magerie.gpu!.createBlankTexture(8, 8, 1, 0, 0, 1)
        engine.setNodeInstanceState("sl1", "mipChainTextureId:0", chain)
        expect(magerie.gpu!.hasTexture(chain)).toBe(true)
        engine.removeNode("sl1")
        expect(magerie.gpu!.hasTexture(chain)).toBe(false)
        engine.dispose()
    })
})
