// A second set of UVs on a mesh (#1483 part 3, docs/design/3d-second-uvs.md):
// a .glb material whose glow picture lies by other UVs than the first set
// keeps them, two numbers a corner, and the glow is drawn by them on a Mesh
// as a Scene draws the same file. They travel through every edit and save as
// version 9; a mesh without them saves the bytes it did.

import { describe, describeIf, test, expect, afterEach, readTexture } from "./framework"
import { isGPUAvailable } from "../src/pipeline"
import { createGraphNode, glbPictureNodes, seedMeshFromGlb } from "../src/node-graph"
import { copyMeshToNode, meshForNode, peekMeshForNode, releaseAllMeshes } from "../src/mesh"
import { inflate } from "../src/lottie"
import type { MeshOp } from "../src/magerie"
import { checkEveryOpRoundTrips } from "./mesh-round-trip"
import { pngOf } from "./test-helpers/madeTileGlb"
import { manyMaterialGlb } from "./glb-standin"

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

/** Red on its left half (u under 0.5), black on its right. */
const GLOW = pngOf(8, 8, x => x < 4 ? [255, 0, 0] : [0, 0, 0])

interface Panel {
    /** The glow picture's texCoord; absent, no glow. */
    glow?: number
    /** Its KHR_texture_transform offset. */
    offset?: [number, number]
    /** No TEXCOORD_1 for the glow to lie by, or numbers that are not. */
    second?: "none" | "nan"
}

/** A .glb of one-metre panels side by side from x = `from`, black and unlit, a
 *  material each. The first UVs run with the panel; the second run the other way across it
 *  and over half the picture's height. */
function panelsGlb(panels: Panel[], from = 0): ArrayBuffer {
    const parts: Uint8Array[] = []
    const accessors: object[] = []
    const add = (v: number[], type: string, more: object = {}): number => {
        parts.push(new Uint8Array(new Float32Array(v).buffer))
        accessors.push({ bufferView: parts.length - 1, componentType: 5126, count: 6, type, ...more })
        return accessors.length - 1
    }
    const order = [[0, 0], [1, 0], [1, 1], [0, 0], [1, 1], [0, 1]]
    const primitives = panels.map((p, i) => ({
        attributes: {
            POSITION: add(order.flatMap(([u, v]) => [from + i + u, v, 0]), "VEC3", { min: [from + i, 0, 0], max: [from + i + 1, 1, 0] }),
            TEXCOORD_0: add(order.flatMap(([u, v]) => [u, v]), "VEC2"),
            ...(p.second === "none" ? {} : { TEXCOORD_1: add(order.flatMap(([u, v]) => p.second === "nan" ? [NaN, v] : [1 - u, v / 2]), "VEC2") }),
        },
        material: i,
    }))
    parts.push(GLOW)
    let size = 0
    const at = parts.map(p => {
        const here = size
        size += Math.ceil(p.length / 4) * 4
        return here
    })
    let text = JSON.stringify({
        asset: { version: "2.0" }, extensionsUsed: ["KHR_materials_unlit", "KHR_texture_transform"],
        buffers: [{ byteLength: size }], bufferViews: parts.map((p, i) => ({ buffer: 0, byteOffset: at[i], byteLength: p.length })), accessors,
        images: [{ bufferView: parts.length - 1, mimeType: "image/png" }], textures: [{ source: 0 }],
        materials: panels.map((p, i) => ({
            name: `m${i + 1}`, doubleSided: true, extensions: { KHR_materials_unlit: {} }, pbrMetallicRoughness: { baseColorFactor: [0, 0, 0, 1] },
            ...(p.glow === undefined ? {} : {
                emissiveFactor: [1, 1, 1],
                emissiveTexture: { index: 0, texCoord: p.glow, ...(p.offset ? { extensions: { KHR_texture_transform: { offset: p.offset } } } : {}) },
            }),
        })),
        meshes: [{ primitives }], nodes: [{ mesh: 0 }], scenes: [{ nodes: [0] }], scene: 0,
    })
    while (text.length % 4 !== 0) text += " "
    const out = new Uint8Array(28 + text.length + size)
    const dv = new DataView(out.buffer)
    ;[0x46546c67, 2, out.length, text.length, 0x4e4f534a].forEach((v, i) => dv.setUint32(i * 4, v, true))
    for (let i = 0; i < text.length; i++) out[20 + i] = text.charCodeAt(i)
    dv.setUint32(20 + text.length, size, true)
    dv.setUint32(24 + text.length, 0x004e4942, true)
    parts.forEach((p, i) => out.set(p, 28 + text.length + at[i]))
    return out.buffer
}

function run(id: string, op: MeshOp): void {
    if (magerie.mesh!.apply(id, op) === null) throw new Error(magerie.mesh!.lastError())
}
function empty(): string {
    const id = magerie.mesh!.create()!
    made.push(id)
    return id
}
/** A two-metre square about 0, 0 facing the camera, with no UVs. */
function bare(): string {
    const id = empty()
    run(id, { op: "build", verts: [[-1, -1, 0], [1, -1, 0], [1, 1, 0], [-1, 1, 0]], faces: [[0, 1, 2, 3]] })
    return id
}
function imported(bytes: ArrayBuffer): string {
    const id = empty()
    run(id, { op: "import", data: magerie.crypto.base64Encode(bytes) })
    return id
}

type Corner = { x: number; y: number; uv: [number, number] }
/** Every face's corners: where each is and its second UV. */
function corners(id: string): Corner[] {
    const e = magerie.mesh!.elements(id)!
    const place = new Map(e.verts.map(v => [v.id, v.co]))
    return e.faces.flatMap(f => (f.glowUVs ?? []).map((uv, k) => ({ x: place.get(f.verts[k])![0], y: place.get(f.verts[k])![1], uv })))
}
/** The corners of the panel at 0 whose second UV is not what the file's says there. */
const astray = (list: Corner[]) => list.filter(c => Math.abs(c.uv[0] - (1 - Math.abs(c.x))) > 0.001 || Math.abs(c.uv[1] - (1 - c.y / 2)) > 0.001)
function expectKept(list: Corner[], count: number): void {
    expect(list.length).toBe(count)
    expect(astray(list)).toEqual([])
}
const slotFlags = (id: string) => magerie.mesh!.info(id)!.slots.map(s => s.glowSecondUVs === true)
const versionOf = (bytes: ArrayBuffer) => new DataView(bytes).getUint16(6, true)
const base64 = (bytes: ArrayBuffer) => magerie.crypto.base64Encode(bytes)

describe("second UVs from a .glb", () => {
    afterEach(release)

    test("a glow on the second set brings it in, v up, and flags its slot; a glow on the first brings nothing", () => {
        const id = imported(panelsGlb([{ glow: 1 }]))
        expectKept(corners(id), 6)
        expect(slotFlags(id)).toEqual([true])
        for (const plain of [panelsGlb([{ glow: 0 }]), panelsGlb([{}])]) {
            const other = imported(plain)
            expect(corners(other)).toEqual([])
            expect(slotFlags(other)).toEqual([false])
        }
    })

    test("a glow that is moved over the first set is a second set too, the move worked in", () => {
        const id = imported(panelsGlb([{ glow: 0, offset: [0.25, 0] }]))
        expect(corners(id).length).toBe(6)
        expect(corners(id).filter(c => Math.abs(c.uv[0] - (c.x + 0.25)) > 0.001 || Math.abs(c.uv[1] - (1 - c.y)) > 0.001)).toEqual([])
    })

    test("only the material that needs it: the panel beside it holds 0, 0", () => {
        const id = imported(panelsGlb([{ glow: 1 }, { glow: 0 }]))
        expect(slotFlags(id)).toEqual([true, false])
        const beside = corners(id).filter(c => c.x > 1)
        expect(beside.length).toBeGreaterThan(0)
        expect(beside.filter(c => c.uv[0] !== 0 || c.uv[1] !== 0)).toEqual([])
    })

    test("a file whose second UVs are missing or not numbers opens all the same", () => {
        for (const second of ["none", "nan"] as const) {
            const id = imported(panelsGlb([{ glow: 1, second }]))
            expect(magerie.mesh!.info(id)!.triangles).toBe(2)
            expect(corners(id).filter(c => c.uv.some(v => !Number.isFinite(v)))).toEqual([])
        }
    })

    test("with all 32 slots used, the import says which glow it leaves out; with one free, the first has it", () => {
        const board = (count: number) => {
            const node = createGraphNode({ type: "mesh", x: 0, y: 0 })
            const bytes = panelsGlb(Array.from({ length: count }, (_, i) => i === 1 || i === 2 ? { glow: 1 } : {}))
            expect(seedMeshFromGlb(node.id, bytes)).toEqual({ ok: true })
            const out = glbPictureNodes(node, bytes, { embedFile: () => "assets/glow" })
            const flags = slotFlags(peekMeshForNode(node.id)!)
            return { noRoom: out?.noRoom, wired: out?.connections.filter(c => c.toNodeId === node.id).length ?? 0, flagged: flags.flatMap((f, i) => f ? [i] : []) }
        }
        expect(board(32)).toEqual({ noRoom: ["m2", "m3"], wired: 0, flagged: [] })
        expect(board(31)).toEqual({ noRoom: ["m3"], wired: 1, flagged: [1] })
        expect(board(30)).toEqual({ noRoom: undefined, wired: 2, flagged: [1, 2] })
    })
})

const SIDE = 128
const camera = { yaw: 0, pitch: 0, distance: 6, fovY: 20, ortho: true, target: [0.5, 0.5, 0] as [number, number, number] }
const SPAN = 2 * 6 * Math.tan(10 * Math.PI / 180)
/** The red of the panel's left and right: 255 where the glow is, 0 where not. */
function reds(textureId: string): [number, number] {
    textures.push(textureId)
    const t = readTexture(textureId)!
    return [0.2, 0.8].map(x => t.at(Math.round(SIDE * (0.5 + (x - 0.5) / SPAN)), Math.round(SIDE / 2)).r) as [number, number]
}
function glowTexture(): string {
    const t = magerie.gpu!.loadImageFromBytes(GLOW.slice().buffer)!
    textures.push(t.textureId)
    return t.textureId
}
/** Of the panel at `from`. */
const meshReds = (id: string, glows: string[], from = 0) =>
    reds(magerie.mesh!.render(id, { width: SIDE, height: SIDE, selection: false, camera: { ...camera, target: [from + 0.5, 0.5, 0] }, glows })!.textureId)
function sceneReds(fill: (scene: string) => boolean): [number, number] {
    const scene = magerie.scene!.create()!
    scenes.push(scene)
    if (!fill(scene)) throw new Error(magerie.scene!.lastError())
    return reds(magerie.scene!.render(scene, { width: SIDE, height: SIDE, supersample: 1, camera })!.textureId)
}

describeIf(isGPUAvailable(), "a glow by the second UVs, drawn (GPU)", () => {
    afterEach(release)

    test("it lights the same side on a Mesh, in a Scene of the same file, and on the Mesh wired into a Scene", () => {
        const file = panelsGlb([{ glow: 1 }])
        const id = imported(file)
        const glow = glowTexture()
        expect(meshReds(id, [glow])).toEqual([0, 255])
        expect(sceneReds(s => Boolean(magerie.scene!.importGlb(s, file)))).toEqual([0, 255])
        expect(sceneReds(s => {
            const mesh = magerie.mesh!.snapshot(id)!
            const wired = magerie.scene!.setWired(s, [{ port: "in-object-1", name: "Panel", mesh, albedos: [], glows: [glow] }])
            magerie.mesh!.releaseSnapshot(mesh)
            return wired && Boolean(magerie.scene!.apply(s, { op: "set", object: "Panel", field: "position", value: [0, 0, 0] }))
        })).toEqual([0, 255])
        // The control: the same picture by the first set lights the other side.
        expect(meshReds(imported(panelsGlb([{ glow: 0 }])), [glow])).toEqual([255, 0])
    })

    test("the slot told to use the first set again lights the other side; no picture, no light", () => {
        const id = imported(panelsGlb([{ glow: 1 }]))
        expect(meshReds(id, [])).toEqual([0, 0])
        run(id, { op: "slots", set: [{ slot: 0, glowSecondUVs: false }] })
        expect(meshReds(id, [glowTexture()])).toEqual([255, 0])
        run(id, { op: "slots", set: [{ slot: 0, glowSecondUVs: true }] })
        expect(meshReds(id, [glowTexture()])).toEqual([0, 255])
    })

    test("with no UVs one colour lights it, and a picture is not drawn, on the Mesh and wired into a Scene", () => {
        const id = bare()
        run(id, { op: "slots", set: [{ slot: 0, unlit: true, color: [0, 0, 0, 1] }] })
        expect(magerie.mesh!.elements(id)!.faces.some(f => f.uvs !== undefined)).toBe(false)
        const wired = (glow: string) => sceneReds(s => {
            const mesh = magerie.mesh!.snapshot(id)!
            const ok = magerie.scene!.setWired(s, [{ port: "in-object-1", name: "Box", mesh, albedos: [], glows: [glow] }])
            magerie.mesh!.releaseSnapshot(mesh)
            return ok && Boolean(magerie.scene!.apply(s, { op: "set", object: "Box", field: "position", value: [0, 0, 0] }))
        })
        const colour = magerie.gpu!.createBlankTexture(1, 1, 1, 0, 0, 1)
        textures.push(colour)
        expect([meshReds(id, [colour]), wired(colour)]).toEqual([[255, 255], [255, 255]])
        const picture = glowTexture()
        expect([meshReds(id, [picture]), wired(picture)]).toEqual([[0, 0], [0, 0]])
    })

    test("a Character's two meshes merged, one with a second set: each keeps its glow, whichever is first", () => {
        const second = imported(panelsGlb([{ glow: 1 }])), plain = imported(panelsGlb([{ glow: 0 }], 1))
        const glow = glowTexture()
        for (const order of [[second, plain], [plain, second]]) {
            const snapshots = order.map(id => magerie.mesh!.snapshot(id)!)
            const merged = magerie.mesh!.merge(snapshots.map((snapshot, i) => ({ snapshot, name: `Mesh ${i + 1}`, pictures: ["glow"] })))!
            const id = empty()
            expect(magerie.mesh!.copyFrom(id, merged.snapshot)).toBe(true)
            for (const s of [...snapshots, merged.snapshot]) magerie.mesh!.releaseSnapshot(s)
            // Alike but for the flag: two slots, not one shared.
            expect(merged.slotOf).toEqual([[0], [1]])
            expect(slotFlags(id)).toEqual(order.map(o => o === second))
            const all = corners(id)
            expect(all.length).toBe(12)
            expect(all.filter(c => c.uv[0] !== 0 || c.uv[1] !== 0).every(c => c.x <= 1)).toBe(true)
            expectKept(all.filter(c => c.uv[0] !== 0 || c.uv[1] !== 0), 6)
            expect(meshReds(id, [glow, glow])).toEqual([0, 255])
            expect(meshReds(id, [glow, glow], 1)).toEqual([255, 0])
        }
    })

    test("a panel beside it, on the first set, keeps its own; the counts stay the mesh's", () => {
        const glow = glowTexture()
        const id = imported(panelsGlb([{ glow: 0 }, { glow: 1 }]))
        const before = magerie.mesh!.info(id)!
        expect(meshReds(id, [glow, glow])).toEqual([255, 0])
        expect(magerie.mesh!.info(id)!.triangles).toBe(before.triangles)
        expect(before.triangles).toBe(4)
    })
})

describe("second UVs through edits", () => {
    afterEach(release)

    test("undo, a copied node and a delete: every corner left keeps its own", () => {
        undoCheck = checkEveryOpRoundTrips()
        const source = meshForNode("glow-a")!
        run(source, { op: "import", data: base64(panelsGlb([{ glow: 1 }])) })
        expect(copyMeshToNode("glow-b", "glow-a")).toBe(true)
        run(source, { op: "delete", faces: [magerie.mesh!.elements(source)!.faces[0].id] })
        expectKept(corners(source), 3)
        expectKept(corners(peekMeshForNode("glow-b")!), 6)
        expect(slotFlags(peekMeshForNode("glow-b")!)).toEqual([true])
        expect(magerie.mesh!.undo(source)).toBe(true)
        expectKept(corners(source), 6)
    })

    test("joined into a mesh without them, its slot comes along on the second set and the rest hold 0, 0", () => {
        undoCheck = checkEveryOpRoundTrips()
        const id = imported(panelsGlb([{}, {}]))
        // Two materials: a join takes the slots of named submeshes, and one material has none.
        const piece = magerie.mesh!.toBytes(imported(panelsGlb([{ glow: 1 }, {}])))!
        run(id, { op: "join", data: base64(piece), at: [0, 2, 0], slots: true })
        // The piece's plain material is the mesh's own second one.
        expect(slotFlags(id)).toEqual([false, false, true])
        const all = corners(id)
        expect(all.length).toBe(24)
        const lit = all.filter(c => c.uv[0] !== 0 || c.uv[1] !== 0)
        expect(lit.every(c => c.y >= 2 && c.x <= 1)).toBe(true)
        expectKept(lit.map(c => ({ ...c, y: c.y - 2 })), 6)
    })

    test("split (a cut, the Subdivide node) gives the point under it, and Tris to Quads keeps all four", () => {
        undoCheck = checkEveryOpRoundTrips()
        const id = imported(panelsGlb([{ glow: 1 }]))
        run(id, { op: "trisToQuads" })
        expectKept(corners(id), 4)
        const snapshot = magerie.mesh!.snapshot(id)!
        const fine = magerie.mesh!.modify(snapshot, [{ op: "subdivideSurface", levels: 2, smooth: false }])!
        const to = empty()
        expect(magerie.mesh!.feed(to, fine.snapshot)).toBe(true)
        magerie.mesh!.releaseSnapshot(snapshot)
        magerie.mesh!.releaseSnapshot(fine.snapshot)
        expectKept(corners(to), 64)
        run(id, { op: "subdivide", faces: magerie.mesh!.elements(id)!.faces.map(f => f.id) })
        expect(magerie.mesh!.info(id)!.faces).toBeGreaterThan(1)
        expect(astray(corners(id))).toEqual([])
        expect(corners(id).some(c => c.x === 0.5)).toBe(true)
    })

    test("a mirrored half has its corners' own", () => {
        undoCheck = checkEveryOpRoundTrips()
        const id = imported(panelsGlb([{ glow: 1 }]))
        run(id, { op: "mirror", axis: "x" })
        const all = corners(id)
        expect(all.some(c => c.x < 0)).toBe(true)
        expectKept(all, 12)
    })

    test("Tris to Quads leaves two triangles whose second UVs part at their edge", () => {
        const id = imported(panelsGlb([{ glow: 1 }, { glow: 1 }]))
        const bytes = rewritten(magerie.mesh!.toBytes(id)!, (view, at) => view.setFloat32(at + 5, 0.4, true))
        const torn = empty()
        expect(magerie.mesh!.load(torn, bytes)).toBe(true)
        run(id, { op: "trisToQuads" })
        run(torn, { op: "trisToQuads" })
        expect([magerie.mesh!.info(id)!.faces, magerie.mesh!.info(torn)!.faces]).toEqual([2, 3])
    })

    test("the slots op refuses the second set on a mesh without one, and the last such slot removed drops it", () => {
        const plain = imported(panelsGlb([{}]))
        expect(magerie.mesh!.apply(plain, { op: "slots", set: [{ slot: 0, glowSecondUVs: true }] })).toBeNull()
        expect(magerie.mesh!.lastError()).toContain("second set of UVs")
        const id = imported(panelsGlb([{}, { glow: 1 }]))
        expect(versionOf(magerie.mesh!.toBytes(id)!)).toBe(9)
        run(id, { op: "slots", remove: [1] })
        expect(corners(id)).toEqual([])
        expect(versionOf(magerie.mesh!.toBytes(id)!)).toBe(7)
        expect(magerie.mesh!.undo(id)).toBe(true)
        expect(corners(id).length).toBe(12)
    })

    test("Export glb writes no second set: the file reads back as a mesh without one", () => {
        const back = imported(magerie.mesh!.toGlb(imported(panelsGlb([{ glow: 1 }])), "Lamp")!.bytes)
        expect(magerie.mesh!.info(back)!.triangles).toBe(2)
        expect(corners(back)).toEqual([])
        expect(slotFlags(back)).toEqual([false])
    })
})

/** Version and body sha256 of the four files in "saves the bytes it did". */
const BEFORE = [
    "1 beb999c09d1e1544f9ebd9e1b17c3dd61fbc1f085ec46dd20ac7f101b4b07999",
    "2 09f64dfb8b79534d54497fd11d70ad116d950f7f7937551018c1ca30c342f9ac",
    "7 f2ba1d7906b7ff9642e610dbea0e510e37778a3a89710886c1ddfe3cc9dfb34c",
    "8 f4ad9dfe1c530394811a7508f03eeb203f9c4ecef5f0790859c82586aef2798c",
]

const GLOW_UV = 24
const bodyOf = (bytes: ArrayBuffer) => inflate(new Uint8Array(bytes).subarray(12), new DataView(bytes).getUint32(8, true))
/** The file with its second UVs' layer changed by `edit` (the layer's kind is
 *  at `at`, its values from at + 5; the count of layers at `countAt`), stored again as one stored block. */
function rewritten(bytes: ArrayBuffer, edit: (view: DataView, at: number, countAt: number) => void): ArrayBuffer {
    const body = bodyOf(bytes)
    const view = new DataView(body.buffer, body.byteOffset, body.byteLength)
    const countAt = 28 + view.getUint32(0, true) * 17 + view.getUint32(4, true) * 14 + view.getUint32(8, true) * 15 + view.getUint32(12, true) * 8
    let at = countAt + 4
    while (at < body.length && body[at] !== GLOW_UV) at += 5 + view.getUint32(at + 1, true)
    // Liveness: the layer is there, 8 bytes a corner.
    expect(view.getUint32(at + 1, true)).toBe(view.getUint32(12, true) * 8)
    edit(view, at, countAt)
    const n = body.length
    const file = new Uint8Array(17 + n)
    file.set(new Uint8Array(bytes).subarray(0, 12))
    file.set([1, n & 255, n >> 8, ~n & 255, (~n >> 8) & 255], 12)
    file.set(body, 17)
    return file.buffer
}

describe("second UVs in a file", () => {
    afterEach(release)

    test("saved as version 9, opened and saved again: the same bytes, corners and hash", () => {
        const id = imported(panelsGlb([{ glow: 1 }, {}]))
        const bytes = magerie.mesh!.toBytes(id)!
        expect(versionOf(bytes)).toBe(9)
        const back = empty()
        expect(magerie.mesh!.load(back, bytes)).toBe(true)
        expect(magerie.mesh!.lastNotice()).toBe("")
        expect(corners(back)).toEqual(corners(id))
        expect(slotFlags(back)).toEqual([true, false])
        expect(magerie.mesh!.info(back)!.hash).toBe(magerie.mesh!.info(id)!.hash)
        expect([...new Uint8Array(magerie.mesh!.toBytes(back)!)]).toEqual([...new Uint8Array(bytes)])
    })

    // What a build of version 8 does with one: past its version, and by the
    // slot's flag, which that version does not know. Never a mesh without its glow.
    test("under version 8 it is refused, not opened with the second set dropped", () => {
        const bytes = magerie.mesh!.toBytes(imported(panelsGlb([{ glow: 1 }])))!.slice(0)
        new DataView(bytes).setUint16(6, 8, true)
        const id = imported(panelsGlb([{}, {}]))
        const before = magerie.mesh!.info(id)!.hash
        expect(magerie.mesh!.load(id, bytes)).toBe(false)
        expect(magerie.mesh!.lastError()).toContain("newer Magerie")
        expect(magerie.mesh!.info(id)!.hash).toBe(before)
    })

    // The bodies' hashes are the build before version 9's (origin/main 8b48043d8).
    test("a mesh without them saves the bytes it did, as version 1, 2, 7 and 8", () => {
        const cube = empty()
        run(cube, { op: "primitive", shape: "cube", settings: { size: 1 } })
        const slotted = empty()
        run(slotted, { op: "primitive", shape: "cube", settings: { size: 1 } })
        run(slotted, { op: "slots", set: [{ slot: 1, name: "s1", color: [0.5, 0.25, 0, 1], twoSided: true }] })
        const many = imported(manyMaterialGlb(9, i => ({ name: `m${i + 1}`, color: [0.5, 0.25, 0.125, 1] })))
        const saved = [bare(), cube, slotted, many].map(id => magerie.mesh!.toBytes(id)!)
        expect(saved.map(b => `${versionOf(b)} ${magerie.crypto.sha256(bodyOf(b))}`)).toEqual(BEFORE)
    })

    test("a layer of the wrong length, or with a value that is not a number, costs the second set and not the mesh", () => {
        const bytes = magerie.mesh!.toBytes(imported(panelsGlb([{ glow: 1 }])))!
        const damages: Array<(view: DataView, at: number, countAt: number) => void> = [
            (view, at) => view.setFloat32(at + 5, NaN, true),
            (view, at) => view.setFloat32(at + 9, Infinity, true),
            // Its last corner made a layer of its own, of a kind no build has.
            (view, at, countAt) => {
                view.setUint32(countAt, view.getUint32(countAt, true) + 1, true)
                const length = view.getUint32(at + 1, true)
                view.setUint32(at + 1, length - 8, true)
                view.setUint8(at + 5 + length - 8, 250)
                view.setUint32(at + 5 + length - 7, 3, true)
            },
        ]
        for (const damage of damages) {
            const id = empty()
            expect(magerie.mesh!.load(id, rewritten(bytes, damage))).toBe(true)
            expect(magerie.mesh!.lastNotice()).toContain("glow's own UVs")
            expect(corners(id)).toEqual([])
            expect(magerie.mesh!.info(id)!.triangles).toBe(2)
            // Its slot still says so, so the glow is not drawn by the wrong set.
            expect(slotFlags(id)).toEqual([true])
        }
    })
})
