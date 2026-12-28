// A .mmesh with one damaged layer (#1262, docs/design/mmesh-bad-layer.md):
// from version 5 each layer's length is trusted and its contents are in
// doubt, so a bad layer costs that layer, not the mesh. Each row of the
// design's table on a real v7 file (the stand-in: skeleton, weights, UVs,
// parts, slots, two attribute layers, a clip), damaged in one place: it
// opens, info shows what the row says, and the notice names it. A mesh that
// opened with a gap keeps its saved bytes until its first edit, which says
// what saving drops.

import { describe, test, expect, afterEach } from "./framework"
import { createGraphNode, seedMeshFromGlb } from "../src/node-graph"
import { meshNodeBaker, restoreMeshes } from "../src/app"
import { createDocument, openDocumentForEdit, meshAssetId } from "../src/document"
import type { DocumentHandle } from "../src/document"
import { getNodeRegistry } from "../src/nodes"
import { inflate } from "../src/lottie"
import { meshForNode, releaseAllMeshes, noteMeshChanged } from "../src/mesh"
import { standinGlb, STANDIN_PARTS } from "./glb-standin"

const UV = 1, WEIGHTS = 2, FLOAT = 3, SKELETON = 4, CLIP = 5, CONTROLS = 6, PARTS = 7, SLOTS = 8, NORMALS = 9

/** One layer in a .mmesh body: `at` its kind byte, its contents 5 later. */
interface Layer { kind: number; at: number; length: number }

function layersOf(body: Uint8Array): Layer[] {
    const v = new DataView(body.buffer, body.byteOffset, body.byteLength)
    const nv = v.getUint32(0, true), ne = v.getUint32(4, true), nf = v.getUint32(8, true), nl = v.getUint32(12, true)
    let at = 28 + nv * 17 + ne * 14 + nf * 15 + nl * 8
    const count = v.getUint32(at, true)
    at += 4
    const out: Layer[] = []
    for (let i = 0; i < count; i++) {
        const length = v.getUint32(at + 1, true)
        out.push({ kind: body[at], at, length })
        at += 5 + length
    }
    return out
}

function bodyOf(bytes: Uint8Array): Uint8Array {
    return inflate(bytes.subarray(12), new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(8, true))
}

/** The .mmesh with its body changed by `edit` (in place, or a new body
 *  returned), stored again as deflate's stored blocks. */
function rewrite(bytes: Uint8Array, edit: (body: Uint8Array, view: DataView) => Uint8Array | void): Uint8Array {
    let body = bodyOf(bytes)
    body = edit(body, new DataView(body.buffer, body.byteOffset, body.byteLength)) ?? body
    const blocks: number[] = []
    for (let at = 0; at < body.length; at += 65535) {
        const n = Math.min(65535, body.length - at)
        blocks.push(at + n >= body.length ? 1 : 0, n & 255, n >> 8, ~n & 255, (~n >> 8) & 255, ...body.subarray(at, at + n))
    }
    const out = new Uint8Array(12 + blocks.length)
    out.set(bytes.subarray(0, 12))
    new DataView(out.buffer).setUint32(8, body.length, true)
    out.set(blocks, 12)
    return out
}

const made: string[] = []

/** The stand-in on two slots (the cape its own), with two attribute layers
 *  ("mask_a", "mask_b") and a clip: every kind of layer, version 7. */
function sourceBytes(): Uint8Array {
    const parts = STANDIN_PARTS.map(p => ({ ...p, material: p.name === "cape_long" ? 1 : 0 }))
    const glb = standinGlb(parts, { materials: [{ name: "skin", color: [0.6, 0.4, 0.3, 1] }, { name: "cape", alphaMode: "BLEND", color: [0.2, 0.3, 0.9, 1] }], uvs: true })
    const node = createGraphNode({ type: "mesh", x: 0, y: 0 })
    expect(seedMeshFromGlb(node.id, glb)).toEqual({ ok: true })
    const id = meshForNode(node.id)!
    const verts = Array.from(magerie.mesh!.arrays(id)!.ids)
    for (const [name, value] of [["mask_a", 0.25], ["mask_b", 0.75]] as const) {
        const done = magerie.mesh!.apply(id, { op: "attribute", name, verts, values: value })
        expect(done).not.toBe(null)
    }
    const joint = magerie.mesh!.info(id)!.skeleton![0].name
    expect(magerie.mesh!.apply(id, { op: "clip", name: "wave", rotations: { [joint]: [[0, 0, 0, 1]] } })).not.toBe(null)
    const bytes = new Uint8Array(magerie.mesh!.toBytes(id)!)
    expect(bytes[6]).toBe(7)
    return bytes
}

function open(bytes: Uint8Array): string {
    const id = magerie.mesh!.create()!
    made.push(id)
    expect(magerie.mesh!.load(id, bytes)).toBe(true)
    return id
}

function layer(bytes: Uint8Array, kind: number, nth = 0): Layer {
    const found = layersOf(bodyOf(bytes)).filter(l => l.kind === kind)[nth]
    // Liveness: the source holds the layer the case damages.
    expect(found ? kind : `no layer ${kind}`).toBe(kind)
    return found
}

describe("a .mmesh with one damaged layer", () => {
    afterEach(() => {
        for (const id of made.splice(0)) magerie.mesh!.release(id)
        releaseAllMeshes()
    })

    test("the undamaged source opens whole with no notice, and each case's damage is all that differs", () => {
        const bytes = sourceBytes()
        const id = open(bytes)
        expect(magerie.mesh!.lastNotice()).toBe("")
        expect(layersOf(bodyOf(bytes)).map(l => l.kind).filter(k => k !== FLOAT)).toEqual([SLOTS, PARTS, UV, WEIGHTS, SKELETON, CLIP, CLIP, CLIP])
        expect(Object.keys(magerie.mesh!.arrays(id)!.attributes).sort()).toEqual(["mask_a", "mask_b"])
        // A body rewritten unchanged opens the same.
        const same = open(rewrite(bytes, () => {}))
        expect(magerie.mesh!.info(same)!.hash).toBe(magerie.mesh!.info(id)!.hash)
    })

    test("attribute layers out of name order open sorted, nothing lost and nothing said; a second of one name is skipped and said", () => {
        const bytes = sourceBytes()
        const a = layer(bytes, FLOAT, 0), b = layer(bytes, FLOAT, 1)
        const swapped = rewrite(bytes, body => {
            const out = body.slice()
            const first = body.subarray(a.at, a.at + 5 + a.length), second = body.subarray(b.at, b.at + 5 + b.length)
            out.set(second, a.at)
            out.set(first, a.at + second.length)
            return out
        })
        const id = open(swapped)
        expect(magerie.mesh!.lastNotice()).toBe("")
        const attrs = magerie.mesh!.arrays(id)!.attributes
        expect([attrs.mask_a[0], attrs.mask_b[0]]).toEqual([0.25, 0.75])
        // mask_b renamed mask_a: the first is kept.
        const twice = rewrite(bytes, body => { body[b.at + 5 + 2 + 5] = "a".charCodeAt(0) })
        const id2 = open(twice)
        expect(magerie.mesh!.lastNotice()).toBe("skipped a second attribute layer \"mask_a\"")
        expect(Object.keys(magerie.mesh!.arrays(id2)!.attributes)).toEqual(["mask_a"])
        expect(magerie.mesh!.arrays(id2)!.attributes.mask_a[0]).toBe(0.25)
    })

    test("an attribute that is not a number skips that layer and names it; the other layer stays", () => {
        const bytes = sourceBytes()
        const b = layer(bytes, FLOAT, 1)
        const id = open(rewrite(bytes, (_, v) => { v.setFloat32(b.at + 5 + 2 + 6, NaN, true) }))
        expect(magerie.mesh!.lastNotice()).toBe("skipped the attribute layer \"mask_b\" (a value that is not a number)")
        expect(Object.keys(magerie.mesh!.arrays(id)!.attributes)).toEqual(["mask_a"])
        expect(magerie.mesh!.info(id)!.skeleton!.length).toBeGreaterThan(0)
    })

    test("authored normals that are not a number are skipped and said; the rest of the mesh opens whole", () => {
        // The source with its normals radiated (#1397): a kind 9 layer beside the rig.
        const source = open(sourceBytes())
        expect(magerie.mesh!.apply(source, { op: "normals", mode: "radiate" })).not.toBe(null)
        const bytes = new Uint8Array(magerie.mesh!.toBytes(source)!)
        const n = layer(bytes, NORMALS)
        const whole = open(bytes)
        expect(magerie.mesh!.lastNotice()).toBe("")
        expect(magerie.mesh!.info(whole)!.hash).toBe(magerie.mesh!.info(source)!.hash)
        const id = open(rewrite(bytes, (_, v) => { v.setFloat32(n.at + 5 + 4, NaN, true) }))
        expect(magerie.mesh!.lastNotice()).toBe("skipped the authored normals (a value that is not a number)")
        // The normals went, nothing else: the skeleton and attributes are there.
        expect(magerie.mesh!.info(id)!.hash).not.toBe(magerie.mesh!.info(whole)!.hash)
        expect(magerie.mesh!.info(id)!.skeleton!.length).toBeGreaterThan(0)
        expect(Object.keys(magerie.mesh!.arrays(id)!.attributes).sort()).toEqual(["mask_a", "mask_b"])
    })

    test("a weight that is not a number is dropped and its vertex renormalised, the count said", () => {
        const bytes = sourceBytes()
        const w = layer(bytes, WEIGHTS)
        // Vertex 0's fourth weight (8 bytes of joints, then four f32s).
        const id = open(rewrite(bytes, (_, v) => { v.setFloat32(w.at + 5 + 8 + 12, NaN, true) }))
        expect(magerie.mesh!.lastNotice()).toBe("mended the skin weights of 1 vertex (a weight that was not a number)")
        const weights = magerie.mesh!.arrays(id)!.weights!
        expect(weights.every(x => Number.isFinite(x) && x >= 0)).toBe(true)
        expect(Math.abs(weights[0] + weights[1] + weights[2] + weights[3] - 1)).toBeLessThan(1e-5)
    })

    test("a UV that is not a number is set to 0, 0 and counted; the mesh keeps its unwrap", () => {
        const bytes = sourceBytes()
        const uv = layer(bytes, UV)
        const id = open(rewrite(bytes, (_, v) => { v.setFloat32(uv.at + 5 + 8 * 3, Infinity, true) }))
        expect(magerie.mesh!.lastNotice()).toBe("set 1 UV that was not a number to 0, 0")
        const back = new Uint8Array(magerie.mesh!.toBytes(id)!)
        const again = layer(back, UV)
        const v = new DataView(bodyOf(back).buffer)
        expect([v.getFloat32(again.at + 5 + 24, true), v.getFloat32(again.at + 5 + 28, true)]).toEqual([0, 0])
        // Another corner keeps its UV.
        const was = new DataView(bodyOf(bytes).buffer)
        expect(v.getFloat32(again.at + 5 + 8, true)).toBe(was.getFloat32(uv.at + 5 + 8, true))
    })

    test("a damaged parts table is skipped: every part shows, unlocked, unnamed, on the first slot, and the notice says why", () => {
        const bytes = sourceBytes()
        const p = layer(bytes, PARTS)
        const source = open(bytes)
        expect(magerie.mesh!.info(source)!.parts!.some(x => !x.visible)).toBe(true)
        const id = open(rewrite(bytes, (_, v) => { v.setUint32(p.at + 5, 0, true) }))
        expect(magerie.mesh!.lastNotice()).toBe("skipped the parts table (it is damaged): every part shows, unlocked, unnamed and in the first material slot")
        const parts = magerie.mesh!.info(id)!.parts!
        expect(parts.length).toBe(magerie.mesh!.info(source)!.parts!.length)
        // Unnamed: the panel calls each "Part n".
        expect(parts.filter(x => !(x.visible && !x.locked && x.name === "" && x.slot === 0)).map(x => JSON.stringify(x))).toEqual([])
        expect(magerie.mesh!.info(id)!.faces).toBe(magerie.mesh!.info(source)!.faces)
    })

    test("damaged material slots are skipped for one plain slot, the parts on the lost slot moved to it and counted", () => {
        const bytes = sourceBytes()
        const s = layer(bytes, SLOTS)
        // The first slot's mode, after the count and its name ("skin").
        const id = open(rewrite(bytes, body => { body[s.at + 5 + 4 + 2 + 4] = 99 }))
        expect(magerie.mesh!.lastNotice()).toBe("skipped the material slots (the layer is damaged): one plain slot; moved 1 part on a missing material slot to the first")
        expect(magerie.mesh!.info(id)!.slots.map(x => x.name)).toEqual(["Material"])
        expect(magerie.mesh!.info(id)!.parts!.every(x => x.slot === 0)).toBe(true)
    })

    test("a damaged skeleton opens the mesh still: no joints, clips or weights, and the notice says it opened without its rig", () => {
        const bytes = sourceBytes()
        const sk = layer(bytes, SKELETON)
        const source = open(bytes)
        const id = open(rewrite(bytes, (_, v) => { v.setUint32(sk.at + 5, 0, true) }))
        expect(magerie.mesh!.lastNotice()).toBe("opened without its rig (its skeleton is damaged): no joints, clips or skin weights")
        const info = magerie.mesh!.info(id)!
        expect([info.skeleton, info.clips, magerie.mesh!.arrays(id)!.weights]).toEqual([undefined, undefined, undefined])
        expect([info.vertices, info.faces]).toEqual([magerie.mesh!.info(source)!.vertices, magerie.mesh!.info(source)!.faces])
        expect(Object.keys(magerie.mesh!.arrays(id)!.attributes).sort()).toEqual(["mask_a", "mask_b"])
    })

    test("a layer whose length does not match it is skipped, and the layers after it read on", () => {
        const bytes = sourceBytes()
        const a = layer(bytes, FLOAT, 0)
        // Four bytes more than mask_a holds, the length grown to match.
        const id = open(rewrite(bytes, body => {
            const end = a.at + 5 + a.length
            const out = new Uint8Array(body.length + 4)
            out.set(body.subarray(0, end))
            out.set(body.subarray(end), end + 4)
            new DataView(out.buffer).setUint32(a.at + 1, a.length + 4, true)
            return out
        }))
        expect(magerie.mesh!.lastNotice()).toBe("skipped a layer whose length does not match it")
        expect(Object.keys(magerie.mesh!.arrays(id)!.attributes)).toEqual(["mask_b"])
        expect(magerie.mesh!.info(id)!.clips!.map(c => c.name)).toEqual(["Stand", "Walk", "wave"])
    })

    test("a rig controls layer whose length does not match it keeps none of what it read", () => {
        releaseAllMeshes()
        const src = open(sourceBytes())
        expect(magerie.mesh!.apply(src, { op: "controls", controls: "{\"ik\":[]}", settings: "{\"up\":\"y\"}" })).not.toBe(null)
        const bytes = new Uint8Array(magerie.mesh!.toBytes(src)!)
        const c = layer(bytes, CONTROLS)
        // Four bytes more than the controls hold, the length grown to match.
        const id = open(rewrite(bytes, body => {
            const end = c.at + 5 + c.length
            const out = new Uint8Array(body.length + 4)
            out.set(body.subarray(0, end))
            out.set(body.subarray(end), end + 4)
            new DataView(out.buffer).setUint32(c.at + 1, c.length + 4, true)
            return out
        }))
        expect(magerie.mesh!.lastNotice()).toBe("skipped a layer whose length does not match it")
        const info = magerie.mesh!.info(id)!
        expect([info.controls ?? "", info.settings ?? ""]).toEqual(["", ""])
        expect(info.skeleton!.length).toBe(magerie.mesh!.info(src)!.skeleton!.length)
    })

    test("a material flag this build does not know refuses the file in words, and the mesh is left as it was", () => {
        const source = open(sourceBytes())
        expect(magerie.mesh!.apply(source, { op: "slots", set: [{ slot: 0, color: [1, 1, 1, 1] }] })).not.toBe(null)
        const bytes = new Uint8Array(magerie.mesh!.toBytes(source)!)
        expect(bytes[6]).toBe(8)
        const s = layer(bytes, SLOTS)
        // Slot 0: the count, its name ("skin"), its mode and cutoff, then its flags.
        const flags = s.at + 5 + 4 + 2 + 4 + 1 + 4
        expect(bodyOf(bytes)[flags]).toBe(4)
        const newer = rewrite(bytes, body => { body[flags] |= 8 })
        const id = open(sourceBytes())
        const before = magerie.mesh!.info(id)!.hash
        expect(magerie.mesh!.load(id, newer)).toBe(false)
        expect(magerie.mesh!.lastError()).toContain("from a newer Magerie")
        expect(magerie.mesh!.info(id)!.hash).toBe(before)
    })

    test("a layer kind this build does not know is read past and said once: a newer Magerie's", () => {
        const bytes = sourceBytes()
        const a = layer(bytes, FLOAT, 0), b = layer(bytes, FLOAT, 1)
        const id = open(rewrite(bytes, body => {
            body[a.at] = 42
            body[b.at] = 43
        }))
        expect(magerie.mesh!.lastNotice()).toBe("made by a newer Magerie: some of it is not shown")
        expect(Object.keys(magerie.mesh!.arrays(id)!.attributes)).toEqual([])
        expect(magerie.mesh!.info(id)!.clips!.length).toBe(3)
    })
})

describe("saving a mesh that opened with a gap", () => {
    const NODE = "mesh-bad-layer-n1"
    const docPath = `${magerie.fs?.tempDir}/mesh-bad-layer-${Date.now()}-${Math.floor(Math.random() * 1e9)}.mage`
    const handles: DocumentHandle[] = []
    afterEach(() => {
        releaseAllMeshes()
        for (const h of handles.splice(0)) h.close()
        magerie.fs?.delete(docPath)
    })

    test("an unedited mesh keeps its saved bytes; the first edit says what saving drops, and the next save writes it", () => {
        const bytes = sourceBytes()
        // "wave", the third clip.
        const w = layer(bytes, CLIP, 2)
        // The clip's rate made not a number: the clip goes, the rest opens.
        const broken = rewrite(bytes, (_, v) => { v.setFloat32(w.at + 5 + 2 + 4, NaN, true) })
        releaseAllMeshes()
        const created = createDocument(docPath, "Bad Layer")
        if (!created.ok) throw new Error("create failed")
        handles.push(created.value)
        created.value.updateGraph({ nodes: [createGraphNode({ type: "mesh", id: NODE, x: 0, y: 0, label: "Villager" })], connections: [], annotations: [] } as never)
        expect(JSON.stringify(created.value.save(() => { created.value.writeAsset(meshAssetId(NODE), "mesh", broken.slice().buffer) }))).toBe("{\"ok\":true}")

        created.value.close()
        handles.splice(0)
        const opened = openDocumentForEdit(docPath, getNodeRegistry())
        if (!opened.ok) throw new Error("reopen failed")
        const doc = opened.value
        handles.push(doc)
        restoreMeshes(doc.document, doc)
        const meshId = meshForNode(NODE)!
        expect(magerie.mesh!.info(meshId)!.clips!.map(c => c.name)).toEqual(["Stand", "Walk"])
        const label = (l: string) => magerie.progress.getSnapshot().find(e => e.label === l)
        expect(label("The mesh \"Villager\" opened with a gap")?.error ?? "no toast").toContain("\"wave\"")

        // A selection is not an edit: the save keeps the saved bytes.
        magerie.mesh!.apply(meshId, { op: "select", faces: [magerie.mesh!.arrays(meshId)!.triangleFaces[0]] })
        expect(JSON.stringify(doc.save(() => meshNodeBaker(doc)(NODE)))).toBe("{\"ok\":true}")
        const stored = () => new Uint8Array(doc.readAsset(meshAssetId(NODE))!)
        expect(stored().join(",")).toBe(broken.join(","))

        // An edit: the toast, and the save writes the mesh as it is.
        expect(magerie.mesh!.apply(meshId, { op: "transform", verts: [magerie.mesh!.arrays(meshId)!.ids[0]], translate: [0, 0.01, 0] })).not.toBe(null)
        noteMeshChanged(NODE)
        expect(label("Saving the mesh \"Villager\" drops what it opened without")?.error ?? "no toast").toContain("\"wave\"")
        expect(JSON.stringify(doc.save(() => meshNodeBaker(doc)(NODE)))).toBe("{\"ok\":true}")
        expect(stored().join(",")).toBe(new Uint8Array(magerie.mesh!.toBytes(meshId)!).join(","))
    })
})
