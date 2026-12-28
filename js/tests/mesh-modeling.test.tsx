// The modeling ops (docs/design/3d-mesh.md section 12, phase 2b) through
// magerie.mesh: extrude, inset, bevel, loop cut, merge, bridge, dissolve and
// delete. Each leaves a valid mesh whose faces wind one way (closed stays
// closed, faces out), keeps the ids of what survives, selects its result,
// and is one undo step that brings back the same ids and hash. Every mesh a
// test makes is freed.

import { describe, test, expect, afterEach } from "./framework"
import type { MeshElements, MeshOp, MeshShape } from "../src/magerie"

const made: string[] = []

function cube(shape: MeshShape = "cube"): string {
    const id = magerie.mesh!.create()!
    made.push(id)
    magerie.mesh!.apply(id, { op: "primitive", shape })
    return id
}

function els(id: string): MeshElements {
    return magerie.mesh!.elements(id)!
}

/** Applies an op that must work: its label, or the engine's error. */
function run(id: string, op: MeshOp): string {
    const out = magerie.mesh!.apply(id, op)
    return out === null ? `error: ${magerie.mesh!.lastError()}` : out.label
}

/** V/E/F, valid, and how the faces wind: "closed" when every edge has two
 *  faces that cross it in opposite directions, "open" when some have one,
 *  else what is wrong. */
function shape(id: string): string {
    const info = magerie.mesh!.info(id)!
    const el = els(id)
    const uses = new Map<string, number>()
    for (const f of el.faces) {
        for (let i = 0; i < f.verts.length; i++) {
            const k = `${f.verts[i]}>${f.verts[(i + 1) % f.verts.length]}`
            uses.set(k, (uses.get(k) ?? 0) + 1)
        }
    }
    let open = false
    for (const [k, n] of uses) {
        if (n > 1) return `${info.vertices}/${info.edges}/${info.faces} two faces cross ${k} the same way`
        const [a, b] = k.split(">")
        if (!uses.has(`${b}>${a}`)) open = true
    }
    return `${info.vertices}/${info.edges}/${info.faces} valid=${info.valid} ${open ? "open" : "closed"}`
}

function volume(el: MeshElements): number {
    const co = new Map(el.verts.map(v => [v.id, v.co]))
    let vol = 0
    for (const f of el.faces) {
        const p0 = co.get(f.verts[0])!
        for (let i = 1; i + 1 < f.verts.length; i++) {
            const p1 = co.get(f.verts[i])!, p2 = co.get(f.verts[i + 1])!
            vol += (p0[0] * (p1[1] * p2[2] - p1[2] * p2[1]) - p0[1] * (p1[0] * p2[2] - p1[2] * p2[0]) + p0[2] * (p1[0] * p2[1] - p1[1] * p2[0])) / 6
        }
    }
    return vol
}

/** The face whose corners all sit at the extreme of one axis: the cube's
 *  top is facing("y", 1), its front facing("z", 1). */
function facing(id: string, axis: "x" | "y" | "z", sign: 1 | -1): number {
    const el = els(id)
    const k = { x: 0, y: 1, z: 2 }[axis]
    const co = new Map(el.verts.map(v => [v.id, v.co]))
    let best = -Infinity, bestId = -1
    for (const f of el.faces) {
        const m = Math.min(...f.verts.map(v => sign * co.get(v)![k]))
        if (m > best) { best = m; bestId = f.id }
    }
    return bestId
}

function faceVerts(id: string, face: number): number[] {
    return els(id).faces.find(f => f.id === face)!.verts
}

function co(id: string, vert: number): [number, number, number] {
    return els(id).verts.find(v => v.id === vert)!.co
}

/** The edge between two faces. */
function sharedEdge(id: string, a: number, b: number): number {
    const fa = faceVerts(id, a), fb = faceVerts(id, b)
    const both = fa.filter(v => fb.includes(v))
    const e = els(id).edges.find(x => both.includes(x.verts[0]) && both.includes(x.verts[1]))
    return e!.id
}

const near = (a: number, b: number) => Math.abs(a - b) < 1e-4

/** One undo gives back the mesh before, ids and hash; one redo the mesh after. */
function undoRedoRoundTrip(id: string, op: MeshOp): string {
    const before = JSON.stringify(els(id)), hash = magerie.mesh!.info(id)!.hash
    const label = run(id, op)
    const after = JSON.stringify(els(id))
    const undone = magerie.mesh!.undo(id) && JSON.stringify(els(id)) === before && magerie.mesh!.info(id)!.hash === hash
    const redone = magerie.mesh!.redo(id) && JSON.stringify(els(id)) === after
    return `${label} undo=${undone} redo=${redone}`
}

describe("mesh modeling ops (3D phase 2b)", () => {
    afterEach(() => {
        for (const id of made.splice(0)) magerie.mesh!.release(id)
    })

    test("extrude moves a face out along its normal, walls its edges, keeps its id and selects it", () => {
        const id = cube()
        const top = facing(id, "y", 1)
        const corners = faceVerts(id, top)
        const y0 = co(id, corners[0])[1]
        const vol0 = volume(els(id))
        expect(run(id, { op: "extrude", faces: [top], distance: 0.5 })).toBe("Extrude 1 face")
        expect(shape(id)).toBe("12/20/10 valid=true closed")
        expect(faceVerts(id, top).join(",")).toBe(corners.join(","))
        expect(corners.every(v => near(co(id, v)[1], y0 + 0.5))).toBe(true)
        expect(near(volume(els(id)), vol0 * 1.5)).toBe(true)
        expect(magerie.mesh!.info(id)!.selected.faces.join(",")).toBe(`${top}`)
    })

    test("extrude of two touching faces moves them as one region: no wall between them", () => {
        const id = cube()
        const top = facing(id, "y", 1), front = facing(id, "z", 1)
        run(id, { op: "extrude", faces: [top, front], distance: 0.25 })
        expect(shape(id)).toBe("14/24/12 valid=true closed")
    })

    test("extrude is one undo step back to the same ids and hash", () => {
        const id = cube()
        expect(undoRedoRoundTrip(id, { op: "extrude", faces: [facing(id, "y", 1)], distance: 0.3 })).toBe("Extrude 1 face undo=true redo=true")
    })

    test("inset shrinks a face within its plane and rings it with new faces", () => {
        const id = cube()
        const top = facing(id, "y", 1)
        const corners = faceVerts(id, top)
        const xs0 = corners.map(v => co(id, v)[0])
        const y0 = co(id, corners[0])[1]
        expect(run(id, { op: "inset", faces: [top], thickness: 0.1 })).toBe("Inset 1 face")
        expect(shape(id)).toBe("12/20/10 valid=true closed")
        const xs = corners.map(v => co(id, v)[0])
        expect(near(Math.max(...xs) - Math.min(...xs), Math.max(...xs0) - Math.min(...xs0) - 0.2)).toBe(true)
        expect(corners.every(v => near(co(id, v)[1], y0))).toBe(true)
        expect(magerie.mesh!.info(id)!.selected.faces.join(",")).toBe(`${top}`)
    })

    test("bevel of one cube edge cuts it to a face of the given width; the end faces gain a corner", () => {
        const id = cube()
        const edge = sharedEdge(id, facing(id, "y", 1), facing(id, "z", 1))
        const length = 1
        const vol0 = volume(els(id))
        expect(run(id, { op: "bevel", edges: [edge], width: 0.1 })).toBe("Bevel 1 edge")
        expect(shape(id)).toBe("10/15/7 valid=true closed")
        expect(near(volume(els(id)), vol0 - 0.5 * 0.1 * 0.1 * length)).toBe(true)
        expect(els(id).edges.some(e => e.id === edge)).toBe(false)
        expect(els(id).faces.map(f => f.verts.length).sort().join(",")).toBe("4,4,4,4,4,5,5")
    })

    test("bevel of the three edges at a corner caps the corner with a triangle", () => {
        const id = cube()
        const top = facing(id, "y", 1), front = facing(id, "z", 1), right = facing(id, "x", 1)
        const edges = [sharedEdge(id, top, front), sharedEdge(id, front, right), sharedEdge(id, right, top)]
        run(id, { op: "bevel", edges, width: 0.1 })
        expect(shape(id)).toBe("13/21/10 valid=true closed")
        expect(els(id).faces.filter(f => f.verts.length === 3).length).toBe(1)
    })

    test("loop cut splits the ring of quads across an edge, at the factor, and selects the new loop", () => {
        const id = cube()
        const edge = sharedEdge(id, facing(id, "y", 1), facing(id, "z", 1))
        expect(run(id, { op: "loopCut", edge, cuts: 1, factor: 0.25 })).toBe("Loop cut")
        expect(shape(id)).toBe("12/20/10 valid=true closed")
        const sel = magerie.mesh!.info(id)!.selected
        expect(sel.edges.length).toBe(4)
        // Every new vertex sits a quarter of the way along its edge: on the
        // cube that is 0.25 from one face, the same side all round.
        const fresh = els(id).verts.filter(v => sel.verts.includes(v.id))
        expect(fresh.length).toBe(4)
        const x = fresh.map(v => v.co[0])
        expect(x.every(v => near(v, x[0])) && near(Math.abs(x[0]), 0.25)).toBe(true)
    })

    test("loop cut with three cuts spaces them evenly", () => {
        const id = cube()
        const edge = sharedEdge(id, facing(id, "y", 1), facing(id, "z", 1))
        run(id, { op: "loopCut", edge, cuts: 3 })
        expect(shape(id)).toBe("20/36/18 valid=true closed")
    })

    test("merge at centre joins vertices into one at their middle, and faces lose the corner", () => {
        const id = cube()
        const top = faceVerts(id, facing(id, "y", 1))
        const a = co(id, top[0]), b = co(id, top[1])
        expect(run(id, { op: "merge", verts: [top[0], top[1]] })).toBe("Merge 2 vertices")
        expect(shape(id)).toBe("7/11/6 valid=true closed")
        const kept = Math.min(top[0], top[1])
        const at = co(id, kept)
        expect(near(at[0], (a[0] + b[0]) / 2) && near(at[2], (a[2] + b[2]) / 2)).toBe(true)
        expect(magerie.mesh!.info(id)!.selected.verts.join(",")).toBe(`${kept}`)
    })

    test("merge by distance joins only the vertices that lie together", () => {
        const id = cube()
        const top = faceVerts(id, facing(id, "y", 1))
        const a = co(id, top[0]), b = co(id, top[1])
        run(id, { op: "transform", verts: [top[1]], translate: [a[0] - b[0], a[1] - b[1], a[2] - b[2]] })
        const all = els(id).verts.map(v => v.id)
        expect(run(id, { op: "merge", verts: all, at: "distance", distance: 0.001 })).toBe("Merge 2 vertices")
        expect(shape(id)).toBe("7/11/6 valid=true closed")
    })

    /** A cube with its top and bottom inset: the two inner faces, one above
     *  the other, for a bridge to tunnel between. */
    function insetCube(): { id: string; top: number; bottom: number } {
        const id = cube()
        const top = facing(id, "y", 1), bottom = facing(id, "y", -1)
        run(id, { op: "inset", faces: [top], thickness: 0.2 })
        run(id, { op: "inset", faces: [bottom], thickness: 0.2 })
        return { id, top, bottom }
    }

    test("bridge of two faces opens them and joins the holes with a tube", () => {
        const { id, top, bottom } = insetCube()
        expect(shape(id)).toBe("16/28/14 valid=true closed")
        expect(undoRedoRoundTrip(id, { op: "bridge", faces: [top, bottom] })).toBe("Bridge undo=true redo=true")
        expect(shape(id)).toBe("16/32/16 valid=true closed")
        expect(els(id).faces.some(f => f.id === top || f.id === bottom)).toBe(false)
        expect(volume(els(id)) > 0).toBe(true)
    })

    test("bridge of two open edge loops joins them", () => {
        const { id, top, bottom } = insetCube()
        const loops = [top, bottom].flatMap(f => els(id).edges.filter(e => faceVerts(id, f).includes(e.verts[0]) && faceVerts(id, f).includes(e.verts[1])).map(e => e.id))
        run(id, { op: "delete", faces: [top, bottom] })
        expect(shape(id)).toBe("16/28/12 valid=true open")
        expect(run(id, { op: "bridge", edges: loops })).toBe("Bridge")
        expect(shape(id)).toBe("16/32/16 valid=true closed")
    })

    test("dissolve of an edge merges its two faces and, as Maya does, the ends left on two edges; of a corner, the faces round it", () => {
        const id = cube()
        const top = facing(id, "y", 1), front = facing(id, "z", 1)
        expect(run(id, { op: "dissolve", edges: [sharedEdge(id, top, front)] })).toBe("Dissolve 1 edge")
        // The cube's ends of that edge are left on two edges each, so they
        // go too: a wedge.
        expect(shape(id)).toBe("6/9/5 valid=true closed")
        const other = cube()
        expect(run(other, { op: "dissolve", verts: [faceVerts(other, facing(other, "y", 1))[0]] })).toBe("Dissolve 1 vertex")
        expect(shape(other)).toBe("7/9/4 valid=true closed")
    })

    test("dissolve of two touching faces makes one face", () => {
        const id = cube()
        expect(run(id, { op: "dissolve", faces: [facing(id, "y", 1), facing(id, "z", 1)] })).toBe("Dissolve 2 faces")
        expect(shape(id)).toBe("6/9/5 valid=true closed")
    })

    /** Unit panels in a grid on the ground, welded, less the ones in `holes`
     *  (by number, along x first). `bend` lifts the vertices at x = 1. */
    function sheet(columns: number, rows: number, holes: number[] = [], bend = 0): string {
        const id = magerie.mesh!.create()!
        made.push(id)
        const verts: Array<[number, number, number]> = [], faces: number[][] = []
        for (let z = 0; z <= rows; z++) for (let x = 0; x <= columns; x++) verts.push([x, x === 1 ? bend : 0, z])
        const at = (x: number, z: number) => z * (columns + 1) + x
        for (let z = 0; z < rows; z++) {
            for (let x = 0; x < columns; x++) {
                if (!holes.includes(z * columns + x)) faces.push([at(x, z), at(x, z + 1), at(x + 1, z + 1), at(x + 1, z)])
            }
        }
        expect(run(id, { op: "build", verts, faces })).not.toContain("error")
        return id
    }
    const allFaces = (id: string) => els(id).faces.map(f => f.id)
    /** The edges with two faces. */
    function innerEdges(id: string): number[] {
        const el = els(id)
        const holds = (f: number[], a: number, b: number) => f.some((v, i) => (v === a && f[(i + 1) % f.length] === b) || (v === b && f[(i + 1) % f.length] === a))
        return el.edges.filter(e => el.faces.filter(f => holds(f.verts, e.verts[0], e.verts[1])).length === 2).map(e => e.id)
    }

    test("dissolve of every face of an open sheet leaves one face with the whole outline (#1481)", () => {
        const id = sheet(4, 1)
        expect(shape(id)).toBe("10/13/4 valid=true open")
        const outline = els(id).verts.map(v => v.id).sort((a, b) => a - b)
        expect(undoRedoRoundTrip(id, { op: "dissolve", faces: allFaces(id) })).toBe("Dissolve 4 faces undo=true redo=true")
        expect(shape(id)).toBe("10/10/1 valid=true open")
        expect([...els(id).faces[0].verts].sort((a, b) => a - b)).toEqual(outline)
        // The vertex in the middle of a 2 by 2 sheet is on no border: it goes.
        const square = sheet(2, 2)
        run(square, { op: "dissolve", faces: allFaces(square) })
        expect(shape(square)).toBe("8/8/1 valid=true open")
    })

    test("dissolve of edges on an open sheet takes the ends on a straight border, and keeps its corners", () => {
        const flat = sheet(4, 1)
        run(flat, { op: "dissolve", edges: innerEdges(flat) })
        expect(shape(flat)).toBe("4/4/1 valid=true open")
        const bent = sheet(2, 1, [], 0.5)
        run(bent, { op: "dissolve", edges: innerEdges(bent) })
        expect(shape(bent)).toBe("6/6/1 valid=true open")
    })

    test("dissolve on a sheet with a hole: every face is refused in words, some faces keep both outlines", () => {
        const id = sheet(3, 3, [4])
        expect(shape(id)).toBe("16/24/8 valid=true open")
        const hash = magerie.mesh!.info(id)!.hash
        expect(run(id, { op: "dissolve", faces: allFaces(id) })).toBe("error: dissolve: the faces would make one face with a hole in it")
        expect(magerie.mesh!.info(id)!.hash).toBe(hash)
        // All but the middle one of a side: one face round the hole beside it, every vertex an outline's.
        run(id, { op: "dissolve", faces: allFaces(id).filter((_, i) => i !== 1) })
        expect(shape(id)).toBe("16/18/2 valid=true open")
    })

    test("delete of a face opens the mesh; of a vertex, every face that used it", () => {
        const id = cube()
        expect(run(id, { op: "delete", faces: [facing(id, "y", 1)] })).toBe("Delete 1 face")
        expect(shape(id)).toBe("8/12/5 valid=true open")
        const other = cube()
        run(other, { op: "delete", verts: [faceVerts(other, facing(other, "y", 1))[0]] })
        expect(shape(other)).toBe("7/9/3 valid=true open")
    })

    test("each op is one undo step that brings back the same ids and hash", () => {
        const lines: string[] = []
        const ops: Array<(id: string) => MeshOp> = [
            id => ({ op: "inset", faces: [facing(id, "y", 1)], thickness: 0.1 }),
            id => ({ op: "bevel", edges: [sharedEdge(id, facing(id, "y", 1), facing(id, "z", 1))], width: 0.1 }),
            id => ({ op: "loopCut", edge: sharedEdge(id, facing(id, "y", 1), facing(id, "z", 1)) }),
            id => ({ op: "merge", verts: faceVerts(id, facing(id, "y", 1)).slice(0, 2) }),
            id => ({ op: "dissolve", faces: [facing(id, "y", 1), facing(id, "z", 1)] }),
            id => ({ op: "delete", faces: [facing(id, "y", 1)] }),
        ]
        for (const make of ops) {
            const id = cube()
            const r = undoRedoRoundTrip(id, make(id))
            lines.push(r.slice(r.indexOf("undo=")))
        }
        expect(lines.join("\n")).toBe(ops.map(() => "undo=true redo=true").join("\n"))
    })

    test("an op that cannot apply fails in words and leaves the mesh as it was", () => {
        const plane = cube("plane")
        const id = cube()
        const hash = magerie.mesh!.info(id)!.hash
        const edge = els(plane).edges[0].id
        const errors = [
            run(plane, { op: "bevel", edges: [edge], width: 0.1 }),
            run(id, { op: "bridge", faces: [facing(id, "y", 1)] }),
            run(id, { op: "extrude", faces: [] }),
            run(id, { op: "loopCut", edge: 99999 }),
        ]
        expect(errors.join("\n")).toBe([
            "error: bevel: an edge on the mesh's open border (open borders come later)",
            "error: bridge: give two faces, or the edges of two open loops",
            "error: extrude: give faces",
            "error: loopCut: no edge 99999",
        ].join("\n"))
        expect(magerie.mesh!.info(id)!.hash).toBe(hash)
    })
})
