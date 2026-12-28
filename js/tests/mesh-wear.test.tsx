// Wearing and binding (src/core/mesh/MeshWear.h, docs/design/3d-rigging-plan.md
// step 3): a body wears a Skeleton node's rig, the same joints and clips;
// the bind op gives it weights against them. The Skeleton node is the
// truth: a wear after a skeleton edit moves the body's weights by joint id,
// and names a joint that went with its weights. A worn body's file holds
// no clips, and a cut wire keeps the joints and weights.

import { describe, test, expect, afterEach } from "./framework"

const RINGS = 9, SIDES = 8, HEIGHT = 1.6, RADIUS = 0.15

/** A closed tube standing on the ground, up to HEIGHT. */
function tube(id: string): void {
    const rings: Array<Array<[number, number, number]>> = []
    for (let r = 0; r < RINGS; r++) {
        const y = (HEIGHT * r) / (RINGS - 1)
        const ring: Array<[number, number, number]> = []
        for (let s = 0; s < SIDES; s++) {
            const a = (2 * Math.PI * s) / SIDES
            ring.push([RADIUS * Math.cos(a), y, RADIUS * Math.sin(a)])
        }
        rings.push(ring)
    }
    expect(magerie.mesh!.apply(id, { op: "loft", rings, caps: "both" })).not.toBe(null)
}

const SPINE = [
    { name: "root", at: [0, 0, 0] as [number, number, number] },
    { name: "spine", parent: "root", at: [0, 0.6, 0] as [number, number, number] },
    { name: "chest", parent: "spine", at: [0, 1.1, 0] as [number, number, number] },
    { name: "head", parent: "chest", at: [0, 1.45, 0] as [number, number, number] },
]

const made: string[] = []
function engine(): string {
    const id = magerie.mesh!.create()!
    made.push(id)
    return id
}

/** A Skeleton node's engine: the spine's joints and one clip. */
function skeleton(extra: Array<{ name: string; parent?: string; at: [number, number, number] }> = []): string {
    const id = engine()
    expect(magerie.mesh!.apply(id, { op: "skeleton", joints: [...SPINE, ...extra] })).not.toBe(null)
    const q = [0, 0, Math.sin(0.25), Math.cos(0.25)] as [number, number, number, number]
    expect(magerie.mesh!.apply(id, { op: "clip", name: "Bend", fps: 30, rotations: { spine: [[0, 0, 0, 1], q] } })).not.toBe(null)
    return id
}

function weightsOf(id: string): { joints: Uint16Array; weights: Float32Array } {
    const a = magerie.mesh!.arrays(id)!
    return { joints: a.joints!, weights: a.weights! }
}

/** Every vertex's heaviest joint by name. */
function heaviest(id: string): string[] {
    const names = magerie.mesh!.info(id)!.skeleton!.map(j => j.name)
    const { joints, weights } = weightsOf(id)
    const out: string[] = []
    for (let v = 0; v * 4 < weights.length; v++) {
        let best = -1, bestW = 0
        for (let k = 0; k < 4; k++) if (weights[v * 4 + k] > bestW) { bestW = weights[v * 4 + k]; best = joints[v * 4 + k] }
        out.push(best < 0 ? "" : names[best])
    }
    return out
}

describe("Wear and bind", () => {
    afterEach(() => {
        while (made.length) magerie.mesh!.release(made.pop()!)
    })

    test("a body wears a skeleton: its joints and clips, one step; the same again is no step", () => {
        const sk = skeleton()
        const body = engine()
        tube(body)
        const before = magerie.mesh!.history(body)!.undo
        const out = magerie.mesh!.wear(body, sk, "node-skel")!
        expect(out.edit).toBe(true)
        expect(out.changed).toBe(true)
        expect(out.label).toBe("Wear skeleton")
        expect(magerie.mesh!.history(body)!.undo).toBe(before + 1)
        const info = magerie.mesh!.info(body)!
        expect(info.skeleton!.map(j => j.name)).toEqual(["root", "spine", "chest", "head"])
        expect(info.clips!.map(c => c.name)).toEqual(["Bend"])
        const again = magerie.mesh!.wear(body, sk, "node-skel")!
        expect(again.changed).toBe(false)
        expect(again.edit).toBe(false)
        expect(magerie.mesh!.history(body)!.undo).toBe(before + 1)
    })

    test("bind: weights up the spine, one undo step, the report by name", () => {
        const sk = skeleton()
        const body = engine()
        tube(body)
        magerie.mesh!.wear(body, sk, "node-skel")
        expect(magerie.mesh!.arrays(body)!.weights).toBe(undefined)
        const out = magerie.mesh!.apply(body, { op: "bind" })!
        expect(out.edit).toBe(true)
        expect(out.label).toBe("Bind skin")
        const r = out.bind!
        expect(r.method).toBe("geodesic")
        expect(r.vertices).toBe(RINGS * SIDES)
        expect(r.joints).toBe(4)
        expect(r.unweighted).toBe(0)
        expect(r.notices.length >= 0).toBe(true)
        // The bottom ring follows root's bone, the top the head's.
        const top = heaviest(body)
        const positions = magerie.mesh!.arrays(body)!.positions
        for (let v = 0; v < top.length; v++) {
            const y = positions[v * 3 + 1]
            if (y < 0.3) expect(top[v]).toBe("root")
            if (y > 1.5) expect(["chest", "head"]).toContain(top[v])
        }
        // Undo takes the weights away again.
        expect(magerie.mesh!.undo(body)).toBe(true)
        expect(magerie.mesh!.arrays(body)!.weights).toBe(undefined)
    })

    test("bind names a joint that took no skin", () => {
        const sk = skeleton([{ name: "hand.L", parent: "chest", at: [3, 1.1, 0] }])
        const body = engine()
        tube(body)
        magerie.mesh!.wear(body, sk, "node-skel")
        const r = magerie.mesh!.apply(body, { op: "bind" })!.bind!
        expect(r.noSkin).toContain("hand.L")
        expect(r.noSkin).not.toContain("spine")
    })

    test("bind with no skeleton refuses, saying how to get one", () => {
        const body = engine()
        tube(body)
        expect(magerie.mesh!.apply(body, { op: "bind" })).toBe(null)
        expect(magerie.mesh!.lastError()).toContain("Skeleton")
    })

    test("a joint gone from the skeleton: its weight goes to its parent, the wear names it, undo brings it back", () => {
        const sk = skeleton()
        const body = engine()
        tube(body)
        magerie.mesh!.wear(body, sk, "node-skel")
        magerie.mesh!.apply(body, { op: "bind" })
        const had = heaviest(body).filter(n => n === "chest").length
        expect(had > 0).toBe(true)
        const chestId = magerie.mesh!.info(sk)!.skeleton!.find(j => j.name === "chest")!.id
        expect(magerie.mesh!.apply(sk, { op: "removeJoints", joints: [chestId] })).not.toBe(null)
        const out = magerie.mesh!.wear(body, sk, "node-skel")!
        expect(out.byName).toBe(false)
        expect(out.lost!.map(l => l.joint)).toContain("chest")
        const chest = out.lost!.find(l => l.joint === "chest")!
        expect(chest.to).toBe("spine")
        expect(chest.vertices >= had).toBe(true)
        expect(heaviest(body)).not.toContain("chest")
        expect(magerie.mesh!.undo(body)).toBe(true)
        expect(heaviest(body).filter(n => n === "chest").length).toBe(had)
    })

    test("a renamed joint keeps its weights: a second wear matches by id", () => {
        const sk = skeleton()
        const body = engine()
        tube(body)
        magerie.mesh!.wear(body, sk, "node-skel")
        magerie.mesh!.apply(body, { op: "bind" })
        const before = heaviest(body)
        const chestId = magerie.mesh!.info(sk)!.skeleton!.find(j => j.name === "chest")!.id
        magerie.mesh!.apply(sk, { op: "renameJoint", joint: chestId, name: "upperChest" })
        const out = magerie.mesh!.wear(body, sk, "node-skel")!
        expect(out.lost).toEqual([])
        expect(heaviest(body)).toEqual(before.map(n => (n === "chest" ? "upperChest" : n)))
    })

    test("a first wear matches a body's own joints by name", () => {
        // The body rigged elsewhere: the same names in another order (so
        // other ids), and a joint the skeleton lacks.
        const body = engine()
        tube(body)
        magerie.mesh!.apply(body, { op: "skeleton", joints: [
            { name: "root", at: [0, 0, 0] },
            { name: "toe", parent: "root", at: [0, 0.05, 0.2] },
            { name: "spine", parent: "root", at: [0, 0.6, 0] },
            { name: "chest", parent: "spine", at: [0, 1.1, 0] },
            { name: "head", parent: "chest", at: [0, 1.45, 0] },
        ] })
        magerie.mesh!.apply(body, { op: "bind" })
        const own = heaviest(body)
        expect(own).toContain("chest")
        expect(own).toContain("spine")
        const sk = skeleton()
        const out = magerie.mesh!.wear(body, sk, "node-skel")!
        expect(out.byName).toBe(true)
        // toe is not in the skeleton: its weight goes to root.
        const toe = out.lost!.find(l => l.joint === "toe")
        if (own.includes("toe")) expect(toe!.to).toBe("root")
        expect(heaviest(body)).toEqual(own.map(n => (n === "toe" ? "root" : n)))
    })

    test("a worn body's file holds no clips; worn again on load with no step, they are back", () => {
        const sk = skeleton()
        const body = engine()
        tube(body)
        magerie.mesh!.wear(body, sk, "node-skel")
        magerie.mesh!.apply(body, { op: "bind" })
        const bytes = magerie.mesh!.toBytes(body)!
        const loaded = engine()
        expect(magerie.mesh!.load(loaded, bytes)).toBe(true)
        const info = magerie.mesh!.info(loaded)!
        expect(info.skeleton!.length).toBe(4)
        expect(info.clips ?? []).toEqual([])
        expect(magerie.mesh!.arrays(loaded)!.weights).not.toBe(undefined)
        const out = magerie.mesh!.wear(loaded, sk, "node-skel", true)!
        expect(out.changed).toBe(true)
        expect(out.edit).toBe(false)
        expect(out.byName).toBe(false)
        expect(magerie.mesh!.history(loaded)!.undo).toBe(0)
        expect(magerie.mesh!.info(loaded)!.clips!.map(c => c.name)).toEqual(["Bend"])
        expect(heaviest(loaded)).toEqual(heaviest(body))
    })

    test("settle makes a step when the mesh has history", () => {
        const sk = skeleton()
        const body = engine()
        tube(body)
        const out = magerie.mesh!.wear(body, sk, "node-skel", true)!
        expect(out.changed).toBe(true)
        expect(out.edit).toBe(true)
    })

    test("cutting the wire keeps the joints and weights, the clips stay with the skeleton", () => {
        const sk = skeleton()
        const body = engine()
        tube(body)
        magerie.mesh!.wear(body, sk, "node-skel")
        magerie.mesh!.apply(body, { op: "bind" })
        const before = heaviest(body)
        const out = magerie.mesh!.wear(body, null)!
        expect(out.op).toBe("unwear")
        expect(out.edit).toBe(true)
        const info = magerie.mesh!.info(body)!
        expect(info.skeleton!.length).toBe(4)
        expect(info.clips ?? []).toEqual([])
        expect(heaviest(body)).toEqual(before)
        // Cut again: nothing to do.
        expect(magerie.mesh!.wear(body, null)!.changed).toBe(false)
        // Wired again it is a first wear, by name, and nothing is lost.
        const again = magerie.mesh!.wear(body, sk, "node-skel")!
        expect(again.byName).toBe(true)
        expect(again.lost).toEqual([])
        expect(magerie.mesh!.info(body)!.clips!.length).toBe(1)
    })
})
