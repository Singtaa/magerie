// Split at Selected Loops: separate a mesh by the selected edge loop; with
// several loops selected, cut it into the right number of submeshes. The
// faces flood without crossing a selected edge; each piece a loop cuts off
// becomes a submesh, named from the part, numbered, the most faces first.
// Geometry unchanged, one undo step; a loop that doesn't close splits nothing
// and says so. Every mesh here is a cube the test makes
// (src/core/mesh/MeshParts.h).

import { describe, describeIf, test, expect, afterEach, getText, elementExists, expectElement, auditLayout } from "./framework"
import type { MeshElements, MeshOp, MeshPartInfo } from "../src/magerie"
import { releaseAllMeshes } from "../src/mesh"
import { centreOnOrigin } from "./mesh-centred"
import { MESH_VIEW, mountBoard, openEditor, settle, centre, view, pickMode, openMenu, closeMenu, pickRow, flyoutRow } from "./mesh-editor-harness"

const made: string[] = []

function els(id: string): MeshElements {
    return magerie.mesh!.elements(id)!
}

function run(id: string, op: MeshOp): string {
    const out = magerie.mesh!.apply(id, op)
    return out === null ? `error: ${magerie.mesh!.lastError()}` : out.label
}

function parts(id: string): MeshPartInfo[] {
    return magerie.mesh!.info(id)!.parts ?? []
}

/** Each submesh as "name faces", in the panel's order. */
function partList(id: string): string[] {
    return parts(id).map(p => `${p.name} ${p.faces}`)
}

/** A centred cube, `cuts` rows of faces a side, its one part named Box. */
function box(cuts: number, meshId?: string): string {
    const id = meshId ?? magerie.mesh!.create()!
    if (!meshId) made.push(id)
    expect(run(id, { op: "primitive", shape: "cube", settings: { subdivisions: cuts, size: 1 } })).not.toContain("error")
    centreOnOrigin(id)
    expect(run(id, { op: "parts", set: [{ part: 0, name: "Box" }] })).not.toContain("error")
    return id
}

/** The heights the cube's horizontal rings stand at, inside its top and bottom. */
function ringHeights(id: string): number[] {
    const ys = [...new Set(els(id).verts.map(v => Math.round(v.co[1] * 1e5) / 1e5))].sort((a, b) => a - b)
    return ys.slice(1, -1)
}

/** The edges of the ring at height y: both ends on it. */
function ring(id: string, y: number): number[] {
    const at = new Map(els(id).verts.map(v => [v.id, v.co[1]]))
    return els(id).edges.filter(e => e.verts.every(v => Math.abs(at.get(v)! - y) < 1e-5)).map(e => e.id)
}

const positions = (id: string) => JSON.stringify(els(id).verts.map(v => [v.id, ...v.co]))

describe("Split at Selected Loops: the op", () => {
    afterEach(() => {
        for (const id of made.splice(0)) magerie.mesh!.release(id)
    })

    test("one loop round the middle: two submeshes, Box 1 and Box 2, the geometry as it was; one undo puts the one part back", () => {
        const id = box(2)
        const total = magerie.mesh!.info(id)!.faces
        const before = positions(id)
        const heights = ringHeights(id)
        expect(heights.length).toBe(1)
        const loop = ring(id, heights[0])
        expect(loop.length).toBeGreaterThan(3)
        const out = magerie.mesh!.apply(id, { op: "splitAtLoops", edges: loop })
        expect(out === null ? magerie.mesh!.lastError() : out.label).toBe("Split Box into 2 submeshes")
        expect(partList(id)).toEqual([`Box 1 ${total / 2}`, `Box 2 ${total / 2}`])
        // Only faces are sorted: no vertex moved, none made.
        expect(positions(id)).toBe(before)
        expect(magerie.mesh!.info(id)!.faces).toBe(total)
        // Each piece is one side of the loop: all its faces above it, or all below.
        const at = new Map(els(id).verts.map(v => [v.id, v.co[1]]))
        for (const p of parts(id)) {
            const sides = new Set(els(id).faces.filter(f => (f.part ?? 0) === p.part).map(f => f.verts.reduce((s, v) => s + at.get(v)!, 0) / f.verts.length > heights[0]))
            expect(sides.size).toBe(1)
        }
        expect(magerie.mesh!.undo(id)).toBe(true)
        expect(partList(id)).toEqual([`Box ${total}`])
    })

    test("three loops at once: four submeshes, the most faces first, numbered from the part's name", () => {
        const id = box(4)
        const total = magerie.mesh!.info(id)!.faces
        const heights = ringHeights(id)
        expect(heights.length).toBe(3)
        const loops = heights.flatMap(y => ring(id, y))
        expect(run(id, { op: "splitAtLoops", edges: loops })).toBe("Split Box into 4 submeshes")
        const list = parts(id)
        expect(list.map(p => p.name)).toEqual(["Box 1", "Box 2", "Box 3", "Box 4"])
        // The two caps (a face and a row of sides each) outweigh the two bands.
        const row = total / 6 * 4 / 4
        expect(list.map(p => p.faces)).toEqual([total / 6 + row, total / 6 + row, row, row])
        expect(list.reduce((s, p) => s + p.faces, 0)).toBe(total)
        // The selected edges as the view would send them (none named) do the same.
        expect(magerie.mesh!.undo(id)).toBe(true)
        expect(run(id, { op: "select", edges: loops, mode: "set" })).not.toContain("error")
        expect(run(id, { op: "splitAtLoops" })).toBe("Split Box into 4 submeshes")
    })

    test("a loop that doesn't close splits nothing and says so; with a closed loop beside it, only the closed one cuts", () => {
        const id = box(4)
        const total = magerie.mesh!.info(id)!.faces
        const heights = ringHeights(id)
        const open = ring(id, heights[1]).slice(1)
        expect(run(id, { op: "splitAtLoops", edges: open })).toBe("error: Nothing to split: the selected edges don't close a loop all the way round, so the faces still join past them. Select whole loops.")
        expect(partList(id)).toEqual([`Box ${total}`])
        expect(run(id, { op: "splitAtLoops", edges: [...open, ...ring(id, heights[2])] })).toBe("Split Box into 2 submeshes")
        expect(parts(id).length).toBe(2)
        expect(run(id, { op: "splitAtLoops" })).toBe("error: Select the edge loops to split at first (Edge Mode).")
    })

    test("a name gives the pieces their name; a part the loop doesn't touch keeps its own", () => {
        const id = box(2)
        const extra = magerie.mesh!.apply(id, { op: "build", verts: [[2, 0, 0], [2.1, 0, 0], [2.1, 0.1, 0], [2, 0.1, 0]], faces: [[0, 1, 2, 3]] })!
        expect(run(id, { op: "part", part: 5, faces: extra.made.faces, name: "Tag" })).not.toContain("error")
        const out = magerie.mesh!.apply(id, { op: "splitAtLoops", edges: ring(id, ringHeights(id)[0]), name: "Torso" })
        expect(out === null ? magerie.mesh!.lastError() : out.label).toBe("Split Box into 2 submeshes")
        expect(parts(id).map(p => p.name)).toEqual(["Torso 1", "Torso 2", "Tag"])
    })
})

describeIf(MESH_VIEW, "Split at Selected Loops: the 3D editor", () => {
    afterEach(() => { releaseAllMeshes() })

    test("Edge Mode's right-click menu offers it on selected edges; it splits, the Hierarchy lists the pieces, and a loop that doesn't close says why", () => {
        const meshId = mountBoard()
        box(2, meshId)
        openEditor()
        pickMode("edge")
        // No edge selected: no row.
        expect(run(meshId, { op: "select", mode: "set" })).not.toContain("error")
        settle()
        expect(openMenu(centre())).not.toContain("Split at Selected Loops")
        closeMenu()
        const loop = ring(meshId, ringHeights(meshId)[0])
        // Half a loop: the row is there, and it says why it changed nothing.
        expect(run(meshId, { op: "select", edges: loop.slice(0, 2), mode: "set" })).not.toContain("error")
        settle()
        expect(openMenu(centre())).toContain("Split at Selected Loops")
        pickRow("Split at Selected Loops")
        expect(getText("mesh-editor-notice-text")).toContain("Nothing to split")
        expect(parts(meshId).length).toBe(1)
        // The whole loop: two submeshes, listed in the Hierarchy.
        expect(run(meshId, { op: "select", edges: loop, mode: "set" })).not.toContain("error")
        settle()
        openMenu(centre())
        pickRow("Split at Selected Loops")
        expect(parts(meshId).map(p => p.name)).toEqual(["Box 1", "Box 2"])
        flyoutRow("mesh-editor-parts")
        settle()
        for (const p of parts(meshId)) {
            expectElement(`mesh-editor-part-name-${p.part}`).toBeVisible()
            expect(getText(`mesh-editor-part-name-${p.part}`)).toBe(p.name)
            expectElement(`mesh-editor-part-name-${p.part}`).toBeInsideOf("mesh-editor-parts-panel")
        }
        expect(auditLayout("mesh-editor-parts-panel").filter(i => i.severity === "error")).toHaveLength(0)
        expect(view().viewState()!.mode).toBe("edge")
        expect(elementExists("context-menu-item-0")).toBe(false)
    })
})
