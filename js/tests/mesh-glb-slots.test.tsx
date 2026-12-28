// A glb's materials as the mesh's slots, and our own export's round trip
// with nothing lost (docs/design/3d-material-slots.md section 4; the lost
// hair picture is the test case; the Armature node, $ joint names and node
// extras dropped). Every file here is made by glb-standin.ts: no private
// model is opened.

import { describe, test, expect, afterEach } from "./framework"
import type { MeshInfo } from "../src/magerie"
import { createGraphNode, glbPictureNodes, seedMeshFromGlb } from "../src/node-graph"
import { MESH_MAX_SLOTS, releaseAllMeshes } from "../src/mesh"
import { standinGlb, manyMaterialGlb, fakePng, realPng, STANDIN_PARTS, type StandinMaterial, type StandinOptions, type StandinPart } from "./glb-standin"

const made: string[] = []

interface GlbJson {
    nodes: Array<{ name: string; mesh?: number; children?: number[]; translation?: number[]; rotation?: number[]; scale?: number[]; extras?: Record<string, unknown> }>
    meshes: Array<{ primitives: Array<{ material?: number }> }>
    materials: Array<{ name: string; alphaMode?: string; alphaCutoff?: number; doubleSided?: boolean; extensions?: Record<string, unknown>;
        pbrMetallicRoughness: { baseColorFactor?: number[]; baseColorTexture?: { index: number }; metallicFactor?: number; roughnessFactor?: number }; extras?: { magerie?: Record<string, unknown> } }>
    extensionsUsed?: string[]
}

function glbJson(bytes: ArrayBuffer): GlbJson {
    const length = new DataView(bytes).getUint32(12, true)
    const u8 = new Uint8Array(bytes, 20, length)
    let text = ""
    for (let i = 0; i < u8.length; i++) text += String.fromCharCode(u8[i])
    return JSON.parse(text)
}

function imported(bytes: ArrayBuffer): string {
    const id = magerie.mesh!.create()!
    made.push(id)
    if (magerie.mesh!.apply(id, { op: "import", data: magerie.crypto.base64Encode(bytes) }) === null) throw new Error(magerie.mesh!.lastError())
    return id
}

const info = (id: string): MeshInfo => magerie.mesh!.info(id)!
const partSlots = (id: string) => (info(id).parts ?? []).map(p => `${p.name} ${p.slot}`)
const bytesOf = (b: ArrayBuffer | null | undefined) => (b ? [...new Uint8Array(b)] : null)

/** The stand-in on four materials: skin (with a picture) on the body and
 *  glove, hair (cut at 0.3, two-sided, its own picture), cape (blended, a
 *  colour) and eyes (unlit), the eyes a second primitive on the head. */
const MATERIALS: StandinMaterial[] = [
    { name: "skin", picture: fakePng(10) },
    { name: "hair", alphaMode: "MASK", alphaCutoff: 0.3, doubleSided: true, picture: fakePng(20) },
    { name: "cape", alphaMode: "BLEND", color: [0.2, 0.3, 0.9, 0.8] },
    { name: "eyes", alphaMode: "BLEND", unlit: true },
]
function slottedParts(): StandinPart[] {
    const onto: Record<string, number> = { cape_long: 2, hair_long: 1 }
    return STANDIN_PARTS.map(p => ({
        ...p,
        material: onto[p.name] ?? 0,
        ...(p.name === "body_head" ? { second: { material: 3, quads: 1 } } : {}),
        ...(p.name === "hair_long" ? { extras: { lod: 2, tags: ["a", "b"] } } : {}),
    }))
}
/** MATERIALS with the skin's and the hair's pictures swapped for these. */
const withPictures = (skin: Uint8Array, hair: Uint8Array): StandinMaterial[] =>
    MATERIALS.map((m, i) => i === 0 ? { ...m, picture: skin } : i === 1 ? { ...m, picture: hair } : m)
const slottedGlb = (options: StandinOptions = {}) => standinGlb(slottedParts(), { materials: MATERIALS, uvs: true, ...options })

describe("a glb's materials as slots", () => {
    afterEach(() => {
        for (const id of made.splice(0)) magerie.mesh!.release(id)
    })

    test("every material is a slot with its name, mode, cutoff, sides, unlit and colour; parts on one material share it", () => {
        const id = imported(slottedGlb())
        const slots = info(id).slots
        expect(slots.map(s => `${s.name} ${s.mode} ${s.twoSided} ${s.unlit}`)).toEqual([
            "skin opaque false false", "hair alphaTest true false", "cape alphaBlend false false", "eyes alphaBlend false true",
        ])
        expect(slots[1].cutoff).toBeCloseTo(0.3, 5)
        // The file's 0.2, 0.3, 0.9 are linear light; a slot holds the colour on screen.
        expect(slots[2].color.map(c => Math.round(c * 100) / 100)).toEqual([0.48, 0.58, 0.95, 0.8])
        // A node on two materials is a part a slot: the head's eyes are a part of their own, after it.
        expect(partSlots(id)).toEqual(["body_torso 0", "body_head 0", "body_head eyes 3", "arm_L 0", "glove_cuff_L 0", "cape_long 2", "hair_long 1"])
        const eyes = info(id).parts!.find(p => p.name === "body_head eyes")!
        expect(eyes.group).toBe("body")
        expect(eyes.triangles).toBe(2)
    })

    test("the hair's picture is kept: glbPictures gives each slot's, in the slots import makes", () => {
        const pictures = magerie.mesh!.glbPictures(slottedGlb())!
        expect(pictures.map(p => p?.extension ?? null)).toEqual(["png", "png", null, null])
        expect(bytesOf(pictures[0]!.bytes)).toEqual([...fakePng(10)])
        expect(bytesOf(pictures[1]!.bytes)).toEqual([...fakePng(20)])
        // The one-picture call still answers with the first part's.
        expect(bytesOf(magerie.mesh!.glbPicture(slottedGlb())!.bytes)).toEqual([...fakePng(10)])
    })

    test("our own export round trips the slots, each part's slot, every picture and the node extras", () => {
        const id = imported(slottedGlb())
        // What glTF has no field for: additive, and a cutoff on a blended slot.
        expect(magerie.mesh!.apply(id, { op: "slots", set: [{ slot: 3, mode: "additive" }, { slot: 2, cutoff: 0.7 }] })).not.toBeNull()
        const out = magerie.mesh!.toGlb(id, "Villager", fakePng(10), 0, [], [null, fakePng(20), null, fakePng(40)])!
        const file = glbJson(out.bytes)
        expect(file.materials.map(m => m.name)).toEqual(["skin", "hair", "cape", "eyes"])
        expect(file.materials.map(m => m.alphaMode ?? "OPAQUE")).toEqual(["OPAQUE", "MASK", "BLEND", "BLEND"])
        expect(file.materials[1].doubleSided).toBe(true)
        expect(file.materials[3].extensions).toEqual({ KHR_materials_unlit: {} })
        expect(file.materials[3].extras!.magerie).toEqual({ slot: 3, additive: true, white: true })
        expect(file.extensionsUsed).toContain("KHR_materials_unlit")
        expect(file.materials.map(m => m.pbrMetallicRoughness.baseColorTexture?.index ?? null)).toEqual([0, 1, null, 2])
        // Each primitive on its part's slot; the hair node keeps its own extras.
        const partNodes = file.nodes.filter(n => n.mesh !== undefined)
        expect(partNodes.map(n => `${n.name} ${file.meshes[n.mesh!].primitives[0].material}`)).toEqual(
            ["body_torso 0", "body_head 0", "body_head eyes 3", "arm_L 0", "glove_cuff_L 0", "cape_long 2", "hair_long 1"])
        const hair = partNodes.find(n => n.name === "hair_long")!
        expect(hair.extras!.lod).toBe(2)
        expect(hair.extras!.tags).toEqual(["a", "b"])

        // Written linear again, as every other reader takes it.
        expect(file.materials[2].pbrMetallicRoughness.baseColorFactor!.map(c => Math.round(c * 1000) / 1000)).toEqual([0.2, 0.3, 0.9, 0.8])

        const back = imported(out.bytes)
        expect(info(back).slots).toEqual(info(id).slots)
        expect(info(back).parts).toEqual(info(id).parts)
        expect(magerie.mesh!.glbPictures(out.bytes)!.map(p => bytesOf(p?.bytes))).toEqual([[...fakePng(10)], [...fakePng(20)], null, [...fakePng(40)]])
        // Exported again, the node extras are written as they came.
        const again = glbJson(magerie.mesh!.toGlb(back, "Villager")!.bytes)
        expect(again.nodes.find(n => n.name === "hair_long")!.extras).toEqual(hair.extras)
    })

    test("a mesh on the single default slot exports as it always did: one plain material, and imports back to the default", () => {
        const id = magerie.mesh!.create()!
        made.push(id)
        magerie.mesh!.apply(id, { op: "primitive", shape: "cube" })
        const out = magerie.mesh!.toGlb(id, "Box")!
        const file = glbJson(out.bytes)
        expect(file.materials).toEqual([{ name: "Box", pbrMetallicRoughness: { baseColorFactor: [0.8, 0.8, 0.8, 1], metallicFactor: 0, roughnessFactor: 1 } }])
        expect(file.meshes[0].primitives[0].material).toBe(0)
        const back = imported(out.bytes)
        expect(info(back).slots.map(s => s.name)).toEqual(["Material"])
        expect(info(back).parts ?? []).toEqual([])
    })
})

describe("a glb with more materials than slots", () => {
    afterEach(() => {
        for (const id of made.splice(0)) magerie.mesh!.release(id)
    })

    test("two materials too many: the first ones are slots, the last two draw with slot 1, and the file names them", () => {
        const bytes = manyMaterialGlb(MESH_MAX_SLOTS + 2)
        const id = imported(bytes)
        expect(info(id).slots.map(s => s.name)).toEqual(Array.from({ length: MESH_MAX_SLOTS }, (_, i) => `m${i + 1}`))
        expect(partSlots(id).slice(MESH_MAX_SLOTS - 1)).toEqual(["panel_32 31", "panel_33 0", "panel_34 0"])
        // Nothing dropped without a word: the import says which ones share.
        expect(magerie.mesh!.glbFoldedMaterials(bytes)).toEqual(["m33", "m34"])
        // A file within the slots folds none.
        expect(magerie.mesh!.glbFoldedMaterials(manyMaterialGlb(MESH_MAX_SLOTS))).toEqual([])
    })
})

describe("an imported glb's slots on the board", () => {
    afterEach(() => releaseAllMeshes())

    test("each slot's picture is an Image and a Material wired into that slot's input, and the node shows every slot's input", () => {
        const bytes = slottedGlb({ materials: withPictures(realPng(0), realPng(1)) })
        const node = { ...createGraphNode({ type: "mesh", x: 0, y: 0 }), label: "Villager" }
        expect(seedMeshFromGlb(node.id, bytes)).toEqual({ ok: true })
        const embedded: number[][] = []
        const made = glbPictureNodes(node, bytes, {
            embedFile: path => {
                const file = magerie.fs.readFileBuffer(path)
                if (!file.ok) return null
                embedded.push([...new Uint8Array(file.value)])
                return `assets/picture-${embedded.length}`
            },
        })!
        // The skin's and the hair's: the lost hair picture is in.
        expect(embedded).toEqual([[...realPng(0)], [...realPng(1)]])
        expect(made.materialSlots).toBe(4)
        expect(made.nodes.map(n => `${n.type} ${n.label}`)).toEqual(
            ["image Villager skin picture", "material Villager skin material", "image Villager hair picture", "material Villager hair material"])
        const into = made.connections.filter(c => c.toNodeId === node.id).map(c => c.toPortId)
        // In the board's own form, as its drag stores a wire (port review).
        expect(into).toEqual([`${node.id}-in-material`, `${node.id}-in-material-2`])
        // Each picture feeds its own material.
        const albedos = made.connections.filter(c => c.toPortId === `${c.toNodeId}-in-albedo`).map(c => `${c.fromNodeId}>${c.toNodeId}`)
        expect(albedos).toEqual([`${made.nodes[0].id}>${made.nodes[1].id}`, `${made.nodes[2].id}>${made.nodes[3].id}`])
    })

    test("slots whose pictures are the same bytes share one Image: embedded once, named for the mesh, wired to each one's Material", () => {
        // Hair's picture is skin's stored again; the eyes have their own.
        const pictures = [realPng(0), realPng(0), undefined, realPng(1)]
        const bytes = slottedGlb({ materials: MATERIALS.map((m, i) => ({ ...m, picture: pictures[i] })) })
        const read = magerie.mesh!.glbPictures(bytes)!
        expect([read[1] === read[0], read[2], read[3] === read[0]]).toEqual([true, null, false])
        expect(bytesOf(read[3]?.bytes)).toEqual([...realPng(1)])
        const node = { ...createGraphNode({ type: "mesh", x: 0, y: 0 }), label: "Villager" }
        seedMeshFromGlb(node.id, bytes)
        let n = 0
        const made = glbPictureNodes(node, bytes, { embedFile: () => `assets/p${++n}` })!
        expect(n).toBe(2)
        expect(made.nodes.map(m => m.label)).toEqual(
            ["Villager picture", "Villager skin material", "Villager hair material", "Villager eyes picture", "Villager eyes material"])
        const [shared, skin, hair, own, eyes] = made.nodes
        expect(made.connections.filter(c => c.toPortId.endsWith("in-albedo")).map(c => [c.fromNodeId, c.toNodeId])).toEqual(
            [[shared.id, skin.id], [shared.id, hair.id], [own.id, eyes.id]])
        expect(made.connections.filter(c => c.toNodeId === node.id).map(c => c.toPortId)).toEqual(
            [`${node.id}-in-material`, `${node.id}-in-material-2`, `${node.id}-in-material-4`])
    })

    test("a one-material file keeps the names it always had, and shows the one input", () => {
        const bytes = standinGlb(STANDIN_PARTS, { materials: [{ name: "skin", picture: realPng(0) }], uvs: true })
        const node = { ...createGraphNode({ type: "mesh", x: 0, y: 0 }), label: "Villager" }
        seedMeshFromGlb(node.id, bytes)
        const made = glbPictureNodes(node, bytes, { embedFile: () => "assets/one" })!
        expect(made.materialSlots).toBe(undefined)
        expect(made.nodes.map(n => n.label)).toEqual(["Villager picture", "Villager material"])
    })

    test("a picture the GPU cannot read gets no nodes: its slot draws plain, and unreadable names it", () => {
        // The skin's real, the hair's bytes a PNG only by their signature.
        const bytes = slottedGlb({ materials: withPictures(realPng(0), fakePng(20)) })
        const node = { ...createGraphNode({ type: "mesh", x: 0, y: 0 }), label: "Villager" }
        seedMeshFromGlb(node.id, bytes)
        let n = 0
        const made = glbPictureNodes(node, bytes, { embedFile: () => `assets/p${++n}` })!
        // Liveness: both pictures were embedded and probed.
        expect(n).toBe(2)
        expect(made.unreadable).toEqual(["hair"])
        expect(made.nodes.map(n => n.label)).toEqual(["Villager skin picture", "Villager skin material"])
        expect(made.connections.filter(c => c.toNodeId === node.id).map(c => c.toPortId)).toEqual([`${node.id}-in-material`])
        expect(made.materialSlots).toBe(4)
    })
})

describe("a glb's glows (#1483)", () => {
    afterEach(() => {
        for (const id of made.splice(0)) magerie.mesh!.release(id)
        releaseAllMeshes()
    })

    /** MATERIALS, each with a picture of its own or none, and these glows by slot. */
    const glowing = (glows: Array<StandinMaterial["glow"]>, pictures: Array<Uint8Array | undefined> = []) =>
        slottedGlb({ materials: MATERIALS.map((m, i) => ({ ...m, picture: pictures[i], ...(glows[i] ? { glow: glows[i] } : {}) })) })

    function board(bytes: ArrayBuffer) {
        const node = { ...createGraphNode({ type: "mesh", x: 0, y: 0 }), label: "Villager" }
        expect(seedMeshFromGlb(node.id, bytes)).toEqual({ ok: true })
        let embeds = 0
        const out = glbPictureNodes(node, bytes, { embedFile: () => `assets/p${++embeds}` })
        const label = (id: string) => (id === node.id ? "mesh" : out!.nodes.find(n => n.id === id)!.label)
        return {
            out, embeds,
            labels: out?.nodes.map(n => n.label),
            wires: out?.connections.map(c => `${label(c.fromNodeId)} > ${label(c.toNodeId)} ${c.toPortId.slice(c.toNodeId.length + 1)}`),
            emissive: out?.nodes.filter(n => n.type === "material").map(n => (n.params as { emissive?: string }).emissive),
        }
    }

    test("glbGlows gives each slot's colour and picture: linear in the file, a hex colour's here, held at 1", () => {
        const read = magerie.mesh!.glbGlows(glowing([
            { color: [0.2140, 0, 1], picture: fakePng(50) },
            undefined,
            { color: [1, 0.5, 0], strength: 4 },
            { color: [0, 0, 0], picture: fakePng(60) },
        ]))!
        expect(read.map(g => g && g.color.map(c => Math.round(c * 100) / 100))).toEqual([[0.5, 0, 1], null, [1, 1, 0], null])
        expect(bytesOf(read[0]!.picture?.bytes)).toEqual([...fakePng(50)])
        expect(read[2]!.picture).toBeNull()
        // A file where nothing glows.
        expect(magerie.mesh!.glbGlows(slottedGlb())).toBeNull()
    })

    test("a glow on a base colour picture names the slot, two on one picture share the object, and second UVs are told", () => {
        const read = magerie.mesh!.glbGlows(glowing(
            [{ picture: fakePng(10) }, { picture: fakePng(50) }, { picture: fakePng(50) }, { picture: fakePng(60), texCoord: 1 }],
            [undefined, fakePng(10)],
        ))!
        expect([read[0]!.baseOf, read[0]!.picture]).toEqual([1, null])
        expect(read[2]!.picture === read[1]!.picture && read[1]!.picture !== null).toBe(true)
        expect(read.map(g => g!.secondUVs === true)).toEqual([false, false, false, true])
    })

    test("a slot's glow picture is an Image wired into Emissive, its colour the Material's Emissive; white leaves it None", () => {
        const b = board(glowing([{ picture: realPng(1) }, { color: [1, 0, 0], picture: realPng(1) }], [realPng(0)]))
        expect(b.labels).toEqual(["Villager skin picture", "Villager picture", "Villager skin material", "Villager hair material"])
        expect(b.wires).toEqual([
            "Villager skin picture > Villager skin material in-albedo",
            "Villager picture > Villager skin material in-emissive",
            "Villager skin material > mesh in-material",
            "Villager picture > Villager hair material in-emissive",
            "Villager hair material > mesh in-material-2",
        ])
        expect(b.emissive).toEqual(["#00000000", "#ff0000"])
        expect(b.embeds).toBe(2)
    })

    test("a glow of one colour is a Material alone, and one picture under both inputs is one Image", () => {
        const lamp = board(glowing([undefined, undefined, { color: [1, 1, 1] }]))
        expect(lamp.labels).toEqual(["Villager cape material"])
        expect(lamp.wires).toEqual(["Villager cape material > mesh in-material-3"])
        // White with no picture is the glow itself, not None.
        expect(lamp.emissive).toEqual(["#ffffff"])

        const both = board(glowing([{ picture: realPng(1) }], [realPng(1)]))
        expect(both.labels).toEqual(["Villager skin picture", "Villager skin material"])
        expect(both.wires).toEqual([
            "Villager skin picture > Villager skin material in-albedo",
            "Villager skin picture > Villager skin material in-emissive",
            "Villager skin material > mesh in-material",
        ])
    })

    test("a glow picture the GPU cannot read is left out and named; the slot keeps its base picture", () => {
        const b = board(glowing([{ picture: fakePng(50) }, { color: [1, 0, 0], picture: fakePng(60) }], [realPng(0)]))
        expect(b.out!.unreadable).toEqual(["skin glow", "hair glow"])
        expect(b.wires).toEqual(["Villager skin picture > Villager skin material in-albedo", "Villager skin material > mesh in-material"])
        // Not the red alone over all of the hair.
        expect(b.emissive).toEqual(["#00000000"])
    })
})

describe("a glb's armature", () => {
    afterEach(() => {
        for (const id of made.splice(0)) magerie.mesh!.release(id)
    })

    // Blender's: a node over the root joint, turned a quarter about X and
    // scaled by half, raised 10 cm.
    const s = Math.SQRT1_2
    const ARMATURE = { name: "Armature", translation: [0, 0.1, 0] as [number, number, number], rotation: [s, 0, 0, s] as [number, number, number, number], scale: [0.5, 0.5, 0.5] as [number, number, number] }

    test("the import keeps the armature node, the joints where it puts them", () => {
        const id = imported(standinGlb(STANDIN_PARTS, { armature: ARMATURE }))
        const a = info(id).armature!
        expect(a.name).toBe("Armature")
        expect(a.translation.map(c => Math.round(c * 1e4) / 1e4)).toEqual([0, 0.1, 0])
        expect(a.rotation.map(c => Math.round(c * 1e4) / 1e4)).toEqual([0.7071, 0, 0, 0.7071])
        expect(a.scale.map(c => Math.round(c * 1e4) / 1e4)).toEqual([0.5, 0.5, 0.5])
        // hips at (0, 0.9, 0) in the armature: turned to (0, 0, 0.9), halved, raised.
        const hips = info(id).skeleton!.find(j => j.name === "hips")!
        expect(hips.at.map(c => Math.round(c * 1e4) / 1e4)).toEqual([0, 0.1, 0.45])
    })

    test("our own export writes it back over the root joints: every joint's world, every key and the armature unchanged", () => {
        const id = imported(standinGlb(STANDIN_PARTS, { armature: ARMATURE }))
        const out = magerie.mesh!.toGlb(id, "Villager")!
        const file = glbJson(out.bytes)
        const node = file.nodes.find(n => n.name === "Armature")!
        expect(node.mesh).toBeUndefined()
        expect(node.children!.map(c => file.nodes[c].name)).toEqual(["hips"])
        expect(node.scale!.map(c => Math.round(c * 1e4) / 1e4)).toEqual([0.5, 0.5, 0.5])

        const back = imported(out.bytes)
        expect(info(back).armature).toEqual(info(id).armature)
        const near = (a: ArrayLike<number>, b: ArrayLike<number>) => {
            expect(a.length).toBe(b.length)
            let worst = 0
            for (let i = 0; i < a.length; i++) worst = Math.max(worst, Math.abs(a[i] - b[i]))
            expect(worst).toBeLessThan(1e-4)
        }
        near(info(back).skeleton!.flatMap(j => j.at), info(id).skeleton!.flatMap(j => j.at))
        // The root joint's place and turn keys and the spine's, at a frame between keys.
        for (const time of [0, 0.1, 0.25]) {
            const before = magerie.mesh!.posed(id, "Stand", time)!, after = magerie.mesh!.posed(back, "Stand", time)!
            near(after.joints, before.joints)
            near(after.positions, before.positions)
        }
        // And the .mmesh keeps it (v7).
        const copy = magerie.mesh!.create()!
        made.push(copy)
        expect(magerie.mesh!.load(copy, magerie.mesh!.toBytes(id)!)).toBe(true)
        expect(info(copy).armature).toEqual(info(id).armature)
        expect(info(copy).hash).toBe(info(id).hash)
    })
})
