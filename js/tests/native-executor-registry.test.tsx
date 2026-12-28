// Native executor registry (AGR P3.2, #305): blend, the first port.
//
// The contract every converted node type must pass:
//   1. A/B parity: the native executor's output is pixel-identical to
//      the JS executor's on the same graph (toggled via the per-kernel
//      revert flag magerie.pipeline.setNativeExecutorEnabled).
//   2. No QuickJS dispatch: with the native executor enabled, the JS
//      definition's execute() is never called for that node type.
//   3. JS-executor semantics preserved: single-input identity blend,
//      missing-input error output.

import { describe, test, expect } from "./framework"
import { NativePipelineEngine } from "../src/pipeline"
import { getNodeRegistry } from "../src/nodes"
import type { NodeResolver, PipelineNodeDefinition } from "../src/pipeline"
import type { Connection } from "../src/node-graph/types"
import type { ExecutableNode } from "../src/pipeline/types"
import type { NodeType, NodeParamsMap } from "../src/document"

function createExecNode(id: string, type: string): ExecutableNode {
    const registry = getNodeRegistry()
    const def = registry.get(type as never) as {
        getDefaultParams(): Record<string, unknown>
        ports: { inputs: Array<{ id: string; name: string; type: string }>; outputs: Array<{ id: string; name: string; type: string }> }
    }
    return {
        id, type, x: 0, y: 0, label: id,
        inputs: def.ports.inputs.map(p => ({ id: p.id, name: p.name, type: p.type })),
        outputs: def.ports.outputs.map(p => ({ id: p.id, name: p.name, type: p.type })),
        params: def.getDefaultParams(),
    } as unknown as ExecutableNode
}

function connect(fromId: string, fromPort: string, toId: string, toPort: string): Connection {
    return {
        id: `${fromId}:${fromPort}->${toId}:${toPort}`,
        fromNodeId: fromId, fromPortId: fromPort,
        toNodeId: toId, toPortId: toPort,
    }
}

/** One side of a parity check: the bytes, kept for a mismatch, and their
 *  digest, hashed natively (in QuickJS it was 0.3 s a 1024 px side). */
interface Readback { data: Uint8Array; width: number; height: number; digest: string }

function readTexture(textureId: string): Readback | null {
    const tex = magerie.gpu.readbackTexture(textureId)
    const hashed = magerie._textureDigestForTests(textureId)
    return tex && hashed ? { data: tex.data, width: tex.width, height: tex.height, digest: hashed.digest } : null
}

function fingerprintOf(tex: Readback | null): string {
    return tex ? `${tex.width}x${tex.height}:${tex.digest}` : "no-readback"
}

// The JS output must match the native one byte for byte. Every check logs
// both fingerprints, so a run that moves shows which side did against every
// other run's value. A mismatch writes both readbacks, raw RGBA, to
// parity-dumps/ beside magerie_test_output.txt, and names the difference's
// shape: a lone flipped bit in a 4x2 block is this box's GPU (#760), anything
// else a real parity question (#799). `tie` names the one mismatch let
// through, and it is logged.
function expectParity(label: string, native: Readback | null, js: Readback | null, sides = ["native", "js"], tie?: RoundingTie): void {
    const nativeFp = fingerprintOf(native)
    const jsFp = fingerprintOf(js)
    console.log(`[parity] ${label} ${sides[0]}=${nativeFp} ${sides[1]}=${jsFp}`)
    if (nativeFp === jsFp) return
    const mismatch = native && js ? describeMismatch(native, js, sides) : null
    const shape = mismatch?.text ?? "a side has no readback"
    if (tie && mismatch && isRoundingTie(mismatch, tie)) {
        console.log(`[parity] ${label} ROUNDING TIE let through (#799): ${shape}`)
        return
    }
    const dumps = [dumpReadback(label, sides[0], native), dumpReadback(label, sides[1], js)].filter(Boolean).join(", ")
    console.log(`[parity] ${label} MISMATCH: ${shape}; dumps: ${dumps || "none written"}`)
    throw new Error(`${label}: parity mismatch ${sides[0]}=${nativeFp} ${sides[1]}=${jsFp}; ${shape}`)
}

interface Mismatch { text: string; pixels: number; maxDelta: number; minX: number; maxX: number }

/** Pixels that sit exactly on a rounding step, where the driver's float maths
 *  may land either side: one level, in these columns only, this many at most. */
interface RoundingTie { minX: number; maxX: number; pixels: number }

// The blend test's inputs, noise times gradient at opacity 0.7: noise 153 on
// gradient 230 is exactly 142.5, and gradient 230 is columns 920 to 926. Three
// Windows fulls read 142 for 143 there, 42 or 43 pixels each (#799).
const BLEND_TIE: RoundingTie = { minX: 920, maxX: 926, pixels: 64 }

function isRoundingTie(m: Mismatch, tie: RoundingTie): boolean {
    return m.pixels > 0 && m.pixels <= tie.pixels && m.maxDelta === 1 && m.minX >= tie.minX && m.maxX <= tie.maxX
}

function describeMismatch(native: Readback, js: Readback, sides: string[]): Mismatch {
    if (native.width !== js.width || native.height !== js.height || native.data.length !== js.data.length) {
        const text = `sizes differ: ${sides[0]} ${native.width}x${native.height} (${native.data.length} B), ${sides[1]} ${js.width}x${js.height} (${js.data.length} B)`
        return { text, pixels: Infinity, maxDelta: 255, minX: 0, maxX: Infinity }
    }
    const w = native.width
    const maxDelta = [0, 0, 0, 0]
    let bytes = 0, pixels = 0, oneBit = 0, lastPixel = -1, first = -1
    let minX = w, minY = native.height, maxX = -1, maxY = -1
    for (let i = 0; i < native.data.length; i++) {
        const a = native.data[i], b = js.data[i]
        if (a === b) continue
        bytes++
        const x = a ^ b
        if ((x & (x - 1)) === 0) oneBit++
        const c = i & 3
        maxDelta[c] = Math.max(maxDelta[c], Math.abs(a - b))
        const p = i >> 2
        if (p !== lastPixel) {
            pixels++
            lastPixel = p
            if (first < 0) first = p
            const px = p % w, py = (p - px) / w
            if (px < minX) minX = px
            if (px > maxX) maxX = px
            if (py < minY) minY = py
            if (py > maxY) maxY = py
        }
    }
    const fx = first % w, fy = (first - fx) / w
    const at = (d: Uint8Array) => Array.from(d.subarray(first * 4, first * 4 + 4)).join(",")
    const text = `${pixels} pixel(s), ${bytes} byte(s) differ (${oneBit} by a single bit); box x ${minX}..${maxX}, y ${minY}..${maxY}; `
        + `max delta r ${maxDelta[0]} g ${maxDelta[1]} b ${maxDelta[2]} a ${maxDelta[3]}; first at (${fx},${fy}): ${sides[0]} ${at(native.data)}, ${sides[1]} ${at(js.data)}`
    return { text, pixels, maxDelta: Math.max(...maxDelta), minX, maxX }
}

function dumpReadback(label: string, side: string, tex: Readback | null): string {
    if (!tex) return ""
    magerie.fs.mkdir("parity-dumps", true)
    const path = `parity-dumps/${label.replace(/[^a-zA-Z0-9_-]/g, "-")}-${side}-${tex.width}x${tex.height}-${Date.now()}.rgba`
    const buf = tex.data.buffer.slice(tex.data.byteOffset, tex.data.byteOffset + tex.data.byteLength) as ArrayBuffer
    return magerie.fs.writeFileBuffer(path, buf).ok ? path : ""
}

function blendOutputTexture(engine: NativePipelineEngine, nodeId: string): string {
    const out = engine.getNodeOutput(nodeId, "out-image")
    if (out?.type !== "image") throw new Error(`blend output is ${out?.type ?? "null"}, expected image`)
    return out.handle.textureId
}

// Resolver wrapper that counts JS execute() calls per node type.
function countingResolver(counts: Map<string, number>): NodeResolver {
    return {
        getDefinition: (type: string) => {
            const def = getNodeRegistry().get(type as never) as unknown as PipelineNodeDefinition | undefined
            if (!def) return undefined
            const realExec = (def as unknown as { execute: (...a: unknown[]) => unknown }).execute
            if (!realExec) return def
            return {
                ...(def as object),
                execute: (...args: unknown[]) => {
                    counts.set(type, (counts.get(type) ?? 0) + 1)
                    return realExec.apply(def, args)
                },
            } as unknown as PipelineNodeDefinition
        },
    }
}

async function runBlendGraph(engine: NativePipelineEngine, suffix: string): Promise<string> {
    const a = createExecNode(`nx-a-${suffix}`, "noise")
    const b = createExecNode(`nx-b-${suffix}`, "gradient")
    const bl = createExecNode(`nx-bl-${suffix}`, "blend")
    engine.setGraph([a, b, bl], [
        connect(a.id, "out-image", bl.id, "in-a"),
        connect(b.id, "out-image", bl.id, "in-b"),
    ])
    engine.updateNodeParams(bl.id, { mode: "multiply", opacity: 0.7 } as unknown as Partial<NodeParamsMap[NodeType]>)
    await engine.execute()
    return bl.id
}

describe("A/B parity check: a mismatch carries its own evidence (#799)", () => {
    test("names the difference's shape and writes both sides", () => {
        const w = 8, h = 4
        const a = new Uint8Array(w * h * 4).fill(7)
        const b = a.slice()
        b[(2 * w + 4) * 4 + 1] ^= 0x10 // one bit of pixel (4,2)'s green
        let message = ""
        try {
            expectParity("parity-check-selftest", { data: a, width: w, height: h, digest: "a" }, { data: b, width: w, height: h, digest: "b" })
        } catch (e) {
            message = (e as Error).message
        }
        expect(message).toContain("1 pixel(s), 1 byte(s) differ (1 by a single bit)")
        expect(message).toContain("box x 4..4, y 2..2; max delta r 0 g 16 b 0 a 0")
        expect(message).toContain("first at (4,2): native 7,7,7,7, js 7,23,7,7")
        const listed = magerie.fs.readDir("parity-dumps")
        const dumps = listed.ok ? listed.value.filter(f => f.name.startsWith("parity-check-selftest-")) : []
        for (const f of dumps) magerie.fs.delete(f.path)
        expect(dumps.map(f => `${f.name.split("-")[3]} ${f.size}`).sort()).toEqual(["js 128", "native 128"])
    })

    test("lets one level through on the tie's own pixels, and nothing more", () => {
        const w = 8, h = 4
        const tie: RoundingTie = { minX: 4, maxX: 5, pixels: 2 }
        // Each case: the pixels that differ, [x, y, levels].
        const passes = (...at: Array<[number, number, number]>) => {
            const a = new Uint8Array(w * h * 4).fill(143)
            const b = a.slice()
            for (const [x, y, levels] of at) for (let c = 0; c < 3; c++) b[(y * w + x) * 4 + c] -= levels
            return isRoundingTie(describeMismatch({ data: a, width: w, height: h, digest: "a" }, { data: b, width: w, height: h, digest: "b" }, ["native", "js"]), tie)
        }
        expect({
            onTheTie: passes([4, 0, 1], [5, 3, 1]),
            twoLevels: passes([4, 0, 2]),
            besideIt: passes([4, 0, 1], [6, 0, 1]),
            tooMany: passes([4, 0, 1], [4, 1, 1], [4, 2, 1]),
        }).toEqual({ onTheTie: true, twoLevels: false, besideIt: false, tooMany: false })
    })
})

describe("AGR P3.2: native blend executor", () => {
    test("registry coverage is queryable and revertible", () => {
        expect(magerie.pipeline!.hasNativeExecutor("blend")).toBe(true)
        expect(magerie.pipeline!.hasNativeExecutor("noise")).toBe(true)
        expect(magerie.pipeline!.hasNativeExecutor("gradient")).toBe(true)
        // Flag round-trip (restored below; tests share the App registry).
        magerie.pipeline!.setNativeExecutorEnabled("blend", false)
        magerie.pipeline!.setNativeExecutorEnabled("blend", true)
    })

    test("A/B parity: native output is byte-identical to the JS executor's", async () => {
        const counts = new Map<string, number>()
        const engine = new NativePipelineEngine(
            { autoExecute: false, debounceMs: 0 }, countingResolver(counts))

        // Pass 1: native executor (default-enabled).
        magerie.pipeline!.setNativeExecutorEnabled("blend", true)
        const blId = await runBlendGraph(engine, "ab")
        const native = readTexture(blendOutputTexture(engine, blId))
        expect(counts.get("blend") ?? 0).toBe(0) // no QuickJS dispatch

        // Pass 2: per-kernel revert flag routes blend back to JS.
        try {
            magerie.pipeline!.setNativeExecutorEnabled("blend", false)
            engine.updateNodeParams(blId, { benchNonce: 1 } as unknown as Partial<NodeParamsMap[NodeType]>)
            await engine.execute()
            const js = readTexture(blendOutputTexture(engine, blId))
            expect(counts.get("blend") ?? 0).toBeGreaterThan(0) // JS executor ran
            expectParity("blend", native, js, undefined, BLEND_TIE)
        } finally {
            magerie.pipeline!.setNativeExecutorEnabled("blend", true)
        }
    })

    test("single-input identity blend produces an owned texture (JS semantics preserved)", async () => {
        const engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 })
        const a = createExecNode("nx-solo-a", "noise")
        const bl = createExecNode("nx-solo-bl", "blend")
        engine.setGraph([a, bl], [connect(a.id, "out-image", bl.id, "in-a")])
        await engine.execute()

        const out = engine.getNodeOutput(bl.id, "out-image")
        expect(out?.type).toBe("image")
        if (out?.type !== "image") return
        const upstream = engine.getNodeOutput(a.id, "out-image")
        expect(upstream?.type).toBe("image")
        if (upstream?.type !== "image") return
        // Owned texture, not a pass-through of the upstream's id.
        expect(out.handle.textureId).not.toBe(upstream.handle.textureId)
        expect(magerie.gpu.hasTexture(out.handle.textureId)).toBe(true)
        // Identity blend: content matches the sole input byte-exactly.
        expectParity("identity blend", readTexture(upstream.handle.textureId), readTexture(out.handle.textureId), ["input", "output"])
    })

    test("A/B parity: Apply* filter family (invert/threshold/blur/sharpen/levels)", async () => {
        // Same contract as blend, per filter, with non-default params so
        // the param plumbing (flat-JSON scanner vs JS object access) is
        // actually exercised.
        const FILTERS: Array<{ type: string; params: Record<string, unknown> }> = [
            { type: "invert", params: { channels: "g" } },
            { type: "threshold", params: { threshold: 0.35, smooth: true, smoothness: 0.08 } },
            { type: "blur", params: { radius: 9, quality: "high" } },
            { type: "sharpen", params: { amount: 0.8, radius: 2 } },
            { type: "levels", params: { inputBlack: 0.1, inputWhite: 0.9, gamma: 1.4, outputBlack: 0.05, outputWhite: 0.95 } },
        ]
        for (const f of FILTERS) {
            expect(magerie.pipeline!.hasNativeExecutor(f.type)).toBe(true)
            const counts = new Map<string, number>()
            const engine = new NativePipelineEngine(
                { autoExecute: false, debounceMs: 0 }, countingResolver(counts))
            const src = createExecNode(`nx-f-src-${f.type}`, "noise")
            const node = createExecNode(`nx-f-${f.type}`, f.type)
            engine.setGraph([src, node], [connect(src.id, "out-image", node.id, "in-image")])
            engine.updateNodeParams(node.id, f.params as Partial<NodeParamsMap[NodeType]>)

            magerie.pipeline!.setNativeExecutorEnabled(f.type, true)
            await engine.execute()
            const out = engine.getNodeOutput(node.id, "out-image")
            if (out?.type !== "image") throw new Error(`${f.type}: native output is ${out?.type ?? "null"}`)
            const native = readTexture(out.handle.textureId)
            if ((counts.get(f.type) ?? 0) !== 0) throw new Error(`${f.type}: JS executor ran with native enabled`)

            try {
                magerie.pipeline!.setNativeExecutorEnabled(f.type, false)
                engine.updateNodeParams(node.id, { benchNonce: 1 } as unknown as Partial<NodeParamsMap[NodeType]>)
                await engine.execute()
                const jsOut = engine.getNodeOutput(node.id, "out-image")
                if (jsOut?.type !== "image") throw new Error(`${f.type}: JS output is ${jsOut?.type ?? "null"}`)
                const js = readTexture(jsOut.handle.textureId)
                if ((counts.get(f.type) ?? 0) === 0) throw new Error(`${f.type}: JS executor did not run with native disabled`)
                expectParity(f.type, native, js)
            } finally {
                magerie.pipeline!.setNativeExecutorEnabled(f.type, true)
            }
        }
    })

    test("missing both inputs settles clean, waiting for either (#1402)", async () => {
        const engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 })
        const bl = createExecNode("nx-none-bl", "blend")
        engine.setGraph([bl], [])
        await engine.execute()

        // The native twin answers as the JS definition does: empty, with the
        // inputs it waits for, and the node settles clean (no error chip).
        expect(engine.getState().nodeStates.get(bl.id)).toBe("clean")
        expect(engine.getState().errors.get(bl.id) ?? "none").toBe("none")
        expect(engine.getWaiting().get(bl.id)).toEqual(["in-a", "in-b"])
    })
})

describe("AGR P3.2: native generator executors (noise + gradient)", () => {
    // A/B parity helper: run the engine with native enabled, read the fingerprint,
    // then revert to JS and verify the fingerprint is identical.
    async function generatorParity(
        nodeType: string,
        params: Record<string, unknown>,
        getTexId: (engine: NativePipelineEngine, nodeId: string) => string
    ): Promise<void> {
        const counts = new Map<string, number>()
        const engine = new NativePipelineEngine(
            { autoExecute: false, debounceMs: 0 }, countingResolver(counts))

        const node = createExecNode(`nx-gen-${nodeType}`, nodeType)
        engine.setGraph([node], [])
        engine.updateNodeParams(node.id, params as Partial<NodeParamsMap[NodeType]>)

        magerie.pipeline!.setNativeExecutorEnabled(nodeType, true)
        await engine.execute()
        const native = readTexture(getTexId(engine, node.id))
        expect(counts.get(nodeType) ?? 0).toBe(0) // no QuickJS dispatch

        try {
            magerie.pipeline!.setNativeExecutorEnabled(nodeType, false)
            engine.updateNodeParams(node.id, { benchNonce: Date.now() } as Partial<NodeParamsMap[NodeType]>)
            await engine.execute()
            const js = readTexture(getTexId(engine, node.id))
            expect(counts.get(nodeType) ?? 0).toBeGreaterThan(0) // JS ran
            expectParity(`${nodeType} ${String(params.type ?? "default")}`, native, js)
        } finally {
            magerie.pipeline!.setNativeExecutorEnabled(nodeType, true)
        }
    }

    function generatorTexId(engine: NativePipelineEngine, nodeId: string): string {
        const out = engine.getNodeOutput(nodeId, "out-image")
        if (out?.type !== "image") throw new Error(`generator output is ${out?.type ?? "null"}, expected image`)
        return out.handle.textureId
    }

    test("A/B parity: noise default params (simplex, default scale/octaves)", async () => {
        await generatorParity("noise", {}, generatorTexId)
    })

    test("A/B parity: noise perlin + non-default scale and persistence", async () => {
        await generatorParity("noise", {
            type: "perlin", scale: 12, scaleY: 18, octaves: 3, persistence: 0.7, seed: 42,
        }, generatorTexId)
    })

    test("A/B parity: noise voronoi f2-f1 mode", async () => {
        await generatorParity("noise", {
            type: "voronoi", voronoiMode: "f2-f1", scale: 6, seed: 7,
        }, generatorTexId)
    })

    test("A/B parity: noise white noise with explicit size", async () => {
        await generatorParity("noise", {
            type: "white", width: 128, height: 128,
        }, generatorTexId)
    })

    test("A/B parity: gradient default params (linear black-to-white)", async () => {
        await generatorParity("gradient", {}, generatorTexId)
    })

    test("A/B parity: gradient radial with non-default colors and center", async () => {
        await generatorParity("gradient", {
            type: "radial",
            colors: [{ position: 0, color: "#ff4400" }, { position: 1, color: "#001188" }],
            centerX: 0.3, centerY: 0.6,
            width: 256, height: 256,
        }, generatorTexId)
    })

    test("A/B parity: gradient angular with non-zero angle", async () => {
        await generatorParity("gradient", {
            type: "angular",
            colors: [{ position: 0, color: "#220044" }, { position: 1, color: "#44ff00" }],
            angle: 45,
            width: 256, height: 256,
        }, generatorTexId)
    })
})
