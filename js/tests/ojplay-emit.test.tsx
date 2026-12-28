// "Copy as OJPlay Code" (scriptapi/emitOJPlay.ts), to OJPlay's contract at
// onejs-play tex ed41409. The text: one const per node in dependency order,
// non-default params only, Edges resolved, an exporter as an export, a node
// with no code (and what needs it) a comment. The round trip: the emitted
// code, run through the script API (the JavaScript node's surface), gives
// every node's pixels the board gives, through the production engine.

import { describe, describeIf, test, expect } from "./framework"
import { getNodeRegistry } from "../src/nodes"
import { emitOJPlay, SCRIPT_OP_SPECS, SDF_SHAPE_DISTANCE, TEX_NODE_TABLE, type EmitOJPlayResult } from "../src/nodes/scriptapi"
import { isGPUAvailable } from "../src/pipeline"
import { ojplayRoundTrip } from "./test-helpers"
import { FixtureBuilder } from "../src/fixtures/helpers"
import type { DocumentGraph } from "../src/document"

const S = 128

/** A board using every recipe op, plus one node with no code and its dependent. */
function recipeBoard(): DocumentGraph {
    const g = new FixtureBuilder()
    let x = 0
    const add = <T extends Parameters<FixtureBuilder["addNode"]>[0]["type"]>(type: T, label: string, params: object = {}) =>
        g.addNode({ type, x: (x += 200), y: 0, label, params: params as never })
    const height = add("noise", "Height", { type: "perlin", scale: 4, seed: 7, tile: true, width: S, height: S })
    const cells = add("noise", "Cells", { type: "voronoi", scale: 5, seed: 3, width: S, height: S })
    // At 90 degrees: the script API once passed degrees where the kernel takes radians.
    const ramp = add("gradient", "Ramp", { angle: 90, width: S, height: S })
    g.connect(ramp, "out-image", add("invert", "Ramp Down"), "in-image")
    const wire = (from: ReturnType<typeof add>, to: ReturnType<typeof add>, port = "in-image", out = "out-image") => g.connect(from, out, to, port)
    const one = (type: Parameters<typeof add>[0], label: string, src: ReturnType<typeof add>, params: object = {}) => {
        const n = add(type, label, params)
        wire(src, n)
        return n
    }
    const normal = one("normalMap", "Normal", height, { strength: 3 })
    one("curvature", "Edges Wear", height, { mode: "convex" })
    const ao = one("ambientOcclusion", "Cavity", height, { radius: 6 })
    one("histogramScan", "Scan", height, { position: 0.4, contrast: 0.6 })
    one("autoLevels", "Stretch", cells)
    one("pixelate", "Blocks", cells, { blockSize: 4 })
    one("blur", "Soft", height, { radius: 4 })
    one("levels", "Lift", cells, { gamma: 1.5 })
    one("invert", "Dark Cells", cells)
    one("tile", "Twice", cells, { repeatX: 2, repeatY: 2 })
    // The script sets repeatY from a lone repeatX: written out when it differs.
    one("tile", "Strip", cells, { repeatX: 1 })
    // The script has no lock: scaleY as the node draws it.
    add("noise", "Stretched", { scale: 4, scaleY: 12, scaleLock: false, seed: 2, width: S, height: S })
    const white = add("noise", "Grain", { type: "white", tile: true, seed: 71, width: S, height: S })
    g.connect(white, "out-image", add("pixelate", "Big Blocks", { blockSize: S / 2 }), "in-image")
    // Scatter's Auto follows its Mask, not the stamp (which tiles here).
    const dot = add("solidColor", "Dot", { color: "#d0c0a0", width: 16, height: 16 })
    const pebbles = add("scatter", "Pebbles", { count: 30, seed: 4, width: S, height: S })
    g.connect(dot, "out-image", pebbles, "in-image")
    // Wrap tiles both outputs, so a Blur after it wraps on Auto.
    const wrapped = add("scatter", "Wrapped Pebbles", { count: 30, seed: 6, edges: "wrap", width: S, height: S })
    g.connect(dot, "out-image", wrapped, "in-image")
    g.connect(wrapped, "out-image", add("blur", "Soft Pebbles", { radius: 2 }), "in-image")
    const masked = add("scatter", "Masked Pebbles", { count: 30, seed: 5, width: S, height: S })
    g.connect(dot, "out-image", masked, "in-image")
    g.connect(cells, "out-image", masked, "in-mask")
    const cutout = add("alphaMerge", "Cutout", { alphaChannel: "red" })
    g.connect(cells, "out-image", cutout, "in-rgb"); g.connect(height, "out-image", cutout, "in-alpha")
    // Scatter's Random output: the script's scatter has no such output.
    const tint2 = add("invert", "Random Tone")
    g.connect(pebbles, "out-random", tint2, "in-image")
    add("noise", "Locked", { scale: 4, scaleY: 12, scaleLock: true, seed: 2, width: S, height: S })
    const slope = add("slopeBlur", "Slope", { mode: "min", intensity: 10 })
    wire(cells, slope); wire(height, slope, "in-slope")
    const dwarp = add("directionalWarp", "Lean", { angle: 30, intensity: 6 })
    wire(height, dwarp); wire(cells, dwarp, "in-intensity")
    const cm = add("channelMath", "Difference", { operation: "subtract" })
    wire(height, cm, "in-a"); wire(cells, cm, "in-b")
    const warp = add("warp", "Bend", { strength: 8 })
    wire(cells, warp); wire(height, warp, "in-displacement")
    const tint = one("gradientMap", "Tint", height, { colors: [{ position: 0, color: "#30261c" }, { position: 1, color: "#c8b59a" }] })
    const albedo = add("blend", "Albedo", { mode: "multiply" })
    wire(tint, albedo, "in-a"); wire(ao, albedo, "in-b")
    const mat = add("material", "Rock Material", { roughness: 0.3 })
    wire(albedo, mat, "in-albedo"); wire(normal, mat, "in-normal"); wire(ao, mat, "in-ao")
    const lit = add("materialPreview", "Lit", { lightAngle: 100 })
    g.connect(mat, "out-material", lit, "in-material")
    const out = add("export", "Export", { filePath: "/carts/rock/textures/rock.png" })
    wire(lit, out)
    const packed = add("export", "Export Packed", { filePath: "albedo-height.png" })
    wire(albedo, packed); wire(height, packed, "in-alpha")
    // No script op: a comment, and so is the blend that needs it.
    const small = one("resize", "Small", cells)
    const needs = add("blend", "Needs Small", { mode: "screen" })
    wire(small, needs, "in-a"); wire(height, needs, "in-b")
    return g.build()
}

/** The props boards' chain (leaves-broad, rock): shapes,
 *  a threshold, a scatter's alpha as grey, a distance field, a composite. */
function leavesBoard(opts: { lackingShape?: boolean; distanceWire?: boolean } = {}): DocumentGraph {
    const g = new FixtureBuilder()
    let x = 0
    const add = <T extends Parameters<FixtureBuilder["addNode"]>[0]["type"]>(type: T, label: string, params: object = {}) =>
        g.addNode({ type, x: (x += 200), y: 0, label, params: params as never })
    const lobe = add("sdfShape", "Lobe", { shape: "circle", size: 0.84, offsetX: -0.25, offsetY: -0.25, width: S, height: S })
    const blade = add("sdfShape", "Blade", { shape: "ellipse", size: 0.8, offsetX: -0.25, offsetY: 0.23, shapeHeight: 0.74, rotation: 30, width: S, height: S })
    // Off square and saved before #1213: it keeps the per-axis space tex draws.
    const leaf = add("sdfShape", "Leaf", { shape: "vesica", size: 1, vesicaWidth: 0.92, vesicaHeight: 0.52, width: 32, height: 16, stretch: true })
    const stamp = add("sdfShape", "Stamp", { shape: "ellipse", size: 0.8, shapeWidth: 0.32, shapeHeight: 0.9, backgroundColor: "#00000000", transparentBackground: true, width: S, height: S })
    const both = add("blend", "Both", { mode: "lighten" })
    g.connect(lobe, "out-image", both, "in-a"); g.connect(blade, "out-image", both, "in-b")
    const cut = add("threshold", "Cut", { threshold: 0.085 })
    g.connect(both, "out-image", cut, "in-image")
    const leaves = add("scatter", "Leaves", { count: 24, seed: 9, width: S, height: S })
    g.connect(leaf, "out-image", leaves, "in-image")
    const cover = add("channelShuffle", "Cover", { outR: "a", outG: "a", outB: "a", outA: "1" })
    g.connect(leaves, "out-image", cover, "in-image")
    const bend = add("warp", "Bend", { strength: 6 })
    g.connect(cover, "out-image", bend, "in-image"); g.connect(both, "out-image", bend, "in-displacement")
    const depth = add("distance", "Depth", { threshold: 0.5, maxDistance: 140, mode: "inside", edges: "clamp" })
    g.connect(bend, "out-image", depth, "in-image")
    const rim = add("distance", "Rim", { mode: "outside", maxDistance: 20 })
    g.connect(cut, "out-image", rim, "in-image")
    const soft = add("blur", "Soft Depth", { radius: 3 })
    g.connect(depth, "out-image", soft, "in-image")
    const ground = add("solidColor", "Ground", { color: "#1c200cff", width: S, height: S })
    const tinted = add("alphaMerge", "Tinted", { alphaChannel: "luma" })
    g.connect(rim, "out-image", tinted, "in-rgb"); g.connect(cut, "out-image", tinted, "in-alpha")
    // Multi-Blend at Normal 100% (Composite was folded into it): tex's composite.
    const stack = add("multiBlend", "Stack")
    g.connect(ground, "out-image", stack, "in-layer1"); g.connect(soft, "out-image", stack, "in-layer2")
    g.connect(stamp, "out-image", stack, "in-layer3"); g.connect(tinted, "out-image", stack, "in-layer4")
    // A gap: layer2 and layer4 only.
    const gap = add("multiBlend", "Gap")
    g.connect(cover, "out-image", gap, "in-layer2"); g.connect(stamp, "out-image", gap, "in-layer4")
    if (opts.lackingShape) {
        const star = add("sdfShape", "Star", { shape: "star", width: S, height: S })
        g.connect(star, "out-image", add("invert", "Needs Star"), "in-image")
    }
    if (opts.distanceWire) {
        const d = add("sdfShape", "Disc Field", { shape: "circle", width: S, height: S })
        g.connect(d, "out-distance", add("invert", "Needs Field"), "in-image")
    }
    return g.build()
}

function emitBoard(graph: DocumentGraph, extra: Partial<Parameters<typeof emitOJPlay>[0]> = {}): EmitOJPlayResult {
    return emitOJPlay({
        nodes: graph.nodes.map(n => ({ id: n.id, type: n.type, label: n.label, params: n.params as Record<string, unknown> })),
        connections: graph.connections,
        sourceName: "rock.mage",
        canvas: { width: S, height: S },
        ...extra,
    })
}

const lineOf = (code: string, start: string) => code.split("\n").find(l => l.startsWith(start))

describe("OJPlay emitter: the text", () => {
    test("header, the import from oj, one canvas, functions sorted", () => {
        const { code } = emitBoard(recipeBoard())
        const lines = code.split("\n")
        expect(lines[0]).toBe("// Written by Magerie from rock.mage. Edits here are replaced on the next export.")
        expect(lines[1]).toBe(`import { tex } from "oj"`)
        const canvas = lineOf(code, "const { ")!
        expect(canvas.endsWith(`} = tex.canvas(${S})`)).toBe(true)
        const names = canvas.slice("const { ".length, canvas.indexOf(" }")).split(", ")
        expect(names).toEqual([...names].sort())
        expect(names.includes("alpha") && names.includes("materialLight") && !names.includes("resize")).toBe(true)
    })

    test("a kind as the first argument, then only the params off their defaults", () => {
        const { code } = emitBoard(recipeBoard())
        // Width and height match the canvas, so they are not written.
        expect(lineOf(code, "const height = ")).toBe(`const height = noise("perlin", { scale: 4, tile: true, seed: 7 })`)
        expect(lineOf(code, "const lift = ")).toBe(`const lift = levels(cells, { gamma: 1.5 })`)
        expect(lineOf(code, "const darkCells = ")).toBe("const darkCells = invert(cells)")
        expect(lineOf(code, "const strip = ")).toBe("const strip = tile(cells, { repeatX: 1 })")
        expect(lineOf(code, "const stretched = ")).toBe("const stretched = noise({ scale: 4, seed: 2, scaleY: 12 })")
        expect(lineOf(code, "const locked = ")).toBe("const locked = noise({ scale: 4, seed: 2 })")
        expect(lineOf(code, "const difference = ")).toBe(`const difference = channelMath(height, cells, "subtract")`)
        expect(lineOf(code, "const albedo = ")).toBe(`const albedo = blend(tint, cavity, "multiply")`)
    })

    test("material takes its maps as options; materialLight takes the material", () => {
        const { code } = emitBoard(recipeBoard())
        expect(lineOf(code, "const rockMaterial = ")).toBe("const rockMaterial = material({ albedo: albedo, normal: normal, ao: cavity, roughness: 0.3 })")
        expect(lineOf(code, "const lit = ")).toBe("const lit = materialLight(rockMaterial, { lightAngle: 100 })")
    })

    test("a Material with an Emissive colour is a comment: tex's material takes a map alone", () => {
        const board = recipeBoard()
        const mat = board.nodes.find(n => n.label === "Rock Material")!
        mat.params = { ...mat.params, emissive: "#ff8000" }
        const r = emitBoard(board)
        expect(r.skipped.find(x => x.label === "Rock Material")?.reason).toBe("OJPlay's tex material takes an Emissive map and no color, and this node's Emissive is #ff8000")
    })

    test("a Material Preview on Edges Clamp is a comment: tex materialLight follows the material", () => {
        // A Material Preview saved before v2 loads at Clamp (it never wrapped).
        const graph = recipeBoard()
        const lit = graph.nodes.find(n => n.label === "Lit")!
        lit.params = { ...(lit.params as object), edges: "clamp" } as never
        const r = emitBoard(graph)
        expect(lineOf(r.code, "const lit = ")).toBe(undefined)
        expect(r.skipped.find(x => x.label === "Lit")?.reason).toBe("OJPlay's tex materialLight follows the material's tiling, and this node's Edges is clamp")
    })

    test("each exporter is an export, named for its file; an Alpha input is the alpha pack", () => {
        const r = emitBoard(recipeBoard())
        expect(lineOf(r.code, "export const rock ")).toBe("export const rock = lit")
        expect(lineOf(r.code, "export const albedoHeight ")).toBe("export const albedoHeight = alpha(albedo, height)")
        expect(r.exports).toEqual(["rock", "albedoHeight"])
    })

    test("Edges Auto: left out without the run's tiles, written as it resolves with them", () => {
        const graph = recipeBoard()
        expect(lineOf(emitBoard(graph).code, "const soft = ")).toBe("const soft = blur(height, { radius: 4 })")
        // Height tiles (Tile on), Cells does not.
        const tiles = (id: string) => id.endsWith("-noise") ? graph.nodes.find(n => n.id === id)!.label === "Height" : undefined
        const code = emitBoard(graph, { outputTiles: tiles }).code
        expect(lineOf(code, "const soft = ")).toBe(`const soft = blur(height, { radius: 4, edges: "wrap" })`)
        expect(lineOf(code, "const bend = ")).toBe(`const bend = warp(cells, height, { strength: 8, edges: "clamp" })`)
        // The stamp tiles, but Scatter's Auto reads the Mask: none, so clamp.
        expect(lineOf(code, "const pebbles = ")?.includes(`edges: "clamp"`)).toBe(true)
    })

    test("a node with no code is a comment, and so is what needs it", () => {
        const r = emitBoard(recipeBoard())
        expect(r.code.includes(`// Resize "Small": no OJPlay code for this node yet`)).toBe(true)
        expect(r.code.includes(`// Blend "Needs Small": needs Resize "Small"`)).toBe(true)
        expect(r.skipped.map(s => s.label)).toEqual(["Small", "Needs Small"])
        expect(lineOf(r.code, "const cutout = ")).toBe(`const cutout = alphaMerge(cells, height, "red")`)
    })

    test("a Scatter's Mask is its mask option, and its Random output is .random (#1155)", () => {
        const { code } = emitBoard(recipeBoard())
        expect(lineOf(code, "const maskedPebbles = ")).toBe(`const maskedPebbles = scatter(dot, { mask: cells, count: 30, seed: 5 })`)
        expect(lineOf(code, "const randomTone = ")).toBe(`const randomTone = invert(pebbles.random)`)
    })

    test("OJPlay's node set: a node tex lacks is a comment, with what needs it", () => {
        const texNow = new Set(["noise", "invert", "levels", "gradientMap", "blend", "blur", "warp", "tile"])
        const nodes = Object.fromEntries(Object.entries(TEX_NODE_TABLE.nodes).filter(([k]) => texNow.has(k)))
        const r = emitBoard(recipeBoard(), { tex: { ...TEX_NODE_TABLE, nodes } })
        expect(r.code.includes(`// Normal Map "Normal": not in OJPlay's tex yet (normalMap)`)).toBe(true)
        expect(r.code.includes(`// Blend "Albedo": needs Ambient Occlusion "Cavity"`)).toBe(true)
        expect(lineOf(r.code, "const tint = ")).toBe(`const tint = gradientMap(height, { colors: [{ position: 0, color: "#30261c" }, { position: 1, color: "#c8b59a" }] })`)
    })

    test("a selection brings its upstream and nothing else; with no exporter it exports its ends", () => {
        const graph = recipeBoard()
        const soft = graph.nodes.find(n => n.label === "Soft")!.id
        const r = emitBoard(graph, { selection: [soft] })
        expect(r.bindings.map(b => b.name)).toEqual(["height", "soft"])
        expect(lineOf(r.code, "export ")).toBe("export { soft }")
        expect(lineOf(r.code, "const { ")).toBe(`const { blur, noise } = tex.canvas(${S})`)
    })

    test("names: a label that is an op or a keyword gets a number", () => {
        const g = new FixtureBuilder()
        const a = g.addNode({ type: "noise", x: 0, y: 0, label: "Noise" })
        const b = g.addNode({ type: "invert", x: 0, y: 0, label: "new" })
        g.connect(a, "out-image", b, "in-image")
        const r = emitBoard(g.build())
        expect(r.bindings.map(x => x.name)).toEqual(["noise2", "new2"])
    })
})

describe("OJPlay emitter: the props boards (OneJSv3 50b89dcb)", () => {
    test("shape, threshold, channel shuffle, distance and composite as tex spells them", () => {
        const r = emitBoard(leavesBoard())
        expect(r.skipped).toEqual([])
        expect(lineOf(r.code, "const lobe = ")).toBe(`const lobe = sdfShape({ size: 0.84, offsetX: -0.25, offsetY: -0.25 })`)
        expect(lineOf(r.code, "const blade = ")).toBe(`const blade = sdfShape("ellipse", { size: 0.8, rotation: 30, offsetX: -0.25, offsetY: 0.23, shapeHeight: 0.74 })`)
        expect(lineOf(r.code, "const leaf = ")).toBe(`const leaf = sdfShape("vesica", { size: 1, vesicaWidth: 0.92, vesicaHeight: 0.52, width: 32, height: 16 })`)
        expect(lineOf(r.code, "const cut = ")).toBe(`const cut = threshold(both, { threshold: 0.085 })`)
        expect(lineOf(r.code, "const cover = ")).toBe(`const cover = channelShuffle(leaves.image, { outR: "a", outG: "a", outB: "a", outA: "1" })`)
        expect(lineOf(r.code, "const depth = ")).toBe(`const depth = distance(bend, { maxDistance: 140, edges: "clamp" })`)
        expect(lineOf(r.code, "const rim = ")).toBe(`const rim = distance(cut, "outside", { maxDistance: 20 })`)
        expect(lineOf(r.code, "const stack = ")).toBe(`const stack = composite(ground, softDepth, stamp, tinted)`)
        expect(lineOf(r.code, "const gap = ")).toBe(`const gap = composite(cover, stamp)`)
    })

    test("a shape tex does not draw yet is a comment with what needs it; Shape's Distance is the image's sdf member (#1191 row 5)", () => {
        const r = emitBoard(leavesBoard({ lackingShape: true, distanceWire: true }))
        expect(r.code.includes(`// Shape "Star": OJPlay's tex draws circle, ellipse, vesica so far (star)`)).toBe(true)
        expect(r.code.includes(`// Invert "Needs Star": needs Shape "Star"`)).toBe(true)
        expect(lineOf(r.code, "const discField = ")).toBe(`const discField = sdfShape()`)
        expect(lineOf(r.code, "const needsField = ")).toBe(`const needsField = invert(discField.${SDF_SHAPE_DISTANCE})`)
        // The out-image wire is the call itself: the image first.
        expect(r.code.includes("blade.image")).toBe(false)
    })

    test("an older Shape off square is written without its stretch flag; a newer one, which keeps its proportions, is a comment (#1213)", () => {
        const g = new FixtureBuilder()
        g.addNode({ type: "sdfShape", x: 0, y: 0, label: "Old Bar", params: { shape: "vesica", width: 64, height: 16, stretch: true } as never })
        g.addNode({ type: "sdfShape", x: 200, y: 0, label: "New Bar", params: { shape: "vesica", width: 64, height: 16 } as never })
        g.addNode({ type: "sdfShape", x: 400, y: 0, label: "New Disc", params: { shape: "circle", width: S, height: S } as never })
        const r = emitBoard(g.build())
        expect(lineOf(r.code, "const oldBar = ")).toBe(`const oldBar = sdfShape("vesica", { width: 64, height: 16 })`)
        expect(r.code.includes("stretch:")).toBe(false)
        expect(r.skipped.map(x => `${x.label}: ${x.reason}`)).toEqual([
            "New Bar: OJPlay's tex stretches a shape on a canvas that is not square; this one keeps its proportions (#1213)",
        ])
        // On a square canvas the two spaces are one: the new disc is a call.
        expect(lineOf(r.code, "const newDisc = ")).toBe("const newDisc = sdfShape()")
    })

    test("a tex whose sdfShape takes stretch draws both spaces: the flag goes where it is set, and no Shape is a comment (#1213)", () => {
        const both = { ...TEX_NODE_TABLE.nodes.sdfShape, options: { ...TEX_NODE_TABLE.nodes.sdfShape.options, stretch: false } }
        const tex = { ...TEX_NODE_TABLE, nodes: { ...TEX_NODE_TABLE.nodes, sdfShape: both } }
        const g = new FixtureBuilder()
        g.addNode({ type: "sdfShape", x: 0, y: 0, label: "Old Bar", params: { shape: "vesica", width: 64, height: 16, stretch: true } as never })
        g.addNode({ type: "sdfShape", x: 200, y: 0, label: "New Bar", params: { shape: "vesica", width: 64, height: 16 } as never })
        const r = emitBoard(g.build(), { tex })
        expect(r.skipped).toEqual([])
        expect(lineOf(r.code, "const oldBar = ")).toBe(`const oldBar = sdfShape("vesica", { width: 64, height: 16, stretch: true })`)
        expect(lineOf(r.code, "const newBar = ")).toBe(`const newBar = sdfShape("vesica", { width: 64, height: 16 })`)
    })

    test("a tex whose sdfShape returns only the image: the Distance wire is a comment, the image is the call", () => {
        const one = { ...TEX_NODE_TABLE.nodes.sdfShape, outputs: ["image"], imageFirst: undefined, ports: undefined }
        const tex = { ...TEX_NODE_TABLE, nodes: { ...TEX_NODE_TABLE.nodes, sdfShape: one } }
        const r = emitBoard(leavesBoard({ distanceWire: true }), { tex })
        expect(r.code.includes(`// Invert "Needs Field": needs Shape "Disc Field"'s distance output`)).toBe(true)
        expect(r.code.includes("blade.image")).toBe(false)
        expect(lineOf(r.code, "const discField = ")).toBe(`const discField = sdfShape()`)
    })
})

describeIf(isGPUAvailable(), "OJPlay emitter: the round trip", () => {
    test("every node the code writes gives the board's pixels and tiles", async () => {
        const { emitted, compared } = await ojplayRoundTrip(recipeBoard(), "rock.mage", { width: S, height: S })
        expect(compared.filter(c => c.diff !== 0 || c.tiles !== c.boardTiles)).toEqual([])
        // Liveness: the whole recipe ran, not just the generators (every
        // binding but the material is compared).
        const nodes = new Set(compared.map(c => c.label.replace(/ out-\w+$/, "")))
        expect(nodes.size).toBe(emitted.bindings.length - 1)
        expect(compared.length).toBeGreaterThan(18)
    })

    test("the props boards' chain gives the board's pixels and tiles (shapes to composite)", async () => {
        const { emitted, compared } = await ojplayRoundTrip(leavesBoard(), "leaves-broad.mage", { width: S, height: S })
        expect(compared.filter(c => c.diff !== 0 || c.tiles !== c.boardTiles)).toEqual([])
        // Liveness: every binding was compared, the composites included.
        expect(new Set(compared.map(c => c.label.replace(/ out-\w+$/, ""))).size).toBe(emitted.bindings.length)
        expect(compared.some(c => c.label.startsWith("Stack")) && compared.some(c => c.label.startsWith("Gap"))).toBe(true)
    })

    test("a value past the slider (Block Size 256, as concrete.mage) draws as on the board", async () => {
        const g = new FixtureBuilder()
        const white = g.addNode({ type: "noise", x: 0, y: 0, label: "Slab Random White", params: { type: "white", tile: true, seed: 71, width: 512, height: 512 } })
        const px = g.addNode({ type: "pixelate", x: 200, y: 0, label: "Slab Random", params: { blockSize: 256 } })
        g.connect(white, "out-image", px, "in-image")
        const { compared } = await ojplayRoundTrip(g.build(), "concrete.mage", { width: 512, height: 512 })
        expect(compared.map(c => ({ label: c.label, diff: c.diff }))).toEqual([{ label: "Slab Random White", diff: 0 }, { label: "Slab Random", diff: 0 }])
    })
})

/** The nodes our texture recipes are built from, by display name. */
const RECIPE_NODES = [
    "Noise", "Gradient", "Solid Color", "Scatter", "Levels", "Curves", "Auto Levels", "Invert", "Threshold",
    "Histogram Scan", "Gradient Map", "HSL Adjust", "Channel Math", "Blend", "Mask", "Alpha Merge", "Blur", "Warp",
    "Directional Warp", "Slope Blur", "Pixelate", "Tile", "Normal Map", "Curvature", "Ambient Occlusion", "Material", "Material Preview",
]

describe("OJPlay emitter: every recipe node has code (the gate)", () => {
    test("each node of the recipes has a script op the emitter writes", () => {
        const byName = new Map(getNodeRegistry().getAll().map(d => [d.displayName, d.type as string]))
        const ops = new Set(SCRIPT_OP_SPECS.map(s => s.nodeType as string))
        const problems: string[] = []
        for (const name of RECIPE_NODES) {
            const type = byName.get(name)
            if (!type) problems.push(`"${name}" is no node's display name: fix RECIPE_NODES`)
            else if (!ops.has(type)) problems.push(`${name} (${type}) has no script op: add one to js/src/nodes/scriptapi/textureSpecs.ts through the node's sync core`)
        }
        expect(problems).toEqual([])
    })
})
