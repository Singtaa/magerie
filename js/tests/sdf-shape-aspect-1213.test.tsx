// SDF Shape keeps its proportions on a canvas that is not square (#1213).
//
// v2 laid each axis -1..1 across its own side, so on 512 x 128 a circle came
// out an ellipse, a rounded box's corners four times wider than tall, its AA
// four times softer along the long axis, and out-distance right in pixels only
// along the short one. v3 draws in one isotropic space, the long side
// spanning -1..1; Offset X / Y stay fractions of each side.
//
// Saved boards keep their pixels: the v3 migration sets a hidden `stretch`
// flag on every older node, which keeps v2's space. The pin below holds
// pixels read from the v2 kernel before the
// change, and checks the same board, saved at v2 and opened now, draws them:
// exactly on Metal, where the pin was read, and on D2D within 1, the kernel's
// cross-platform contract in kernel-parity.

import { describe, describeIf, test, expect, beforeEach, afterEach, readTexture } from "./framework"
import { createMockContext } from "./test-helpers"
import { createGPUContext, isGPUAvailable } from "../src/pipeline"
import type { GPUContext } from "../src/pipeline"
import { sdfShapeNode } from "../src/nodes/generators/sdfShape"
import { bevelNode } from "../src/nodes/filters/bevel"
import { getNodeRegistry } from "../src/nodes"
import { createDocument, openDocument } from "../src/document"
import type { AnyDocumentNode } from "../src/document"
import { getFS, hasNativeFS } from "../src/fs"
import { isWindowsPlatform } from "../src/utils"
import { createGraphNode, graphToDocumentGraph } from "../src/node-graph"
import type { SDFShapeParams } from "../src/node-types"

function shape(p: Partial<SDFShapeParams>): SDFShapeParams {
    return {
        ...sdfShapeNode.getDefaultParams(),
        fillColor: "#ffffff", backgroundColor: "#000000", transparentBackground: false,
        ...p,
    }
}

/** The red channel (white on opaque black = coverage), with its size. */
async function render(params: SDFShapeParams, gpu: GPUContext | undefined): Promise<{ red: Uint8Array; w: number; h: number }> {
    const w = params.width!, h = params.height!
    const out = await sdfShapeNode.execute(params, createMockContext({ gpu, outputSize: { width: w, height: h } }))
    const img = out.find(o => o.portId === "out-image")!.output
    if (img.type !== "image") throw new Error(`no image: ${img.type}`)
    const rgba = img.handle.isGPU ? readTexture(img.handle.textureId).data : img.handle.data!
    const red = new Uint8Array(w * h)
    for (let i = 0; i < w * h; i++) red[i] = rgba[i * 4]
    for (const o of out) if (o.output.type === "image" && o.output.handle.isGPU) gpu!.releaseTexture(o.output.handle.textureId)
    return { red, w, h }
}

/** Every value along a line, run-length: "v" or "v*n", comma-separated. */
function runs(get: (i: number) => number, n: number): string {
    const out: string[] = []
    for (let i = 0; i < n;) {
        const v = get(i)
        let k = i + 1
        while (k < n && get(k) === v) k++
        out.push(k - i > 1 ? `${v}*${k - i}` : `${v}`)
        i = k
    }
    return out.join(",")
}

function unruns(s: string): number[] {
    const out: number[] = []
    for (const part of s.split(",")) {
        const [v, n] = part.split("*")
        for (let i = 0; i < (n === undefined ? 1 : Number(n)); i++) out.push(Number(v))
    }
    return out
}

/** The centre row, the centre column and a diagonal through a corner, every value. */
function lineRuns(r: { red: Uint8Array; w: number; h: number }): string[] {
    const { red, w, h } = r
    const at = (x: number, y: number) => red[y * w + x]
    return [runs(i => at(i, h >> 1), w), runs(i => at(w >> 1, i), h), runs(i => at(i, i), Math.min(w, h))]
}

/** The box around every pixel at least half covered. */
function covered(r: { red: Uint8Array; w: number; h: number }): { x: number; y: number; width: number; height: number } | null {
    let x0 = Infinity, y0 = Infinity, x1 = -1, y1 = -1
    for (let i = 0; i < r.red.length; i++) {
        if (r.red[i] < 128) continue
        const x = i % r.w, y = (i - x) / r.w
        x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y)
    }
    return x1 < 0 ? null : { x: x0, y: y0, width: x1 - x0 + 1, height: y1 - y0 + 1 }
}

/** Pixels across the AA ramp (neither 0 nor 255) where a line crosses the edge. */
function rampWidth(get: (i: number) => number, n: number): number {
    let c = 0
    for (let i = 0; i < n / 2; i++) { const v = get(i); if (v > 4 && v < 251) c++ }
    return c
}

// A v2 board on canvases that are not square.
const OLD_BOARD: Array<{ id: string; params: Partial<SDFShapeParams> }> = [
    { id: "box512x128", params: { shape: "roundedBox", shapeWidth: 1.8, shapeHeight: 0.6, cornerRadius: 0.1, size: 1, width: 512, height: 128 } },
    { id: "circle256x128", params: { shape: "circle", size: 0.6, offsetX: 0.2, width: 256, height: 128 } },
    { id: "ring96x192", params: { shape: "ring", angle: 360, thickness: 0.1, size: 0.7, width: 96, height: 192 } },
]

// Every value along each line, read from the v2 kernel on Metal (and matched
// there by the stretch path before this pin replaced its partial-pixel form).
const V2_RUNS: Record<string, string[]> = {
    box512x128: [
        "0*20,1,10,27,50,78,108,140,171,200,224,243,253,255*449,253,243,224,200,171,140,108,78,50,27,10,1,0*19",
        "0*44,35,153,248,255*35,248,153,35,0*43",
        "0*44,17,129,239,255*35,248,153,35,0*43",
    ],
    circle256x128: [
        "0*138,1,27,78,140,200,243,255*71,252,220,165,102,45,7,0*35",
        "0*128",
        "0*128",
    ],
    ring96x192: [
        "0*29,64,187,255,227,112,11,0*27,11,112,227,255,187,64,0*28",
        "0*57,17,64,125,187,235,255,254,227,175,112,53,11,0*55,11,53,112,175,227,254,255,235,187,125,64,17,0*56",
        "0*96",
    ],
}

// Metal is the pin's own platform: exact. D2D runs the same formula on another
// GPU, and this kernel's cross-platform contract is kernel-parity's: Metal's
// sdf-shape goldens within 1 per channel. A stretch path that differed would
// move edges by far more.
const PIN_TOLERANCE = isWindowsPlatform() ? 1 : 0

/** "same", or where the line moved most from the pin. */
function againstPin(now: string[], pin: string[]): string {
    for (let l = 0; l < pin.length; l++) {
        const a = unruns(now[l]), b = unruns(pin[l])
        if (a.length !== b.length) return `line ${l} is ${a.length} px, the pin ${b.length}`
        let worst = 0, at = -1
        for (let i = 0; i < a.length; i++) { const d = Math.abs(a[i] - b[i]); if (d > worst) { worst = d; at = i } }
        if (worst > PIN_TOLERANCE) return `line ${l} px ${at}: ${a[at]}, the pin ${b[at]}`
    }
    return "same"
}

describeIf(isGPUAvailable() && hasNativeFS(), "SDF Shape: a board saved before #1213 opens with the same look", () => {
    let dir = ""
    let path = ""

    beforeEach(() => {
        const fs = getFS()
        dir = fs.join(fs.tempDir, `magerie-1213-${Date.now()}-${Math.floor(Math.random() * 10000)}`)
        fs.mkdir(dir)
        path = fs.join(dir, "old-shapes.mage")
    })

    afterEach(async () => {
        if (dir) await getFS().deleteRecursive(dir)
    })

    function saveAndOpenOldBoard(): Map<string, SDFShapeParams> {
        const created = createDocument(path, "Old shapes")
        expect(created.ok).toBe(true)
        if (!created.ok) throw new Error("createDocument failed")
        const nodes = OLD_BOARD.map((n, i) => {
            const node = createGraphNode({ type: "sdfShape", x: i * 300, y: 0, id: n.id })
            return { ...graphToDocumentGraph({ nodes: [node], connections: [] }).nodes[0], params: shape(n.params), paramsVersion: 2 }
        }) as AnyDocumentNode[]
        created.value.updateGraph({ nodes, connections: [] })
        created.value.save()
        created.value.close()

        const opened = openDocument(path, getNodeRegistry())
        expect(opened.ok).toBe(true)
        if (!opened.ok) throw new Error("openDocument failed")
        const out = new Map<string, SDFShapeParams>()
        for (const n of opened.value.document.graph.nodes as unknown as Array<{ id: string; params: SDFShapeParams }>) {
            out.set(n.id, n.params)
        }
        return out
    }

    test("every shape renders as it did", async () => {
        const opened = saveAndOpenOldBoard()
        const gpu = createGPUContext()
        const rows: string[] = []
        for (const n of OLD_BOARD) {
            rows.push(`${n.id}: ${againstPin(lineRuns(await render(opened.get(n.id)!, gpu)), V2_RUNS[n.id])}`)
        }
        // Liveness: the pins cross the edges, so they hold AA pixels.
        expect(unruns(V2_RUNS.box512x128[0]).filter(v => v > 0 && v < 255).length).toBeGreaterThan(20)
        expect(rows.join("; ")).toBe(OLD_BOARD.map(n => `${n.id}: same`).join("; "))
    })

    test("the migration marks every older node, and a new node is unmarked", () => {
        const opened = saveAndOpenOldBoard()
        expect(OLD_BOARD.map(n => opened.get(n.id)!.stretch)).toEqual([true, true, true])
        expect(sdfShapeNode.getDefaultParams().stretch).toBe(false)
    })
})

describe("SDF Shape migrateParams (#1213)", () => {
    test("v2 -> v3 sets stretch; v1 -> v3 also runs the #719 Angle rewrite", () => {
        expect(sdfShapeNode.paramsVersion).toBe(3)
        expect(sdfShapeNode.migrateParams!(2, { shape: "circle" })).toEqual({ shape: "circle", stretch: true })
        expect(sdfShapeNode.migrateParams!(1, { shape: "arc", angle: 50, rotation: 0 })).toEqual({ shape: "arc", angle: 310, rotation: 180, stretch: true })
        expect(sdfShapeNode.migrateParams!(3, { shape: "circle" })).toEqual({ shape: "circle" })
        // Hidden: saved and scripted, but no row on the node.
        expect(sdfShapeNode.parameters.stretch?.hidden).toBe(true)
    })
})

describeIf(isGPUAvailable(), "SDF Shape keeps its proportions off square (#1213)", () => {
    test("a circle on 512 x 128 is round", async () => {
        const r = await render(shape({ shape: "circle", size: 0.4, width: 512, height: 128 }), createGPUContext())
        const b = covered(r)
        expect(b).not.toBe(null)
        expect(Math.abs(b!.width - b!.height)).toBeLessThanOrEqual(1)
    })

    test("a rounded box's AA ramp and corners are the same both ways", async () => {
        const r = await render(shape({ shape: "roundedBox", shapeWidth: 1.8, shapeHeight: 0.4, cornerRadius: 0.1, size: 1, width: 512, height: 128 }), createGPUContext())
        const at = (x: number, y: number) => r.red[y * r.w + x]
        const across = rampWidth(i => at(i, 64), r.w)
        const down = rampWidth(i => at(256, i), r.h)
        expect(across).toBeGreaterThan(0)
        expect(Math.abs(across - down)).toBeLessThanOrEqual(1)
        // Corner radius 0.1 of the long side's half (25.6 px): the box's edge
        // starts curving that far in from the corner, both ways.
        const b = covered(r)!
        const firstLitInRow = (y: number) => { for (let x = 0; x < r.w; x++) if (at(x, y) >= 128) return x; return -1 }
        const firstLitInCol = (x: number) => { for (let y = 0; y < r.h; y++) if (at(x, y) >= 128) return y; return -1 }
        const insetAtTopRow = firstLitInRow(b.y) - b.x
        const insetAtLeftCol = firstLitInCol(b.x) - b.y
        expect(Math.abs(insetAtTopRow - insetAtLeftCol)).toBeLessThanOrEqual(2)
        expect(insetAtTopRow).toBeGreaterThan(10)
    })

    test("out-distance is in pixels both ways: a Bevel off it ramps as wide across as down", async () => {
        const gpu = createGPUContext()!
        const W = 512, H = 128
        const sdf = await sdfShapeNode.execute(shape({ shape: "box", shapeWidth: 1.8, shapeHeight: 0.4, size: 1, width: W, height: H }),
            createMockContext({ gpu, outputSize: { width: W, height: H } }))
        const dist = sdf.find(o => o.portId === "out-distance")!.output
        const bevel = await bevelNode.execute({ ...bevelNode.getDefaultParams(), distance: 16, profile: "linear" },
            createMockContext({ gpu, outputSize: { width: W, height: H }, getInput: (id: string) => id === "in-distance" ? dist : null }))
        const height = bevel.find(o => o.portId === "out-image")!.output
        if (height.type !== "image" || !height.handle.isGPU) throw new Error("no height")
        const px = readTexture(height.handle.textureId)
        // A linear ramp: count pixels between 5% and 95% up, across the left end and down the top.
        const ramp = (get: (i: number) => number, n: number) => { let c = 0; for (let i = 0; i < n / 2; i++) { const v = get(i); if (v > 13 && v < 242) c++ } return c }
        const across = ramp(i => px.at(i, H >> 1).r, W)
        const down = ramp(i => px.at(W >> 1, i).r, H)
        for (const list of [sdf, bevel]) for (const o of list) if (o.output.type === "image" && o.output.handle.isGPU) gpu.releaseTexture(o.output.handle.textureId)
        expect(across).toBeGreaterThan(10)
        expect(Math.abs(across - down)).toBeLessThanOrEqual(1)
    })

    test("the JS reference draws what the GPU draws on 256 x 96", async () => {
        const p = shape({ shape: "roundedBox", shapeWidth: 1.2, shapeHeight: 0.3, cornerRadius: 0.08, size: 1, offsetX: 0.1, rotation: 20, width: 256, height: 96 })
        const gpu = await render(p, createGPUContext())
        const cpu = await render(p, undefined)
        let off = 0
        for (let i = 0; i < gpu.red.length; i++) if (Math.abs(gpu.red[i] - cpu.red[i]) > 8) off++
        expect(off).toBeLessThanOrEqual(4)
    })
})
