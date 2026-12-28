// Parts (docs/design/3d-character-gap.md section 17): the part op gives each
// face a part, a whole number that is its material slot. It is read back
// from elements and arrays, saved with the mesh, kept by the ops that copy
// faces, and one undo step. Every mesh a test makes is freed.

import { describe, test, expect, afterEach } from "./framework"
import type { MeshOp } from "../src/magerie"

const made: string[] = []

function cube(): string {
    const id = magerie.mesh!.create()!
    made.push(id)
    magerie.mesh!.apply(id, { op: "primitive", shape: "cube" })
    return id
}

function run(id: string, op: MeshOp): string {
    const out = magerie.mesh!.apply(id, op)
    return out === null ? `error: ${magerie.mesh!.lastError()}` : out.label
}

/** Each face's part, in face order. */
function parts(id: string): number[] {
    return magerie.mesh!.elements(id)!.faces.map(f => f.part ?? 0)
}

describe("Mesh parts", () => {
    afterEach(() => {
        for (const id of made.splice(0)) magerie.mesh!.release(id)
    })

    test("part sets the named faces' part, every face when none is named, and elements reads it back", () => {
        const id = cube()
        expect(parts(id)).toEqual([0, 0, 0, 0, 0, 0])
        const faces = magerie.mesh!.elements(id)!.faces
        expect(run(id, { op: "part", part: 2, faces: [faces[1].id, faces[4].id] })).toBe("Submesh 2: 2 faces")
        expect(parts(id)).toEqual([0, 2, 0, 0, 2, 0])
        // A face with no part set carries no part key.
        expect("part" in magerie.mesh!.elements(id)!.faces[0]).toBe(false)
        expect(run(id, { op: "part", part: 7 })).toBe("Submesh 7: 6 faces")
        expect(parts(id)).toEqual([7, 7, 7, 7, 7, 7])
        expect(run(id, { op: "part", part: 0, faces: [faces[0].id] })).toBe("Submesh 0: 1 face")
        expect(parts(id)).toEqual([0, 7, 7, 7, 7, 7])
    })

    test("part is one undo step, and changes the mesh's hash", () => {
        const id = cube()
        const before = magerie.mesh!.info(id)!.hash
        const steps = magerie.mesh!.history(id)!.undo
        run(id, { op: "part", part: 3 })
        expect(magerie.mesh!.history(id)!.undo).toBe(steps + 1)
        expect(magerie.mesh!.history(id)!.undoLabel).toBe("Submesh 3: 6 faces")
        expect(magerie.mesh!.info(id)!.hash).not.toBe(before)
        expect(magerie.mesh!.undo(id)).toBe(true)
        expect(parts(id)).toEqual([0, 0, 0, 0, 0, 0])
        expect(magerie.mesh!.info(id)!.hash).toBe(before)
        expect(magerie.mesh!.redo(id)).toBe(true)
        expect(parts(id)).toEqual([3, 3, 3, 3, 3, 3])
    })

    test("a part that is not a whole number from 0 to 65535, or a face that is not there, is refused and changes nothing", () => {
        const id = cube()
        const before = magerie.mesh!.info(id)!.hash
        for (const part of [-1, 1.5, 65536, Number.NaN]) {
            expect(run(id, { op: "part", part })).toContain("part is a whole number, 0 to 65535")
        }
        expect(run(id, { op: "part" } as unknown as MeshOp)).toContain("part is a whole number")
        expect(run(id, { op: "part", part: 1, faces: [99999] })).toContain("error:")
        expect(magerie.mesh!.info(id)!.hash).toBe(before)
        expect(run(id, { op: "part", part: 65535 })).toBe("Submesh 65535: 6 faces")
    })

    test("arrays gives a part a triangle, beside the triangle's face", () => {
        const id = cube()
        const faces = magerie.mesh!.elements(id)!.faces
        run(id, { op: "part", part: 5, faces: [faces[2].id] })
        const a = magerie.mesh!.arrays(id)!
        expect(a.triangleParts instanceof Uint16Array).toBe(true)
        expect(a.triangleParts.length).toBe(a.triangleFaces.length)
        expect(a.triangleParts.length).toBe(12)
        expect(Array.from(a.triangleParts).map((p, t) => (a.triangleFaces[t] === faces[2].id ? p === 5 : p === 0)).every(Boolean)).toBe(true)
        expect(Array.from(a.triangleParts).filter(p => p === 5).length).toBe(2)
    })

    test("parts are saved with the mesh and come back on load", () => {
        const id = cube()
        const faces = magerie.mesh!.elements(id)!.faces
        run(id, { op: "part", part: 300, faces: [faces[0].id, faces[5].id] })
        const bytes = magerie.mesh!.toBytes(id)!
        const back = magerie.mesh!.create()!
        made.push(back)
        expect(magerie.mesh!.load(back, bytes)).toBe(true)
        expect(parts(back)).toEqual([300, 0, 0, 0, 0, 300])
        expect(magerie.mesh!.info(back)!.hash).toBe(magerie.mesh!.info(id)!.hash)
    })

    test("faces cut from a face keep its part", () => {
        const id = cube()
        const faces = magerie.mesh!.elements(id)!.faces
        run(id, { op: "part", part: 4, faces: [faces[0].id] })
        expect(run(id, { op: "inset", faces: [faces[0].id], thickness: 0.2 })).not.toContain("error:")
        const after = parts(id)
        expect(after.length).toBe(10)
        expect(after.filter(p => p === 4).length).toBe(5)
        expect(after.filter(p => p === 0).length).toBe(5)
    })
})
