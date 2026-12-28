// pixels(node) (design v2 section 2): a node's picture as straight RGBA8
// for a script, read natively (magerie.gpu.readStraightRGBA8) and sent
// through the bytes channel. Driven here through run_script on a real
// pipeline engine, so the numbers are the ones the board made. The model
// example is the LUT: the grade run on a 33-point lattice, read back, and
// written as a .cube that matches Magerie's own grade on a picture (in one
// try: within 0.45 of a level on a photo).

import { describeIf, test, expect, scratchFolder } from "./framework"
import { createMCPContext, createMCPServer, createMCPPipelineRefs } from "../src/mcp"
import type { JSONRPCRequest, JSONRPCResponse, MCPAppRefs, MCPContext } from "../src/mcp"
import { ActionLog } from "../src/actions"
import { applyGraphAction, createGraphNode } from "../src/node-graph"
import type { Graph } from "../src/graph-model"
import { syncGraphToNativeShadow } from "../src/graph-model"
import { NativePipelineEngine, isGPUAvailable, toExecutableNodes } from "../src/pipeline"
import { PNG_SIGNATURE, pngChunk, u32be, zlibStored } from "./test-helpers"
import { DISPLAY_P3, ascii, iccProfile } from "./test-helpers/iccProfile"
import { base64Encode } from "../src/document"

interface Reply {
    isError?: boolean
    data: { value?: unknown; error?: { message?: string }; undoSteps?: number; files?: string[] }
}

interface World {
    graph: () => Graph
    ctx: MCPContext
    run: (source: string, more?: Record<string, unknown>) => Reply
    tool: (name: string, args: Record<string, unknown>) => { isError?: boolean }
    asset: (ref: string) => ArrayBuffer | undefined
    dispose: () => void
}

/** The MCP server over a real engine: every graph change goes to the engine,
 *  and an embedded picture is read from what the run embedded. */
function world(): World {
    let graph: Graph = { nodes: [], connections: [] }
    const log = new ActionLog()
    let nextId = 1
    const embedded = new Map<string, ArrayBuffer>()
    const engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 })
    engine.setAssetReader(ref => embedded.get(ref) ?? null)
    const set = (g: Graph) => {
        graph = g
        syncGraphToNativeShadow(g)
        engine.setGraph(toExecutableNodes(g.nodes), g.connections)
    }
    const refs: MCPAppRefs = {
        getGraph: () => graph,
        getDocumentName: () => "Board",
        getFilePath: () => null,
        getIsDirty: () => false,
        dispatchAction: (action) => {
            const before = graph
            const after = applyGraphAction(graph, action)
            if (after === before) return
            set(after)
            log.append({ id: `g-px-${nextId++}`, scope: "graph", kind: "graph-snapshot", label: "Edit graph", timestamp: Date.now(), apply: () => set(after), revert: () => set(before) })
        },
        getBridge: () => null,
        pipeline: createMCPPipelineRefs(engine, (id, port) => engine.getNodeOutput(id, port), () => engine.execute()),
        undo: () => { log.undo() },
        redo: () => { log.redo() },
        getCanUndo: () => log.getState().canUndo,
        getCanRedo: () => log.getState().canRedo,
        embedFile: (path) => {
            const file = magerie.fs.readFileBuffer(path)
            if (!file.ok) return null
            const ref = `assets/px-${embedded.size + 1}`
            embedded.set(ref, file.value)
            return ref
        },
        readAsset: (ref) => embedded.get(ref) ?? null,
    }
    set(graph)
    const ctx = createMCPContext(refs)
    const server = createMCPServer(ctx)
    server.handleMessage({ jsonrpc: "2.0", id: 0, method: "initialize", params: {} } as JSONRPCRequest)
    let id = 1
    return {
        graph: () => graph,
        ctx,
        run: (source, more = {}) => {
            const r = (server.handleMessage({ jsonrpc: "2.0", id: id++, method: "tools/call", params: { name: "run_script", arguments: { source, name: "px.js", ...more } } } as JSONRPCRequest) as JSONRPCResponse)
                .result as { isError?: boolean; structuredContent?: Reply["data"] }
            return { isError: r.isError, data: r.structuredContent ?? {} }
        },
        tool: (name, args) => (server.handleMessage({ jsonrpc: "2.0", id: id++, method: "tools/call", params: { name, arguments: args } } as JSONRPCRequest) as JSONRPCResponse).result as { isError?: boolean },
        asset: (ref) => embedded.get(ref),
        dispose: () => engine.dispose(),
    }
}

function within(w: World, body: (w: World) => void): void {
    try {
        body(w)
    } finally {
        w.dispose()
    }
}

/** A 4 x 2 picture: opaque red, green, blue, white; then half-alpha orange, alpha 0 (with colour), opaque grey, opaque black. */
const PICTURE = [255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 255, 255, 240, 120, 30, 128, 90, 200, 10, 0, 128, 128, 128, 255, 0, 0, 0, 255]

describeIf(isGPUAvailable(), "pixels(node): a node's picture as straight RGBA8", () => {
    test("a picture made from pixels reads back as given: opaque exactly, half alpha within a level, alpha 0 as 0, 0, 0, 0; format and colour space stated", () => within(world(), w => {
        const r = w.run(`const p = board.addPicture({ width: 4, height: 2, rgba: new Uint8Array(${JSON.stringify(PICTURE)}), name: "Swatch" })
const px = pixels(p)
return { width: px.width, height: px.height, format: px.format, colorSpace: px.colorSpace, typed: px.rgba instanceof Uint8Array, rgba: [...px.rgba], byName: pixels("Swatch").rgba.length }`)
        expect(r.data.error?.message ?? "").toBe("")
        const v = r.data.value as { width: number; height: number; format: string; colorSpace: string; typed: boolean; rgba: number[]; byName: number }
        expect(`${v.width}x${v.height} ${v.format} ${v.colorSpace} ${v.typed} ${v.byName}`).toBe("4x2 rgba8 srgb true 32")
        expect(v.rgba.slice(0, 16)).toEqual(PICTURE.slice(0, 16))
        expect(v.rgba[19]).toBe(128)
        for (let c = 16; c < 19; c++) expect(Math.abs(v.rgba[c] - PICTURE[c])).toBeLessThanOrEqual(1)
        expect(v.rgba.slice(24)).toEqual(PICTURE.slice(24))
        expect(v.rgba.slice(20, 24)).toEqual([0, 0, 0, 0])
    }))

    test("size scales the longest side down, never up", () => within(world(), w => {
        const r = w.run(`const n = board.add("noise", { width: 64, height: 32 })
const a = pixels(n, { size: 16 }), b = pixels(n, { size: 128 }), c = pixels(n)
return [a.width, a.height, a.rgba.length, b.width, b.height, c.width, c.height]`)
        expect(r.data.error?.message ?? "").toBe("")
        expect(r.data.value).toEqual([16, 8, 16 * 8 * 4, 64, 32, 64, 32])
    }))

    test("past 4096 a side it is refused with the size to give, and that size reads", () => within(world(), w => {
        const r = w.run(`const n = board.add("noise", { width: 4100, height: 8, name: "Strip" })
let big = ""
try { pixels(n) } catch (e) { big = e.message }
const ok = pixels(n, { size: 4096 })
return { big, ok: [ok.width, ok.height] }`)
        expect(r.data.error?.message ?? "").toBe("")
        const v = r.data.value as { big: string; ok: number[] }
        expect(v.big).toContain("\"Strip\" is 4100x8; pixels reads up to 4096 a side: give size: 4096.")
        expect(v.ok).toEqual([4096, 8])
    }))

    test("past the run's room it is refused with a size that fits, and that size reads", () => within(world(), w => {
        w.run(`board.add("noise", { width: 256, height: 128, name: "Wide" })`)
        const id = w.graph().nodes[0].id
        const windowId = w.ctx.getActiveWindowId() ?? "w1"
        const room = 64 * 1024
        const refused = w.ctx.readPixels(windowId, id, { maxBytes: room })
        expect(refused.ok).toBe(false)
        const why = refused.ok ? "" : refused.error
        expect(why).toContain("\"Wide\" read at 256x128")
        const fits = Number(/give size: (\d+)\./.exec(why)?.[1])
        expect(fits).toBeGreaterThan(0)
        const read = w.ctx.readPixels(windowId, id, { maxBytes: room, size: fits })
        expect(read.ok ? read.data.byteLength <= room : read.error).toBe(true)
    }))

    test("a node with no picture, a Mesh-only option and a bad size are refused in words; a read changes nothing on the board", () => within(world(), w => {
        const r = w.run(`const n = board.add("number", { name: "Count" })
const img = board.add("noise", { width: 8, height: 8, name: "Tile" })
const said = []
for (const f of [() => pixels(n), () => pixels(img, { view: "front" }), () => pixels(img, { size: 0 })]) {
    try { f(); said.push("read") } catch (e) { said.push(e.message) }
}
return said`)
        expect(r.data.error?.message ?? "").toBe("")
        const said = r.data.value as string[]
        expect(said[0]).toContain("\"Count\"'s output is number, which has no pixels")
        expect(said[1]).toContain("view is for a Mesh node; \"Tile\" is not one.")
        expect(said[2]).toContain("size is a whole number of pixels, 1 to 4096.")
        // Liveness, then the claim: a read-only script makes no undo step.
        const read = w.run(`return pixels("Tile").rgba.length`)
        expect(read.data.value).toBe(256)
        expect(read.data.undoSteps).toBe(0)
    }))

    // The board race: a run with no --target lands on a new
    // board, where "Photo is not on the level the person views" sent the
    // agent looking for levels. On a board with no nodes it says so.
    test("a node name on a board with no nodes is refused as that, not as another level", () => within(world(), w => {
        const empty = w.run(`return stats("Photo")`)
        expect(empty.data.error?.message ?? "").toContain("Photo: this board has no nodes.")
        const placed = w.run(`board.addPicture({ width: 4, height: 2, rgba: new Uint8Array(${JSON.stringify(PICTURE)}), name: "Swatch" })`)
        expect(placed.data.error?.message ?? "").toBe("")
        const other = w.run(`return pixels("Photo")`)
        expect(other.data.error?.message ?? "").toContain("is not on it")
    }))

    test("a Mesh node is drawn as picture() draws it: a square of size, nothing behind it", () => within(world(), w => {
        const r = w.run(`const n = board.add("mesh", { name: "Box" })
const p = pixels(n, { view: "front", size: 32 })
const at = (x, y) => [...p.rgba.subarray((y * p.width + x) * 4, (y * p.width + x) * 4 + 4)]
return { size: [p.width, p.height, p.rgba.length], corner: at(0, 0), centre: at(16, 16), plain: picture(n, { size: 32 }).rgba === undefined }`)
        expect(r.data.error?.message ?? "").toBe("")
        const v = r.data.value as { size: number[]; corner: number[]; centre: number[]; plain: boolean }
        expect(v.size).toEqual([32, 32, 4096])
        expect(v.corner).toEqual([0, 0, 0, 0])
        expect(v.centre[3]).toBe(255)
        expect(v.centre[0]).toBeGreaterThan(40)
        expect(Math.abs(v.centre[0] - v.centre[2])).toBeLessThan(30)
        // picture's pixels: true is gone with it.
        expect(v.plain).toBe(true)
    }))
})

describeIf(isGPUAvailable(), "pixels(node): the model example, a .cube of the grade", () => {
    /** The design's example, as a person's AI would write it. */
    const LUT = `const N = 33, W = N * N, v = i => Math.round(i * 255 / (N - 1))
const lattice = new Uint8Array(W * N * 4)
for (let g = 0; g < N; g++) for (let b = 0; b < N; b++) for (let r = 0; r < N; r++)
    lattice.set([v(r), v(g), v(b), 255], (g * W + b * N + r) * 4)
let last = board.addPicture({ width: W, height: N, rgba: lattice, name: "LUT lattice" })
for (const name of ["Color Balance", "HSL Adjust"]) {
    const step = board.node(name)
    const copy = board.add(step.type, step.get())
    board.connect(last, copy)
    last = copy
}
const { rgba } = pixels(last)
const lines = [\`LUT_3D_SIZE \${N}\`]
for (let b = 0; b < N; b++) for (let g = 0; g < N; g++) for (let r = 0; r < N; r++) {
    const i = (g * W + b * N + r) * 4
    lines.push([0, 1, 2].map(c => (rgba[i + c] / 255).toFixed(6)).join(" "))
}
writeFile("grade.cube", lines.join("\\n"))
return lines.length`

    test("the grade run on a lattice, read back and written as a .cube, matches Magerie's own grade on a picture", () => within(world(), w => {
        const dir = scratchFolder("pixels-lut")
        // The person's board: a picture graded by Color Balance, then HSL Adjust.
        const made = w.run(`const S = 96, rgba = new Uint8Array(S * S * 4)
for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const u = x / (S - 1), t = y / (S - 1)
    rgba.set([Math.round(255 * u), Math.round(255 * t), Math.round(127.5 + 127.5 * Math.sin(6 * u + 4 * t)), 255], (y * S + x) * 4)
}
const photo = board.addPicture({ width: S, height: S, rgba, name: "Photo" })
const cb = board.add("colorBalance", { name: "Color Balance", shadowR: 0.2, midtoneB: -0.15, highlightG: 0.1 })
const hsl = board.add("hslAdjust", { name: "HSL Adjust", hue: 12, saturation: 0.2, lightness: 0.03 })
board.connect(photo, cb)
board.connect(cb, hsl)
return { photo: photo.id, graded: hsl.id }`, { dir })
        expect(made.data.error?.message ?? "").toBe("")
        const lut = w.run(LUT, { dir })
        expect(lut.data.error?.message ?? "").toBe("")
        expect(lut.data.value).toBe(1 + 33 * 33 * 33)
        const cube = magerie.fs.readFile(magerie.fs.join(dir, "grade.cube"))
        expect(cube.ok).toBe(true)
        const rows = (cube.ok ? cube.value : "").split("\n")
        expect(rows[0]).toBe("LUT_3D_SIZE 33")
        const table = rows.slice(1).map(l => l.split(" ").map(Number))
        // The .cube applied to the photo (trilinear, red fastest), against the board's own grade.
        // By id: the example's copies carry their originals' names.
        const ids = made.data.value as { photo: string; graded: string }
        const both = w.run(`return { photo: [...pixels(${JSON.stringify(ids.photo)}).rgba], graded: [...pixels(${JSON.stringify(ids.graded)}).rgba] }`, { dir })
        expect(both.data.error?.message ?? "").toBe("")
        const { photo, graded } = both.data.value as { photo: number[]; graded: number[] }
        const N = 33
        const at = (r: number, g: number, b: number, c: number) => table[(b * N + g) * N + r][c]
        let sum = 0, count = 0, spread = 0
        for (let i = 0; i < photo.length; i += 4) {
            const p = [0, 1, 2].map(c => photo[i + c] / 255 * (N - 1))
            const lo = p.map(x => Math.min(N - 2, Math.floor(x)))
            const f = p.map((x, k) => x - lo[k])
            for (let c = 0; c < 3; c++) {
                let value = 0
                for (let corner = 0; corner < 8; corner++) {
                    const d = [corner & 1, (corner >> 1) & 1, (corner >> 2) & 1]
                    const weight = d.reduce((wt, on, k) => wt * (on ? f[k] : 1 - f[k]), 1)
                    value += weight * at(lo[0] + d[0], lo[1] + d[1], lo[2] + d[2], c)
                }
                sum += Math.abs(value * 255 - graded[i + c])
                spread = Math.max(spread, Math.abs(photo[i + c] - graded[i + c]))
                count++
            }
        }
        // Liveness: the grade changed the picture, so matching it means something.
        expect(spread).toBeGreaterThan(10)
        const mean = sum / count
        console.log(`[pixels-lut] mean |cube - grade| = ${mean.toFixed(3)} of a level over ${count} values`)
        expect(mean).toBeLessThan(1)
    }))
})

/** Part alpha with colour no clamp or divide hides: alpha 1, 2, 127, 128, 254
 *  under colours that are neither 0 nor 255 in any channel. */
const SOFT = [[240, 120, 30, 1], [17, 201, 88, 2], [99, 33, 250, 127], [240, 120, 30, 128], [140, 70, 210, 254], [5, 250, 128, 128], [61, 62, 63, 255], [200, 100, 50, 0]]
const SOFT_BYTES = SOFT.flat()

const MAGIC: Record<string, number[]> = { png: [0x89, 0x50, 0x4e, 0x47], jpg: [0xff, 0xd8, 0xff], webp: [0x52, 0x49, 0x46, 0x46], tif: [0x49, 0x49, 0x2a, 0x00] }
const TIFF_BIG_ENDIAN = [0x4d, 0x4d, 0x00, 0x2a]

/** An 8-bit RGBA PNG of `pixels` in one row, with chunks before IDAT. */
function rgbaPng(pixels: number[][], extra: number[] = []): ArrayBuffer {
    const bytes = new Uint8Array([
        ...PNG_SIGNATURE,
        ...pngChunk("IHDR", [...u32be(pixels.length), ...u32be(1), 8, 6, 0, 0, 0]),
        ...extra,
        ...pngChunk("IDAT", zlibStored([0, ...pixels.flat()])),
        ...pngChunk("IEND", []),
    ])
    return bytes.buffer as ArrayBuffer
}

describeIf(isGPUAvailable() && !!magerie.imaging?.decodeFileStraightRGBA8, "pixels({ file }): a picture file as it stores it", () => {
    test("a file in the script's folder reads exactly, low alpha and alpha 0 keeping their colour, its profile named", () => within(world(), w => {
        const dir = scratchFolder("pixels-file")
        expect(magerie.fs.mkdir(magerie.fs.join(dir, "art"), true).ok).toBe(true)
        expect(magerie.fs.writeFileBuffer(magerie.fs.join(dir, "art", "soft.png"), rgbaPng(SOFT)).ok).toBe(true)
        const p3 = pngChunk("iCCP", [...ascii("ICC Profile"), 0, 0, ...zlibStored(iccProfile(DISPLAY_P3))])
        expect(magerie.fs.writeFileBuffer(magerie.fs.join(dir, "wide.png"), rgbaPng(SOFT, p3)).ok).toBe(true)
        const r = w.run(`const a = pixels({ file: "art/soft.png" }), b = pixels({ file: "wide.png" })
return { a: [a.width, a.height, a.format, a.colorSpace, a.rgba instanceof Uint8Array], aBytes: [...a.rgba], b: b.colorSpace, bBytes: [...b.rgba] }`, { dir })
        expect(r.data.error?.message ?? "").toBe("")
        const v = r.data.value as { a: unknown[]; aBytes: number[]; b: string; bBytes: number[] }
        expect(v.a).toEqual([SOFT.length, 1, "rgba8", "srgb", true])
        expect(v.aBytes).toEqual(SOFT_BYTES)
        expect(v.b).toBe("display-p3")
        expect(v.bBytes).toEqual(SOFT_BYTES)
        // A read makes no undo step.
        expect(r.data.undoSteps).toBe(0)
    }))

    test("readFile's rules hold, and the file form takes no options", () => within(world(), w => {
        const dir = scratchFolder("pixels-file-rules")
        expect(magerie.fs.mkdir(magerie.fs.join(dir, ".secret"), true).ok).toBe(true)
        expect(magerie.fs.writeFileBuffer(magerie.fs.join(dir, "soft.png"), rgbaPng(SOFT)).ok).toBe(true)
        expect(magerie.fs.writeFileBuffer(magerie.fs.join(dir, ".secret", "soft.png"), rgbaPng(SOFT)).ok).toBe(true)
        expect(magerie.fs.writeFile(magerie.fs.join(dir, "notes.png"), "not a picture").ok).toBe(true)
        const said = (call: string) => {
            const r = w.run(`try { pixels(${call}); return "read" } catch (e) { return e.message }`, { dir })
            expect(r.data.error?.message ?? "").toBe("")
            return String(r.data.value)
        }
        // Liveness: inside the folder it reads.
        expect(said("{ file: \"soft.png\" }")).toBe("read")
        expect(said("{ file: \"../soft.png\" }")).toContain("climbs out of the script's folder")
        expect(said("{ file: magerie_absolute }".replace("magerie_absolute", JSON.stringify(magerie.fs.join(dir, "soft.png"))))).toContain("is an absolute path")
        expect(said("{ file: \".secret/soft.png\" }")).toContain("Hidden folders")
        expect(said("{ file: \"gone.png\" }")).toContain("there is no file at")
        expect(said("{ file: \"notes.png\" }")).toContain("is not a picture Magerie reads")
        expect(said("{ file: \"soft.png\" }, { size: 4 }")).toContain("takes no other key and no options")
        expect(said("{ file: \"soft.png\", size: 4 }")).toContain("takes no other key and no options")
    }))
})

/** What a board's picture node gives back for a straight colour: it holds
 *  colour times alpha, so a low alpha rounds the colour and 0 keeps none. */
const boardRound = (c: number, a: number) => a === 0 ? 0 : Math.min(255, Math.round(Math.round(c * a / 255) * 255 / a))
const BOARD_SOFT = SOFT.flatMap(([r, g, b, a]) => [boardRound(r, a), boardRound(g, a), boardRound(b, a), a])

/** The picture an Image node keeps, decoded as its file stores it. */
function storedPicture(w: World, nodeId: string): number[] | string {
    const ref = (w.graph().nodes.find(n => n.id === nodeId)?.params as { assetRef?: string } | undefined)?.assetRef
    const bytes = ref ? w.asset(ref) : undefined
    if (!bytes) return `no picture kept for ${nodeId}`
    const dir = scratchFolder("pixels-stored")
    expect(magerie.fs.mkdir(dir, true).ok).toBe(true)
    const path = magerie.fs.join(dir, "kept.png")
    expect(magerie.fs.writeFileBuffer(path, bytes).ok).toBe(true)
    const read = magerie.imaging!.decodeFileStraightRGBA8(path, 4096)
    return "error" in read ? read.error : [...new Uint8Array(read.data)]
}

describeIf(isGPUAvailable() && !!magerie.imaging?.encodeStraightRGBA8, "pictures from pixels keep straight colour at every alpha", () => {
    test("board.addPicture keeps each part-alpha colour as given, and pixels reads the board's copy", () => within(world(), w => {
        const r = w.run(`const p = board.addPicture({ width: ${SOFT.length}, height: 1, rgba: new Uint8Array(${JSON.stringify(SOFT_BYTES)}) })
return { id: p.id, read: [...pixels(p).rgba] }`)
        expect(r.data.error?.message ?? "").toBe("")
        const v = r.data.value as { id: string; read: number[] }
        expect(storedPicture(w, v.id)).toEqual(SOFT_BYTES)
        expect(v.read).toEqual(BOARD_SOFT)
    }))

    test("an agent's add_picture (rgba as base64) keeps them the same way", () => within(world(), w => {
        const made = w.tool("add_picture", { width: SOFT.length, height: 1, rgba: base64Encode(new Uint8Array(SOFT_BYTES)), label: "Soft" })
        expect(made.isError ?? false).toBe(false)
        const id = w.graph().nodes.find(n => n.label === "Soft")?.id ?? ""
        expect(storedPicture(w, id)).toEqual(SOFT_BYTES)
    }))

    test("exportImage of pixels writes them exactly in a .png, .tif and .webp: pixels({ file }) reads back every byte", () => within(world(), w => {
        const dir = scratchFolder("pixels-export")
        expect(magerie.fs.mkdir(dir, true).ok).toBe(true)
        const r = w.run(`const rgba = new Uint8Array(${JSON.stringify(SOFT_BYTES)}), out = {}
for (const ending of ["png", "tif", "webp"]) {
    const made = exportImage({ width: ${SOFT.length}, height: 1, rgba }, "soft." + ending)
    const back = pixels({ file: "soft." + ending })
    out[ending] = { format: made.format, size: [back.width, back.height], colorSpace: back.colorSpace, rgba: [...back.rgba] }
}
const wide = exportImage({ width: ${SOFT.length}, height: 1, rgba }, "wide.png", { colorSpace: "display-p3" })
out.wide = pixels({ file: "wide.png" }).colorSpace
return out`, { dir })
        expect(r.data.error?.message ?? "").toBe("")
        const v = r.data.value as Record<string, { format: string; size: number[]; colorSpace: string; rgba: number[] }> & { wide: string }
        for (const [ending, format] of [["png", "png"], ["tif", "tiff"], ["webp", "webp"]]) {
            expect(`${ending}: ${v[ending].format} ${v[ending].size.join("x")} ${v[ending].colorSpace}`).toBe(`${ending}: ${format} ${SOFT.length}x1 srgb`)
            expect(v[ending].rgba).toEqual(SOFT_BYTES)
        }
        expect(v.wide).toBe("display-p3")
    }))

    test("exportImage of pixels refuses in words: part alpha in a JPEG, an .exr, short rgba; an opaque JPEG is written", () => within(world(), w => {
        const dir = scratchFolder("pixels-export-no")
        expect(magerie.fs.mkdir(dir, true).ok).toBe(true)
        const r = w.run(`const said = []
const soft = new Uint8Array(${JSON.stringify(SOFT_BYTES)}), opaque = new Uint8Array(${JSON.stringify(SOFT.flatMap(([r, g, b]) => [r, g, b, 255]))})
for (const f of [
    () => exportImage({ width: ${SOFT.length}, height: 1, rgba: soft }, "soft.jpg"),
    () => exportImage({ width: ${SOFT.length}, height: 1, rgba: soft }, "soft.exr"),
    () => exportImage({ width: 9, height: 1, rgba: soft }, "short.png"),
    () => exportImage({ width: 1, height: 1, rgba: [1, 2, 3, 4] }, "list.png"),
    () => exportImage({ width: ${SOFT.length}, height: 1, rgba: opaque }, "opaque.jpg"),
]) { try { said.push(JSON.stringify(f().format)) } catch (e) { said.push(e.message) } }
return said`, { dir })
        expect(r.data.error?.message ?? "").toBe("")
        const said = r.data.value as string[]
        expect(said[0]).toContain("A JPEG stores no transparency; 7 pixels are not opaque.")
        expect(said[1]).toContain("Pixels export as .png, .jpg, .webp or .tif")
        expect(said[2]).toContain("a 9x1 picture is 36")
        expect(said[3]).toContain("rgba is a Uint8Array, 4 straight bytes a pixel")
        expect(said[4]).toBe("\"jpeg\"")
        // Nothing refused was written; the opaque JPEG was.
        expect(["soft.jpg", "soft.exr", "short.png", "list.png"].filter(f => magerie.fs.exists(magerie.fs.join(dir, f)))).toEqual([])
        expect(magerie.fs.exists(magerie.fs.join(dir, "opaque.jpg"))).toBe(true)
    }))

    test("exportImage writes the format its ending names: .tif a TIFF, .webp a WebP, .png a PNG, .jpg a JPEG", () => within(world(), w => {
        const dir = scratchFolder("pixels-endings")
        expect(magerie.fs.mkdir(dir, true).ok).toBe(true)
        const r = w.run(`const n = board.add("noise", { width: 16, height: 16, name: "Tile" })
const out = {}
for (const ending of ["png", "jpg", "webp", "tif"]) {
    exportImage(n, "tile." + ending)
    out[ending] = [...readFile("tile." + ending, { bytes: true }).subarray(0, 4)]
}
return out`, { dir })
        expect(r.data.error?.message ?? "").toBe("")
        const heads = r.data.value as Record<string, number[]>
        for (const [ending, magic] of Object.entries(MAGIC)) {
            const head = heads[ending].slice(0, magic.length)
            if (ending === "tif" && JSON.stringify(heads[ending]) === JSON.stringify(TIFF_BIG_ENDIAN)) continue
            expect(`${ending}: ${head.join(",")}`).toBe(`${ending}: ${magic.join(",")}`)
        }
    }))
})
