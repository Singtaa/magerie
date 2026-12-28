// Nodes the APP made during a take, as a shot names them.
//
// The recorder only registers under MAGERIE_RECORD, so the rule that turns
// `{ created: "curve" }` into an id is pinned here, on its own. See
// js/tests/video/created.ts.

import { describe, test, expect } from "./framework"
import { CreatedNodes, nodeRefName, paintedRefs, paintedNodes } from "./video"
import type { Shot } from "./video"

const n = (id: string, type: string) => ({ id, type })

describe("video shot created nodes", () => {
    test("a node present at the baseline is never 'created'", () => {
        // The board a shot sets up is the shot's own. If the canvas it seeded
        // counted, `{ created: "image" }` would point at it instead of at the
        // one the omni menu makes.
        const c = new CreatedNodes([n("canvas", "image")])
        c.observe([n("canvas", "image")])
        expect(c.resolve({ created: "image" })).toBe(null)
        // Liveness: the same call does resolve once a real new node appears.
        c.observe([n("canvas", "image"), n("node_17", "image")])
        expect(c.resolve({ created: "image" })).toBe("node_17")
    })

    test("nth counts creations of that type, in the order they appeared", () => {
        const c = new CreatedNodes([])
        c.observe([n("a", "image")])
        c.observe([n("a", "image"), n("b", "curve"), n("c", "image")])
        expect(c.resolve({ created: "image" })).toBe("a")
        expect(c.resolve({ created: "image", nth: 1 })).toBe("c")
        expect(c.resolve({ created: "curve" })).toBe("b")
        expect(c.resolve({ created: "curve", nth: 1 })).toBe(null)
    })

    test("a deleted node keeps its place, so nth does not shift under a shot", () => {
        const c = new CreatedNodes([])
        c.observe([n("a", "image"), n("b", "image")])
        c.observe([n("b", "image")])
        expect(c.resolve({ created: "image", nth: 1 })).toBe("b")
    })

    test("a subgraph interior's nodes are not new: Cmd+G MOVES them", () => {
        // Entering a subgraph swaps the board to its interior. Those are the
        // nodes that were on the board a moment ago, so a shot's
        // `{ created: "blur" }` must not suddenly mean one of them.
        const c = new CreatedNodes([n("shape", "sdfShape"), n("blur", "blur")])
        c.observe([n("sg_1", "subgraph")])
        c.observe([n("shape", "sdfShape"), n("blur", "blur")])
        expect(c.list().map(x => x.id)).toEqual(["sg_1"])
    })

    test("a plain id passes through untouched", () => {
        const c = new CreatedNodes([])
        expect(c.resolve("canvas")).toBe("canvas")
    })

    test("names read the same way in the take line and in verifyInk keys", () => {
        expect(nodeRefName("canvas")).toBe("canvas")
        expect(nodeRefName({ created: "image" })).toBe("created:image#0")
        expect(nodeRefName({ created: "image", nth: 2 })).toBe("created:image#2")
    })

    test("paintedRefs dedupes a created canvas by NAME, not object identity", () => {
        const path = (s: number) => ({ u: s, v: s })
        const shot = {
            pointer: [
                { kind: "paint", at: 0, dur: 1, node: { created: "image" }, path },
                { kind: "paint", at: 2, dur: 1, node: "canvas", path },
                { kind: "paint", at: 4, dur: 1, node: { created: "image" }, path },
            ],
        } as unknown as Shot
        expect(paintedRefs(shot)).toHaveLength(2)
        expect(paintedNodes(shot)).toEqual(["created:image#0", "canvas"])
    })
})
