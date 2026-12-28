// Material slots (docs/design/3d-material-slots.md): a mesh's few named
// materials, each part drawing with one. The slots op, a part's slot, removal
// moving parts down, the cap, undo, and the .mmesh v7 round trip (with joint
// names past the layer rule). Every mesh here is made by the test.

import { describe, test, expect, afterEach } from "./framework"
import type { MeshOp, MeshSlotInfo } from "../src/magerie"
import { MESH_MAX_SLOTS } from "../src/mesh"

const made: string[] = []

function run(id: string, op: MeshOp): string {
    const out = magerie.mesh!.apply(id, op)
    return out === null ? `error: ${magerie.mesh!.lastError()}` : out.label
}

const slots = (id: string): MeshSlotInfo[] => magerie.mesh!.info(id)!.slots
const slotOf = (id: string, part: number) => (magerie.mesh!.info(id)!.parts ?? []).find(p => p.part === part)?.slot

/** The .mmesh header's version (bytes 6 and 7, little-endian). */
function versionOf(id: string): number {
    const b = new Uint8Array(magerie.mesh!.toBytes(id)!)
    return b[6] | (b[7] << 8)
}

/** A cube in three parts: body (1), hair (2), cape (3), two faces each. */
function threeParts(): string {
    const id = magerie.mesh!.create()!
    made.push(id)
    expect(run(id, { op: "primitive", shape: "cube", settings: { size: 1 } })).not.toContain("error")
    const faces = magerie.mesh!.elements(id)!.faces.map(f => f.id)
    run(id, { op: "part", part: 1, faces: faces.slice(0, 2) })
    run(id, { op: "part", part: 2, faces: faces.slice(2, 4) })
    run(id, { op: "part", part: 3, faces: faces.slice(4, 6) })
    run(id, { op: "parts", set: [{ part: 1, name: "Body" }, { part: 2, name: "Hair" }, { part: 3, name: "Cape" }] })
    return id
}

/** Back from its own .mmesh bytes, in a new mesh. */
function reloaded(id: string): string {
    const copy = magerie.mesh!.create()!
    made.push(copy)
    expect(magerie.mesh!.load(copy, magerie.mesh!.toBytes(id)!)).toBe(true)
    return copy
}

describe("material slots", () => {
    afterEach(() => {
        for (const id of made.splice(0)) magerie.mesh!.release(id)
    })

    test("a mesh starts with one default slot, and its file is not v6 or later", () => {
        const id = threeParts()
        expect(slots(id)).toEqual([{ slot: 0, name: "Material", mode: "opaque", cutoff: 0.5, twoSided: false, unlit: false, color: [1, 1, 1, 1], swatch: "#2bb3a3" }])
        expect(slotOf(id, 2)).toBe(0)
        expect(versionOf(id)).toBeLessThan(6)
    })

    test("slots are named and set, a part points at one, and the file keeps them as v7", () => {
        const id = threeParts()
        const hashBefore = magerie.mesh!.info(id)!.hash
        expect(run(id, { op: "slots", set: [{ slot: 0, name: "skin" }, { slot: 1, name: "hair", mode: "alphaTest", cutoff: 0.4, twoSided: true },
                                             { slot: 2, name: "cape", mode: "alphaBlend", color: [0.2, 0.3, 0.9, 0.8] }] })).toBe("Material slots")
        expect(run(id, { op: "slots", set: [{ slot: 3, name: "eyes", mode: "additive", unlit: true }] })).toBe("New material slot eyes")
        expect(run(id, { op: "parts", set: [{ part: 2, slot: 1 }] })).toBe("Hair to hair")
        run(id, { op: "parts", set: [{ part: 3, slot: 2 }] })
        expect(slots(id).map(s => `${s.name} ${s.mode}`)).toEqual(["skin opaque", "hair alphaTest", "cape alphaBlend", "eyes additive"])
        expect(slots(id)[1]).toEqual({ slot: 1, name: "hair", mode: "alphaTest", cutoff: 0.4, twoSided: true, unlit: false, color: [1, 1, 1, 1], swatch: "#d35fb7" })
        expect(slots(id)[2].color[2]).toBeCloseTo(0.9, 5)
        expect([slotOf(id, 1), slotOf(id, 2), slotOf(id, 3)]).toEqual([0, 1, 2])
        expect(magerie.mesh!.info(id)!.hash).not.toBe(hashBefore)
        expect(versionOf(id)).toBe(7)

        const copy = reloaded(id)
        expect(slots(copy)).toEqual(slots(id))
        expect([slotOf(copy, 1), slotOf(copy, 2), slotOf(copy, 3)]).toEqual([0, 1, 2])
        expect(magerie.mesh!.info(copy)!.hash).toBe(magerie.mesh!.info(id)!.hash)
    })

    test("removing a slot moves its parts to slot 0 and the slots after it down one; undo brings it back", () => {
        const id = threeParts()
        run(id, { op: "slots", set: [{ slot: 1, name: "hair" }, { slot: 2, name: "cape" }] })
        run(id, { op: "parts", set: [{ part: 2, slot: 1 }, { part: 3, slot: 2 }] })
        expect(run(id, { op: "slots", remove: [1] })).toBe("Delete material slot hair")
        expect(slots(id).map(s => s.name)).toEqual(["Material", "cape"])
        expect([slotOf(id, 2), slotOf(id, 3)]).toEqual([0, 1])
        expect(magerie.mesh!.undo(id)).toBe(true)
        expect(slots(id).map(s => s.name)).toEqual(["Material", "hair", "cape"])
        expect([slotOf(id, 2), slotOf(id, 3)]).toEqual([1, 2])
    })

    test("the slots op refuses what it cannot hold: slot 0's removal, a gap, a slot past the cap, a part on a missing slot", () => {
        const id = threeParts()
        expect(run(id, { op: "slots", remove: [0] })).toContain("slot 0 stays")
        expect(run(id, { op: "slots", set: [{ slot: 2, name: "gap" }] })).toContain("past the next one")
        expect(run(id, { op: "slots", set: [{ slot: 1, mode: "glossy" as never }] })).toContain("mode is")
        expect(run(id, { op: "slots", set: [{ slot: 1, color: [2, 0, 0] as never }] })).toContain("color is")
        for (let n = 1; n < MESH_MAX_SLOTS; ++n) expect(run(id, { op: "slots", set: [{ slot: n }] })).not.toContain("error")
        expect(slots(id).length).toBe(MESH_MAX_SLOTS)
        expect(slots(id)[31].name).toBe("Material 32")
        expect(run(id, { op: "slots", set: [{ slot: MESH_MAX_SLOTS }] })).toContain("error")
        run(id, { op: "slots", remove: Array.from({ length: MESH_MAX_SLOTS - 2 }, (_, i) => i + 2) })
        expect(slots(id).length).toBe(2)
        expect(run(id, { op: "parts", set: [{ part: 1, slot: 2 }] })).toContain("slot is one of the mesh's material slots, 0 to 1")
    })

    test("a slot given white is marked, saved as v8, and the mark goes with the next colour; one nobody coloured has none", () => {
        const id = threeParts()
        run(id, { op: "slots", set: [{ slot: 1, name: "hair", twoSided: true }] })
        const plain = magerie.mesh!.info(id)!.hash
        expect(slots(id)[1].white).toBe(undefined)
        expect(versionOf(id)).toBe(7)

        run(id, { op: "slots", set: [{ slot: 1, color: [1, 1, 1, 1] }] })
        expect(slots(id).map(s => s.white)).toEqual([undefined, true])
        expect(magerie.mesh!.info(id)!.hash === plain).toBe(false)
        expect(versionOf(id)).toBe(8)
        const copy = reloaded(id)
        expect(slots(copy)).toEqual(slots(id))
        expect(magerie.mesh!.info(copy)!.hash).toBe(magerie.mesh!.info(id)!.hash)
        // Our own .glb says which: slot 1 white, slot 0 nobody's.
        const back = magerie.mesh!.create()!
        made.push(back)
        run(back, { op: "import", data: magerie.crypto.base64Encode(magerie.mesh!.toGlb(id, "Whites")!.bytes) })
        expect(slots(back).map(s => s.white)).toEqual([undefined, true])

        magerie.mesh!.undo(id)
        expect(magerie.mesh!.info(id)!.hash).toBe(plain)
        magerie.mesh!.redo(id)
        run(id, { op: "slots", set: [{ slot: 1, color: [1, 1, 0.5, 1] }] })
        expect(slots(id)[1].white).toBe(undefined)
        expect(versionOf(id)).toBe(7)
    })

    test("a joint keeps a game's name ($Head, Bip01 L Hand), and the file keeps it as v7", () => {
        const id = threeParts()
        expect(run(id, { op: "skeleton", joints: [{ name: "Root", at: [0, 0, 0] }, { name: "$Head", parent: "Root", at: [0, 1, 0] },
                                                  { name: "Bip01 L Hand", parent: "Root", at: [0.5, 0.5, 0] }] })).not.toContain("error")
        expect(run(id, { op: "skeleton", joints: [{ name: "Bad\"Name", at: [0, 0, 0] }] })).toContain("no \" or \\")
        expect(versionOf(id)).toBe(7)
        const copy = reloaded(id)
        expect(magerie.mesh!.info(copy)!.skeleton!.map(j => j.name)).toEqual(["Root", "$Head", "Bip01 L Hand"])
        expect(magerie.mesh!.info(copy)!.hash).toBe(magerie.mesh!.info(id)!.hash)
    })
})
