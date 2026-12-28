// A game character .glb in many parts: one skin, one mesh node per swappable
// part with extras { group, variant, visible_by_default }, sockets, clips at
// 30 fps. Built here as a stand-in (glb-standin.ts): no private model is
// opened.

import { describe, test, expect, afterEach } from "./framework"
import type { MeshOpOutcome } from "../src/magerie"
import { standinGlb, STANDIN_JOINTS, STANDIN_TREE_SOCKET, STANDIN_CLIPS, STANDIN_PARTS } from "./glb-standin"

const made: string[] = []

function imported(): { id: string; out: MeshOpOutcome } {
    const id = magerie.mesh!.create()!
    made.push(id)
    const out = magerie.mesh!.apply(id, { op: "import", data: magerie.crypto.base64Encode(standinGlb()) })
    if (out === null) throw new Error(magerie.mesh!.lastError())
    return { id, out }
}

describe("a character glb in parts", () => {
    afterEach(() => {
        for (const id of made.splice(0)) magerie.mesh!.release(id)
    })

    test("the skeleton comes whole: the skin's joints, a socket listed in it, and a socket only in the node tree", () => {
        const { id, out } = imported()
        const skeleton = magerie.mesh!.info(id)!.skeleton!
        expect(skeleton.map(j => j.name)).toEqual([...STANDIN_JOINTS.map(j => j.name), STANDIN_TREE_SOCKET])
        const socket = skeleton.find(j => j.name === STANDIN_TREE_SOCKET)!
        expect(socket.parent).toBe("spine")
        expect(socket.at.map(c => Math.round(c * 1000) / 1000)).toEqual([0, 1.4, -0.15])
        expect(out.label).toBe(`Import 24 triangles, ${STANDIN_JOINTS.length + 1} joints, 2 clips`)
        const clips = magerie.mesh!.info(id)!.clips!
        expect(clips.map(c => `${c.name} ${c.frames} ${c.fps}`)).toEqual(STANDIN_CLIPS.map(n => `${n} 10 30`))
    })
})

describe("a character glb's parts", () => {
    afterEach(() => {
        for (const id of made.splice(0)) magerie.mesh!.release(id)
    })

    test("each mesh node comes in as its own part, named, with its group and variant; the hidden ones hidden, not deleted", () => {
        const { id } = imported()
        const parts = magerie.mesh!.info(id)!.parts!
        expect(parts.map(p => `${p.name} ${p.group}/${p.variant} ${p.visible ? "shown" : "hidden"} ${p.faces}`)).toEqual(
            STANDIN_PARTS.map(p => `${p.name} ${p.group}/${p.variant} ${p.visible ? "shown" : "hidden"} 4`))
        // The hidden parts' faces are there, flagged hidden: not drawn, not selectable.
        magerie.mesh!.apply(id, { op: "select", faces: "all" })
        const selected = new Set(magerie.mesh!.info(id)!.selected.faces)
        const faces = magerie.mesh!.elements(id)!.faces
        const shownParts = new Set(parts.filter(p => p.visible).map(p => p.part))
        expect(faces.length).toBe(24)
        expect(faces.filter(f => selected.has(f.id)).map(f => f.part ?? 0).every(p => shownParts.has(p))).toBe(true)
        expect(selected.size).toBe(16)
    })

    test("two parts that meet along an edge stay two pieces: the cuff is not welded onto the arm", () => {
        const { id } = imported()
        const parts = magerie.mesh!.info(id)!.parts!
        const arm = parts.find(p => p.name === "arm_L")!.part, cuff = parts.find(p => p.name === "glove_cuff_L")!.part
        const els = magerie.mesh!.elements(id)!
        const vertsOf = (part: number) => new Set(els.faces.filter(f => (f.part ?? 0) === part).flatMap(f => f.verts))
        const armVerts = vertsOf(arm)
        expect([...vertsOf(cuff)].filter(v => armVerts.has(v))).toEqual([])
    })

    test("hide and show a part, undo it, and the parts table survives a save and a load", () => {
        const { id } = imported()
        const cape = magerie.mesh!.info(id)!.parts!.find(p => p.name === "cape_long")!
        const shown = magerie.mesh!.apply(id, { op: "parts", set: [{ part: cape.part, visible: true }] })!
        expect(shown.label).toBe("Show cape_long")
        expect(magerie.mesh!.info(id)!.parts!.find(p => p.part === cape.part)!.visible).toBe(true)
        magerie.mesh!.apply(id, { op: "select", faces: "all" })
        expect(magerie.mesh!.info(id)!.selected.faces.length).toBe(20)
        expect(magerie.mesh!.undo(id)).toBe(true)
        expect(magerie.mesh!.info(id)!.parts!.find(p => p.part === cape.part)!.visible).toBe(false)
        const renamed = magerie.mesh!.apply(id, { op: "parts", set: [{ part: cape.part, name: "Cape", group: "back", variant: "short" }] })
        expect(renamed).not.toBeNull()
        const bytes = magerie.mesh!.toBytes(id)!
        const copy = magerie.mesh!.create()!
        made.push(copy)
        expect(magerie.mesh!.load(copy, bytes)).toBe(true)
        expect(magerie.mesh!.info(copy)!.parts).toEqual(magerie.mesh!.info(id)!.parts)
        expect(magerie.mesh!.info(copy)!.hash).toBe(magerie.mesh!.info(id)!.hash)
        expect(magerie.mesh!.info(copy)!.parts!.find(p => p.part === cape.part)!.name).toBe("Cape")
    })

    test("a bad parts op says how to write one", () => {
        const { id } = imported()
        expect(magerie.mesh!.apply(id, { op: "parts", set: [] } as never)).toBeNull()
        expect(magerie.mesh!.lastError()).toContain("parts: set [{ part, name?")
        expect(magerie.mesh!.apply(id, { op: "parts", set: [{ part: 0, visible: "no" }] } as never)).toBeNull()
        expect(magerie.mesh!.lastError()).toBe("parts: visible is true or false")
    })

    test("Tris to Quads joins each shown part's quads inside it and leaves the hidden parts as they came", () => {
        const { id } = imported()
        const out = magerie.mesh!.apply(id, { op: "trisToQuads", keep: { weights: false } })!
        // The 4 shown parts' 16 triangles make their 8 quads; the hidden parts' 8 stay triangles.
        expect(out.label).toBe("Tris to Quads (8 quads, 0 triangles left)")
        const parts = magerie.mesh!.info(id)!.parts!
        expect(parts.map(p => p.faces)).toEqual(STANDIN_PARTS.map(p => p.visible ? 2 : 4))
        expect(parts.filter(p => !p.visible).map(p => p.name)).toEqual(["cape_long", "hair_long"])
        const els = magerie.mesh!.elements(id)!
        expect(els.faces.filter(f => f.verts.length === 4).map(f => f.part ?? 0).every(p => parts.find(q => q.part === p)!.visible)).toBe(true)
    })
})

/** The JSON chunk of a .glb. */
function glbJson(bytes: ArrayBuffer): {
    nodes: Array<{ name: string; mesh?: number; skin?: number; extras?: Record<string, unknown>; extensions?: Record<string, { visible: boolean }> }>
    meshes: unknown[]
    animations?: Array<{ name: string }>
    extensionsUsed?: string[]
} {
    const view = new DataView(bytes)
    const length = view.getUint32(12, true)
    let text = ""
    const u8 = new Uint8Array(bytes, 20, length)
    for (let i = 0; i < u8.length; i++) text += String.fromCharCode(u8[i])
    return JSON.parse(text)
}

describe("a character glb's round trip", () => {
    afterEach(() => {
        for (const id of made.splice(0)) magerie.mesh!.release(id)
    })

    test("export writes a node a part on the one skin, with its extras and KHR_node_visibility, and import reads it all back", () => {
        const { id } = imported()
        const out = magerie.mesh!.toGlb(id, "Villager")!
        const file = glbJson(out.bytes)
        const partNodes = file.nodes.filter(n => n.mesh !== undefined)
        expect(partNodes.map(n => n.name)).toEqual(STANDIN_PARTS.map(p => p.name))
        expect(partNodes.every(n => n.skin === 0)).toBe(true)
        expect(partNodes.map(n => `${n.extras!.group}/${n.extras!.variant} ${n.extras!.visible_by_default}`)).toEqual(
            STANDIN_PARTS.map(p => `${p.group}/${p.variant} ${p.visible}`))
        expect(partNodes.map(n => n.extensions?.KHR_node_visibility?.visible ?? true)).toEqual(STANDIN_PARTS.map(p => p.visible))
        expect(file.extensionsUsed).toEqual(["KHR_node_visibility"])
        expect(file.meshes.length).toBe(STANDIN_PARTS.length)
        expect(file.nodes.map(n => n.name)).toContain(STANDIN_TREE_SOCKET)
        expect((file.animations ?? []).map(a => a.name)).toEqual(STANDIN_CLIPS)
        expect(out.triangles).toBe(24)

        const back = magerie.mesh!.create()!
        made.push(back)
        expect(magerie.mesh!.apply(back, { op: "import", data: magerie.crypto.base64Encode(out.bytes) })).not.toBeNull()
        const before = magerie.mesh!.info(id)!, after = magerie.mesh!.info(back)!
        expect(after.parts).toEqual(before.parts)
        expect(after.skeleton!.map(j => j.name)).toEqual(before.skeleton!.map(j => j.name))
        expect(after.clips!.map(c => `${c.name} ${c.frames} ${c.fps}`)).toEqual(before.clips!.map(c => `${c.name} ${c.frames} ${c.fps}`))
        expect(after.faces).toBe(before.faces)
    })

    test("a mesh of one unnamed part still goes out as one node with no extras", () => {
        const id = magerie.mesh!.create()!
        made.push(id)
        magerie.mesh!.apply(id, { op: "primitive", shape: "cube" })
        const file = glbJson(magerie.mesh!.toGlb(id, "Box")!.bytes)
        expect(file.nodes.map(n => `${n.name} ${n.mesh} ${n.extras === undefined}`)).toEqual(["Box 0 true"])
        expect(file.extensionsUsed).toBeUndefined()
    })
})
