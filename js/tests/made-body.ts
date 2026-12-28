// A made body for rig tests: a tube along each bone of a Mixamo-shaped
// skeleton, weighted to it, the far quarter shared with the next. Its joint
// names come through `name` (Mixamo's own by default), so one body tests a
// map, a proposal on another naming, or an unnamed rig.

import type { MeshOp, MeshWeights } from "../src/magerie"

/** Mixamo's prefix. */
export const P = "mixamorig_"

type V = [number, number, number]

/** A made body on Mixamo's joint names: a tube along each bone, weighted to
 *  it, the far quarter shared with the next. */
export function bodyOps(name: (mixamo: string) => string = n => P + n): MeshOp[] {
    const J: Array<[string, string | null, V]> = [
        ["Hips", null, [0, 0.95, 0]], ["Spine", "Hips", [0, 1.05, 0]], ["Spine1", "Spine", [0, 1.17, 0]], ["Spine2", "Spine1", [0, 1.3, 0]],
        ["Neck", "Spine2", [0, 1.45, 0]], ["Head", "Neck", [0, 1.55, 0]], ["HeadTop_End", "Head", [0, 1.75, 0]],
    ]
    for (const [s, x] of [["Left", 1], ["Right", -1]] as const) {
        J.push([`${s}Shoulder`, "Spine2", [0.05 * x, 1.4, 0]], [`${s}Arm`, `${s}Shoulder`, [0.17 * x, 1.4, 0]], [`${s}ForeArm`, `${s}Arm`, [0.25 * x, 1.15, 0]],
            [`${s}Hand`, `${s}ForeArm`, [0.31 * x, 0.92, 0]], [`${s}HandMiddle1`, `${s}Hand`, [0.33 * x, 0.84, 0]],
            [`${s}UpLeg`, "Hips", [0.1 * x, 0.9, 0]], [`${s}Leg`, `${s}UpLeg`, [0.1 * x, 0.5, 0]], [`${s}Foot`, `${s}Leg`, [0.1 * x, 0.08, 0]], [`${s}ToeBase`, `${s}Foot`, [0.1 * x, 0.02, 0.12]])
    }
    const at = new Map(J.map(([n, , a]) => [n, a]))
    const kids = new Map<string, string>()
    for (const [n, p] of J) if (p && !kids.has(p)) kids.set(p, n)
    const verts: V[] = [], faces: number[][] = [], weights: MeshWeights[] = []
    const len = (a: V) => Math.hypot(a[0], a[1], a[2])
    const cross = (a: V, b: V): V => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
    const unit = (a: V): V => [a[0] / len(a), a[1] / len(a), a[2] / len(a)]
    for (const [from, to] of kids) {
        const a = at.get(from)!, b = at.get(to)!
        const d: V = [b[0] - a[0], b[1] - a[1], b[2] - a[2]]
        const r = from.startsWith("Spine") || from === "Hips" ? 0.12 : from.includes("Hand") ? 0.025 : 0.045
        const e1 = unit(cross(d, Math.abs(d[1]) / len(d) > 0.7 ? [1, 0, 0] : [0, 1, 0])), e2 = unit(cross(d, e1))
        const first = verts.length, rings = 6
        for (let i = 0; i <= rings; i++) {
            const t = i / rings
            for (const [s1, s2] of [[1, 1], [1, -1], [-1, -1], [-1, 1]]) {
                verts.push([0, 1, 2].map(k => a[k] + d[k] * t + r * (s1 * e1[k] + s2 * e2[k])) as V)
                // An end joint (HeadTop_End) carries no weight, as in a Mixamo export.
                const blend = to.endsWith("_End") ? 0 : Math.max(0, (t - 0.75) / 0.25) * 0.5
                weights.push(blend > 0 ? [[name(from), 1 - blend], [name(to), blend]] : [[name(from), 1]])
            }
        }
        for (let i = 0; i < rings; i++) for (let k = 0; k < 4; k++) {
            const a0 = first + i * 4 + k, a1 = first + i * 4 + ((k + 1) % 4)
            faces.push([a0, a1, a1 + 4, a0 + 4])
        }
        faces.push([first + 3, first + 2, first + 1, first], [first + rings * 4, first + rings * 4 + 1, first + rings * 4 + 2, first + rings * 4 + 3])
    }
    return [
        { op: "skeleton", joints: J.map(([n, p, a]) => ({ name: name(n), parent: p ? name(p) : undefined, at: a })) },
        { op: "build", verts, faces, weights },
    ]
}

