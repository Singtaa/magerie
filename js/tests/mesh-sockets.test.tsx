// Sockets and plugs on any mesh (src/core/mesh/MeshSockets.h; docs/design/
// 3d-body-parts.md, DESIGN section 1): markSocket names an open rim and the
// joint it hangs from, info().sockets reads the rows back with the rim in
// its loop order, and the row rides every copy, rebuild, undo and .mmesh
// save (layer 21). Nothing here is a body part: a plane's open rim does.

import { describe, test, expect, afterEach } from "./framework"
import type { MeshOp } from "../src/magerie"

const made: string[] = []

function plane(): { id: string; rim: number[] } {
    const id = magerie.mesh!.create()!
    made.push(id)
    magerie.mesh!.apply(id, { op: "primitive", shape: "plane" })
    // The one face's corners are its open rim, in loop order.
    return { id, rim: [...magerie.mesh!.elements(id)!.faces[0].verts] }
}

function run(id: string, op: MeshOp): string {
    const out = magerie.mesh!.apply(id, op)
    return out === null ? `error: ${magerie.mesh!.lastError()}` : out.label
}

/** The rows in words: name kind joint side twin takes blend rim-count. */
function rows(id: string): string {
    return (magerie.mesh!.info(id)!.sockets ?? []).map(s => `${s.name} ${s.kind} ${s.joint || "-"} ${s.side || "mid"} ${s.twin || "-"} ${s.takes || "-"} ${s.blend} ${s.rim.length}`).join("; ")
}

describe("mesh sockets", () => {
    afterEach(() => {
        for (const id of made.splice(0)) magerie.mesh!.release(id)
    })

    test("markSocket names an open rim with its joint; info reads it back in loop order", () => {
        const { id, rim } = plane()
        expect(magerie.mesh!.info(id)!.sockets).toBeUndefined()
        expect(run(id, { op: "addJoint", at: [0, 0, 0], name: "root" })).not.toContain("error")
        const before = magerie.mesh!.info(id)!.hash
        expect(run(id, { op: "markSocket", name: "rim.L", verts: rim, kind: "plug", joint: "root", twin: "rim.R", takes: "box", blend: 0.05 })).toBe("New socket rim.L")
        expect(rows(id)).toBe("rim.L plug root L rim.R box 0.05 4")
        expect(magerie.mesh!.info(id)!.sockets![0].rim).toEqual(rim)
        // The row is content: the hash moves.
        expect(magerie.mesh!.info(id)!.hash).not.toBe(before)
        // A middle socket with no joint, its side said outright.
        expect(run(id, { op: "markSocket", name: "neck", verts: [...rim].reverse() })).toBe("New socket neck")
        expect(rows(id)).toBe("neck socket - mid - - 0 4; rim.L plug root L rim.R box 0.05 4")
        expect(magerie.mesh!.info(id)!.sockets![0].rim).toEqual([...rim].reverse())
    })

    test("a rim that is not an open loop, a bad name or an unknown joint is refused", () => {
        const { id, rim } = plane()
        const crossed = [rim[0], rim[2], rim[1], rim[3]]
        expect(run(id, { op: "markSocket", name: "a", verts: crossed })).toContain("walk an open rim")
        expect(run(id, { op: "markSocket", name: "a", verts: [rim[0], rim[1], rim[0], rim[2]] })).toContain("each vertex once")
        expect(run(id, { op: "markSocket", name: "a", verts: rim.slice(0, 2) })).toContain("at least 3")
        expect(run(id, { op: "markSocket", name: "a b", verts: rim })).toContain("name is 1 to 57")
        expect(run(id, { op: "markSocket", name: "a", verts: rim, joint: "nobody" })).toContain("joint names a joint")
        expect(run(id, { op: "markSocket", name: "a", remove: true })).toContain("has no socket")
        expect(magerie.mesh!.info(id)!.sockets).toBeUndefined()
    })

    test("the row rides a copy, a rebuild, an undo and the .mmesh; remove drops it", () => {
        const { id, rim } = plane()
        run(id, { op: "addJoint", at: [0, 1, 0], name: "stub" })
        run(id, { op: "markSocket", name: "hip.R", verts: rim, joint: "stub", takes: "leg" })
        const want = "hip.R socket stub R - leg 0 4"
        expect(rows(id)).toBe(want)

        const copy = magerie.mesh!.create()!
        made.push(copy)
        expect(magerie.mesh!.copyFrom(copy, id)).toBe(true)
        expect(rows(copy)).toBe(want)

        // Triangulate rebuilds the mesh and keeps every vertex: the rim holds.
        expect(run(copy, { op: "triangulate" })).not.toContain("error")
        expect(rows(copy)).toBe(want)
        expect(magerie.mesh!.info(copy)!.sockets![0].rim).toEqual(rim)

        const bytes = magerie.mesh!.toBytes(id)!
        const opened = magerie.mesh!.create()!
        made.push(opened)
        expect(magerie.mesh!.load(opened, bytes)).toBe(true)
        expect(rows(opened)).toBe(want)
        expect(magerie.mesh!.info(opened)!.hash).toBe(magerie.mesh!.info(id)!.hash)

        expect(run(id, { op: "markSocket", name: "hip.R", remove: true })).toBe("Remove socket hip.R")
        expect(magerie.mesh!.info(id)!.sockets).toBeUndefined()
        expect(magerie.mesh!.undo(id)).toBe(true)
        expect(rows(id)).toBe(want)
    })
})
