// Edges: a tiling image stays tiling through the filters that read their
// neighbours (game textures, docs/design/game-textures.md section 4).
//
// The seam test drives the production path, NativePipelineEngine: Blur and
// Sharpen run their C++ executors, the others their JS executors, and the `tiles` flag
// rides the native sidecar between them. Each filter takes a Noise with Tile
// on at 256 px. Across a seamless edge, the step from the last column to the
// first (and the last row to the first) is like any step between neighbours
// inside the picture; a seam is a step several times larger. The same graph
// on Clamp has to show the seam, so the measure is known to see one.

import { describe, test, expect, describeIf, readTexture } from "./framework"
import { isGPUAvailable, NativePipelineEngine } from "../src/pipeline"
import type { ExecutableNode } from "../src/pipeline"
import type { Connection } from "../src/graph-model"
import { getNodeRegistry, resolveEdges, mixTiles } from "../src/nodes"
import { markTiles, edgeIndex } from "../src/nodes/_edges"
import { defineFilterKernel } from "../src/nodes/_kernel"
import { GAUSSIAN_KERNEL, gaussianBlurCPU } from "../src/nodes/_gaussianBlur"
import { chamferDistanceCPU } from "../src/nodes/_jfaDistance"
import { patternTiles } from "../src/nodes/generators/pattern/definition"
import { encodeNodeOutputToNative, translateNativeOutputToNodeOutput } from "../src/pipeline/nativeOutputCodec"
import { buildGroundGrass } from "../src/fixtures/ground-grass"
import type { ImageHandle } from "../src/pipeline"

const N = 256

function node(id: string, type: string, params: Record<string, unknown>): ExecutableNode {
    const def = getNodeRegistry().get(type)!
    return {
        id, type, x: 0, y: 0, label: id,
        inputs: def.ports.inputs.map(p => ({ id: `${id}-${p.id}`, name: p.name, type: p.type })),
        outputs: def.ports.outputs.map(p => ({ id: `${id}-${p.id}`, name: p.name, type: p.type })),
        params: { ...(def.getDefaultParams() as Record<string, unknown>), ...params },
    } as unknown as ExecutableNode
}

function wire(from: string, fromPort: string, to: string, toPort: string): Connection {
    return { id: `${from}->${to}:${toPort}`, fromNodeId: from, fromPortId: `${from}-${fromPort}`, toNodeId: to, toPortId: `${to}-${toPort}` }
}

function noise(id: string, seed: number, tile = true, extra: Record<string, unknown> = {}): ExecutableNode {
    return node(id, "noise", { type: "perlin", scale: 6, octaves: 4, seed, tile, width: N, height: N, ...extra })
}

/** The neighbour filters with Edges, each fed tiling noise `a` (and `b`);
 *  `port` is the output measured (default out-image); `noise` overrides the
 *  inputs' Noise params. */
const FILTERS: Array<{
    name: string; type: string; params: Record<string, unknown>; wires: Array<[string, string]>
    port?: string; noise?: Record<string, unknown>
}> = [
    { name: "Blur", type: "blur", params: { radius: 8 }, wires: [["a", "in-image"]] },
    { name: "Normal Map", type: "normalMap", params: { strength: 6, smoothRadius: 4 }, wires: [["a", "in-image"]] },
    { name: "Slope Blur", type: "slopeBlur", params: { intensity: 12, samples: 16 }, wires: [["a", "in-image"], ["b", "in-slope"]] },
    { name: "Warp", type: "warp", params: { strength: 24 }, wires: [["a", "in-image"], ["b", "in-displacement"]] },
    // Slice 2: the rest of the filters that read their neighbours.
    { name: "Ambient Occlusion", type: "ambientOcclusion", params: { radius: 16, intensity: 2 }, wires: [["a", "in-image"]] },
    { name: "Curvature", type: "curvature", params: { intensity: 10 }, wires: [["a", "in-image"]] },
    { name: "Directional Warp", type: "directionalWarp", params: { angle: 30, intensity: 24 }, wires: [["a", "in-image"], ["b", "in-intensity"]] },
    { name: "Non-Uniform Blur", type: "nonUniformBlur", params: { maxRadius: 12 }, wires: [["a", "in-image"], ["b", "in-map"]] },
    // One octave: on four, the interior steps of a Sobel are as large as the
    // halved gradient a clamped edge column shows, and the control sees 1.5.
    { name: "Edge Detect", type: "edgeDetect", params: { method: "sobel" }, wires: [["a", "in-image"]], noise: { octaves: 1 } },
    { name: "Sharpen", type: "sharpen", params: { amount: 2, radius: 6 }, wires: [["a", "in-image"]] },
    { name: "Distance", type: "distance", params: { threshold: 0.5, maxDistance: 24 }, wires: [["a", "in-image"]] },
    { name: "Bevel", type: "bevel", params: { distance: 24, smoothing: 2 }, wires: [["a", "in-image"]] },
    { name: "Bevel (normal)", type: "bevel", params: { distance: 24 }, wires: [["a", "in-image"]], port: "out-normal" },
]

interface Seam {
    /** Step across the edge over the mean step between interior neighbours,
     *  the worse of the two axes. ~1 seamless; a seam is several. */
    ratio: number
    tiles: boolean | undefined
    data: Uint8Array
}

/** Sum of RGB at (x, y). */
function px(d: Uint8Array, x: number, y: number): number {
    const i = (y * N + x) * 4
    return d[i] + d[i + 1] + d[i + 2]
}

/**
 * How the picture behaves across its edge, against how it behaves inside: the
 * first difference (a step: a blur that stops at the edge) and the second (a
 * kink: a Sobel whose edge column flattens), each as the mean at the seam
 * over the mean between interior neighbours, both axes; the worst of the four.
 * Wrapped round, the seam is just another pair of neighbours.
 */
function seamOf(d: Uint8Array): number {
    // Column (or row) `i` of the picture, wrapped, at line k.
    const at = (axis: 0 | 1, i: number, k: number) => {
        const j = ((i % N) + N) % N
        return axis === 0 ? px(d, j, k) : px(d, k, j)
    }
    let worst = 0
    for (const axis of [0, 1] as const) {
        let s1 = 0, s2 = 0, in1 = 0, in2 = 0, n1 = 0, n2 = 0
        for (let k = 0; k < N; k++) {
            s1 += Math.abs(at(axis, 0, k) - at(axis, -1, k))
            s2 += Math.abs(at(axis, -2, k) - 2 * at(axis, -1, k) + at(axis, 0, k))
                + Math.abs(at(axis, -1, k) - 2 * at(axis, 0, k) + at(axis, 1, k))
            for (let j = 8; j < N - 8; j++) {
                in1 += Math.abs(at(axis, j + 1, k) - at(axis, j, k)); n1++
                in2 += Math.abs(at(axis, j - 1, k) - 2 * at(axis, j, k) + at(axis, j + 1, k)); n2 += 0.5
            }
        }
        worst = Math.max(worst, (s1 / N) / Math.max(in1 / n1, 1e-6), (s2 / N) / Math.max(in2 / n2, 1e-6))
    }
    return worst
}

async function runFilter(f: typeof FILTERS[number], edges: string, tile = true): Promise<Seam> {
    const engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 })
    try {
        engine.setGraph(
            [noise("a", 3, tile, f.noise), noise("b", 17, tile, f.noise), node("f", f.type, { ...f.params, edges })],
            f.wires.map(([from, port]) => wire(from, "out-image", "f", port)),
        )
        await engine.execute()
        const out = engine.getNodeOutput("f", f.port ?? "out-image")
        if (!out || out.type !== "image" || !out.handle.isGPU) throw new Error(`${f.name}: no GPU image (${out?.type})`)
        const data = readTexture(out.handle.textureId).data
        return { ratio: seamOf(data), tiles: out.handle.tiles, data }
    } finally {
        engine.dispose()
    }
}

/** Mean |a - b| (RGB sum) over the given columns and the same rows. */
function lineDiff(a: Uint8Array, b: Uint8Array, lines: number[]): number {
    let sum = 0, n = 0
    for (const j of lines) {
        for (let k = 0; k < N; k++) {
            sum += Math.abs(px(a, j, k) - px(b, j, k)) + Math.abs(px(a, k, j) - px(b, k, j))
            n += 2
        }
    }
    return sum / n
}

/** Seamless: the step across the edge is within 1.5x of an interior step. */
const SEAMLESS = 1.5
/** What a clamped edge on the same picture measures at least (Normal Map,
 *  the mildest, measures 2.7 on the Mac). */
const SEAM = 2.0

describeIf(isGPUAvailable(), "Edges: a tiling image stays tiling (seam test, 256 px)", () => {
    test("the tiling Noise itself is seamless (control)", async () => {
        const engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 })
        try {
            engine.setGraph([noise("a", 3)], [])
            await engine.execute()
            const out = engine.getNodeOutput("a", "out-image")
            if (!out || out.type !== "image" || !out.handle.isGPU) throw new Error("no noise output")
            const ratio = seamOf(readTexture(out.handle.textureId).data)
            expect(ratio).toBeLessThan(SEAMLESS)
            // The native executor says so in its sidecar.
            expect(out.handle.tiles).toBe(true)
        } finally {
            engine.dispose()
        }
    })

    for (const f of FILTERS) {
        test(`${f.name}: Auto on a tiling input wraps; Clamp shows the seam`, async () => {
            const auto = await runFilter(f, "auto")
            const clamp = await runFilter(f, "clamp")
            console.log(`[edges-seam] ${f.name}: auto ${auto.ratio.toFixed(2)}, clamp ${clamp.ratio.toFixed(2)}`)
            // Red without the fix: Clamp is what every one of these did.
            expect(clamp.ratio).toBeGreaterThan(SEAM)
            expect(auto.ratio).toBeLessThan(SEAMLESS)
            expect(auto.tiles).toBe(true)
            expect(clamp.tiles).toBe(undefined)
        })

        test(`${f.name}: Wrap forces it on an input that does not say it tiles`, async () => {
            // A Noise with Tile off: Auto clamps, Wrap reads round the edge
            // anyway. Not a seam measure (this picture has a real seam, which
            // a derivative filter wrapped round amplifies): the two differ at
            // the edge and agree in the middle.
            const auto = await runFilter(f, "auto", false)
            const wrap = await runFilter(f, "wrap", false)
            expect(auto.tiles).toBe(undefined)
            expect(wrap.tiles).toBe(true)
            const edge = lineDiff(auto.data, wrap.data, [0, N - 1])
            const middle = lineDiff(auto.data, wrap.data, [N / 2 - 1, N / 2])
            expect(edge).toBeGreaterThan(1)
            expect(middle).toBeLessThan(edge / 4)
        })
    }
})

describeIf(isGPUAvailable(), "Edges: the tiles flag through a graph", () => {
    async function tilesAt(nodes: ExecutableNode[], conns: Connection[], id: string): Promise<boolean | undefined> {
        const engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 })
        try {
            engine.setGraph(nodes, conns)
            await engine.execute()
            const out = engine.getNodeOutput(id, "out-image")
            if (!out || out.type !== "image") throw new Error(`no image on ${id}: ${out?.type}`)
            return out.handle.tiles
        } finally {
            engine.dispose()
        }
    }

    test("pointwise nodes pass it on: native Levels, JS Gradient Map, native Blend", async () => {
        const tiles = await tilesAt([
            noise("a", 3), noise("b", 5),
            node("lv", "levels", { gamma: 1.4 }),
            node("gm", "gradientMap", {}),
            node("bl", "blend", { mode: "multiply", opacity: 1 }),
            node("nm", "normalMap", {}),
        ], [
            wire("a", "out-image", "lv", "in-image"),
            wire("lv", "out-image", "gm", "in-image"),
            wire("gm", "out-image", "bl", "in-a"),
            wire("b", "out-image", "bl", "in-b"),
            wire("bl", "out-image", "nm", "in-image"),
        ], "nm")
        expect(tiles).toBe(true)
    })

    test("a mix tiles only when every input does", async () => {
        expect(await tilesAt([noise("a", 3), noise("b", 5, false), node("bl", "blend", {})],
            [wire("a", "out-image", "bl", "in-a"), wire("b", "out-image", "bl", "in-b")], "bl")).toBe(undefined)
        expect(await tilesAt([noise("a", 3, false), noise("b", 5), node("gm", "channelMerge", {})],
            [wire("a", "out-image", "gm", "in-r"), wire("b", "out-image", "gm", "in-g")], "gm")).toBe(undefined)
        expect(await tilesAt([noise("a", 3), noise("b", 5), node("gm", "channelMerge", {})],
            [wire("a", "out-image", "gm", "in-r"), wire("b", "out-image", "gm", "in-g")], "gm")).toBe(true)
    })

    test("native Sharpen on Auto passes it on; Clamp drops it", async () => {
        expect(await tilesAt([noise("a", 3), node("sh", "sharpen", {})],
            [wire("a", "out-image", "sh", "in-image")], "sh")).toBe(true)
        expect(await tilesAt([noise("a", 3), node("sh", "sharpen", { edges: "clamp" })],
            [wire("a", "out-image", "sh", "in-image")], "sh")).toBe(undefined)
    })

    // Friction item 4 (the placeholder ground set, 8 Nov): a Solid Color is
    // 1024 px by default, and before it said it tiles, blending one in made
    // the mix "not tiling", so every Auto filter after it clamped, silently.
    test("a Solid Color blended into a tiling graph keeps Auto wrapping downstream", async () => {
        const engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 })
        try {
            const graph = (edges: string) => engine.setGraph([
                noise("a", 3), node("sc", "solidColor", { color: "#c08040" }),
                node("bl", "blend", { mode: "overlay", opacity: 0.6 }),
                node("f", "blur", { radius: 8, edges }),
            ], [
                wire("a", "out-image", "bl", "in-a"), wire("sc", "out-image", "bl", "in-b"),
                wire("bl", "out-image", "f", "in-image"),
            ])
            const measure = async (edges: string) => {
                graph(edges)
                await engine.execute()
                const sc = engine.getNodeOutput("sc", "out-image")
                const out = engine.getNodeOutput("f", "out-image")
                if (!sc || sc.type !== "image" || !out || out.type !== "image" || !out.handle.isGPU) throw new Error("no output")
                expect(sc.handle.tiles).toBe(true)
                expect(`${out.handle.width}x${out.handle.height}`).toBe(`${N}x${N}`)
                return { tiles: out.handle.tiles, ratio: seamOf(readTexture(out.handle.textureId).data) }
            }
            const auto = await measure("auto")
            const clamp = await measure("clamp")
            console.log(`[edges-seam] Solid Color blend then Blur: auto ${auto.ratio.toFixed(2)}, clamp ${clamp.ratio.toFixed(2)}`)
            expect(auto.tiles).toBe(true)
            expect(auto.ratio).toBeLessThan(SEAMLESS)
            expect(clamp.ratio).toBeGreaterThan(SEAM)
        } finally {
            engine.dispose()
        }
    })

    test("Tile's output tiles, except Mirror on an odd count of a non-tiling input", async () => {
        const tile = (p: Record<string, unknown>, tiles: boolean) => tilesAt([noise("a", 3, tiles), node("t", "tile", p)],
            [wire("a", "out-image", "t", "in-image")], "t")
        expect(await tile({ repeatX: 3, repeatY: 3 }, false)).toBe(true)
        expect(await tile({ repeatX: 2, repeatY: 4, mirror: true }, false)).toBe(true)
        expect(await tile({ repeatX: 3, repeatY: 2, mirror: true }, false)).toBe(undefined)
        expect(await tile({ repeatX: 3, repeatY: 3, mirror: true }, true)).toBe(true)
    })

    test("Resize keeps it, and a bilinear upscale of a tiling image reads round the edge", async () => {
        const engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 })
        try {
            const up = (tiles: boolean) => {
                engine.setGraph([
                    node("a", "noise", { type: "perlin", scale: 6, octaves: 4, seed: 3, tile: tiles, width: N / 2, height: N / 2 }),
                    node("r", "resize", { mode: "pixels", width: N, lockAspect: true, filter: "bilinear" }),
                ], [wire("a", "out-image", "r", "in-image")])
            }
            up(true)
            await engine.execute()
            const out = engine.getNodeOutput("r", "out-image")
            if (!out || out.type !== "image" || !out.handle.isGPU) throw new Error("no resize output")
            expect(out.handle.tiles).toBe(true)
            const ratio = seamOf(readTexture(out.handle.textureId).data)
            console.log(`[edges-seam] Resize x2 bilinear: ${ratio.toFixed(2)}`)
            expect(ratio).toBeLessThan(SEAMLESS)
            up(false)
            await engine.execute()
            const plain = engine.getNodeOutput("r", "out-image")
            expect(plain?.type === "image" && plain.handle.tiles).toBe(undefined)
        } finally {
            engine.dispose()
        }
        expect(await tilesAt([noise("a", 3), node("r", "resize", { mode: "percentage", percentage: 50, filter: "nearest" })],
            [wire("a", "out-image", "r", "in-image")], "r")).toBe(true)
    })

    test("a neighbour filter without Edges drops it (Flood Fill)", async () => {
        expect(await tilesAt([noise("a", 3), node("ff", "floodFill", {})],
            [wire("a", "out-image", "ff", "in-image")], "ff")).toBe(undefined)
    })

    test("Pattern says it tiles when its cells come out whole", async () => {
        const pat = (p: Record<string, unknown>) => tilesAt([node("p", "pattern", { width: 64, height: 64, ...p })], [], "p")
        expect(await pat({ type: "dots", scale: 8 })).toBe(true)
        expect(await pat({ type: "dots", scale: 7.5 })).toBe(undefined)
        expect(await pat({ type: "checkerboard", scale: 8 })).toBe(true)
        expect(await pat({ type: "checkerboard", scale: 7 })).toBe(undefined)
    })

    test("the ground-grass fixture bakes a tiling picture", async () => {
        const doc = buildGroundGrass()
        const engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 })
        try {
            const nodes = doc.nodes.map(n => node(n.id, n.type, n.params as Record<string, unknown>))
            const conns = doc.connections.map(c => wire(c.fromNodeId, c.fromPortId.replace(`${c.fromNodeId}-`, ""), c.toNodeId, c.toPortId.replace(`${c.toNodeId}-`, "")))
            engine.setGraph(nodes, conns)
            await engine.execute()
            const bake = doc.nodes.find(n => n.type === "materialPreview")!
            const out = engine.getNodeOutput(bake.id, "out-image")
            if (!out || out.type !== "image" || !out.handle.isGPU) throw new Error(`no bake output: ${out?.type}`)
            expect(`${out.handle.width}x${out.handle.height}`).toBe(`${N}x${N}`)
            expect(out.handle.tiles).toBe(true)
            const ratio = seamOf(readTexture(out.handle.textureId).data)
            console.log(`[edges-seam] ground-grass bake: ${ratio.toFixed(2)}`)
            expect(ratio).toBeLessThan(SEAMLESS)
        } finally {
            engine.dispose()
        }
    })
})

describe("Edges: the rule and its plumbing", () => {
    const h = (w: number, hh: number, tiles?: boolean): ImageHandle =>
        markTiles({ id: "x", width: w, height: hh, refCount: 1, isGPU: true, textureId: "t" }, tiles === true)

    test("resolveEdges: Auto follows the input, Clamp and Wrap decide", () => {
        expect(resolveEdges("auto", h(4, 4, true))).toBe(true)
        expect(resolveEdges(undefined, h(4, 4, true))).toBe(true)
        expect(resolveEdges("auto", h(4, 4))).toBe(false)
        expect(resolveEdges("clamp", h(4, 4, true))).toBe(false)
        expect(resolveEdges("wrap", h(4, 4))).toBe(true)
        expect(resolveEdges("auto", null)).toBe(false)
    })

    test("mixTiles: every sized input must tile; a 1x1 constant does not count", () => {
        expect(mixTiles([h(4, 4, true), h(1, 1)])).toBe(true)
        expect(mixTiles([h(4, 4, true), h(4, 4)])).toBe(false)
        expect(mixTiles([h(1, 1)])).toBe(false)
        expect(mixTiles([])).toBe(false)
    })

    test("edgeIndex wraps negatives and overshoot", () => {
        expect([edgeIndex(-1, 8, true), edgeIndex(-9, 8, true), edgeIndex(8, 8, true), edgeIndex(17, 8, true)]).toEqual([7, 7, 0, 1])
        expect([edgeIndex(-1, 8, false), edgeIndex(9, 8, false)]).toEqual([0, 7])
    })

    test("patternTiles", () => {
        expect(patternTiles("stripes", 4, 0)).toBe(true)
        expect(patternTiles("stripes", 4, 90)).toBe(true)
        expect(patternTiles("stripes", 4, 30)).toBe(false)
        expect(patternTiles("grid", 3, 45)).toBe(true)
    })

    test("the sidecar carries tiles, for an image and a material's channels", () => {
        const img = encodeNodeOutputToNative({ portId: "out-image", output: { type: "image", handle: h(8, 8, true) } })[0]
        expect(img.valueJson).toBe(`{"width":8,"height":8,"tiles":true}`)
        const back = translateNativeOutputToNodeOutput(img, "image")
        expect(back.type === "image" && back.handle.tiles).toBe(true)
        const plain = encodeNodeOutputToNative({ portId: "out-image", output: { type: "image", handle: h(8, 8) } })[0]
        expect(plain.valueJson).toBe(`{"width":8,"height":8}`)
        const mat = encodeNodeOutputToNative({ portId: "out-material", output: { type: "material", albedo: h(8, 8, true), normal: h(8, 8) } })[0]
        const m = translateNativeOutputToNodeOutput(mat, "material")
        expect(m.type === "material" && m.albedo.tiles === true && m.normal?.tiles === undefined).toBe(true)
    })

    test("an edges kernel emits a wrap variant through s1; others are unchanged", () => {
        expect(GAUSSIAN_KERNEL.wrap?.msl.includes("sampler repeatSampler [[sampler(1)]]")).toBe(true)
        expect(GAUSSIAN_KERNEL.wrap?.hlsl.includes("SamplerState        repeatSampler : register(s1);")).toBe(true)
        expect(GAUSSIAN_KERNEL.msl.includes("repeatSampler")).toBe(false)
        expect(GAUSSIAN_KERNEL.msl.includes("#define EDGE_WRAP 0")).toBe(true)
        const plain = defineFilterKernel({ name: "p", body: "WRITE_OUTPUT(READ_INPUT(gid));" })
        expect(plain.wrap).toBe(undefined)
        expect(plain.msl.includes("EDGE_")).toBe(false)
        expect(() => plain.forPlatform(true)).toThrow()
    })

    test("chamferDistanceCPU wraps: a seed at column 0 is one step from the last column", () => {
        const row = () => Float32Array.from({ length: 8 }, (_, i) => i === 0 ? 0 : Infinity)
        const clamped = row(), wrapped = row()
        chamferDistanceCPU(clamped, 8, 1, false)
        chamferDistanceCPU(wrapped, 8, 1, true)
        expect(Array.from(clamped)).toEqual([0, 1, 2, 3, 4, 5, 6, 7])
        expect(Array.from(wrapped)).toEqual([0, 1, 2, 3, 4, 3, 2, 1])
    })

    test("gaussianBlurCPU wraps: a dot at column 0 bleeds into the last column", () => {
        const w = 8, hh = 1
        const d = new Uint8Array(w * hh * 4)
        d[0] = 255; d[3] = 255
        expect(gaussianBlurCPU(d, w, hh, 2, false)[(w - 1) * 4]).toBe(0)
        expect(gaussianBlurCPU(d, w, hh, 2, true)[(w - 1) * 4]).toBeGreaterThan(0)
    })
})
