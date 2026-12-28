// The Image Exporter's Alpha input: a game texture keeps a height in the
// file's alpha, and its colour has to stay exact where the height is 0. The
// pipeline stores premultiplied colour, so Alpha Merge cannot keep colour at
// alpha 0 (export-straight-alpha.test.tsx pins what it can). The Exporter's
// Alpha input packs at export time instead: RGB from the Image, A from the
// Alpha input's luma, into a straight texture that gpu.exportTexture(...,
// straight) writes as it is.
//
// Production path: NativePipelineEngine runs Solid Color + Gradient into an
// Image Exporter, and the real useImageExport hook presses Export (its
// handleExportFromNode, what the node's button calls) against the engine's
// outputs. The PNG is decoded in JS: what a game engine reads.

import React, { useEffect } from "react"
import { describe, describeIf, test, expect, mountTestHarness, stubNative, Pixels } from "./framework"
import { isGPUAvailable, NativePipelineEngine } from "../src/pipeline"
import type { ExecutableNode } from "../src/pipeline"
import type { Connection } from "../src/graph-model"
import type { Graph, NodeGraphAction } from "../src/node-graph"
import { getNodeRegistry, MATERIAL_ALPHA_REFUSAL, alphaExportNote } from "../src/nodes"
import { exportNode } from "../src/nodes/io/export"
import { useImageExport, confirmExportPath } from "../src/app"
import type { UseImageExportResult } from "../src/app"
import { decodePngRGBA, createMockContext } from "./test-helpers"
import { gpu } from "./test-helpers/kernelParity"

const W = 256
const H = 4
const COLOUR = [192, 128, 64]   // #c08040
// Black to 30%, then up to white: about a third of the alpha is 0.
const HEIGHT_STOPS = [
    { position: 0, color: "#000000" },
    { position: 0.3, color: "#000000" },
    { position: 1, color: "#ffffff" },
]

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

function tempPath(tag: string, ext: string): string {
    const path = magerie.fs.join(magerie.fs.tempDir, `magerie-export-alpha-${tag}.${ext}`)
    if (magerie.fs.exists(path)) magerie.fs.delete(path)
    return path
}

function readPng(path: string): Pixels {
    const read = magerie.fs.readFileBuffer(path)
    if (!read.ok) throw new Error(`read ${path}: ${read.error.message}`)
    const png = decodePngRGBA(new Uint8Array(read.value))
    return new Pixels(png.width, png.height, png.data, path)
}

function readBytes(path: string): Uint8Array {
    const read = magerie.fs.readFileBuffer(path)
    if (!read.ok) throw new Error(`read ${path}: ${read.error.message}`)
    return new Uint8Array(read.value)
}

interface Board {
    engine: NativePipelineEngine
    exportTex: string
    graph: Graph
}

/** Solid Color -> Image, Gradient (alphaW x H) -> Alpha, both into one Image
 *  Exporter, run on the engine. `translucentImage`: the Image is Alpha Merge's
 *  float output instead, the colour over a plain 0..1 ramp of its own alpha. */
async function runBoard(opts: { format: string; path: string; alphaW?: number; translucentImage?: boolean }): Promise<Board> {
    const engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 })
    const exportParams = { format: opts.format, quality: 100, filePath: opts.path, status: "" }
    const nodes = [
        node("rgb", "solidColor", { color: "#c08040", width: W, height: H }),
        node("ramp", "gradient", { type: "linear", angle: 0, colors: HEIGHT_STOPS, width: opts.alphaW ?? W, height: H }),
        node("ex", "export", exportParams),
    ]
    const connections = [
        wire("rgb", "out-image", "ex", "in-image"),
        wire("ramp", "out-image", "ex", "in-alpha"),
    ]
    if (opts.translucentImage) {
        nodes.push(
            node("own", "gradient", { type: "linear", angle: 0, width: W, height: H }),
            node("am", "alphaMerge", { alphaChannel: "luma" }),
        )
        connections[0] = wire("am", "out-image", "ex", "in-image")
        connections.push(wire("rgb", "out-image", "am", "in-rgb"), wire("own", "out-image", "am", "in-alpha"))
    }
    engine.setGraph(nodes, connections)
    // The person's own earlier pick (export-path-confirm.test.tsx).
    confirmExportPath({ documentPath: null, nodeId: "ex" }, opts.path)
    let exportTex: string | undefined
    engine.on("nodeComplete", (r: { nodeId: string; outputs: Array<{ output: { type: string; handle?: { textureId: string } } }> }) => {
        if (r.nodeId === "ex") exportTex = r.outputs.find(o => o.output.type === "image")?.output.handle?.textureId
    })
    await engine.execute()
    if (!exportTex) throw new Error("no export output")
    const graph = {
        nodes: [{ id: "ex", type: "export", x: 0, y: 0, params: exportParams }],
        connections,
    } as unknown as Graph
    return { engine, exportTex, graph }
}

interface Press {
    actions: NodeGraphAction[]
    alerts: string[]
}

/** The real hook, mounted, pressing Export on node "ex": it reads the wired
 *  outputs from `board.engine`. */
function pressExport(board: Board): Press {
    const actions: NodeGraphAction[] = []
    const alerts: string[] = []
    stubNative(magerie.dialog, "showAlert", ((o: { message: string }) => { alerts.push(o.message) }) as typeof magerie.dialog.showAlert)
    let hook: UseImageExportResult | null = null
    function Harness() {
        const result = useImageExport({
            documentName: "test",
            graphRef: { current: board.graph },
            dispatchGraphActionRef: { current: (a: NodeGraphAction) => { actions.push(a) } },
            getNodeOutput: (id, port) => board.engine.getNodeOutput(id, port),
            documentPathRef: { current: null },
            pipeline: board.engine,
        })
        useEffect(() => { hook = result })
        return null
    }
    mountTestHarness(<Harness />)
    if (!hook) throw new Error("hook not mounted")
    ;(hook as UseImageExportResult).handleExportFromNode("ex")
    return { actions, alerts }
}

function statusWrites(press: Press): string[] {
    return press.actions
        .filter((a): a is Extract<NodeGraphAction, { type: "paramChange" }> => a.type === "paramChange")
        .filter(a => a.paramKey === "status")
        .map(a => String(a.value))
}

/** Expected alpha at column x of the height ramp, 0..255. */
function rampAlpha(x: number, width: number): number {
    const t = (x + 0.5) / width
    return Math.round(255 * Math.max(0, (t - 0.3) / 0.7))
}

describeIf(isGPUAvailable(), "Image Exporter Alpha input: colour exact at every alpha, 0 included", () => {
    test("a height in alpha: every pixel keeps the colour, the alpha is the ramp", async () => {
        const path = tempPath("height", "png")
        const board = await runBoard({ format: "png", path })
        try {
            const press = pressExport(board)
            expect(press.alerts).toEqual([])
            const file = readPng(path)
            expect(`${file.width}x${file.height}`).toBe(`${W}x${H}`)
            let zero = 0, worstColour = 0, worstAlpha = 0
            for (let y = 0; y < H; y++) {
                for (let x = 0; x < W; x++) {
                    const px = file.at(x, y)
                    if (px.a === 0) zero++
                    worstColour = Math.max(worstColour,
                        Math.abs(px.r - COLOUR[0]), Math.abs(px.g - COLOUR[1]), Math.abs(px.b - COLOUR[2]))
                    worstAlpha = Math.max(worstAlpha, Math.abs(px.a - rampAlpha(x, W)))
                }
            }
            console.log(`[export-alpha] alpha 0: ${zero} px, worst colour ${worstColour}, worst alpha ${worstAlpha}`)
            // Liveness: a third of the file is alpha 0, and the ramp reaches the top.
            expect(zero).toBeGreaterThan(W * H * 0.25)
            expect(file.at(W - 1, 0).a).toBeGreaterThan(250)
            expect(worstColour).toBe(0)
            expect(worstAlpha).toBeLessThan(3)
            expect(statusWrites(press)).toEqual(["Alpha from the Alpha input."])
        } finally {
            board.engine.dispose()
        }
    })

    // The Export node keeps an owned copy of its Image (a blend), and the press
    // packs from that copy. D2D's blend once wrote 8-bit levels into a 16F
    // target, so a translucent float Image lost its colour at low alpha there
    // (export-straight-alpha's Windows red); Metal keeps the float.
    test("a translucent float Image keeps its colour through the Export node's copy", async () => {
        const path = tempPath("translucent", "png")
        const board = await runBoard({ format: "png", path, translucentImage: true })
        try {
            // Liveness: the copy the press reads is float and translucent at the left.
            const own = gpu().readbackTextureFloat(board.exportTex)
            if (!own) throw new Error("no float readback of the Export node's copy")
            const ownAlpha = own.data[10 * 4 + 3]
            expect(ownAlpha).toBeGreaterThan(0)
            expect(ownAlpha).toBeLessThan(32 / 255)
            const press = pressExport(board)
            expect(press.alerts).toEqual([])
            const file = readPng(path)
            expect(`${file.width}x${file.height}`).toBe(`${W}x${H}`)
            // Columns 0 and 1: the Image's own alpha is 0 or one level there.
            let worstColour = 0, worstAlpha = 0, low = 0
            for (let y = 0; y < H; y++) {
                for (let x = 2; x < W; x++) {
                    const px = file.at(x, y)
                    if (x < 32) low++
                    worstColour = Math.max(worstColour,
                        Math.abs(px.r - COLOUR[0]), Math.abs(px.g - COLOUR[1]), Math.abs(px.b - COLOUR[2]))
                    worstAlpha = Math.max(worstAlpha, Math.abs(px.a - rampAlpha(x, W)))
                }
            }
            console.log(`[export-alpha] translucent Image: worst colour ${worstColour} (${low} px under its own alpha 32), worst alpha ${worstAlpha}`)
            expect(low).toBeGreaterThan(100)
            expect(worstColour).toBeLessThan(2)
            expect(worstAlpha).toBeLessThan(3)
        } finally {
            board.engine.dispose()
        }
    })

    test("an Alpha input of another size is resampled to the Image's, and the node says so", async () => {
        const path = tempPath("resample", "png")
        const board = await runBoard({ format: "png", path, alphaW: 64 })
        try {
            const press = pressExport(board)
            expect(press.alerts).toEqual([])
            const file = readPng(path)
            expect(`${file.width}x${file.height}`).toBe(`${W}x${H}`)
            let worstColour = 0, worstAlpha = 0
            for (let x = 0; x < W; x++) {
                const px = file.at(x, 1)
                worstColour = Math.max(worstColour,
                    Math.abs(px.r - COLOUR[0]), Math.abs(px.g - COLOUR[1]), Math.abs(px.b - COLOUR[2]))
                // Bilinear from 64 columns: within a few levels of the full-size ramp.
                worstAlpha = Math.max(worstAlpha, Math.abs(px.a - rampAlpha(x, W)))
            }
            console.log(`[export-alpha] resampled: worst colour ${worstColour}, worst alpha ${worstAlpha}`)
            expect(file.at(10, 1).a).toBe(0)
            expect(file.at(W - 1, 1).a).toBeGreaterThan(245)
            expect(worstColour).toBe(0)
            expect(worstAlpha).toBeLessThan(6)
            expect(statusWrites(press)).toEqual(["Alpha resampled from 64×4 to 256×4, the Image's size."])
        } finally {
            board.engine.dispose()
        }
    })

    test("JPEG ignores the Alpha input: the same bytes as the Image alone, and the node says so", async () => {
        const path = tempPath("jpeg", "jpg")
        const board = await runBoard({ format: "jpeg", path })
        try {
            const press = pressExport(board)
            expect(press.alerts).toEqual([])
            const plain = tempPath("jpeg-plain", "jpg")
            expect(gpu().exportTexture(board.exportTex, plain, "jpeg", 100)).toBe(true)
            const a = readBytes(path), b = readBytes(plain)
            expect(a.length).toBeGreaterThan(100)
            expect(a.length).toBe(b.length)
            let same = true
            for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) { same = false; break }
            expect(same).toBe(true)
            expect(statusWrites(press)).toEqual(["JPEG has no alpha: the Alpha input is ignored."])
        } finally {
            board.engine.dispose()
        }
    })

    test("a Material with the Alpha input wired is refused: no preview, and an alert at the press", async () => {
        const engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 })
        try {
            const path = tempPath("material", "png")
            const exportParams = { format: "png", quality: 100, filePath: path, status: "" }
            const connections = [
                wire("rgb", "out-image", "mat", "in-albedo"),
                wire("mat", "out-material", "ex", "in-material"),
                wire("ramp", "out-image", "ex", "in-alpha"),
            ]
            engine.setGraph([
                node("rgb", "solidColor", { color: "#c08040", width: W, height: H }),
                node("mat", "material", {}),
                node("ramp", "gradient", { type: "linear", angle: 0, width: W, height: H }),
                node("ex", "export", exportParams),
            ], connections)
            const outputs = new Map<string, Array<{ output: { type: string; message?: string; albedo?: { textureId: string } } }>>()
            engine.on("nodeComplete", (r: { nodeId: string; outputs: Array<{ output: { type: string; message?: string } }> }) => {
                outputs.set(r.nodeId, r.outputs)
            })
            await engine.execute()
            const material = outputs.get("mat")?.find(o => o.output.type === "material")?.output
            const albedo = material?.albedo?.textureId
            expect(typeof albedo).toBe("string")
            // The executor's own output is the refusal, so the node shows no
            // preview (a sink's error output stops before nodeComplete, so it
            // is asked directly).
            const ramp = engine.getNodeOutput("ramp", "out-image")
            const refused = await exportNode.execute(exportParams as never, createMockContext({
                gpu: undefined,
                getInput: (port: string) => port === "in-material" ? material as never : port === "in-alpha" ? ramp : null,
            }))
            expect(refused.map(o => o.output.type === "error" ? o.output.message : o.output.type)).toEqual([MATERIAL_ALPHA_REFUSAL])
            const graph = {
                nodes: [{ id: "ex", type: "export", x: 0, y: 0, params: exportParams }],
                connections,
            } as unknown as Graph
            const press = pressExport({ engine, exportTex: "", graph })
            expect(press.alerts).toEqual([MATERIAL_ALPHA_REFUSAL])
            expect(magerie.fs.exists(path)).toBe(false)
            expect(magerie.fs.exists(path.replace(".png", "_basecolor.png"))).toBe(false)
        } finally {
            engine.dispose()
        }
    })
})

describeIf(isGPUAvailable(), "gpu.exportTexture straight flag", () => {
    test("an 8-bit straight texture is written as its bytes, colour kept at alpha 0", () => {
        // Colour under alpha 0, 1, 128, 255: straight, so nothing divides it.
        const bytes = new Uint8Array([
            200, 100, 50, 0,   200, 100, 50, 1,   200, 100, 50, 128,   200, 100, 50, 255,
        ])
        const tex = gpu().createTextureFromRGBA(bytes, 4, 1)
        try {
            const straightPath = tempPath("straight8", "png")
            expect(gpu().exportTexture(tex, straightPath, "png", 100, true)).toBe(true)
            const file = readPng(straightPath)
            const got = Array.from({ length: 4 }, (_, x) => { const p = file.at(x, 0); return [p.r, p.g, p.b, p.a] })
            expect(got).toEqual([[200, 100, 50, 0], [200, 100, 50, 1], [200, 100, 50, 128], [200, 100, 50, 255]])
            // Control: the same bytes as premultiplied lose the colour at alpha 0.
            const premulPath = tempPath("premul8", "png")
            expect(gpu().exportTexture(tex, premulPath, "png", 100)).toBe(true)
            const p0 = readPng(premulPath).at(0, 0)
            expect([p0.r, p0.g, p0.b, p0.a]).toEqual([0, 0, 0, 0])
        } finally {
            gpu().releaseTexture(tex)
        }
    })
})

describe("alphaExportNote", () => {
    test("names the case: same size, resampled, JPEG", () => {
        expect(alphaExportNote("png", { width: 8, height: 8 }, { width: 8, height: 8 })).toBe("Alpha from the Alpha input.")
        expect(alphaExportNote("webp", { width: 8, height: 8 }, { width: 4, height: 2 })).toBe("Alpha resampled from 4×2 to 8×8, the Image's size.")
        expect(alphaExportNote("jpeg", { width: 8, height: 8 }, { width: 4, height: 2 })).toBe("JPEG has no alpha: the Alpha input is ignored.")
    })
})
