// Script API tests (magerie.generators / magerie.ops).
// Covers: schema-driven normalization (defaults, clamping, select
// validation), the call convention (images, kind string, primary scalar,
// options object), arena lifetime (memoization, dispose, LRU caps, release
// on re-arm / clear), executor injection (the scoped magerie proxy), and
// real-GPU parity between script ops and the node executors they mirror.

import { describe, describeIf, test, expect, beforeEach } from "./framework"
// Importing the nodes entry registers all node definitions (the API resolves
// them at call time); the registry also drives the parity table.
import { getNodeRegistry, parseDirectives } from "../src/nodes"
import {
    buildScriptAPI,
    describeScriptAPI,
    generateScriptAPIDocs,
    ScriptResourceArena,
    SCRIPT_OP_SPECS,
    type ScriptAPI,
    type ScriptImage,
    SDF_SHAPE_DISTANCE,
    type ScriptImageRecord,
} from "../src/nodes/scriptapi"
import {
    clearJavaScriptArm,
    DEFAULT_JS_CODE,
    getJavaScriptRuntimeError,
} from "../src/nodes"
import { noiseNode } from "../src/nodes/generators/noise"
import { blendNode } from "../src/nodes/blend"
import {
    createMockContext,
    createMockTextureGPU,
    createGPUImageInput,
    type MockTextureGPU,
    runJavaScriptNode,
} from "./test-helpers"
import {
    createGPUContext,
    isGPUAvailable,
    type GPUContext,
    type NodeOutput,
    type PortOutput,
} from "../src/pipeline"
import type { JavaScriptNodeParams } from "../src/node-types"

// helpers

// Typed view for tests: ops are called through a single-image signature
// (the runtime union ScriptImage | ScriptImageRecord makes every property
// access a type error otherwise); multi-output results go through rec().
type ImageOpFn = (...args: unknown[]) => ScriptImage
interface ImageOpAPI {
    generators: Record<string, ImageOpFn>
    ops: Record<string, ImageOpFn>
}
const asImageAPI = (api: ScriptAPI): ImageOpAPI => api as unknown as ImageOpAPI
const rec = (v: unknown): ScriptImageRecord => v as ScriptImageRecord

interface ScriptGPU {
    gpu: GPUContext
    mock: MockTextureGPU
    // The trailing arg is the #588 shaping object, so the row is no longer
    // uniformly numeric.
    noiseCalls: unknown[][]
    blurCalls: Array<[string, number, number]>
}

/** Mock-texture GPU extended with the generator/filter entry points the
 *  Phase 0 specs dispatch to. Ids are prefixed so flows stay readable. */
function makeScriptGPU(): ScriptGPU {
    const mock = createMockTextureGPU()
    const noiseCalls: unknown[][] = []
    const blurCalls: Array<[string, number, number]> = []
    let n = 1
    const ext = mock as unknown as Record<string, unknown>
    ext.createNoiseTexture = (...args: unknown[]): string => {
        noiseCalls.push(args)
        const id = `mock-noise-${n++}`
        mock.addTexture(id, args[0] as number, args[1] as number)
        return id
    }
    ext.applyBlur = (textureId: string, radius: number, quality: number): string => {
        blurCalls.push([textureId, radius, quality])
        const id = `mock-blurred-${n++}`
        const size = mock.getTextureSize?.(textureId) ?? { width: 64, height: 64 }
        mock.addTexture(id, size.width, size.height)
        return id
    }
    ext.splitChannels = (textureId: string): { r: string; g: string; b: string; a: string } => {
        const size = mock.getTextureSize?.(textureId) ?? { width: 64, height: 64 }
        const ids = { r: "", g: "", b: "", a: "" }
        for (const ch of ["r", "g", "b", "a"] as const) {
            ids[ch] = `mock-ch${ch}-${n++}`
            mock.addTexture(ids[ch], size.width, size.height)
        }
        return ids
    }
    return { gpu: mock as unknown as GPUContext, mock, noiseCalls, blurCalls }
}

function makeAPI(caps?: { softBytes: number; hardBytes: number; hardEntries: number }) {
    const scriptGPU = makeScriptGPU()
    const arena = new ScriptResourceArena(scriptGPU.gpu, caps)
    const api = asImageAPI(buildScriptAPI({
        gpu: scriptGPU.gpu,
        defaultSize: { width: 64, height: 64 },
        arena,
    }))
    return { ...scriptGPU, arena, api }
}

const exec = (params: Partial<JavaScriptNodeParams>, ctx = createMockContext()) =>
    runJavaScriptNode(params as JavaScriptNodeParams, ctx)

function out(result: PortOutput[], name: string): NodeOutput | undefined {
    return result.find(r => r.portId === `out-${name}`)?.output
}

function expectThrows(fn: () => unknown, pattern: RegExp): void {
    let message = ""
    try {
        fn()
    } catch (e) {
        message = e instanceof Error ? e.message : String(e)
    }
    if (!pattern.test(message)) {
        throw new Error(`expected an error matching ${pattern}, got: "${message}"`)
    }
}

// normalization + call convention

describe("scriptapi - normalization + call convention", () => {
    test("noise() uses schema defaults and the document default size", () => {
        const { api, noiseCalls } = makeAPI()
        const img = api.generators.noise()
        // (w, h, type, scale, seed, octaves, persistence, offsetX, offsetY,
        //  scaleY, voronoiMode, shaping) - the trailing shaping object is #588,
        //  and its values here are the schema defaults, i.e. the pre-#588
        //  kernel constants. `tile: false` is the untiled (byte-identical)
        //  kernel path.
        expect(noiseCalls[0]).toEqual([
            64, 64, 1, 8, 0, 4, 0.5, 0, 0, 8, 0,
            { lacunarity: 2, warp: 0, fractal: 0, tile: false, float32: false },
        ])
        expect(img.width).toBe(64)
        expect(img.height).toBe(64)
    })

    test("kind string + primary scalar positionals: noise(\"voronoi\", 42)", () => {
        const { api, noiseCalls } = makeAPI()
        api.generators.noise("voronoi", 42)
        expect(noiseCalls[0][2]).toBe(2)   // voronoi
        expect(noiseCalls[0][4]).toBe(42)  // seed
    })

    test("invalid kind throws listing the valid options", () => {
        const { api } = makeAPI()
        expectThrows(() => api.generators.noise("bogus"), /not a valid "type".*perlin.*simplex.*voronoi.*white/)
    })

    test("explicit scale without scaleY stays isotropic; explicit scaleY wins", () => {
        const { api, noiseCalls } = makeAPI()
        api.generators.noise({ scale: 3 })
        expect(noiseCalls[0][3]).toBe(3)
        expect(noiseCalls[0][9]).toBe(3)   // scaleY follows scale
        api.generators.noise({ scale: 3, scaleY: 9 })
        expect(noiseCalls[1][9]).toBe(9)
    })

    test("numbers pass past the slider; only a script limit or entryMax throws, with why", () => {
        const { api, mock, noiseCalls, blurCalls } = makeAPI()
        api.generators.noise({ octaves: 0, persistence: 1.5 })
        expect([noiseCalls[0][5], noiseCalls[0][6]]).toEqual([0, 1.5])   // slider 1..8 and 0..1: the panel's
        api.generators.noise({ scale: 1000 })
        expect(noiseCalls[1][3]).toBe(1000)
        expectThrows(() => api.generators.noise({ octaves: 50 }), /option "octaves" must be at most 8 \(each octave is a loop per pixel/)
        expectThrows(() => api.generators.noise({ scale: 0 }), /option "scale" must be above 0 \(it divides\), got 0/)
        expectThrows(() => api.generators.noise({ scale: 9000 }), /option "scale" must be at most 8192 \(the node's cap for a typed value\)/)
        expectThrows(() => api.generators.noise({ width: 0 }), /option "width" must be at least 1 \(the output texture\)/)
        mock.addTexture("in-tex", 32, 32)
        const img = { textureId: "in-tex", width: 32, height: 32 }
        api.ops.blur(img, 500)
        expect(blurCalls[0][1]).toBe(500)              // radius allowUnbounded "above"
        expect(blurCalls[0][2]).toBe(1)                // quality medium
    })

    test("unknown option throws listing the valid keys", () => {
        const { api } = makeAPI()
        expectThrows(() => api.generators.noise({ sclae: 2 }), /unknown option "sclae".*scale/)
    })

    test("mul pins multiply; opacity rides as the scalar; mode is locked", () => {
        const { api, mock } = makeAPI()
        mock.addTexture("a", 64, 64)
        mock.addTexture("b", 64, 64)
        const a = { textureId: "a", width: 64, height: 64 }
        const b = { textureId: "b", width: 64, height: 64 }
        const r = api.ops.mul(a, b)
        expect(mock.blendCalls[0].blendMode).toBe(1)   // multiply
        expect(mock.blendCalls[0].opacity).toBe(1)
        expect(r.width).toBe(64)
        api.ops.mul(a, b, 0.25)
        expect(mock.blendCalls[1].opacity).toBe(0.25)
        expectThrows(() => api.ops.mul(a, b, { mode: "screen" }), /fixed to "multiply"/)
    })

    test("generic blend takes a mode string + opacity", () => {
        const { api, mock } = makeAPI()
        mock.addTexture("a", 64, 64)
        mock.addTexture("b", 64, 64)
        const a = { textureId: "a", width: 64, height: 64 }
        const b = { textureId: "b", width: 64, height: 64 }
        api.ops.blend(a, b, "screen", 0.5)
        expect(mock.blendCalls[0].blendMode).toBe(2)   // screen
        expect(mock.blendCalls[0].opacity).toBe(0.5)
    })

    test("image argument validation names the op and the argument", () => {
        const { api, mock } = makeAPI()
        mock.addTexture("b", 64, 64)
        const b = { textureId: "b", width: 64, height: 64 }
        expectThrows(() => api.ops.mul({}, b), /magerie\.ops\.mul: argument 1 must be an image/)
        expectThrows(() => api.ops.blur(b, b), /too many image arguments/)
    })
})

// arena lifetime + memoization

describe("scriptapi - arena + memoization", () => {
    test("identical calls dispatch once and return the same image", () => {
        const { api, noiseCalls } = makeAPI()
        const a = api.generators.noise("voronoi", 7)
        const b = api.generators.noise("voronoi", 7)
        expect(noiseCalls.length).toBe(1)
        expect(b.textureId).toBe(a.textureId)
        expect(b).toBe(a)
    })

    test("different params dispatch separately", () => {
        const { api, noiseCalls } = makeAPI()
        api.generators.noise("voronoi", 7)
        api.generators.noise("voronoi", 8)
        expect(noiseCalls.length).toBe(2)
    })

    test("dispose releases the texture; reuse throws; memo entry drops", () => {
        const { api, mock, noiseCalls } = makeAPI()
        const a = api.generators.noise("white", 1)
        a.dispose()
        expect(mock.releaseCalls).toContain(a.textureId)
        expect(a.disposed).toBe(true)
        expectThrows(() => api.ops.blur(a, 3), /has been disposed/)
        const b = api.generators.noise("white", 1)   // memo entry gone -> fresh dispatch
        expect(noiseCalls.length).toBe(2)
        expect(b.disposed).toBe(false)
    })

    test("releaseAll frees every live texture and resets the arena", () => {
        const { api, arena, mock } = makeAPI()
        const a = api.generators.noise("white", 1)
        const b = api.generators.noise("white", 2)
        arena.releaseAll()
        expect(mock.releaseCalls).toContain(a.textureId)
        expect(mock.releaseCalls).toContain(b.textureId)
        expect(arena.entryCount).toBe(0)
        expect(arena.byteSize).toBe(0)
        expect(a.disposed).toBe(true)
    })

    test("hard entry cap evicts least-recently-used; evicted images read as disposed", () => {
        const caps = { softBytes: Infinity, hardBytes: Infinity, hardEntries: 2 }
        const { api, arena, mock } = makeAPI(caps)
        const a = api.generators.noise("white", 1)
        const b = api.generators.noise("white", 2)
        api.generators.noise("white", 1)             // touch a -> b becomes LRU
        const c = api.generators.noise("white", 3)
        expect(arena.entryCount).toBe(2)
        expect(mock.releaseCalls).toContain(b.textureId)
        expect(b.disposed).toBe(true)
        expect(a.disposed).toBe(false)
        expect(c.disposed).toBe(false)
    })
})

// executor injection (the scoped magerie)

describe("scriptapi - JS node integration", () => {
    test("script composes generators + ops and hands an image output to the pipeline", async () => {
        const { gpu, mock } = makeScriptGPU()
        const code = [
            "//@output image out",
            "let { noise } = magerie.generators",
            "let { mul } = magerie.ops",
            "const a = noise(\"voronoi\", 1)",
            "const b = noise(\"simplex\", 2)",
            "out.value = mul(a, b)",
        ].join("\n")
        const ctx = createMockContext({ nodeId: "sapi-handoff", gpu })
        const result = await exec({ code, _runNonce: 1 }, ctx)
        const o = out(result, "out")
        expect(o?.type).toBe("image")
        const handle = o?.type === "image" ? o.handle : undefined
        expect(handle?.isGPU).toBe(true)
        const blendId = mock.blendCalls[0].result
        expect(handle?.isGPU === true ? handle.textureId : "").toBe(blendId)
        // The pipeline retained its own reference on the handed-off texture,
        // so arena release on re-arm cannot pull it out from under downstream.
        expect(mock.retainCalls).toContain(blendId)
        clearJavaScriptArm("sapi-handoff")
        expect(mock.releaseCalls).toContain(blendId)
    })

    test("a re-arm releases every texture the previous arm created", async () => {
        const { gpu, mock, noiseCalls } = makeScriptGPU()
        const code = [
            "//@output image out",
            "let { noise } = magerie.generators",
            "out.value = noise(\"white\", 9)",
        ].join("\n")
        const ctx = createMockContext({ nodeId: "sapi-rearm", gpu })
        await exec({ code, _runNonce: 1 }, ctx)
        const firstTexture = `mock-noise-1`
        expect(noiseCalls.length).toBe(1)
        expect(mock.releaseCalls).not.toContain(firstTexture)
        await exec({ code, _runNonce: 2 }, ctx)
        expect(mock.releaseCalls).toContain(firstTexture)
        expect(noiseCalls.length).toBe(2)              // fresh arm, fresh arena, re-dispatch
        clearJavaScriptArm("sapi-rearm")
    })

    test("the scoped magerie keeps the global namespace on its prototype chain", async () => {
        const code = "//@output text t\nt.value = typeof magerie.gpu"
        const ctx = createMockContext({ nodeId: "sapi-proto" })
        const result = await exec({ code, _runNonce: 1 }, ctx)
        clearJavaScriptArm("sapi-proto")
        expect(out(result, "t")).toEqual({ type: "text", value: "object" })
    })

    test("onFrame recipes with stable params memoize across playback ticks", async () => {
        const { gpu, noiseCalls } = makeScriptGPU()
        const code = [
            "//@output float f",
            "let { noise } = magerie.generators",
            "onFrame(() => { noise(\"white\", 7); f.value = 1 })",
        ].join("\n")
        const nodeId = "sapi-ticks"
        await exec({ code, _runNonce: 1 }, createMockContext({ nodeId, gpu }))
        expect(noiseCalls.length).toBe(0)              // setup registers, does not tick
        await exec({ code, _runNonce: 1 }, createMockContext({ nodeId, gpu, isPlaying: true, time: 0.1 }))
        await exec({ code, _runNonce: 1 }, createMockContext({ nodeId, gpu, isPlaying: true, time: 0.2 }))
        clearJavaScriptArm(nodeId)
        expect(noiseCalls.length).toBe(1)              // tick 2 hit the memo
    })

    test("ops without a GPU context fail with a clear error (errored arm, empty output)", async () => {
        const code = [
            "//@output image out",
            "out.value = magerie.generators.noise(\"white\", 1)",
        ].join("\n")
        const ctx = createMockContext({ nodeId: "sapi-nogpu" }) // no gpu
        const result = await exec({ code, _runNonce: 1 }, ctx)
        clearJavaScriptArm("sapi-nogpu")
        expect(out(result, "out")?.type).toBe("empty")
    })

    test("op validation errors surface as the node's runtime error (#313)", async () => {
        const { gpu } = makeScriptGPU()
        const code = "//@output image out\nout.value = magerie.generators.noise({ sclae: 2 })"
        await exec({ code, _runNonce: 1 }, createMockContext({ nodeId: "sapi-rterr", gpu }))
        const msg = getJavaScriptRuntimeError("sapi-rterr") ?? ""
        expect(msg.includes("unknown option \"sclae\"")).toBe(true)
        clearJavaScriptArm("sapi-rterr")
        expect(getJavaScriptRuntimeError("sapi-rterr")).toBe(null)
    })
})

// describe + docs generation

describe("scriptapi - describe + docs", () => {
    test("describeScriptAPI covers every spec with registry-backed params", () => {
        const docs = describeScriptAPI()
        expect(docs.length).toBe(SCRIPT_OP_SPECS.length)
        const noise = docs.find(d => d.name === "noise")
        expect(noise?.signature).toBe("noise(type?, seed?, opts?)")
        expect(noise?.params.find(p => p.name === "type")?.options).toEqual(["perlin", "simplex", "voronoi", "white", "turbulence", "ridged"])
        expect(noise?.params.find(p => p.name === "scale")?.range).toBe("0.1..512 (unbounded above)")
        const mul = docs.find(d => d.name === "mul")
        expect(mul?.signature).toBe("mul(a, b, opacity?, opts?)")
        expect(mul?.pinned).toEqual({ mode: "multiply" })
        expect(mul?.params.some(p => p.name === "mode")).toBe(false)
        const blurDoc = docs.find(d => d.name === "blur")
        expect(blurDoc?.params.find(p => p.name === "radius")?.range).toBe("0..100 (unbounded above)")
        const warpDoc = docs.find(d => d.name === "warp")
        expect(warpDoc?.signature).toBe("warp(src, displacement, strength?, opts?)")
    })

    test("multi-output signatures document the return record", () => {
        const docs = describeScriptAPI()
        expect(docs.find(d => d.name === "channelSplit")?.signature)
            .toBe("channelSplit(img) -> { r, g, b, a }")
        expect(docs.find(d => d.name === "colorSpaceDecompose")?.signature)
            .toBe("colorSpaceDecompose(img, colorSpace?, opts?) -> { c1, c2, c3, a }")
        expect(docs.find(d => d.name === "scatter")?.signature)
            .toBe("scatter(stamp, layout?, count?, opts?) -> { image, id, random }")
    })

    test("generated markdown lists every op, fully registry-resolved, no em dashes", () => {
        const md = generateScriptAPIDocs()
        for (const spec of SCRIPT_OP_SPECS) {
            expect(md.includes(`### \`${spec.name}(`)).toBe(true)
        }
        expect(md.includes("not registered")).toBe(false)
        expect(md.includes("—")).toBe(false)
    })
})

// default code

describe("scriptapi - default code", () => {
    test("DEFAULT_JS_CODE arms cleanly: two noises at the declared size, multiplied, drawn", async () => {
        const { gpu, mock, noiseCalls } = makeScriptGPU()
        const ctx = createMockContext({ nodeId: "default-code", gpu })
        const result = await exec({ code: DEFAULT_JS_CODE, _runNonce: 1 }, ctx)
        expect(noiseCalls.length).toBe(2)
        expect(noiseCalls[0][0]).toBe(480)            // size follows out.width
        expect(noiseCalls[0][1]).toBe(360)
        expect(noiseCalls[0][2]).toBe(2)              // voronoi
        expect(noiseCalls[1][2]).toBe(1)              // simplex
        expect(mock.blendCalls[0].blendMode).toBe(1)  // multiply
        expect(out(result, "out")?.type).toBe("renderer2d")
        clearJavaScriptArm("default-code")
    })
})

// reserved names

describe("scriptapi - reserved names", () => {
    test("\"magerie\" is rejected as a directive name", () => {
        const parsed = parseDirectives("//@input float magerie\n")
        expect(parsed.errors.length).toBeGreaterThan(0)
        expect(/reserved/.test(parsed.errors[0].message)).toBe(true)
    })
})

// real-GPU parity: script ops vs node executors

describeIf(isGPUAvailable(), "scriptapi - real GPU parity", () => {
    let gpu: GPUContext

    beforeEach(() => {
        gpu = createGPUContext()
    })

    function readback(textureId: string): Uint8Array {
        const rb = gpu.readbackTexture(textureId)
        if (!rb) throw new Error(`readback failed for ${textureId}`)
        return rb.data
    }

    function diffBytes(a: Uint8Array, b: Uint8Array): number {
        if (a.length !== b.length) return Math.abs(a.length - b.length) || 1
        let diff = 0
        for (let i = 0; i < a.length; i++) {
            if (a[i] !== b[i]) diff++
        }
        return diff
    }

    test("script noise is byte-identical to the Noise node executor", async () => {
        const arena = new ScriptResourceArena(gpu)
        const api = asImageAPI(buildScriptAPI({ gpu, defaultSize: { width: 64, height: 64 }, arena }))
        const img = api.generators.noise("voronoi", 5, { scale: 4, scaleY: 4, width: 64, height: 64 })

        const nodeResult = await noiseNode.execute(
            { ...noiseNode.getDefaultParams(), type: "voronoi", seed: 5, scale: 4, scaleY: 4, width: 64, height: 64 },
            createMockContext({ gpu, nodeId: "parity-noise" }),
        )
        const nodeOut = nodeResult[0].output
        if (nodeOut.type !== "image" || !nodeOut.handle.isGPU) throw new Error("node noise did not run on GPU")

        expect(diffBytes(readback(img.textureId), readback(nodeOut.handle.textureId))).toBe(0)

        arena.releaseAll()
        gpu.releaseTexture(nodeOut.handle.textureId)
    })

    test("script mul is byte-identical to the Blend node in multiply mode", async () => {
        const arena = new ScriptResourceArena(gpu)
        const api = asImageAPI(buildScriptAPI({ gpu, defaultSize: { width: 64, height: 64 }, arena }))
        const a = api.generators.noise("voronoi", 3, { width: 64, height: 64 })
        const b = api.generators.noise("simplex", 4, { width: 64, height: 64 })
        const scriptOut = api.ops.mul(a, b)

        const nodeResult = await blendNode.execute(
            { mode: "multiply", opacity: 1 },
            createMockContext({
                gpu,
                nodeId: "parity-blend",
                getInput: (portId: string) =>
                    portId === "in-a" ? createGPUImageInput(a.textureId, 64, 64)
                    : portId === "in-b" ? createGPUImageInput(b.textureId, 64, 64)
                    : null,
            }),
        )
        const nodeOut = nodeResult[0].output
        if (nodeOut.type !== "image" || !nodeOut.handle.isGPU) throw new Error("node blend did not run on GPU")

        expect(diffBytes(readback(scriptOut.textureId), readback(nodeOut.handle.textureId))).toBe(0)

        arena.releaseAll()
        gpu.releaseTexture(nodeOut.handle.textureId)
    })
})

// phase 1: arg pinning (recorder GPU)
// Pins the exact GPU dispatch (method + marshalled args) each spec produces
// from the call convention + schema defaults.

interface RecCall {
    method: string
    args: unknown[]
}

function makeRecorder() {
    const calls: RecCall[] = []
    const released: string[] = []
    let n = 1
    const tex = (p: string) => `rec-${p}-${n++}`
    const make = (method: string, result: (args: unknown[]) => unknown) =>
        (...args: unknown[]) => {
            calls.push({ method, args })
            return result(args)
        }
    const gpu = {
        createNoiseTexture: make("createNoiseTexture", () => tex("noise")),
        createGradientTexture: make("createGradientTexture", () => tex("grad")),
        createSDFShapeTexture: make("createSDFShapeTexture", () => ({
            sdfTextureId: tex("sdf"),
            imageTextureId: tex("sdfimg"),
        })),
        compileAndRunShader: make("compileAndRunShader", () => ({ textureId: tex("pattern") })),
        applyScatter: make("applyScatter", () => ({ imageId: tex("scatter"), idId: tex("scatterid") })),
        splitChannels: make("splitChannels", () => ({ r: tex("chr"), g: tex("chg"), b: tex("chb"), a: tex("cha") })),
        mergeChannels: make("mergeChannels", () => tex("merge")),
        applyBlur: make("applyBlur", () => tex("blur")),
        applyLevels: make("applyLevels", () => tex("levels")),
        applyColorAdjust: make("applyColorAdjust", () => tex("coloradj")),
        applySharpen: make("applySharpen", () => tex("sharpen")),
        applyTransform: make("applyTransform", () => tex("transform")),
        applyInvert: make("applyInvert", () => tex("invert")),
        applyThreshold: make("applyThreshold", () => tex("threshold")),
        applyGradientMap: make("applyGradientMap", () => tex("gradmap")),
        applyHSLAdjust: make("applyHSLAdjust", () => tex("hsl")),
        applyTile: make("applyTile", () => tex("tile")),
        applyCrop: make("applyCrop", () => ({ textureId: tex("crop"), width: 32, height: 32 })),
        applyWarp: make("applyWarp", () => tex("warp")),
        applyMask: make("applyMask", () => tex("mask")),
        blendTextures: make("blendTextures", () => tex("blend")),
        retainTexture: make("retainTexture", () => undefined),
        releaseTexture: (id: string) => {
            calls.push({ method: "releaseTexture", args: [id] })
            released.push(id)
        },
        hasTexture: () => true,
        getTextureSize: () => ({ width: 64, height: 64 }),
    } as unknown as GPUContext
    const callsOf = (method: string) => calls.filter(c => c.method === method)
    return { gpu, calls, released, callsOf }
}

function recAPI() {
    const r = makeRecorder()
    const arena = new ScriptResourceArena(r.gpu)
    const api = asImageAPI(buildScriptAPI({ gpu: r.gpu, defaultSize: { width: 64, height: 64 }, arena }))
    return { ...r, arena, api }
}

const IMG = { textureId: "src-a", width: 64, height: 64 }
const IMG2 = { textureId: "src-b", width: 64, height: 64 }

describe("scriptapi - phase 1 arg pinning", () => {
    test("gradient: type map + stop endpoints + schema size default (1024)", () => {
        const { api, callsOf } = recAPI()
        api.generators.gradient("radial", { angle: 45 })
        const args = callsOf("createGradientTexture")[0].args
        expect(args[0]).toBe(1024)   // node schema default, not document size
        expect(args[2]).toBe(1)      // radial
        // Degrees in, radians to the binding (as the Gradient node): 45 once
        // went through as 45 radians, a different ramp.
        expect(args[3]).toBeCloseTo(Math.PI / 4, 9)
        // Multi-stop (#575): a flat [pos, r, g, b, a, ...] array. Default
        // stops are black@0 -> white@1.
        expect(args[6]).toEqual([0, 0, 0, 0, 1, 1, 1, 1, 1, 1])
    })

    test("gradient: one stop is that stop, none is black to white, as ExecuteGradient (#1191 row 14)", () => {
        const { api, callsOf } = recAPI()
        api.generators.gradient({ colors: [{ position: 0.3, color: "#336699" }] })
        api.generators.gradient({ colors: [] })
        expect((callsOf("createGradientTexture")[0].args[6] as number[]).length).toBe(5)
        expect(callsOf("createGradientTexture")[1].args[6]).toEqual([0, 0, 0, 0, 1, 1, 1, 1, 1, 1])
    })

    test("solidColor: positional hex + identical endpoints", () => {
        const { api, callsOf } = recAPI()
        api.generators.solidColor("#ff0000", { width: 32, height: 32 })
        const args = callsOf("createGradientTexture")[0].args
        expect(args[0]).toBe(32)
        // Solid = two identical stops (red@0, red@1) -> isFlat fill.
        expect(args[6]).toEqual([0, 1, 0, 0, 1, 1, 1, 0, 0, 1])
    })

    test("sdfShape: still the image, now carrying .image and the distance (SDF_SHAPE_DISTANCE), the node's two ports (#1191 row 5)", () => {
        const { api, callsOf, released } = recAPI()
        const img = api.generators.sdfShape("circle", 0.9, { width: 64, height: 64 }) as ScriptImage
        expect(callsOf("createSDFShapeTexture").length).toBe(1)
        const args = callsOf("createSDFShapeTexture")[0].args
        expect(args[3]).toBe(0.9)                       // size via primary scalar
        expect(img.textureId.startsWith("rec-sdfimg-")).toBe(true)   // published as an image: old code keeps working
        const r = rec(img)
        expect(r.image === img).toBe(true)
        expect(r[SDF_SHAPE_DISTANCE].textureId.startsWith("rec-sdf-")).toBe(true)
        expect(released.length).toBe(0)                 // the distance is kept, not dropped
        expect(Object.keys(img).includes(SDF_SHAPE_DISTANCE)).toBe(false)   // a copy or a JSON stays a plain image
        // The memo hit carries the members too.
        const again = rec(api.generators.sdfShape("circle", 0.9, { width: 64, height: 64 }))
        expect([callsOf("createSDFShapeTexture").length, again[SDF_SHAPE_DISTANCE] === r[SDF_SHAPE_DISTANCE]]).toEqual([1, true])
    })

    test("sdfShape: transparentBackground forces bg alpha 0 (parity with the node executor)", () => {
        const { api, callsOf } = recAPI()
        api.generators.sdfShape("circle", 0.9, {
            backgroundColor: "#112233",
            transparentBackground: true,
            width: 64, height: 64,
        })
        const args = callsOf("createSDFShapeTexture")[0].args
        expect(args[14]).toEqual({ r: 0x11 / 255, g: 0x22 / 255, b: 0x33 / 255, a: 0 })
    })

    test("pattern: type map + degree-to-radian angle", () => {
        const { api, callsOf } = recAPI()
        api.generators.pattern("stripes", 4, { angle: 90, width: 64, height: 64 })
        const args = callsOf("compileAndRunShader")[0].args
        expect(args[4]).toBe(1)                          // stripes
        expect(args[5]).toBe(4)                          // scale via primary scalar
        expect(Math.abs((args[6] as number) - Math.PI / 2) < 1e-9).toBe(true)
    })

    test("scatter: the layout recipe rides to the native layout; ID and Random maps are outputs (#1155)", () => {
        const { api, callsOf, released } = recAPI()
        const result = rec(api.generators.scatter(IMG, "grid", { gridX: 2, gridY: 2 }))
        const args = callsOf("applyScatter")[0].args
        expect(args[0]).toBe("src-a")
        const recipe = args[3] as { grid: boolean; gridX: number; gridY: number }
        expect([recipe.grid, recipe.gridX, recipe.gridY]).toEqual([true, 2, 2])
        expect(result.image.textureId.startsWith("rec-scatter-")).toBe(true)
        expect(result.id.textureId.startsWith("rec-scatterid-")).toBe(true)
        // Random: the ID's red byte as grey, as the node (merged from its split).
        expect(result.random.textureId.startsWith("rec-merge-")).toBe(true)
        expect(callsOf("splitChannels")[0].args[0]).toBe(result.id.textureId)
        // Only the split's four temporaries go; the three maps are owned.
        expect(released.every(id => id.startsWith("rec-ch"))).toBe(true)
        expect(released.length).toBe(4)
    })

    test("levels: gamma as primary scalar", () => {
        const { api, callsOf } = recAPI()
        api.ops.levels(IMG, 2.2)
        expect(callsOf("applyLevels")[0].args).toEqual(["src-a", 0, 1, 2.2, 0, 1])
    })

    test("colorAdjust: schema defaults fill unset args", () => {
        const { api, callsOf } = recAPI()
        api.ops.colorAdjust(IMG, { brightness: 0.2 })
        expect(callsOf("applyColorAdjust")[0].args).toEqual(["src-a", 0.2, 1, 1, 0])
    })

    test("sharpen + transform arg order", () => {
        const { api, callsOf } = recAPI()
        api.ops.sharpen(IMG, 1.5)
        expect(callsOf("applySharpen")[0].args).toEqual(["src-a", 1.5, 1, false])
        api.ops.transform(IMG, { rotation: 45, flipX: true })
        expect(callsOf("applyTransform")[0].args).toEqual(["src-a", 0, 0, 1, 45, true, false])
    })

    test("invert: channel kind string maps to the enum", () => {
        const { api, callsOf } = recAPI()
        api.ops.invert(IMG)
        api.ops.invert(IMG, "g")
        expect(callsOf("applyInvert")[0].args).toEqual(["src-a", 0])
        expect(callsOf("applyInvert")[1].args).toEqual(["src-a", 2])
    })

    test("threshold: smoothness gated by the smooth toggle", () => {
        const { api, callsOf } = recAPI()
        api.ops.threshold(IMG, 0.3)
        api.ops.threshold(IMG, 0.3, { smooth: true })
        expect(callsOf("applyThreshold")[0].args).toEqual(["src-a", 0.3, 0])
        expect(callsOf("applyThreshold")[1].args).toEqual(["src-a", 0.3, 0.02])
    })

    test("gradientMap: stops sorted + flattened to 0-1 RGB", () => {
        const { api, callsOf } = recAPI()
        api.ops.gradientMap(IMG, {
            colors: [
                { position: 1, color: "#ffffff" },
                { position: 0, color: "#000000" },
            ],
        })
        expect(callsOf("applyGradientMap")[0].args[1]).toEqual([0, 0, 0, 0, 1, 1, 1, 1])
    })

    test("hslAdjust: identity short-circuits to an owned copy", () => {
        const { api, callsOf } = recAPI()
        api.ops.hslAdjust(IMG)
        expect(callsOf("applyHSLAdjust").length).toBe(0)
        expect(callsOf("blendTextures")[0].args).toEqual(["src-a", "src-a", 0, 0])
        api.ops.hslAdjust(IMG, 40)
        expect(callsOf("applyHSLAdjust")[0].args).toEqual(["src-a", 40, 0, 0, 0, 180, 0.5])
    })

    test("tile: repeatX alone keeps repeatY at its default, as the node and tex (#1191 row 15)", () => {
        const { api, callsOf } = recAPI()
        api.ops.tile(IMG, 3)
        api.ops.tile(IMG, { repeatX: 3, repeatY: 1 })
        expect(callsOf("applyTile")[0].args).toEqual(["src-a", 3, 2, 0, 0, false])
        expect(callsOf("applyTile")[1].args).toEqual(["src-a", 3, 1, 0, 0, false])
    })

    test("crop: result carries the cropped dimensions; bad region throws", () => {
        const { api, callsOf } = recAPI()
        const img = api.ops.crop(IMG, { left: 0.25, top: 0.25, right: 0.75, bottom: 0.75 })
        expect(callsOf("applyCrop")[0].args).toEqual(["src-a", 0.25, 0.25, 0.75, 0.75])
        expect(img.width).toBe(32)
        expect(img.height).toBe(32)
        expectThrows(() => api.ops.crop(IMG, { left: 0.8, right: 0.2 }), /invalid region/)
    })

    test("warp + mask take two images", () => {
        const { api, callsOf } = recAPI()
        api.ops.warp(IMG, IMG2, 25)
        api.ops.mask(IMG, IMG2, { invert: true })
        expect(callsOf("applyWarp")[0].args).toEqual(["src-a", "src-b", 25, false])
        expect(callsOf("applyMask")[0].args).toEqual(["src-a", "src-b", true])
    })
})

// phase 1: real-GPU parity vs node executors
// Each onboarded op must be byte-identical to the node executor it mirrors,
// given the same explicit params and inputs.

describeIf(isGPUAvailable(), "scriptapi - phase 1 GPU parity", () => {
    let gpu: GPUContext

    beforeEach(() => {
        gpu = createGPUContext()
    })

    function readbackTex(textureId: string): Uint8Array {
        const rb = gpu.readbackTexture(textureId)
        if (!rb) throw new Error(`readback failed for ${textureId}`)
        return rb.data
    }

    function diffCount(a: Uint8Array, b: Uint8Array): number {
        if (a.length !== b.length) return Math.abs(a.length - b.length) || 1
        let diff = 0
        for (let i = 0; i < a.length; i++) {
            if (a[i] !== b[i]) diff++
        }
        return diff
    }

    async function nodeImageTexture(
        nodeType: string,
        params: Record<string, unknown>,
        inputs: Record<string, NodeOutput>,
    ): Promise<string> {
        const def = getNodeRegistry().get(nodeType)
        if (!def) throw new Error(`node type "${nodeType}" not registered`)
        const merged = { ...(def.getDefaultParams() as Record<string, unknown>), ...params }
        const result = await def.execute(merged as never, createMockContext({
            gpu,
            nodeId: `parity-${nodeType}`,
            getInput: (portId: string) => inputs[portId] ?? null,
        }))
        const o = result.find(r => r.portId === "out-image")?.output
        if (!o || o.type !== "image" || !o.handle.isGPU) {
            throw new Error(`${nodeType} node did not produce a GPU image (got ${o?.type})`)
        }
        return o.handle.textureId
    }

    const STOPS3 = [
        { position: 0, color: "#102030" },
        { position: 0.5, color: "#ff8800" },
        { position: 1, color: "#ffffff" },
    ]

    interface ParityCase {
        name: string
        nodeType: string
        params: Record<string, unknown>
        /** Build source images; fed to the node via these ports, in order. */
        sources?: Array<{ port: string; make: (api: ImageOpAPI) => ScriptImage }>
        script: (api: ImageOpAPI, srcs: ScriptImage[]) => { textureId: string }
    }

    const srcA = { port: "in-image", make: (api: ImageOpAPI) => api.generators.noise("voronoi", 3, { scale: 4, width: 64, height: 64 }) }
    const dispB = { port: "in-displacement", make: (api: ImageOpAPI) => api.generators.noise("simplex", 4, { width: 64, height: 64 }) }
    const maskB = { port: "in-mask", make: (api: ImageOpAPI) => api.generators.noise("simplex", 4, { width: 64, height: 64 }) }
    const stamp16 = { port: "in-image", make: (api: ImageOpAPI) => api.generators.noise("white", 5, { width: 16, height: 16 }) }

    const cases: ParityCase[] = [
        {
            name: "gradient (radial)",
            nodeType: "gradient",
            params: { type: "radial", angle: 45, width: 64, height: 64, colors: STOPS3 },
            script: api => api.generators.gradient("radial", { angle: 45, width: 64, height: 64, colors: STOPS3 }),
        },
        {
            name: "solidColor",
            nodeType: "solidColor",
            params: { color: "#3366aa", width: 64, height: 64 },
            script: api => api.generators.solidColor("#3366aa", { width: 64, height: 64 }),
        },
        {
            name: "sdfShape (circle)",
            nodeType: "sdfShape",
            params: { shape: "circle", size: 0.9, rotation: 30, width: 64, height: 64 },
            script: api => rec(api.generators.sdfShape("circle", 0.9, { rotation: 30, width: 64, height: 64 })).image,
        },
        {
            name: "pattern (dots)",
            nodeType: "pattern",
            params: { type: "dots", scale: 6, angle: 30, thickness: 0.4, width: 64, height: 64 },
            script: api => api.generators.pattern("dots", 6, { angle: 30, thickness: 0.4, width: 64, height: 64 }),
        },
        {
            name: "scatter (grid)",
            nodeType: "scatter",
            params: { layout: "grid", gridX: 3, gridY: 3, seed: 11, width: 64, height: 64 },
            sources: [stamp16],
            script: (api, [stamp]) => rec(api.generators.scatter(stamp, "grid", { gridX: 3, gridY: 3, seed: 11, width: 64, height: 64 })).image,
        },
        {
            name: "blur",
            nodeType: "blur",
            params: { radius: 6, quality: "high" },
            sources: [srcA],
            script: (api, [src]) => api.ops.blur(src, 6, { quality: "high" }),
        },
        {
            name: "levels",
            nodeType: "levels",
            params: { inputBlack: 0.1, inputWhite: 0.9, gamma: 1.8 },
            sources: [srcA],
            script: (api, [src]) => api.ops.levels(src, 1.8, { inputBlack: 0.1, inputWhite: 0.9 }),
        },
        {
            name: "colorAdjust",
            nodeType: "colorAdjust",
            params: { brightness: 0.1, contrast: 1.2, saturation: 0.8, hue: 30 },
            sources: [srcA],
            script: (api, [src]) => api.ops.colorAdjust(src, { brightness: 0.1, contrast: 1.2, saturation: 0.8, hue: 30 }),
        },
        {
            name: "sharpen",
            nodeType: "sharpen",
            params: { amount: 0.8, radius: 2 },
            sources: [srcA],
            script: (api, [src]) => api.ops.sharpen(src, 0.8, { radius: 2 }),
        },
        {
            name: "transform",
            nodeType: "transform",
            params: { translateX: 5, translateY: -3, scale: 1.2, rotation: 30, flipX: true },
            sources: [srcA],
            script: (api, [src]) => api.ops.transform(src, { translateX: 5, translateY: -3, scale: 1.2, rotation: 30, flipX: true }),
        },
        {
            name: "invert (g)",
            nodeType: "invert",
            params: { channels: "g" },
            sources: [srcA],
            script: (api, [src]) => api.ops.invert(src, "g"),
        },
        {
            name: "threshold (smooth)",
            nodeType: "threshold",
            params: { threshold: 0.4, smooth: true, smoothness: 0.05 },
            sources: [srcA],
            script: (api, [src]) => api.ops.threshold(src, 0.4, { smooth: true, smoothness: 0.05 }),
        },
        {
            name: "gradientMap",
            nodeType: "gradientMap",
            params: { colors: STOPS3 },
            sources: [srcA],
            script: (api, [src]) => api.ops.gradientMap(src, { colors: STOPS3 }),
        },
        {
            name: "hslAdjust",
            nodeType: "hslAdjust",
            params: { hue: 40, saturation: 0.3, lightness: -0.2, targetHue: 120, targetRange: 90, targetFalloff: 0.3 },
            sources: [srcA],
            script: (api, [src]) => api.ops.hslAdjust(src, 40, { saturation: 0.3, lightness: -0.2, targetHue: 120, targetRange: 90, targetFalloff: 0.3 }),
        },
        {
            name: "hslAdjust (identity shortcut)",
            nodeType: "hslAdjust",
            params: {},
            sources: [srcA],
            script: (api, [src]) => api.ops.hslAdjust(src),
        },
        {
            name: "tile (mirrored)",
            nodeType: "tile",
            params: { repeatX: 3, repeatY: 2, offsetX: 0.1, mirror: true },
            sources: [srcA],
            script: (api, [src]) => api.ops.tile(src, { repeatX: 3, repeatY: 2, offsetX: 0.1, mirror: true }),
        },
        {
            name: "crop",
            nodeType: "crop",
            params: { left: 0.25, top: 0.25, right: 0.75, bottom: 0.75 },
            sources: [srcA],
            script: (api, [src]) => api.ops.crop(src, { left: 0.25, top: 0.25, right: 0.75, bottom: 0.75 }),
        },
        {
            name: "warp",
            nodeType: "warp",
            params: { strength: 20 },
            sources: [srcA, dispB],
            script: (api, [src, disp]) => api.ops.warp(src, disp, 20),
        },
        {
            name: "mask",
            nodeType: "mask",
            params: { invert: false },
            sources: [srcA, maskB],
            script: (api, [src, m]) => api.ops.mask(src, m),
        },
    ]

    for (const c of cases) {
        test(`${c.name} is byte-identical to the ${c.nodeType} node`, async () => {
            const arena = new ScriptResourceArena(gpu)
            const api = asImageAPI(buildScriptAPI({ gpu, defaultSize: { width: 64, height: 64 }, arena }))
            const srcs = (c.sources ?? []).map(s => s.make(api))
            const scriptImg = c.script(api, srcs)
            const inputs: Record<string, NodeOutput> = {}
            ;(c.sources ?? []).forEach((s, i) => {
                inputs[s.port] = createGPUImageInput(srcs[i].textureId, srcs[i].width, srcs[i].height)
            })
            const nodeTex = await nodeImageTexture(c.nodeType, c.params, inputs)
            expect(diffCount(readbackTex(scriptImg.textureId), readbackTex(nodeTex))).toBe(0)
            arena.releaseAll()
            gpu.releaseTexture(nodeTex)
        })
    }
})

// phase 3: multi-output ops
// Record return shape, all-or-nothing record memo, independent member
// dispose, and the scatter retrofit.

describe("scriptapi - phase 3 multi-output", () => {
    test("channelSplit returns an arena-owned record keyed r/g/b/a", () => {
        const { api, arena, callsOf } = recAPI()
        const result = rec(api.ops.channelSplit(IMG))
        expect(callsOf("splitChannels")[0].args).toEqual(["src-a"])
        expect(result.r.textureId.startsWith("rec-chr-")).toBe(true)
        expect(result.g.textureId.startsWith("rec-chg-")).toBe(true)
        expect(result.b.textureId.startsWith("rec-chb-")).toBe(true)
        expect(result.a.textureId.startsWith("rec-cha-")).toBe(true)
        expect(result.r.width).toBe(64)
        expect(arena.entryCount).toBe(4)
    })

    test("identical multi-output calls hit the record memo (one dispatch, same members)", () => {
        const { api, callsOf } = recAPI()
        const first = rec(api.ops.channelSplit(IMG))
        const second = rec(api.ops.channelSplit(IMG))
        expect(callsOf("splitChannels").length).toBe(1)
        expect(second.r).toBe(first.r)
        expect(second.a).toBe(first.a)
    })

    test("disposing one member leaves siblings live and drops the whole memo entry", () => {
        const { api, callsOf, released } = recAPI()
        const first = rec(api.ops.channelSplit(IMG))
        first.g.dispose()
        expect(first.g.disposed).toBe(true)
        expect(first.r.disposed).toBe(false)
        expect(released).toEqual([first.g.textureId])
        const second = rec(api.ops.channelSplit(IMG))   // all-or-nothing miss
        expect(callsOf("splitChannels").length).toBe(2)
        expect(second.r).not.toBe(first.r)
        expect(first.r.disposed).toBe(false)            // survivor still owned + usable
    })

    test("releaseAll frees every record member", () => {
        const { api, arena, released } = recAPI()
        const result = rec(api.ops.channelSplit(IMG))
        arena.releaseAll()
        for (const ch of ["r", "g", "b", "a"]) {
            expect(released).toContain(result[ch].textureId)
            expect(result[ch].disposed).toBe(true)
        }
        expect(arena.entryCount).toBe(0)
    })

    test("colorSpaceDecompose dispatches 4 channels with the colorSpace index", () => {
        const { api, callsOf } = recAPI()
        const result = rec(api.ops.colorSpaceDecompose(IMG, "lab"))
        const dispatches = callsOf("compileAndRunShader")
        expect(dispatches.length).toBe(4)
        for (let ch = 0; ch < 4; ch++) {
            expect(dispatches[ch].args[1]).toBe("src-a")
            expect(dispatches[ch].args[4]).toBe(2)       // lab
            expect(dispatches[ch].args[5]).toBe(ch)      // channel index
        }
        expect(Object.keys(result).sort()).toEqual(["a", "c1", "c2", "c3"])
    })

    test("colorSpaceDecompose validates the colorSpace kind string", () => {
        const { api } = recAPI()
        expectThrows(() => api.ops.colorSpaceDecompose(IMG, "cmyk"), /not a valid "colorSpace".*hsl.*hsv.*lab.*oklch/)
    })

    test("script destructures a record and hands a member to the pipeline", async () => {
        const { gpu, mock } = makeScriptGPU()
        const code = [
            "//@output image out",
            "let { channelSplit } = magerie.ops",
            "let src = magerie.generators.noise(\"white\", 3)",
            "out.value = channelSplit(src).g",
        ].join("\n")
        const ctx = createMockContext({ nodeId: "sapi-record", gpu })
        const result = await exec({ code, _runNonce: 1 }, ctx)
        const o = out(result, "out")
        expect(o?.type).toBe("image")
        const handle = o?.type === "image" ? o.handle : undefined
        const gId = handle?.isGPU === true ? handle.textureId : ""
        expect(gId.startsWith("mock-chg-")).toBe(true)
        expect(mock.retainCalls).toContain(gId)
        clearJavaScriptArm("sapi-record")
        expect(mock.releaseCalls).toContain(gId)
    })
})

// phase 3: real-GPU parity per port
// Each record member must be byte-identical to the matching node output port.

describeIf(isGPUAvailable(), "scriptapi - phase 3 multi-output GPU parity", () => {
    let gpu: GPUContext

    beforeEach(() => {
        gpu = createGPUContext()
    })

    function readbackTex(textureId: string): Uint8Array {
        const rb = gpu.readbackTexture(textureId)
        if (!rb) throw new Error(`readback failed for ${textureId}`)
        return rb.data
    }

    function diffCount(a: Uint8Array, b: Uint8Array): number {
        if (a.length !== b.length) return Math.abs(a.length - b.length) || 1
        let diff = 0
        for (let i = 0; i < a.length; i++) {
            if (a[i] !== b[i]) diff++
        }
        return diff
    }

    /** Run a node executor and collect every GPU image output by port id. */
    async function nodePortTextures(
        nodeType: string,
        params: Record<string, unknown>,
        inputs: Record<string, NodeOutput>,
    ): Promise<Record<string, string>> {
        const def = getNodeRegistry().get(nodeType)
        if (!def) throw new Error(`node type "${nodeType}" not registered`)
        const merged = { ...(def.getDefaultParams() as Record<string, unknown>), ...params }
        const result = await def.execute(merged as never, createMockContext({
            gpu,
            nodeId: `parity-${nodeType}`,
            getInput: (portId: string) => inputs[portId] ?? null,
        }))
        const ports: Record<string, string> = {}
        for (const r of result) {
            if (r.output.type !== "image" || !r.output.handle.isGPU) {
                throw new Error(`${nodeType} port ${r.portId} did not produce a GPU image (got ${r.output.type})`)
            }
            ports[r.portId] = r.output.handle.textureId
        }
        return ports
    }

    interface MultiParityCase {
        name: string
        nodeType: string
        params: Record<string, unknown>
        /** record key -> node output port id */
        portMap: Record<string, string>
        sourcePort: string
        makeSource: (api: ImageOpAPI) => ScriptImage
        script: (api: ImageOpAPI, src: ScriptImage) => ScriptImageRecord
    }

    const colorSrc = (api: ImageOpAPI) => api.generators.noise("voronoi", 3, { scale: 4, width: 64, height: 64 })

    const cases: MultiParityCase[] = [
        {
            name: "channelSplit",
            nodeType: "channelSplit",
            params: {},
            portMap: { r: "out-r", g: "out-g", b: "out-b", a: "out-a" },
            sourcePort: "in-image",
            makeSource: colorSrc,
            script: (api, src) => rec(api.ops.channelSplit(src)),
        },
        {
            name: "colorSpaceDecompose (oklch)",
            nodeType: "colorSpaceDecompose",
            params: { colorSpace: "oklch" },
            portMap: { c1: "out-c1", c2: "out-c2", c3: "out-c3", a: "out-a" },
            sourcePort: "in-image",
            makeSource: colorSrc,
            script: (api, src) => rec(api.ops.colorSpaceDecompose(src, "oklch")),
        },
        {
            name: "scatter (grid)",
            nodeType: "scatter",
            params: { layout: "grid", gridX: 3, gridY: 3, seed: 11, width: 64, height: 64 },
            portMap: { image: "out-image", id: "out-id" },
            sourcePort: "in-image",
            makeSource: api => api.generators.noise("white", 5, { width: 16, height: 16 }),
            script: (api, stamp) => rec(api.generators.scatter(stamp, "grid", { gridX: 3, gridY: 3, seed: 11, width: 64, height: 64 })),
        },
    ]

    for (const c of cases) {
        test(`${c.name}: every record member matches the node port byte-for-byte`, async () => {
            const arena = new ScriptResourceArena(gpu)
            const api = asImageAPI(buildScriptAPI({ gpu, defaultSize: { width: 64, height: 64 }, arena }))
            const src = c.makeSource(api)
            const record = c.script(api, src)
            const ports = await nodePortTextures(c.nodeType, c.params, {
                [c.sourcePort]: createGPUImageInput(src.textureId, src.width, src.height),
            })
            for (const [key, portId] of Object.entries(c.portMap)) {
                const nodeTex = ports[portId]
                if (!nodeTex) throw new Error(`${c.nodeType} produced no ${portId} output`)
                expect(diffCount(readbackTex(record[key].textureId), readbackTex(nodeTex))).toBe(0)
            }
            arena.releaseAll()
            for (const id of Object.values(ports)) gpu.releaseTexture(id)
        })
    }
})
