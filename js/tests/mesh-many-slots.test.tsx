// A model with more than 8 materials (docs/design/3d-material-slots.md): 14
// materials are 14 slots, each drawn in its own colour, through an undo, a
// copy, Tris to Quads, a join, an export and a reopen. A mesh of 8 slots or
// fewer saves as it did; one with more is a file an older build refuses.

import React from "react"
import { describe, describeIf, test, expect, afterEach, readTexture, mountTestHarness, advanceFrames, flushAll, readRegion } from "./framework"
import { View } from "../src/components"
import { isGPUAvailable } from "../src/pipeline"
import { createGraphNode, glbPictureNodes, seedMeshFromGlb } from "../src/node-graph"
import { copyMeshToNode, meshForNode, meshMaterialPort, MESH_MAX_SLOTS, peekMeshForNode, releaseAllMeshes } from "../src/mesh"
import { inflate } from "../src/lottie"
import type { MeshOp } from "../src/magerie"
import { manyMaterialGlb, manyMaterialPanel, realPng } from "./glb-standin"

const COUNT = 14
const made: string[] = []
const textures: string[] = []

function run(id: string, op: MeshOp): void {
    if (magerie.mesh!.apply(id, op) === null) throw new Error(magerie.mesh!.lastError())
}

function empty(): string {
    const id = magerie.mesh!.create()!
    made.push(id)
    return id
}

type Rgb = [number, number, number]
/** A colour for material i, 64 of 255 or more from every other of the first 64. */
const colorOf = (i: number): Rgb => [0.2 + 0.25 * (i % 4), 0.2 + 0.25 * ((i >> 2) % 4), 0.95 - 0.25 * (i >> 4)]
/** What a .glb writes for it: a base colour factor is linear light. */
const linear = (rgb: Rgb): Rgb => rgb.map(c => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)) as Rgb
/** `count` panels, each on an unlit material of its own, from colour `first` on. */
const panels = (count: number, first = 0): ArrayBuffer =>
    manyMaterialGlb(count, i => ({ name: `m${first + i + 1}`, color: [...linear(colorOf(first + i)), 1], unlit: true }))

function imported(bytes: ArrayBuffer): string {
    const id = empty()
    run(id, { op: "import", data: magerie.crypto.base64Encode(bytes) })
    return id
}

const SIDE = 512, HALF = 1.6
const CENTRE: [number, number] = [0.375, 1.7]
/** The mesh from the front, a pixel (0 to 255) at each place. */
function drawnAt(id: string, places: Array<[number, number]>): Rgb[] {
    const out = magerie.mesh!.render(id, {
        width: SIDE, height: SIDE, surfaceColor: [1, 1, 1, 1], selection: false,
        camera: { yaw: 0, pitch: 0, distance: HALF / Math.tan(35 / 2 * Math.PI / 180), fovY: 35, ortho: true, target: [CENTRE[0], CENTRE[1], 0] },
    })!
    textures.push(out.textureId)
    const t = readTexture(out.textureId)!
    return places.map(([x, y]) => {
        const p = t.at(Math.round(SIDE / 2 * (1 + (x - CENTRE[0]) / HALF)), Math.round(SIDE / 2 * (1 - (y - CENTRE[1]) / HALF)))
        return [p.r, p.g, p.b]
    })
}

/** Panel i's middle, `rise` metres up. */
const middles = (count: number, rise = 0) => Array.from({ length: count }, (_, i) => {
    const [x, y] = manyMaterialPanel(i)
    return [x, y + rise] as [number, number]
})
/** Every panel drawn in its own material's colour. */
function expectOwnColors(id: string, count = COUNT, first = 0, rise = 0): void {
    const drawn = drawnAt(id, middles(count, rise))
    const off = drawn.flatMap((p, i) => p.every((c, k) => Math.abs(c - colorOf(first + i)[k] * 255) <= 2) ? [] : [`m${first + i + 1} drew ${p}`])
    expect(off).toEqual([])
}

const slotNames = (id: string) => magerie.mesh!.info(id)!.slots.map(s => s.name)
const versionOf = (bytes: ArrayBuffer) => new DataView(bytes).getUint16(6, true)

function release(): void {
    mountTestHarness(null)
    for (const id of made.splice(0)) magerie.mesh!.release(id)
    for (const t of textures.splice(0)) magerie.gpu!.releaseTexture(t)
    releaseAllMeshes()
}

describeIf(isGPUAvailable(), "a glb with 14 materials, drawn (GPU)", () => {
    afterEach(release)

    test("every material draws in its own colour", () => {
        const id = imported(panels(COUNT))
        expect(magerie.mesh!.info(id)!.slots.length).toBe(COUNT)
        expect(magerie.mesh!.glbFoldedMaterials(panels(COUNT))).toEqual([])
        expectOwnColors(id)
    })

    test("a slot deleted and undone, and Tris to Quads: the same colours", () => {
        const id = imported(panels(COUNT))
        run(id, { op: "slots", remove: [COUNT - 1] })
        expect(drawnAt(id, middles(COUNT))[COUNT - 1]).toEqual(drawnAt(id, middles(COUNT))[0])
        expect(magerie.mesh!.undo(id)).toBe(true)
        expectOwnColors(id)
        run(id, { op: "trisToQuads" })
        expect(magerie.mesh!.info(id)!.faces).toBe(COUNT)
        expectOwnColors(id)
    })

    test("a copied node's mesh has them, and keeps them when the source changes", () => {
        const source = meshForNode("many-a")!
        run(source, { op: "import", data: magerie.crypto.base64Encode(panels(COUNT)) })
        expect(copyMeshToNode("many-b", "many-a")).toBe(true)
        run(source, { op: "slots", remove: [9, 10, 11, 12, 13] })
        expectOwnColors(peekMeshForNode("many-b")!)
    })

    test("two such models joined: 28 materials, each in its own colour", () => {
        const id = imported(panels(COUNT))
        const other = magerie.mesh!.toBytes(imported(panels(COUNT, COUNT)))!
        run(id, { op: "join", data: magerie.crypto.base64Encode(other), at: [0, 1, 0], slots: true })
        expect(magerie.mesh!.info(id)!.slots.length).toBe(2 * COUNT)
        expectOwnColors(id)
        expectOwnColors(id, COUNT, COUNT, 1)
    })

    test("exported to .glb and imported, and saved and opened: the same colours", () => {
        const id = imported(panels(COUNT))
        const back = imported(magerie.mesh!.toGlb(id, "Crowd")!.bytes)
        expect(magerie.mesh!.info(back)!.slots).toEqual(magerie.mesh!.info(id)!.slots)
        expectOwnColors(back)
        const opened = empty()
        expect(magerie.mesh!.load(opened, magerie.mesh!.toBytes(id)!)).toBe(true)
        expect(magerie.mesh!.lastNotice()).toBe("")
        expect(magerie.mesh!.info(opened)!.hash).toBe(magerie.mesh!.info(id)!.hash)
        expectOwnColors(opened)
    })
})

describe("the material limit", () => {
    afterEach(release)

    test("MESH_MAX_SLOTS is the engine's: a mesh holds that many, and one more is refused in words", () => {
        const id = empty()
        run(id, { op: "primitive", shape: "cube" })
        for (let slot = 1; slot < MESH_MAX_SLOTS; slot++) run(id, { op: "slots", set: [{ slot }] })
        expect(magerie.mesh!.info(id)!.slots.length).toBe(MESH_MAX_SLOTS)
        expect(magerie.mesh!.apply(id, { op: "slots", set: [{ slot: MESH_MAX_SLOTS }] })).toBeNull()
        expect(magerie.mesh!.lastError()).toContain(`up to ${MESH_MAX_SLOTS} slots`)
    })

    test("every slot's swatch is its own, and dark text reads on it", () => {
        const id = empty()
        run(id, { op: "primitive", shape: "cube" })
        for (let slot = 1; slot < MESH_MAX_SLOTS; slot++) run(id, { op: "slots", set: [{ slot }] })
        const swatches = magerie.mesh!.info(id)!.slots.map(s => s.swatch)
        expect(new Set(swatches).size).toBe(MESH_MAX_SLOTS)
        const light = (hex: string) => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255)
            .map(c => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)).reduce((sum, c, k) => sum + c * [0.2126, 0.7152, 0.0722][k], 0)
        expect(swatches.filter(s => (light(s) + 0.05) / (light("#202020") + 0.05) < 4.5)).toEqual([])
    })

    test("a file with unused materials takes slots for the used ones once it has more than 8", () => {
        const only = (count: number, used: number) => manyMaterialGlb(count, i => ({ name: `m${i + 1}` }), used)
        expect(slotNames(imported(only(8, 3))).length).toBe(8)
        expect(slotNames(imported(only(14, 3)))).toEqual(["m1", "m2", "m3"])
    })
})

describe("a many-material mesh's file", () => {
    afterEach(release)

    test("8 slots save byte for byte as before the limit rose, as version 7", () => {
        const id = empty()
        run(id, { op: "primitive", shape: "cube", settings: { size: 1 } })
        for (let slot = 1; slot < 8; slot++) run(id, { op: "slots", set: [{ slot, name: `s${slot}`, color: [0.5, 0.25, 0, 1], twoSided: slot % 2 === 1 }] })
        const bytes = magerie.mesh!.toBytes(id)!
        expect(versionOf(bytes)).toBe(7)
        const body = inflate(new Uint8Array(bytes).subarray(12), new DataView(bytes).getUint32(8, true))
        expect(magerie.crypto.sha256(body)).toBe("0727e3b0dad22850cd8580c8b430210e4b71979f40c50135f25d1f9105666d60")
    })

    test("a ninth slot makes it version 8, which a build that reads 7 refuses; removed, it is 7 again", () => {
        const id = imported(panels(9))
        expect(versionOf(magerie.mesh!.toBytes(id)!)).toBe(8)
        run(id, { op: "slots", remove: [8] })
        expect(versionOf(magerie.mesh!.toBytes(id)!)).toBe(7)
    })

    test("a version past this build's is refused in words, and the mesh is left as it was", () => {
        const bytes = magerie.mesh!.toBytes(imported(panels(COUNT)))!.slice(0)
        new DataView(bytes).setUint16(6, 10, true)
        const id = imported(panels(2))
        const before = magerie.mesh!.info(id)!.hash
        expect(magerie.mesh!.load(id, bytes)).toBe(false)
        expect(magerie.mesh!.lastError()).toContain("from a newer Magerie")
        expect(magerie.mesh!.info(id)!.hash).toBe(before)
    })
})

describe("a 14-material glb on the board", () => {
    afterEach(release)

    test("the 3D editor's view draws every slot's own picture, past the eighth too", () => {
        const id = imported(manyMaterialGlb(COUNT, i => ({ name: `m${i + 1}`, color: [1, 1, 1, 1], unlit: true })))
        const pictures = Array.from({ length: COUNT }, (_, i) =>
            magerie.gpu!.createTextureFromRGBA(new Uint8Array([...colorOf(i).map(c => Math.round(c * 255)), 255]), 1, 1)!)
        textures.push(...pictures)
        mountTestHarness(
            <View style={{ width: 400, height: 400 }}>
                <magerie-mesh-view testID="vp" meshId={id} albedo={pictures[0]} slotAlbedos={pictures} style={{ position: "absolute", left: 0, top: 0, width: 400, height: 400 }}
                    camera={{ yaw: 0, pitch: 0, distance: HALF / Math.tan(35 / 2 * Math.PI / 180), fovY: 35, ortho: true, target: [CENTRE[0], CENTRE[1], 0] }} />
            </View>,
        )
        advanceFrames(2)
        flushAll()
        magerie.forceRender()
        const shot = readRegion("vp")
        const off = middles(COUNT).flatMap(([x, y], i) => {
            const px = Math.round(shot.width / 2 * (1 + (x - CENTRE[0]) / HALF)), py = Math.round(shot.height / 2 * (1 - (y - CENTRE[1]) / HALF))
            const at = Array.from(shot.data.slice((py * shot.width + px) * 4, (py * shot.width + px) * 4 + 3))
            return at.every((c, k) => Math.abs(c - colorOf(i)[k] * 255) <= 3) ? [] : [`m${i + 1} drew ${at}`]
        })
        expect(off).toEqual([])
    })

    test("each slot's picture is wired into its own Material input, all 14 shown", () => {
        const bytes = manyMaterialGlb(COUNT, i => ({ name: `m${i + 1}`, picture: realPng(1) }))
        const node = createGraphNode({ type: "mesh", x: 0, y: 0 })
        expect(seedMeshFromGlb(node.id, bytes)).toEqual({ ok: true })
        let n = 0
        const nodes = glbPictureNodes(node, bytes, { embedFile: () => `assets/p${++n}` })!
        expect(nodes.materialSlots).toBe(COUNT)
        expect(nodes.connections.filter(c => c.toNodeId === node.id).map(c => c.toPortId))
            .toEqual(Array.from({ length: COUNT }, (_, i) => `${node.id}-${meshMaterialPort(i)}`))
    })
})
