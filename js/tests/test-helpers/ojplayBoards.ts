// Six small texture boards for the OJPlay emitter (ojplay-tex-table.test.tsx).
// Between them they use every node tex shares with Magerie that a texture
// board needs, with the options that once emitted wrong: an unlocked noise, a
// canvas that is not square, a scatter's random output, an atlas of cells.

import type { DocumentGraph, DocumentNode } from "../../src/document"
import type { NodeParamsMap, NodeType } from "../../src/node-types"
import { FixtureBuilder } from "../../src/fixtures/helpers"

export interface OJPlayBoard {
    name: string
    canvas: { width: number; height: number }
    graph: DocumentGraph
}

type Node = DocumentNode<NodeType>
/** What feeds a port: a node's image, or [node, its output port]. */
type From = Node | [Node, string]

class Board {
    private g = new FixtureBuilder()
    private x = 0
    constructor(private name: string, private width: number, private height: number) {}

    /** A node with its wires, by input port ("image" is in-image). */
    add<T extends NodeType>(type: T, label: string, params: Partial<NodeParamsMap[T]> = {}, wires: Record<string, From> = {}): Node {
        const node = this.g.addNode({ type, label, params, x: (this.x += 200), y: 0 }) as unknown as Node
        for (const [port, from] of Object.entries(wires)) {
            const [source, out] = Array.isArray(from) ? from : [from, "image"]
            this.g.connect(source, `out-${out}`, node, `in-${port}`)
        }
        return node
    }

    noise(label: string, params: Partial<NodeParamsMap["noise"]>): Node {
        return this.add("noise", label, { type: "perlin", aspect: "square", bitDepth: "8", width: this.width, height: this.height, ...params })
    }
    ramp(label: string, angle: number, from = "#000000", to = "#ffffff", size = [this.width, this.height]): Node {
        return this.add("gradient", label, { type: "linear", bitDepth: "32", angle, colors: [{ position: 0, color: from }, { position: 1, color: to }], width: size[0], height: size[1] })
    }
    flat(label: string, color: string): Node {
        return this.add("solidColor", label, { color, width: this.width, height: this.height })
    }
    levels(label: string, image: From, inputBlack: number, inputWhite: number, rest: Partial<NodeParamsMap["levels"]> = {}): Node {
        return this.add("levels", label, { inputBlack, inputWhite, ...rest }, { image })
    }
    blend(label: string, mode: NodeParamsMap["blend"]["mode"], a: From, b: From, opacity = 1): Node {
        return this.add("blend", label, { mode, opacity }, { a, b })
    }
    colour(label: string, image: From, ...colors: string[]): Node {
        return this.add("gradientMap", label, { colors: colors.map((color, i) => ({ position: i / (colors.length - 1), color })) }, { image })
    }
    /** One channel as an opaque grey picture. */
    channel(label: string, image: From, c: "r" | "g" | "a"): Node {
        return this.add("channelShuffle", label, { outR: c, outG: c, outB: c, outA: "1" }, { image })
    }
    deliver(file: string, image: From, alpha?: From): Node {
        return this.add("export", file, { filePath: `/textures/${file}` }, alpha ? { image, alpha } : { image })
    }
    /** The look-at-it copy: three by three, never delivered. */
    seamCheck(image: From): void {
        const small = this.add("resize", "Small", { mode: "pixels", width: this.width / 2, height: this.height / 2, lockAspect: false, filter: "nearest" }, { image })
        this.deliver(`${this.name}-3x3.png`, this.add("tile", "Three By Three", { repeatX: 3, repeatY: 3 }, { image: small }))
    }
    done(): OJPlayBoard {
        return { name: this.name, canvas: { width: this.width, height: this.height }, graph: this.g.build() }
    }
}

/** A petal, lit on one half, cut out by its own height. */
function petal(b: Board, name: string, width: number, height: number, seed: number): Node {
    const size = [width, height]
    const dome = b.add("gradient", `${name} Dome`, { type: "radial", bitDepth: "32", angle: 0, colors: [{ position: 0, color: "#ffffff" }, { position: 1, color: "#000000" }], width, height })
    const taper = b.blend(`${name} Tapered`, "multiply", dome, b.ramp(`${name} Stalk`, 270, "#737373", "#ffffff", size))
    const wobble = b.noise(`${name} Lobe Noise`, { scale: 3, octaves: 2, persistence: 0.4, seed, width, height })
    const bent = b.add("warp", `${name} Wobbled`, { strength: 2.5, edges: "clamp" }, { image: taper, displacement: wobble })
    const notches = b.levels(`${name} Notches`, b.colour(`${name} Bands`, b.ramp(`${name} Along`, 90, "#000000", "#ffffff", size), "#000000", "#ffffff", "#000000", "#ffffff"), 0, 1, { outputWhite: 0.15 })
    const body = b.add("channelMath", `${name} Body`, { operation: "subtract", channels: "rgb" }, { a: bent, b: notches })
    const across = b.ramp(`${name} Across`, 0, "#000000", "#ffffff", size)
    const middle = b.add("solidColor", `${name} Middle`, { color: "#808080ff", width, height })
    const rib = b.levels(`${name} Rib`, b.blend(`${name} From Middle`, "difference", across, middle), 0, 0.05, { outputBlack: 0.82 })
    const lit = b.blend(`${name} Lit`, "multiply", b.levels(`${name} Form`, body, 0.2525, 0.2925, { outputBlack: 0.45 }), b.levels(`${name} Half`, across, 0.45, 0.55, { outputBlack: 0.7 }))
    return b.add("alphaMerge", `${name} Stamp`, { alphaChannel: "luma" }, { rgb: b.blend(`${name} With Rib`, "multiply", lit, rib), alpha: b.levels(`${name} Cut`, body, 0.2525, 0.2925) })
}

/** Fallen petals in two layers, tiling. */
function petals(): OJPlayBoard {
    const b = new Board("petals", 512, 512)
    const strewn = (name: string, stamp: Node, count: number, seed: number) =>
        b.add("scatter", name, { layout: "random", count, seed, scaleMin: 0.8, scaleMax: 1.2, rotationRange: 360, edges: "wrap", width: 512, height: 512 }, { image: stamp })
    const under = strewn("Under Petals", petal(b, "Broad Petal", 26, 40, 7), 900, 12)
    const over = strewn("Over Petals", petal(b, "Slim Petal", 24, 44, 8), 520, 13)
    const shade = b.blend("Under Shade", "multiply", b.blend("Under Tone", "normal", b.flat("Under Grey", "#404040ff"), b.channel("Under Random", [under, "random"], "r"), 0.35), b.blend("Under Light", "normal", b.flat("Under Base", "#000000ff"), under))
    const tone = b.blend("Over Light", "multiply", b.flat("Over Grey", "#b0b0b0ff"), b.blend("Over Detail", "normal", b.flat("Over Base", "#000000ff"), over))
    const cover = b.levels("Over Cover", b.channel("Over Alpha", over, "a"), 0.45, 0.55)
    const contact = b.add("invert", "Contact", {}, { image: b.levels("Contact Dark", b.add("blur", "Contact Shade", { radius: 6, edges: "wrap" }, { image: cover }), 0, 1, { outputWhite: 0.55 }) })
    const layered = b.blend("Layered", "normal", b.blend("With Contact", "multiply", shade, contact), b.add("mask", "Over Cut Out", {}, { image: tone, mask: cover }))
    const light = b.blend("Broad Light", "softLight", layered, b.noise("Broad Light Noise", { scale: 2, octaves: 2, seed: 5, tile: true }), 0.5)
    const colour = b.colour("Petal Colour", light, "#3a1c2c", "#a8506c", "#f0c8c0")
    b.deliver("petals.png", colour)
    b.seamCheck(colour)
    return b.done()
}

/** An atlas: four cells, each a sprig of petals on its own part of the sheet. */
function sprigSheet(): OJPlayBoard {
    const b = new Board("sprig-sheet", 1024, 1024)
    const stamp = petal(b, "Petal", 100, 200, 21)
    let grey: Node = b.flat("Sheet Grey", "#808080ff")
    let cover: Node = b.flat("Sheet Empty", "#000000ff")
    for (let cell = 0; cell < 4; cell++) {
        const at = [cell % 2 === 0 ? -256 : 256, cell < 2 ? -256 : 256]
        for (let leaf = 0; leaf < 3; leaf++) {
            const name = `Cell ${cell + 1} Petal ${leaf + 1}`
            const angle = leaf * 120 + cell * 17
            const turn = (angle * Math.PI) / 180
            const placed = b.add("transform", name, { translateX: Math.round(at[0] + 90 * Math.sin(turn)), translateY: Math.round(at[1] - 90 * Math.cos(turn)), scale: 0.9 + leaf * 0.11, rotation: angle }, {
                image: b.add("alphaMerge", `${name} On Sheet`, { alphaChannel: "luma" }, { rgb: grey, alpha: b.levels(`${name} Dome`, sheetDome(b, name), 0.7421875, 0.77734375) }),
            })
            const alpha = b.channel(`${name} Alpha`, placed, "a")
            const kept = b.add("mask", `${name} Cut Out`, {}, { image: b.flat(`${name} Tone`, ["#4d4d4dff", "#888888ff", "#a8a8a8ff"][leaf]), mask: alpha })
            grey = b.blend(`${name} On`, "normal", grey, kept)
            cover = b.blend(`${name} Cover`, "lighten", cover, alpha)
        }
    }
    const spots = b.add("scatter", "Loose Petals", { layout: "random", count: 20, seed: 42, scaleMin: 0.4, scaleMax: 0.7, rotationRange: 180, edges: "clamp", width: 1024, height: 1024 }, { image: stamp, mask: b.add("invert", "Bare Sheet", {}, { image: cover }) })
    const all = b.blend("Sheet With Loose", "normal", grey, spots)
    b.deliver("sprig-sheet.png", b.colour("Sprig Colour", all, "#203018", "#6c8c40", "#d8e0a0"), cover)
    return b.done()
}

function sheetDome(b: Board, name: string): Node {
    return b.add("gradient", `${name} Round`, { type: "radial", bitDepth: "32", angle: 0, centerX: 0.5, centerY: 0.5, colors: [{ position: 0, color: "#ffffff" }, { position: 1, color: "#000000" }], width: 1024, height: 1024 })
}

/** Bricks with their own tones, worn edges and a normal map. */
function brickWall(): OJPlayBoard {
    const b = new Board("brick-wall", 256, 256)
    const grid = b.add("tileGrid", "Bricks", { columns: 4, rows: 8, rowOffset: 0.5, offsetJitter: 0.15, lengthJitter: 0.45, sizeJitter: 0, jointWidth: 0.07, bevel: 0.16, round: 0.04, heightJitter: 0.25, seed: 9, bitDepth: "32", width: 256, height: 256 })
    const grit = b.noise("Grit", { type: "white", scale: 24, octaves: 1, seed: 4, tile: true })
    const chips = b.noise("Chips", { scale: 9, octaves: 3, seed: 6, tile: true, bitDepth: "32" })
    const worn = b.add("slopeBlur", "Worn", { intensity: 2.5, samples: 16, mode: "min", edges: "wrap" }, { image: grid, slope: chips })
    const height = b.blend("Height", "overlay", worn, grit, 0.35)
    const tone = b.blend("Brick Tones", "multiply", b.colour("Clay", b.channel("Brick Random", [grid, "random"], "r"), "#7a3c28", "#a85c3c", "#c08058"), b.levels("Fall Off", b.channel("Brick Down", [grid, "uv"], "g"), 0, 1, { outputBlack: 0.82 }))
    const joints = b.levels("Brick Cover", grid, 0.05, 0.2)
    const colour = b.blend("On Mortar", "normal", b.colour("Mortar", grit, "#8c8478", "#b0a898"), b.add("mask", "Bricks Cut Out", {}, { image: tone, mask: joints }))
    const edges = b.add("curvature", "Edges", { intensity: 1.2, mode: "convex", edges: "wrap" }, { image: height })
    const lit = b.blend("Edges Lit", "screen", colour, b.levels("Edge Light", edges, 0.55, 1, { outputWhite: 0.42000000000000004 }), 0.4)
    b.deliver("brick-wall.png", b.add("hslAdjust", "Drier", { saturation: -0.12 }, { image: lit }), height)
    b.deliver("brick-wall-normal.png", b.add("normalMap", "Normal", { strength: 1.8, flipY: true, smoothRadius: 1, edges: "wrap" }, { image: height }))
    b.seamCheck(lit)
    return b.done()
}

/** One tall board: the canvas is not square, and the grain runs with it. */
function woodBoard(): OJPlayBoard {
    const b = new Board("wood-board", 256, 512)
    const fibres = b.noise("Fibres", { scale: 40, scaleY: 3, scaleLock: false, octaves: 3, seed: 31, tile: true })
    const rings = b.noise("Rings", { scale: 6, scaleY: 1, scaleLock: false, fractal: "ridged", octaves: 2, seed: 32, tile: true, bitDepth: "32" })
    const broad = b.noise("Broad", { scale: 2, octaves: 2, seed: 33, tile: true })
    const bent = b.add("warp", "Bent Rings", { strength: 12, edges: "wrap" }, { image: rings, displacement: broad })
    const pulled = b.add("directionalWarp", "Pulled Fibres", { angle: 90, intensity: 18, bothWays: false, edges: "wrap" }, { image: fibres, intensity: broad })
    const height = b.blend("Grain", "softLight", b.levels("Ring Tone", bent, 0.2, 0.9, { gamma: 0.8 }), pulled, 0.8)
    const nail = b.add("gradient", "Nail", { type: "radial", bitDepth: "8", angle: 0, colors: [{ position: 0, color: "#ffffff" }, { position: 1, color: "#000000" }], width: 24, height: 24 })
    const nails = b.add("scatter", "Nails", { layout: "grid", count: 20, gridX: 1, gridY: 4, positionJitter: 0, seed: 42, scaleMin: 1, scaleMax: 1, rotationRange: 0, edges: "clamp", width: 256, height: 512 }, { image: b.add("alphaMerge", "Nail Stamp", { alphaChannel: "luma" }, { rgb: nail, alpha: b.levels("Nail Cut", nail, 0.45, 0.55) }) })
    const colour = b.colour("Wood Colour", height, "#4a3020", "#8c6440", "#c8a070")
    b.deliver("wood-board.png", b.blend("With Nails", "normal", colour, nails, 0.75))
    b.deliver("wood-board-normal.png", b.add("normalMap", "Wood Normal", { strength: 1.4, flipY: true, smoothRadius: 1, edges: "wrap" }, { image: height }))
    return b.done()
}

/** Pebbles in sand: cells for the stones, a repeat of a finer patch. */
function pebbleBed(): OJPlayBoard {
    const b = new Board("pebble-bed", 256, 256)
    const cells = b.noise("Cells", { type: "voronoi", voronoiMode: "f2-f1", scale: 7, octaves: 1, seed: 81, tile: true, bitDepth: "32" })
    const domes = b.noise("Domes", { type: "voronoi", voronoiMode: "f1", scale: 7, octaves: 1, seed: 81, tile: true, bitDepth: "32" })
    const stones = b.levels("Stones", cells, 0.05, 0.2)
    const sand = b.add("tile", "Finer Sand", { repeatX: 2, repeatY: 2 }, { image: b.noise("Sand", { scale: 24, octaves: 4, persistence: 0.6, seed: 82, tile: true }) })
    const round = b.blend("Round", "multiply", b.add("invert", "Up", { channels: "rgb" }, { image: domes }), stones)
    const height = b.blend("Bed Height", "lighten", round, b.levels("Low Sand", sand, 0, 1, { outputWhite: 0.3 }))
    const dark = b.add("channelMath", "Hollows", { operation: "subtract", channels: "rgb" }, { a: b.add("blur", "Around", { radius: 8, quality: "medium", edges: "wrap" }, { image: height }), b: height })
    const colour = b.blend("Stones On Sand", "normal", b.colour("Sand Colour", sand, "#a08c68", "#d8c8a0"), b.add("mask", "Stones Cut Out", {}, { image: b.colour("Stone Colour", height, "#50545a", "#9aa0a4"), mask: stones }))
    b.deliver("pebble-bed.png", b.blend("Hollows Dark", "difference", colour, b.levels("Hollow Tone", dark, 0, 0.6, { outputWhite: 0.12 })))
    b.seamCheck(colour)
    return b.done()
}

/** Trowelled clay: layers of noise at five octave counts, softened. */
function clay(): OJPlayBoard {
    const b = new Board("clay", 512, 512)
    const layers = [1, 2, 3, 4, 5].map(octaves => b.noise(`Clay ${octaves}`, { scale: octaves * 2, octaves, persistence: 0.45, seed: 60 + octaves, tile: true, width: 256, height: 256 }))
    const mixed = layers.slice(1).reduce((under, over, i) => b.blend(`Mix ${i + 1}`, "overlay", under, over, 0.6), layers[0])
    const swept = b.add("warp", "Swept", { strength: 40, edges: "wrap" }, { image: mixed, displacement: layers[1] })
    const height = b.add("slopeBlur", "Pressed", { intensity: 1.5, samples: 16, mode: "min", edges: "wrap" }, { image: swept, slope: b.add("blur", "Soft Clay", { radius: 3, quality: "medium", edges: "wrap" }, { image: layers[2] }) })
    const colour = b.colour("Clay Colour", b.levels("Clay Tone", height, 0.2, 0.8, { gamma: 1.3 }), "#a48c70", "#c8b094", "#e4d4bc")
    b.deliver("clay.png", b.blend("Stains", "multiply", colour, b.levels("Stain Tone", layers[3], 0, 1, { outputBlack: 0.7 }), 0.5))
    b.deliver("clay-normal.png", b.add("normalMap", "Clay Normal", { strength: 1.2, flipY: true, smoothRadius: 1, edges: "wrap" }, { image: height }))
    return b.done()
}

/** Every board, built anew. */
export function ojplayBoards(): OJPlayBoard[] {
    return [petals(), sprigSheet(), brickWall(), woodBoard(), pebbleBed(), clay()]
}
