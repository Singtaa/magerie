// Boards saved before Unwrap stood islands up keep their UVs:
// a texture painted or baked against the old layout must land
// where it did. Unwrap's result is the mesh's data: a board saves the mesh
// as a .mmesh asset and opening it loads those bytes (meshDirectory.ts:
// magerie.mesh.load), never running an op again. What does run again on
// open is a node's ops: UV Project's uv and pack, re-run on every pass, so
// pack's defaults must give what main gave.
//
// The fixtures were written by the build before the
// change: a limb unwrapped along its inner seam (main laid it along u)
// and a cube unwrapped with no seams, as the board saved them; and the UVs
// main gave for UV Project's ops and a plain Pack (js/tests/fixtures/README.md).

import { describe, test, expect, afterEach, repoPath } from "./framework"
import type { MeshOp } from "../src/magerie"

type UVs = Array<Array<[number, number]>>
const made: string[] = []

function before(): Record<string, UVs> {
    const json = magerie.fs.readFile(repoPath("js/tests/fixtures/mmesh/uv-before-upright.json"))
    if (!json.ok) throw new Error("cannot read uv-before-upright.json")
    return JSON.parse(json.value) as Record<string, UVs>
}

function meshOf(...ops: MeshOp[]): string {
    const id = magerie.mesh!.create()!
    made.push(id)
    for (const op of ops) {
        if (magerie.mesh!.apply(id, op) === null) throw new Error(`${op.op}: ${magerie.mesh!.lastError()}`)
    }
    return id
}

function uvsOf(id: string): UVs {
    return magerie.mesh!.elements(id)!.faces.map(f => f.uvs!)
}

/** The largest difference between two layouts' corners; Infinity when their shapes differ. */
function apart(a: UVs, b: UVs): number {
    if (a.length !== b.length) return Infinity
    let d = 0
    a.forEach((face, i) => {
        if (face.length !== b[i].length) d = Infinity
        face.forEach((p, k) => { d = Math.max(d, Math.abs(p[0] - b[i][k][0]), Math.abs(p[1] - b[i][k][1])) })
    })
    return d
}

describe("UVs saved before islands stood up", () => {
    afterEach(() => {
        for (const id of made.splice(0)) magerie.mesh!.release(id)
    })

    test("a board's unwrapped meshes open with the UVs they were saved with, corner for corner", () => {
        const want = before()
        for (const [name, key] of [["limb", "limbUnwrapped"], ["cube", "cubeUnwrapped"]] as const) {
            const bytes = magerie.fs.readFileBuffer(repoPath(`js/tests/fixtures/mmesh/unwrap-before-upright-${name}.mmesh`))
            if (!bytes.ok) throw new Error(`cannot read the ${name} fixture`)
            const id = magerie.mesh!.create()!
            made.push(id)
            expect(magerie.mesh!.load(id, bytes.value)).toBe(true)
            expect(uvsOf(id)).toEqual(want[key])
        }
        // The limb as main left it: lying along u. Unwrapping it now stands it up,
        // which is a new edit, not what opening does.
        const limb = want.limbUnwrapped.flat()
        const us = limb.map(p => p[0]), vs = limb.map(p => p[1])
        expect(Math.max(...us) - Math.min(...us)).toBeGreaterThan(Math.max(...vs) - Math.min(...vs))
    })

    test("UV Project's ops and a plain Pack give main's UVs: pack's defaults are unchanged", () => {
        const want = before()
        // UV Project's ops (nodes/3d/modify/definitions.ts): uv, then pack at margin 0.02 with hard.
        for (const [shape, projection] of [["cube", "box"], ["cylinder", "box"], ["cylinder", "cylinder"]] as const) {
            const id = meshOf({ op: "primitive", shape }, { op: "uv", projection }, { op: "pack", margin: 0.02, hard: true })
            expect(apart(uvsOf(id), want[`uvProject_${shape}_${projection}`])).toBeLessThan(1e-6)
        }
        // The UV Editor's Pack: its default still turns an island a quarter where that packs tighter.
        const ys = [0, 0.2, 0.4, 0.6, 0.8, 1.0], radii = [0.12, 0.14, 0.13, 0.11, 0.10, 0.09]
        const rings = ys.map((y, i) => Array.from({ length: 8 }, (_, k) => {
            const a = 2 * Math.PI * k / 8
            return [radii[i] * Math.cos(a), y, radii[i] * Math.sin(a)] as [number, number, number]
        }))
        const id = meshOf(
            { op: "clear" },
            { op: "loft", rings },
            { op: "build", verts: [[1, 0, 0], [3, 0, 0], [3, 1, 0], [1, 1, 0]], faces: [[0, 1, 2, 3]], uvs: [[[0, 0], [1, 0], [1, 0.5], [0, 0.5]]] },
            { op: "build", verts: [[4, 0, 0], [4.5, 0, 0], [4.5, 0.5, 0], [4, 0.5, 0]], faces: [[0, 1, 2, 3]], uvs: [[[0, 0], [1, 0], [1, 1], [0, 1]]] },
            { op: "pack" },
        )
        expect(apart(uvsOf(id), want.packDefaults)).toBeLessThan(1e-6)
    })
})
