// The rest of box modeling (docs/design/3d-character-workflow.md, Set A 3;
// src/core/mesh/MeshBoxOps.h): fill, flip, duplicate, subdivide, connect,
// knife and edge slide as ops, each one undo step and mirrored under
// symmetry; shade and hard edges mirrored too. In the editor: the menu's
// rows, the Knife's clicks, the Edge Slide's drag, the triangle readout,
// and Export glb on the node's menu.

import {
    describe, describeIf, test, expect, afterEach, click, pressKey, getText, elementExists, moveTo, expectElement, rightClick, auditLayout,
} from "./framework"
import type { MeshElements, MeshOp } from "../src/magerie"
import { centreOnOrigin } from "./mesh-centred"
import { meshForNode, releaseAllMeshes, writeMeshGlb } from "../src/mesh"
import { MESH_VIEW, host, mountBoard, state, openEditor, settle, pickMode, centre, menuIndex, openMenu, view, counts, clickIn, submenuRows, pickRow } from "./mesh-editor-harness"

const made: string[] = []

function cube(): string {
    const id = magerie.mesh!.create()!
    made.push(id)
    magerie.mesh!.apply(id, { op: "primitive", shape: "cube" })
    centreOnOrigin(id)
    return id
}

function els(id: string): MeshElements {
    return magerie.mesh!.elements(id)!
}

function run(id: string, op: MeshOp): string {
    const out = magerie.mesh!.apply(id, op)
    return out === null ? `error: ${magerie.mesh!.lastError()}` : out.label
}

function info(id: string) {
    return magerie.mesh!.info(id)!
}

type Co = [number, number, number]
function cos(id: string): Map<number, Co> {
    return new Map(els(id).verts.map(v => [v.id, v.co as Co]))
}

/** The face whose corners all sit at `value` on `axis`. */
function faceAt(id: string, axis: 0 | 1 | 2, value: number): number {
    const co = cos(id)
    return els(id).faces.find(f => f.verts.every(v => Math.abs(co.get(v)![axis] - value) < 1e-5))!.id
}

/** The edges whose two ends sit at these values (null: any). */
function edgesAt(id: string, at: [number | null, number | null, number | null]): number[] {
    const co = cos(id)
    const on = (v: number) => at.every((want, k) => want === null || Math.abs(co.get(v)![k] - want) < 1e-5)
    return els(id).edges.filter(e => on(e.verts[0]) && on(e.verts[1])).map(e => e.id)
}

/** A loop round the cube at x = 0. */
function cutAtCentre(id: string): void {
    const co = cos(id)
    const alongX = els(id).edges.find(e => Math.abs(co.get(e.verts[0])![0] - co.get(e.verts[1])![0]) > 0.9)!
    expect(run(id, { op: "loopCut", edge: alongX.id, factor: 0.5 })).not.toContain("error")
}

describe("Box modeling - the ops", () => {
    afterEach(() => { for (const id of made.splice(0)) magerie.mesh!.release(id) })

    test("flip turns a face round; flipping every face leaves the mesh whole", () => {
        const id = cube()
        const top = faceAt(id, 1, 0.5)
        const before = els(id).faces.find(f => f.id === top)!.verts
        expect(run(id, { op: "flip", faces: [top] })).toBe("Flip 1 face")
        expect(els(id).faces.find(f => f.id === top)!.verts).toEqual([...before].reverse())
        expect(magerie.mesh!.check(id)!.flipped).toBeGreaterThan(0)
        expect(run(id, { op: "flip", faces: els(id).faces.filter(f => f.id !== top).map(f => f.id) })).toBe("Flip 5 faces")
        expect(magerie.mesh!.check(id)).toMatchObject({ flipped: 0, open: 0, ok: true })
    })

    test("fill closes the hole a deleted face leaves, facing out; no edges fills every hole", () => {
        const id = cube()
        const top = faceAt(id, 1, 0.5)
        run(id, { op: "delete", faces: [top] })
        expect(magerie.mesh!.check(id)!.open).toBe(4)
        const border = edgesAt(id, [null, 0.5, null])
        expect(run(id, { op: "fill", edges: border })).toBe("Fill 1 hole")
        expect(magerie.mesh!.check(id)).toMatchObject({ open: 0, flipped: 0, ok: true })
        expect(info(id).selected.faces.length).toBe(1)
        // Every hole: the bottom and the top again.
        run(id, { op: "delete", faces: [faceAt(id, 1, 0.5), faceAt(id, 1, -0.5)] })
        expect(run(id, { op: "fill" })).toBe("Fill 2 holes")
        expect(magerie.mesh!.check(id)!.ok).toBe(true)
        expect(run(id, { op: "fill" })).toBe("error: fill: the mesh has no holes")
        expect(run(id, { op: "fill", edges: [els(id).edges[0].id] })).toContain("is not on an open border")
    })

    test("duplicate copies a face apart from the mesh, selected, the original kept", () => {
        const id = cube()
        const top = faceAt(id, 1, 0.5)
        expect(run(id, { op: "duplicate", faces: [top] })).toBe("Duplicate 1 face")
        expect(counts(id)).toBe("12/16/7")
        const sel = info(id).selected.faces
        expect(sel.length).toBe(1)
        expect(sel[0]).not.toBe(top)
        expect(els(id).faces.some(f => f.id === top)).toBe(true)
    })

    test("subdivide splits a face into four round its middle; its neighbours take the new points", () => {
        const id = cube()
        expect(info(id).triangles).toBe(12)
        expect(run(id, { op: "subdivide", faces: [faceAt(id, 1, 0.5)] })).toBe("Subdivide 1 face")
        // 5 new points; the 4 side faces become five-sided.
        expect(counts(id)).toBe("13/20/9")
        expect(info(id).triangles).toBe(22)
        expect(info(id).selected.faces.length).toBe(4)
        expect(magerie.mesh!.check(id)).toMatchObject({ open: 0, nonManifold: 0, ok: true })
    })

    test("connect: two edges of a face join at their middles, two corners straight across", () => {
        const a = cube()
        const front = [...edgesAt(a, [null, 0.5, 0.5]), ...edgesAt(a, [null, -0.5, 0.5])]
        expect(front.length).toBe(2)
        expect(run(a, { op: "connect", edges: front })).toBe("Connect 2 edges")
        expect(counts(a)).toBe("10/15/7")
        expect(magerie.mesh!.check(a)!.ok).toBe(true)

        const b = cube()
        const co = cos(b)
        const corner = (x: number, y: number) => [...co].find(([, c]) => c[0] === x && c[1] === y && c[2] === 0.5)![0]
        expect(run(b, { op: "connect", verts: [corner(0.5, 0.5), corner(-0.5, -0.5)] })).toBe("Connect 2 vertices")
        expect(counts(b)).toBe("8/13/7")
        expect(run(b, { op: "connect", verts: [corner(0.5, 0.5), corner(-0.5, 0.5)] })).toContain("no face has two of the vertices apart")
    })

    test("knife cuts through each face two points share, and says when two share none", () => {
        const id = cube()
        const topFront = edgesAt(id, [null, 0.5, 0.5])[0]
        const bottomFront = edgesAt(id, [null, -0.5, 0.5])[0]
        const bottomBack = edgesAt(id, [null, -0.5, -0.5])[0]
        expect(run(id, { op: "knife", path: [{ edge: topFront, factor: 0.25 }, { edge: bottomBack, factor: 0.5 }] }))
            .toBe("error: knife: points 1 and 2 share no face")
        expect(run(id, { op: "knife", path: [{ edge: topFront, factor: 0.25 }, { edge: bottomFront, factor: 0.25 }] })).toBe("Knife 1 cut")
        expect(counts(id)).toBe("10/15/7")
        expect(magerie.mesh!.check(id)!.ok).toBe(true)
    })

    test("edge slide moves a loop along its rails toward the face named", () => {
        const id = cube()
        cutAtCentre(id)
        const loop = edgesAt(id, [0, null, null])
        expect(loop.length).toBe(4)
        // A face between the loop and the +X end.
        const co = cos(id)
        const plus = els(id).faces.find(f => f.verts.every(v => co.get(v)![0] >= -1e-6) && f.verts.some(v => Math.abs(co.get(v)![0]) < 1e-6))!.id
        expect(run(id, { op: "edgeSlide", edges: loop, face: plus, factor: 0.5 })).toBe("Slide 4 edges")
        const xs = els(id).verts.filter(v => Math.abs(Math.abs(v.co[0]) - 0.5) > 1e-5).map(v => v.co[0])
        expect(xs.length).toBe(4)
        for (const x of xs) expect(x).toBeCloseTo(0.25, 5)
        expect(run(id, { op: "edgeSlide", edges: loop, face: faceAt(id, 0, 0.5), factor: 0.5 })).toContain("is not beside the edges")
    })

    test("with symmetry, a knife cut, a subdivide and a hard edge happen on both sides", () => {
        const id = cube()
        // The +X face's top and bottom edges.
        const top = edgesAt(id, [0.5, 0.5, null])[0]
        const bottom = edgesAt(id, [0.5, -0.5, null])[0]
        expect(run(id, { op: "knife", path: [{ edge: top, factor: 0.3 }, { edge: bottom, factor: 0.3 }], symmetry: "x" })).toBe("Knife 1 cut, mirrored")
        expect(counts(id)).toBe("12/18/8")
        expect(magerie.mesh!.check(id, "x")).toMatchObject({ unpaired: 0, ok: true })

        const b = cube()
        expect(run(b, { op: "subdivide", faces: [faceAt(b, 0, 0.5)], symmetry: "x" })).toBe("Subdivide 1 face, mirrored")
        expect(info(b).faces).toBe(12)
        expect(magerie.mesh!.check(b, "x")!.unpaired).toBe(0)

        const c = cube()
        const edge = edgesAt(c, [0.5, 0.5, null])[0]
        run(c, { op: "shade", smooth: true })
        run(c, { op: "shade", sharp: [edge], symmetry: "x" })
        const sharp = els(c).edges.filter(e => e.sharp).map(e => e.id)
        expect([...sharp].sort((x, y) => x - y)).toEqual([edge, ...edgesAt(c, [-0.5, 0.5, null])].sort((x, y) => x - y))
    })

    test("each op is one undo step", () => {
        const id = cube()
        const hash = info(id).hash
        run(id, { op: "subdivide", faces: [faceAt(id, 1, 0.5)] })
        expect(magerie.mesh!.undo(id)).toBe(true)
        expect(info(id).hash).toBe(hash)
    })
})

describe("Export glb - the file", () => {
    afterEach(() => releaseAllMeshes())

    test("writeMeshGlb writes the node's mesh as a binary glTF, metres and triangles", () => {
        const folder = magerie.fs.processCacheDir("glb-test")
        const path = magerie.fs.join(folder, "tower.glb")
        const out = writeMeshGlb("glb-node", path, { name: "Tower" })
        expect(out).toMatchObject({ ok: true, triangles: 12, textured: false, joints: 0 })
        const file = magerie.fs.readFileBuffer(path)
        const bytes = new Uint8Array(file.ok ? file.value : new ArrayBuffer(0))
        expect(String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3])).toBe("glTF")
        expect(bytes.length).toBe(out.ok ? out.bytes : -1)
        magerie.fs.delete(path)
        // An empty mesh writes nothing, and says so.
        magerie.mesh!.apply(meshForNode("glb-node")!, { op: "clear" })
        const empty = writeMeshGlb("glb-node", path)
        expect(empty.ok ? "written" : empty.error).toContain("Nothing to export")
        expect(magerie.fs.exists(path)).toBe(false)
    })
})

// The editor.

function frontView(): void {
    view().turnTo("z")
    settle()
}

/** Moves up (dy < 0) or down from the viewport's middle until the knife has a point there. */
function knifePointToward(dy: number): { x: number; y: number } {
    const c = centre()
    for (let d = 10; d < 400; d += 4) {
        const at = { x: c.x, y: c.y + Math.sign(dy) * d }
        moveTo(at.x, at.y)
        const hover = state().live?.hover
        if (hover && "edge" in hover) return at
    }
    throw new Error("no edge for the knife")
}

describeIf(MESH_VIEW, "3D editor - box modeling", () => {
    afterEach(() => { releaseAllMeshes(); host.exported.length = 0 })

    test("the menu shows each mode's new rows, the rarer ones in their groups", () => {
        const meshId = mountBoard()
        openEditor()
        pickMode("face")
        magerie.mesh!.apply(meshId, { op: "select", faces: [faceAt(meshId, 1, 1)] })  // the new cube's top, on the ground
        settle()
        const rows = openMenu(centre())
        for (const label of ["Extrude", "Inset", "Duplicate", "Mirror", "Cut", "Shading"]) expect(rows).toContain(label)
        expect(submenuRows("Cut")).toEqual(["Subdivide", "Loop Cut", "Knife", "Triangulate"])
        expect(submenuRows("Shading")).toContain("Flip")
        pickRow("Duplicate")
        expect(magerie.mesh!.info(meshId)!.faces).toBe(7)
        pickMode("edge")
        magerie.mesh!.apply(meshId, { op: "select", edges: [magerie.mesh!.elements(meshId)!.edges[0].id] })
        settle()
        const edgeRows = openMenu(centre())
        for (const label of ["Edge Slide", "Cut"]) expect(edgeRows).toContain(label)
        expect(submenuRows("Cut")).toContain("Knife")
    })

    test("the triangle readout shows low left and follows an edit", () => {
        const meshId = mountBoard()
        openEditor()
        expectElement("mesh-editor-triangles").toBeVisible()
        expectElement("mesh-editor-triangles").toBeInsideOf("mesh-editor")
        expectElement("mesh-editor-triangles").toMeetWCAG("AA")
        expect(getText("mesh-editor-triangles")).toBe("12 triangles")
        pickMode("face")
        magerie.mesh!.apply(meshId, { op: "select", faces: [faceAt(meshId, 1, 1)] })  // the new cube's top, on the ground
        settle()
        expect(view().runOp("subdivide")).toBe(true)
        settle()
        expect(getText("mesh-editor-triangles")).toBe("22 triangles")
        expect(auditLayout("mesh-editor").filter(i => i.severity === "error")).toHaveLength(0)
    })

    test("the knife: a click on the top edge, one on the bottom, Enter cuts the front face in one step", () => {
        const meshId = mountBoard()
        openEditor()
        frontView()
        pickMode("face")
        expect(view().runOp("knife")).toBe(true)
        expect(state().live?.name).toBe("knife")
        const up = knifePointToward(-1)
        clickIn(up)
        expect(state().live?.points?.length).toBe(1)
        const down = knifePointToward(1)
        expect(state().live?.op?.op).toBe("knife")
        clickIn(down)
        expect(state().live?.points?.length).toBe(2)
        pressKey("Enter", "Enter")
        settle()
        expect(state().live).toBe(null)
        expect(counts(meshId)).toBe("10/15/7")
        expect(host.log!.getActionsByScope("node:m1").length).toBe(1)
    })

    test("Edge Slide follows the pointer to the side it moves to; a click keeps it", () => {
        const meshId = mountBoard()
        openEditor()
        cutAtCentre(meshId)
        frontView()
        pickMode("edge")
        magerie.mesh!.apply(meshId, { op: "select", edges: edgesAt(meshId, [0, null, null]) })
        settle()
        const c = centre()
        moveTo(c.x, c.y)
        expect(view().runOp("edgeSlide")).toBe(true)
        moveTo(c.x + 40, c.y)
        expect(state().live?.op?.op).toBe("edgeSlide")
        clickIn({ x: c.x + 40, y: c.y })
        settle()
        const moved = magerie.mesh!.elements(meshId)!.verts.filter(v => Math.abs(Math.abs(v.co[0]) - 0.5) > 1e-5)
        expect(moved.length).toBe(4)
        for (const v of moved) expect(v.co[0]).toBeGreaterThan(0.05)
    })

    test("Export glb... is in the Mesh node's right-click menu", () => {
        mountBoard()
        rightClick("node-m1")
        click(`context-menu-item-${menuIndex("Export glb...")}`)
        settle()
        expect(host.exported).toEqual(["m1"])
        expect(elementExists("mesh-editor-viewport")).toBe(false)
    })
}, { platformGated: !MESH_VIEW })
