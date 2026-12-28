// Painted colours (glTF's COLOR_0, docs/design/3d-vertex-normals.md): a
// colour a corner, multiplied into the material's colour in linear light, on
// a Mesh and on a Scene. They come in from a .glb, travel through every edit,
// save as version 8 and export again; a mesh without them saves as it did.

import { describe, describeIf, test, expect, afterEach, readTexture } from "./framework"
import { isGPUAvailable } from "../src/pipeline"
import { copyMeshToNode, meshForNode, peekMeshForNode, releaseAllMeshes } from "../src/mesh"
import { inflate } from "../src/lottie"
import type { MeshOp } from "../src/magerie"
import { checkEveryOpRoundTrips } from "./mesh-round-trip"
import { pngOf } from "./test-helpers/madeTileGlb"

type Rgba = [number, number, number, number]
type Store = "f32" | "u8" | "u16"

const made: string[] = []
const scenes: string[] = []
const textures: string[] = []
let undoCheck: (() => void) | null = null

function release(): void {
    undoCheck?.()
    undoCheck = null
    for (const id of made.splice(0)) magerie.mesh!.release(id)
    for (const id of scenes.splice(0)) magerie.scene!.release(id)
    for (const t of textures.splice(0)) magerie.gpu!.releaseTexture(t)
    releaseAllMeshes()
}

interface Panel {
    /** Four corners' colours from the lower left round: absent, no COLOR_0. */
    colors?: [Rgba, Rgba, Rgba, Rgba]
    /** The second triangle's (corners 0, 2, 3), when it differs. */
    second?: [Rgba, Rgba, Rgba]
    /** Its panel's lower-left corner (one metre a side). */
    x?: number
}
interface FileOptions {
    store?: Store
    rgb?: boolean
    factor?: Rgba
    picture?: Uint8Array
    blend?: boolean
    /** No material at all. */
    bare?: boolean
    /** Break the colours: too few of them, or a component type glTF does not allow. */
    broken?: "short" | "type"
}

/** An unlit .glb: each panel two triangles facing +Z, a primitive each. */
function panelsGlb(panels: Panel[], o: FileOptions = {}): ArrayBuffer {
    const parts: Uint8Array[] = [], accessors: object[] = []
    const add = (bytes: Uint8Array, accessor: object) => {
        parts.push(bytes)
        accessors.push({ bufferView: parts.length - 1, ...accessor })
        return parts.length - 1
    }
    const floats = (v: number[]) => new Uint8Array(new Float32Array(v).buffer)
    const width = o.rgb ? 3 : 4
    const primitives = panels.map(p => {
        const x = p.x ?? 0
        const at = [[x, 0], [x + 1, 0], [x + 1, 1], [x, 1]]
        const order = [0, 1, 2, 0, 2, 3]
        const attributes: Record<string, number> = {
            POSITION: add(floats(order.flatMap(k => [at[k][0], at[k][1], 0])), { componentType: 5126, count: 6, type: "VEC3", min: [x, 0, 0], max: [x + 1, 1, 0] }),
            TEXCOORD_0: add(floats(order.flatMap(k => [at[k][0] - x, at[k][1]])), { componentType: 5126, count: 6, type: "VEC2" }),
        }
        if (p.colors) {
            const c = p.colors
            const each = [c[0], c[1], c[2], ...(p.second ?? [c[0], c[2], c[3]])].flatMap(v => v.slice(0, width))
            const store = o.store ?? "f32"
            const bytes = store === "f32" ? floats(each)
                : store === "u8" ? new Uint8Array(each.map(v => Math.round(v * 255)))
                    : new Uint8Array(new Uint16Array(each.map(v => Math.round(v * 65535))).buffer)
            attributes.COLOR_0 = add(bytes, {
                componentType: o.broken === "type" ? 5122 : store === "f32" ? 5126 : store === "u8" ? 5121 : 5123,
                ...(store === "f32" ? {} : { normalized: true }), count: o.broken === "short" ? 5 : 6, type: o.rgb ? "VEC3" : "VEC4",
            })
        }
        return { attributes, ...(o.bare ? {} : { material: 0 }) }
    })
    if (o.picture) parts.push(o.picture)
    let size = 0
    const at = parts.map(p => {
        const here = size
        size += Math.ceil(p.length / 4) * 4
        return here
    })
    const bin = new Uint8Array(size)
    parts.forEach((p, i) => bin.set(p, at[i]))
    let text = JSON.stringify({
        asset: { version: "2.0" }, extensionsUsed: ["KHR_materials_unlit"],
        buffers: [{ byteLength: size }], bufferViews: parts.map((p, i) => ({ buffer: 0, byteOffset: at[i], byteLength: p.length })), accessors,
        ...(o.picture ? { images: [{ bufferView: parts.length - 1, mimeType: "image/png" }], textures: [{ source: 0 }] } : {}),
        ...(o.bare ? {} : { materials: [{
            name: "paint", doubleSided: true, extensions: { KHR_materials_unlit: {} }, ...(o.blend ? { alphaMode: "BLEND" } : {}),
            pbrMetallicRoughness: { ...(o.factor ? { baseColorFactor: o.factor } : {}), ...(o.picture ? { baseColorTexture: { index: 0 } } : {}) },
        }] }),
        meshes: [{ primitives }], nodes: [{ mesh: 0 }], scenes: [{ nodes: [0] }], scene: 0,
    })
    while (text.length % 4 !== 0) text += " "
    const out = new Uint8Array(28 + text.length + size)
    const dv = new DataView(out.buffer)
    ;[0x46546c67, 2, out.length, text.length, 0x4e4f534a].forEach((v, i) => dv.setUint32(i * 4, v, true))
    for (let i = 0; i < text.length; i++) out[20 + i] = text.charCodeAt(i)
    dv.setUint32(20 + text.length, size, true)
    dv.setUint32(24 + text.length, 0x004e4942, true)
    out.set(bin, 28 + text.length)
    return out.buffer
}

const RED: Rgba = [1, 0, 0, 1], DIM: Rgba = [0.2, 0.5, 0.05, 1], WHITE: Rgba = [1, 1, 1, 1]
const all = (c: Rgba): [Rgba, Rgba, Rgba, Rgba] => [c, c, c, c]

function run(id: string, op: MeshOp): NonNullable<ReturnType<NonNullable<typeof magerie.mesh>["apply"]>> {
    const done = magerie.mesh!.apply(id, op)
    if (done === null) throw new Error(magerie.mesh!.lastError())
    return done
}
function empty(): string {
    const id = magerie.mesh!.create()!
    made.push(id)
    return id
}
function imported(bytes: ArrayBuffer): string {
    const id = empty()
    run(id, { op: "import", data: magerie.crypto.base64Encode(bytes) })
    return id
}

/** Every face's corners: where each is and the colour it carries. */
function corners(id: string): Array<{ face: number; at: string; color: number[] }> {
    const e = magerie.mesh!.elements(id)!
    const place = new Map(e.verts.map(v => [v.id, v.co]))
    return e.faces.flatMap(f => (f.colors ?? []).map((color, k) => ({
        face: f.id, at: place.get(f.verts[k])!.map(n => Math.round(n * 1000) / 1000).join(","), color,
    })))
}
const painted = (id: string) => corners(id).length > 0
const versionOf = (bytes: ArrayBuffer) => new DataView(bytes).getUint16(6, true)

const toLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
const toEncoded = (c: number) => (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055)
/** An encoded colour under a painted one, 0 to 255. */
const under = (base: number[], paint: number[]) => base.map((b, k) => toEncoded(toLinear(b) * paint[k]) * 255)

const SIDE = 128
const camera = (x = 0.5) => ({ yaw: 0, pitch: 0, distance: 6, fovY: 20, ortho: true, target: [x, 0.5, 0] as [number, number, number] })
// Ortho: the view is as tall as the perspective one at the target.
const SPAN = 2 * 6 * Math.tan(10 * Math.PI / 180)
function pixel(textureId: string, x: number, y: number, centre: number): number[] {
    const p = readTexture(textureId)!.at(Math.round(SIDE * (0.5 + (x - centre) / SPAN)), Math.round(SIDE * (0.5 - (y - 0.5) / SPAN)))
    return [p.r, p.g, p.b, p.a]
}
function meshPixel(id: string, x: number, y: number, centre = 0.5, surfaceColor?: Rgba): number[] {
    const out = magerie.mesh!.render(id, { width: SIDE, height: SIDE, selection: false, camera: camera(centre), ...(surfaceColor ? { surfaceColor } : {}) })!
    textures.push(out.textureId)
    return pixel(out.textureId, x, y, centre)
}
function scenePixel(file: ArrayBuffer, x: number, y: number): number[] {
    const id = magerie.scene!.create()!
    scenes.push(id)
    if (!magerie.scene!.importGlb(id, file)) throw new Error(magerie.scene!.lastError())
    const out = magerie.scene!.render(id, { width: SIDE, height: SIDE, supersample: 1, camera: camera() })!
    textures.push(out.textureId)
    return pixel(out.textureId, x, y, 0.5)
}
/** The mesh wired into a Scene, standing where it stands on its own. */
function wiredPixel(id: string, x: number, y: number): number[] {
    const snap = magerie.mesh!.snapshot(id)!
    const scene = magerie.scene!.create()!
    scenes.push(scene)
    const wired = magerie.scene!.setWired(scene, [{ port: "in-object-1", name: "Panel", mesh: snap, albedos: [] }])
    magerie.mesh!.releaseSnapshot(snap)
    if (!wired || !magerie.scene!.apply(scene, { op: "set", object: "Panel", field: "position", value: [0, 0, 0] })) throw new Error(magerie.scene!.lastError())
    const out = magerie.scene!.render(scene, { width: SIDE, height: SIDE, supersample: 1, camera: camera() })!
    textures.push(out.textureId)
    return pixel(out.textureId, x, y, 0.5)
}
function expectNear(got: number[], want: number[], within = 2): void {
    expect(got.slice(0, want.length).filter((c, k) => Math.abs(c - want[k]) > within).length === 0 ? "near" : `${got} for ${want.map(Math.round)}`).toBe("near")
}

describe("painted colours from a .glb", () => {
    afterEach(release)

    test("floats, bytes and shorts, three numbers or four, all come in as the same colours", () => {
        for (const store of ["f32", "u8", "u16"] as Store[]) {
            for (const rgb of [false, true]) {
                const id = imported(panelsGlb([{ colors: [RED, DIM, WHITE, DIM] }], { store, rgb }))
                const found = corners(id)
                expect(found.length).toBe(6)
                const want: Record<string, Rgba> = { "0,0,0": RED, "1,0,0": DIM, "1,1,0": WHITE, "0,1,0": DIM }
                const off = found.filter(c => c.color.some((v, k) => Math.abs(v - want[c.at][k]) > 0.003))
                expect(off).toEqual([])
            }
        }
    })

    test("a primitive without colours beside one with them is white, and a file with none has no layer", () => {
        const id = imported(panelsGlb([{ colors: all(RED) }, { x: 2 }]))
        expect(corners(id).filter(c => c.at.startsWith("2") || c.at.startsWith("3")).map(c => c.color)).toEqual(Array.from({ length: 6 }, () => WHITE))
        expect(painted(imported(panelsGlb([{}])))).toBe(false)
    })

    test("colours past 0 to 1 are held to it, and one that is not a number is white", () => {
        const id = imported(panelsGlb([{ colors: all([2, -1, NaN, 0.5]) }]))
        expect(corners(id)[0].color).toEqual([1, 0, 1, 0.5])
    })

    test("colours the reader cannot take leave the mesh unpainted, never unread", () => {
        for (const broken of ["short", "type"] as const) {
            const id = imported(panelsGlb([{ colors: all(RED) }], { broken }))
            expect(magerie.mesh!.info(id)!.triangles).toBe(2)
            expect(painted(id)).toBe(false)
        }
    })
})

describeIf(isGPUAvailable(), "painted colours, drawn (GPU)", () => {
    afterEach(release)

    test("with no picture: the material's colour times the painted one in linear light, on a Mesh and a Scene", () => {
        const file = panelsGlb([{ colors: all(DIM) }])
        const want = under([1, 1, 1], DIM)
        expectNear(meshPixel(imported(file), 0.5, 0.5), want)
        expectNear(scenePixel(file, 0.5, 0.5), want)
    })

    test("over a picture: the picture times the painted colour, on a Mesh and a Scene", () => {
        const texel: [number, number, number] = [200, 100, 50]
        const file = panelsGlb([{ colors: all(DIM) }], { picture: pngOf(4, 4, () => texel) })
        const want = under(texel.map(c => c / 255), DIM)
        expectNear(scenePixel(file, 0.5, 0.5), want)
        // The same file with no colours: the picture as it is, so the paint is what differs.
        expectNear(scenePixel(panelsGlb([{}], { picture: pngOf(4, 4, () => texel) }), 0.5, 0.5), texel)
    })

    test("a material's own factor under the paint: the file's linear product, the same on a Mesh and a Scene", () => {
        const factor: Rgba = [0.5, 0.25, 0.8, 1]
        const file = panelsGlb([{ colors: all(DIM) }], { factor })
        const want = factor.slice(0, 3).map((f, k) => toEncoded(f * DIM[k]) * 255)
        expectNear(meshPixel(imported(file), 0.5, 0.5), want)
        expectNear(scenePixel(file, 0.5, 0.5), want)
    })

    test("a material's plain colour: the same on a Mesh, in a Scene, and on a Mesh wired into a Scene", () => {
        const factor: Rgba = [0.5, 0.25, 0.05, 1]
        const file = panelsGlb([{}], { factor })
        const want = factor.slice(0, 3).map(f => toEncoded(f) * 255)
        const id = imported(file)
        expectNear(meshPixel(id, 0.5, 0.5), want)
        expectNear(scenePixel(file, 0.5, 0.5), want)
        expectNear(wiredPixel(id, 0.5, 0.5), want)
    })

    test("six plain white materials with painted corners and no picture: each draws its paint alone, never over the grey", () => {
        const paints: Rgba[] = [DIM, RED, WHITE, [0.05, 0.05, 0.4, 1], [0.6, 0.6, 0.6, 1], [0, 0.3, 0.3, 1]]
        const id = imported(panelsGlb(paints.map((c, x) => ({ x, colors: all(c) }))))
        const e = magerie.mesh!.elements(id)!
        const left = new Map(e.verts.map(v => [v.id, v.co[0]]))
        paints.forEach((_, i) => {
            run(id, { op: "slots", set: [{ slot: i, name: `white ${i + 1}`, unlit: true }] })
            run(id, { op: "part", part: i + 1, faces: e.faces.filter(f => Math.min(...f.verts.map(v => left.get(v)!)) === i).map(f => f.id) })
            run(id, { op: "parts", set: [{ part: i + 1, slot: i }] })
        })
        const shown = magerie.mesh!.info(id)!
        // Slot 0 is the file's; nobody coloured the rest, so only the paint keeps the grey away.
        expect(shown.slots.map(slot => slot.white)).toEqual([true, undefined, undefined, undefined, undefined, undefined])
        expect(shown.slots.map(slot => slot.color)).toEqual(paints.map(() => [1, 1, 1, 1]))
        expect(paints.map((_, i) => shown.parts!.find(part => part.part === i + 1)?.slot)).toEqual([0, 1, 2, 3, 4, 5])
        paints.forEach((c, i) => expectNear(meshPixel(id, i + 0.5, 0.5, i + 0.5), under([1, 1, 1], c.slice(0, 3))))
        expectNear(wiredPixel(id, 0.5, 0.5), under([1, 1, 1], DIM))
    })

    test("the colour runs between corners in linear light", () => {
        const file = panelsGlb([{ colors: [[0, 0, 0, 1], WHITE, WHITE, [0, 0, 0, 1]] }])
        for (const x of [0.25, 0.5, 0.75]) {
            const want = under([1, 1, 1], [x, x, x])
            expectNear(meshPixel(imported(file), x, 0.5), want, 4)
            expectNear(scenePixel(file, x, 0.5), want, 4)
        }
    })

    test("painted alpha thins a see-through material and leaves a solid one solid", () => {
        const half = all([1, 1, 1, 0.5])
        const solid = scenePixel(panelsGlb([{ colors: half }]), 0.5, 0.5)
        const thin = scenePixel(panelsGlb([{ colors: half }], { blend: true }), 0.5, 0.5)
        expect(solid[3]).toBe(255)
        expect(thin[3]).toBeGreaterThan(100)
        expect(thin[3]).toBeLessThan(156)
    })

    test("a mesh with no material and no colours keeps the editor's own surface colour", () => {
        const id = imported(panelsGlb([{}], { bare: true }))
        const out = magerie.mesh!.render(id, { width: SIDE, height: SIDE, selection: false, shading: "unlit", camera: camera(), surfaceColor: [0.5, 0.5, 0.5, 1] })!
        textures.push(out.textureId)
        expectNear(pixel(out.textureId, 0.5, 0.5, 0.5), [128, 128, 128])
    })

    test("a plain white material, its colour given or left out, is white on a Mesh, in a Scene and wired into one", () => {
        for (const file of [panelsGlb([{}], { factor: WHITE }), panelsGlb([{}])]) {
            const id = imported(file)
            expectNear(meshPixel(id, 0.5, 0.5), [255, 255, 255])
            expectNear(scenePixel(file, 0.5, 0.5), [255, 255, 255])
            expectNear(wiredPixel(id, 0.5, 0.5), [255, 255, 255])
        }
        // One with a picture draws that, and nobody gave it a colour.
        expect(magerie.mesh!.info(imported(panelsGlb([{}], { picture: pngOf(4, 4, () => [9, 9, 9]) })))!.slots[0].white).toBe(undefined)
    })

    test("Tris to Quads draws the same, colour borders and all", () => {
        const id = imported(panelsGlb([
            { colors: [RED, DIM, WHITE, DIM] },
            { x: 1, colors: all(RED), second: [DIM, DIM, DIM] },
        ]))
        const places: Array<[number, number]> = [[0.2, 0.1], [0.8, 0.3], [0.3, 0.8], [0.5, 0.55], [1.8, 0.2], [1.2, 0.8]]
        const before = places.map(([x, y]) => meshPixel(id, x, y, 1))
        run(id, { op: "trisToQuads" })
        places.forEach(([x, y], i) => expectNear(meshPixel(id, x, y, 1), before[i], 1))
    })
})

describe("painted colours through edits", () => {
    afterEach(release)

    test("Tris to Quads joins where the shared edge's colours agree, and not across a change unless told", () => {
        undoCheck = checkEveryOpRoundTrips()
        const file = panelsGlb([{ colors: [RED, DIM, WHITE, DIM] }, { x: 2, colors: all(RED), second: [DIM, DIM, DIM] }])
        const id = imported(file)
        expect(run(id, { op: "trisToQuads" }).quads).toEqual({ joined: 1, left: 2 })
        const quad = corners(id).filter(c => Number(c.at.split(",")[0]) <= 1)
        expect(quad.map(c => `${c.at} ${c.color.map(v => v.toFixed(2))}`).sort()).toEqual([
            "0,0,0 1.00,0.00,0.00,1.00", "0,1,0 0.20,0.50,0.05,1.00", "1,0,0 0.20,0.50,0.05,1.00", "1,1,0 1.00,1.00,1.00,1.00",
        ])
        expect(run(imported(file), { op: "trisToQuads", keep: { colors: false } }).quads).toEqual({ joined: 2, left: 0 })
    })

    test("undo, a copied node, a join: every corner keeps its colour", () => {
        undoCheck = checkEveryOpRoundTrips()
        const file = panelsGlb([{ colors: [RED, DIM, WHITE, DIM] }])
        const source = meshForNode("paint-a")!
        run(source, { op: "import", data: magerie.crypto.base64Encode(file) })
        const before = corners(source)
        expect(before.length).toBe(6)
        expect(copyMeshToNode("paint-b", "paint-a")).toBe(true)
        run(source, { op: "delete", faces: [magerie.mesh!.elements(source)!.faces[0].id] })
        expect(corners(source).length).toBe(3)
        expect(corners(peekMeshForNode("paint-b")!)).toEqual(before)
        expect(magerie.mesh!.undo(source)).toBe(true)
        expect(corners(source)).toEqual(before)

        // Joined into an unpainted mesh: its own faces are white, the new ones as they were.
        const plain = imported(panelsGlb([{ x: 5 }]))
        run(plain, { op: "join", data: magerie.crypto.base64Encode(magerie.mesh!.toBytes(source)!), at: [0, 0, 0] })
        const joined = corners(plain)
        expect(joined.length).toBe(12)
        expect(joined.filter(c => Number(c.at.split(",")[0]) >= 5).every(c => c.color.every(v => v === 1))).toBe(true)
        const look = (list: typeof before) => list.map(c => `${c.at} ${c.color}`).sort()
        expect(look(joined.filter(c => Number(c.at.split(",")[0]) < 5))).toEqual(look(before))
    })

    test("a cut across a painted face takes the colour between", () => {
        undoCheck = checkEveryOpRoundTrips()
        const id = imported(panelsGlb([{ colors: [[0, 0, 0, 1], WHITE, WHITE, [0, 0, 0, 1]] }]))
        run(id, { op: "trisToQuads" })
        run(id, { op: "subdivide", faces: magerie.mesh!.elements(id)!.faces.map(f => f.id) })
        const middle = corners(id).filter(c => c.at.startsWith("0.5,"))
        expect(middle.length).toBeGreaterThan(0)
        expect(middle.filter(c => Math.abs(c.color[0] - 0.5) > 0.01)).toEqual([])
    })

    test("a corner moved outside its old face keeps a colour within 0 to 1", () => {
        undoCheck = checkEveryOpRoundTrips()
        const id = imported(panelsGlb([{ colors: all(WHITE) }, { x: 1, colors: [[0, 0, 0, 1], WHITE, WHITE, [0, 0, 0, 1]] }]))
        run(id, { op: "trisToQuads" })
        run(id, { op: "merge", verts: magerie.mesh!.elements(id)!.verts.filter(v => v.co[1] === 0 && v.co[0] < 1.5).map(v => v.id) })
        const list = corners(id)
        // Liveness: the merge moved a corner of the black-to-white face to the left of x 1.
        expect(list.some(c => { const x = Number(c.at.split(",")[0]); return x > 0 && x < 1 })).toBe(true)
        expect(list.filter(c => c.color.some(v => v < 0 || v > 1))).toEqual([])
    })

    test("the Subdivide node keeps the paint: new corners take the colour between, an unpainted mesh stays so", () => {
        const id = imported(panelsGlb([{ colors: [[0, 0, 0, 1], WHITE, WHITE, [0, 0, 0, 1]] }]))
        run(id, { op: "trisToQuads" })
        const subdivided = (source: string) => {
            const to = empty()
            const snapshot = magerie.mesh!.snapshot(source)!
            const made = magerie.mesh!.modify(snapshot, [{ op: "subdivideSurface", levels: 2, smooth: false }])!
            expect(magerie.mesh!.feed(to, made.snapshot)).toBe(true)
            magerie.mesh!.releaseSnapshot(snapshot)
            magerie.mesh!.releaseSnapshot(made.snapshot)
            return to
        }
        const fine = corners(subdivided(id))
        expect(fine.length).toBe(64)
        // Black at x 0 to white at x 1, so a corner's red is its x.
        expect(fine.filter(c => Math.abs(c.color[0] - Number(c.at.split(",")[0])) > 0.01 || c.color[3] !== 1)).toEqual([])
        expect(painted(subdivided(imported(panelsGlb([{}]))))).toBe(false)
    })
})

describe("painted colours in a file", () => {
    afterEach(release)

    const opened = (bytes: ArrayBuffer | Uint8Array): string => {
        const id = empty()
        expect(magerie.mesh!.load(id, bytes as ArrayBuffer)).toBe(true)
        return id
    }

    test("saved as version 8 and opened the same; without colours it is version 7", () => {
        const id = imported(panelsGlb([{ colors: [RED, DIM, WHITE, DIM] }]))
        const bytes = magerie.mesh!.toBytes(id)!
        expect(versionOf(bytes)).toBe(8)
        const back = opened(bytes)
        expect(magerie.mesh!.lastNotice()).toBe("")
        expect(corners(back)).toEqual(corners(id))
        expect(magerie.mesh!.info(back)!.hash).toBe(magerie.mesh!.info(id)!.hash)
        const plain = imported(panelsGlb([{}], { factor: [0.5, 0.5, 0.5, 1] }))
        expect(versionOf(magerie.mesh!.toBytes(plain)!)).toBe(7)
        expect(magerie.mesh!.info(plain)!.hash === magerie.mesh!.info(id)!.hash).toBe(false)
    })

    test("a damaged colour layer costs the colours, not the mesh", () => {
        const bytes = new Uint8Array(magerie.mesh!.toBytes(imported(panelsGlb([{ colors: all(DIM) }])))!)
        const v = new DataView(bytes.buffer)
        const body = inflate(bytes.subarray(12), v.getUint32(8, true))
        const b = new DataView(body.buffer, body.byteOffset, body.byteLength)
        let at = 28 + b.getUint32(0, true) * 17 + b.getUint32(4, true) * 14 + b.getUint32(8, true) * 15 + b.getUint32(12, true) * 8 + 4
        while (at < body.length && body[at] !== 10) at += 5 + b.getUint32(at + 1, true)
        // Liveness: the layer is there, 6 corners of 16 bytes.
        expect(b.getUint32(at + 1, true)).toBe(96)
        b.setFloat32(at + 5, NaN, true)
        const n = body.length
        const file = new Uint8Array(12 + 5 + n)
        file.set(bytes.subarray(0, 12))
        file.set([1, n & 255, n >> 8, ~n & 255, (~n >> 8) & 255], 12)
        file.set(body, 17)
        const id = opened(file)
        expect(magerie.mesh!.lastNotice()).toContain("painted colours")
        expect(painted(id)).toBe(false)
        expect(magerie.mesh!.info(id)!.triangles).toBe(2)
    })

    test("exported to .glb and read back: the same colours; an unpainted mesh writes none", () => {
        const id = imported(panelsGlb([{ colors: [RED, DIM, WHITE, DIM] }, { x: 1, colors: all(DIM) }]))
        const text = (bytes: ArrayBuffer) => {
            const b = new Uint8Array(bytes)
            let s = ""
            for (let i = 20; i < 20 + new DataView(bytes).getUint32(12, true); i++) s += String.fromCharCode(b[i])
            return s
        }
        const out = magerie.mesh!.toGlb(id, "Paint")!.bytes
        expect(text(out)).toContain("COLOR_0")
        const look = (list: ReturnType<typeof corners>) => list.map(c => `${c.at} ${c.color}`).sort()
        expect(look(corners(imported(out)))).toEqual(look(corners(id)))
        run(id, { op: "trisToQuads" })
        expect(look(corners(imported(magerie.mesh!.toGlb(id, "Quads")!.bytes)))).toEqual(look(corners(id)))
        // No material of its own: white under the paint, as it draws here, so another viewer shows the same.
        expect(text(magerie.mesh!.toGlb(imported(panelsGlb([{ colors: all(DIM) }], { bare: true })), "Bare")!.bytes)).toContain('"baseColorFactor":[1,1,1,1]')
        expect(text(magerie.mesh!.toGlb(imported(panelsGlb([{}], { bare: true })), "Bare")!.bytes)).toContain('"baseColorFactor":[0.8,0.8,0.8,1]')
        expect(text(magerie.mesh!.toGlb(imported(panelsGlb([{}])), "Plain")!.bytes).includes("COLOR_0")).toBe(false)
    })
})
