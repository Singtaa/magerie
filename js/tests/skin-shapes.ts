// Shapes and measures for js/tests/skin-bind.test.tsx: box-modeled pieces as
// typed arrays (each piece welded within itself, pieces left separate and
// free to overlap, as a box-modeled character is), skeletons, a straight-line
// control binding (what the voxel method must beat), and the numbers a bend
// is judged by.

import type { SkinMesh, SkinSkeleton, SkinWeights } from "../src/magerie"

type V = [number, number, number]

const sub = (a: V, b: V): V => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
const add = (a: V, b: V): V => [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
const mul = (a: V, s: number): V => [a[0] * s, a[1] * s, a[2] * s]
const dot = (a: V, b: V) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const cross = (a: V, b: V): V => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
const norm = (a: V): V => mul(a, 1 / Math.hypot(a[0], a[1], a[2]))

/** Pieces into one mesh. `shellOf` names each vertex's piece by its label. */
export class MeshBuilder {
    pos: number[] = []
    tri: number[] = []
    pieceOf: string[] = []
    private weld = new Map<string, number>()
    private label = ""

    begin(label: string): this {
        this.weld = new Map()
        this.label = label
        return this
    }

    vert(p: V): number {
        const key = `${Math.round(p[0] * 1e6)},${Math.round(p[1] * 1e6)},${Math.round(p[2] * 1e6)}`
        const got = this.weld.get(key)
        if (got !== undefined) return got
        const i = this.pos.length / 3
        this.pos.push(p[0], p[1], p[2])
        this.pieceOf.push(this.label)
        this.weld.set(key, i)
        return i
    }

    face(a: number, b: number, c: number) {
        this.tri.push(a, b, c)
    }

    /** A box, `n` cuts an edge, faces outward. */
    box(label: string, lo: V, hi: V, n: number): this {
        this.begin(label)
        const [X, Y, Z] = sub(hi, lo)
        const faces: Array<[V, V, V]> = [
            [[hi[0], lo[1], lo[2]], [0, Y, 0], [0, 0, Z]],
            [[lo[0], lo[1], lo[2]], [0, 0, Z], [0, Y, 0]],
            [[lo[0], hi[1], lo[2]], [0, 0, Z], [X, 0, 0]],
            [[lo[0], lo[1], lo[2]], [X, 0, 0], [0, 0, Z]],
            [[lo[0], lo[1], hi[2]], [X, 0, 0], [0, Y, 0]],
            [[lo[0], lo[1], lo[2]], [0, Y, 0], [X, 0, 0]],
        ]
        for (const [o, e1, e2] of faces) this.grid(o, e1, e2, n, n)
        return this
    }

    /** A grid on o + s e1 + t e2, its front along e1 x e2. */
    grid(o: V, e1: V, e2: V, n1: number, n2: number) {
        const at = (i: number, j: number) => this.vert(add(o, add(mul(e1, i / n1), mul(e2, j / n2))))
        for (let i = 0; i < n1; i++) {
            for (let j = 0; j < n2; j++) {
                const p00 = at(i, j), p10 = at(i + 1, j), p11 = at(i + 1, j + 1), p01 = at(i, j + 1)
                this.face(p00, p10, p11)
                this.face(p00, p11, p01)
            }
        }
    }

    /** An open sheet: a grid of its own. */
    sheet(label: string, o: V, e1: V, e2: V, n1: number, n2: number): this {
        this.begin(label)
        this.grid(o, e1, e2, n1, n2)
        return this
    }

    /** A tube from a to b, `segments` round and `rings` along, faces
     *  outward, capped flat at both ends or open. */
    tube(label: string, a: V, b: V, radius: number, segments: number, rings: number, capped: boolean): this {
        this.begin(label)
        const d = norm(sub(b, a))
        const helper: V = Math.abs(d[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]
        const u = norm(cross(helper, d))
        const v = cross(d, u)
        const ring = (k: number, i: number) => {
            const t = (2 * Math.PI * (i % segments)) / segments
            const c = add(a, mul(sub(b, a), k / rings))
            return this.vert(add(c, add(mul(u, radius * Math.cos(t)), mul(v, radius * Math.sin(t)))))
        }
        for (let k = 0; k < rings; k++) {
            for (let i = 0; i < segments; i++) {
                const p00 = ring(k, i), p01 = ring(k, i + 1), p11 = ring(k + 1, i + 1), p10 = ring(k + 1, i)
                this.face(p00, p01, p11)
                this.face(p00, p11, p10)
            }
        }
        if (capped) {
            const ca = this.vert(a), cb = this.vert(b)
            for (let i = 0; i < segments; i++) {
                this.face(ca, ring(0, i + 1), ring(0, i))
                this.face(cb, ring(rings, i), ring(rings, i + 1))
            }
        }
        return this
    }

    mesh(): SkinMesh {
        return { positions: new Float32Array(this.pos), triangles: new Uint32Array(this.tri) }
    }

    /** The vertices of a piece, by label. */
    piece(label: string): number[] {
        const out: number[] = []
        this.pieceOf.forEach((l, i) => { if (l === label) out.push(i) })
        return out
    }
}

export interface Joint { name: string; at: V; parent?: string }

export function skeleton(joints: Joint[]): SkinSkeleton & { index: (name: string) => number; names: string[] } {
    const names = joints.map(j => j.name)
    const index = (name: string) => {
        const i = names.indexOf(name)
        if (i < 0) throw new Error(`no joint ${name}`)
        return i
    }
    return {
        at: new Float32Array(joints.flatMap(j => j.at)),
        parents: new Int32Array(joints.map(j => (j.parent ? index(j.parent) : -1))),
        index,
        names,
    }
}

export function pos(m: SkinMesh, v: number): V {
    return [m.positions[v * 3], m.positions[v * 3 + 1], m.positions[v * 3 + 2]]
}

/** Joint j's weight on vertex v. */
export function weightOf(w: SkinWeights, v: number, j: number): number {
    let s = 0
    for (let k = 0; k < 4; k++) if (w.joints[v * 4 + k] === j && w.weights[v * 4 + k] > 0) s += w.weights[v * 4 + k]
    return s
}

/** The worst row: |sum - 1| over vertices with any weight, and how many have none. */
export function rowHealth(w: SkinWeights): { worstSum: number; empty: number; descending: boolean } {
    let worstSum = 0, empty = 0, descending = true
    for (let v = 0; v < w.weights.length / 4; v++) {
        let s = 0
        for (let k = 0; k < 4; k++) {
            s += w.weights[v * 4 + k]
            if (k && w.weights[v * 4 + k] > w.weights[v * 4 + k - 1]) descending = false
        }
        if (s === 0) empty++
        else worstSum = Math.max(worstSum, Math.abs(s - 1))
    }
    return { worstSum, empty, descending }
}

function segmentDistance(p: V, a: V, b: V): number {
    const ab = sub(b, a)
    const l2 = dot(ab, ab)
    let t = l2 > 0 ? dot(sub(p, a), ab) / l2 : 0
    t = Math.max(0, Math.min(1, t))
    const q = add(a, mul(ab, t))
    return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2])
}

/** The bones the library uses: joint j owns j to each child, or its point. */
export function bones(s: SkinSkeleton): Array<{ joint: number; a: V; b: V }> {
    const n = s.parents.length
    const at = (j: number): V => [s.at[j * 3], s.at[j * 3 + 1], s.at[j * 3 + 2]]
    const out: Array<{ joint: number; a: V; b: V }> = []
    for (let j = 0; j < n; j++) {
        let any = false
        for (let c = 0; c < n; c++) {
            if (s.parents[c] === j) {
                out.push({ joint: j, a: at(j), b: at(c) })
                any = true
            }
        }
        if (!any) out.push({ joint: j, a: at(j), b: at(j) })
    }
    return out
}

/** The library's weight from a distance ratio x (SkinBind.cpp Falloff):
 *  Maya's falloff 0.2, inverse squared, faded to 0 from 2.5 to 4. */
export function falloff(x: number): number {
    if (x >= 4) return 0
    const f = 0.8 * x + 0.2 * x * x
    let w = 1 / (f * f)
    if (x > 2.5) {
        const t = (4 - x) / 1.5
        w *= t * t * (3 - 2 * t)
    }
    return w
}

/** The control a test must be able to fail on: the library's own weights
 *  from straight-line distance instead of distance through the solid, four
 *  kept. This is the "nearest bone" bind that crosses gaps (finger to
 *  finger, arm to torso). */
export function straightLineWeights(m: SkinMesh, s: SkinSkeleton, maxInfluences = 4): SkinWeights {
    const bs = bones(s)
    const n = m.positions.length / 3
    const joints = new Uint16Array(n * 4), weights = new Float32Array(n * 4)
    const rows: Array<Map<number, number>> = []
    const nearestOf: number[] = []
    for (let v = 0; v < n; v++) {
        const p = pos(m, v)
        const best = new Map<number, number>()
        for (const b of bs) {
            const d = Math.max(segmentDistance(p, b.a, b.b), 1e-4)
            best.set(b.joint, Math.min(best.get(b.joint) ?? Infinity, d))
        }
        rows.push(best)
        nearestOf.push(Math.min(...best.values()))
    }
    const sorted = [...nearestOf].sort((a, b) => a - b)
    const reach = 2 * sorted[Math.floor(sorted.length / 2)]
    for (let v = 0; v < n; v++) {
        const near = nearestOf[v], scale = Math.min(near, reach)
        const row = [...rows[v].entries()].map(([j, d]) => [j, falloff(1 + (d - near) / scale)] as [number, number])
            .filter(r => r[1] > 0).sort((a, b) => b[1] - a[1] || a[0] - b[0]).slice(0, maxInfluences)
        const sum = row.reduce((t, r) => t + r[1], 0)
        row.forEach(([j, w], k) => { joints[v * 4 + k] = j; weights[v * 4 + k] = w / sum })
    }
    return { joints, weights }
}

/** Linear blend skinning with one joint turned `degrees` about `axis`
 *  through its rest place, its descendants following. */
export function bend(m: SkinMesh, s: SkinSkeleton, w: SkinWeights, joint: number, axis: V, degrees: number): Float32Array {
    const n = s.parents.length
    const moved = new Array<boolean>(n).fill(false)
    for (let j = 0; j < n; j++) moved[j] = j === joint || (s.parents[j] >= 0 && moved[s.parents[j]])
    const pivot: V = [s.at[joint * 3], s.at[joint * 3 + 1], s.at[joint * 3 + 2]]
    const k = norm(axis), t = (degrees * Math.PI) / 180, c = Math.cos(t), si = Math.sin(t)
    const rot = (p: V): V => {
        const r = sub(p, pivot)
        // Rodrigues
        const out = add(add(mul(r, c), mul(cross(k, r), si)), mul(k, dot(k, r) * (1 - c)))
        return add(out, pivot)
    }
    const nv = m.positions.length / 3
    const out = new Float32Array(nv * 3)
    for (let v = 0; v < nv; v++) {
        const p = pos(m, v)
        let q: V = [0, 0, 0]
        let total = 0
        for (let i = 0; i < 4; i++) {
            const x = w.weights[v * 4 + i]
            if (!(x > 0)) continue
            q = add(q, mul(moved[w.joints[v * 4 + i]] ? rot(p) : p, x))
            total += x
        }
        const r = total > 0 ? mul(q, 1 / total) : p
        out.set(r, v * 3)
    }
    return out
}

/** Every edge's posed length over its rest length: the worst stretch and squash. */
export function edgeRatios(m: SkinMesh, posed: Float32Array, only?: Set<number>): { max: number; min: number } {
    let max = 0, min = Infinity
    const len = (arr: Float32Array, a: number, b: number) =>
        Math.hypot(arr[a * 3] - arr[b * 3], arr[a * 3 + 1] - arr[b * 3 + 1], arr[a * 3 + 2] - arr[b * 3 + 2])
    for (let t = 0; t < m.triangles.length; t += 3) {
        for (let k = 0; k < 3; k++) {
            const a = m.triangles[t + k], b = m.triangles[t + (k + 1) % 3]
            if (only && !(only.has(a) && only.has(b))) continue
            const r = len(posed, a, b) / len(m.positions, a, b)
            max = Math.max(max, r)
            min = Math.min(min, r)
        }
    }
    return { max, min }
}

/** A creature for timing: a spine, a head, arms, legs and, with `fingers`,
 *  three-joint fingers on each hand, each bone a capped tube (separate,
 *  overlapping pieces), the tubes' tessellation set so the whole is about
 *  `triangles`. */
export function creature(triangles: number, fingers: number, joints: number): { mesh: SkinMesh; skel: ReturnType<typeof skeleton> } {
    const j: Joint[] = [
        { name: "root", at: [0, 0.95, 0] },
        { name: "spine", at: [0, 1.15, 0], parent: "root" },
        { name: "chest", at: [0, 1.35, 0], parent: "spine" },
        { name: "neck", at: [0, 1.55, 0], parent: "chest" },
        { name: "head", at: [0, 1.65, 0], parent: "neck" },
        { name: "headTop", at: [0, 1.85, 0], parent: "head" },
    ]
    for (const [side, sx] of [["L", 1], ["R", -1]] as Array<[string, number]>) {
        j.push({ name: `clav${side}`, at: [sx * 0.05, 1.5, 0], parent: "chest" })
        j.push({ name: `shoulder${side}`, at: [sx * 0.2, 1.5, 0], parent: `clav${side}` })
        j.push({ name: `elbow${side}`, at: [sx * 0.5, 1.5, 0], parent: `shoulder${side}` })
        j.push({ name: `wrist${side}`, at: [sx * 0.75, 1.5, 0], parent: `elbow${side}` })
        if (fingers) {
            for (let f = 0; f < fingers; f++) {
                const z = (f - (fingers - 1) / 2) * 0.022
                j.push({ name: `f${f}a${side}`, at: [sx * 0.82, 1.5, z], parent: `wrist${side}` })
                j.push({ name: `f${f}b${side}`, at: [sx * 0.86, 1.5, z], parent: `f${f}a${side}` })
                j.push({ name: `f${f}c${side}`, at: [sx * 0.89, 1.5, z], parent: `f${f}b${side}` })
                j.push({ name: `f${f}d${side}`, at: [sx * 0.92, 1.5, z], parent: `f${f}c${side}` })
            }
        } else {
            j.push({ name: `hand${side}`, at: [sx * 0.88, 1.5, 0], parent: `wrist${side}` })
        }
        j.push({ name: `hip${side}`, at: [sx * 0.1, 0.9, 0], parent: "root" })
        j.push({ name: `knee${side}`, at: [sx * 0.1, 0.5, 0], parent: `hip${side}` })
        j.push({ name: `ankle${side}`, at: [sx * 0.1, 0.1, 0], parent: `knee${side}` })
        j.push({ name: `toe${side}`, at: [sx * 0.1, 0.03, 0.15], parent: `ankle${side}` })
    }
    // A tail makes up the joint count asked for.
    for (let t = 0; j.length < joints; t++) {
        j.push({ name: `tail${t}`, at: [0, 0.9 - 0.03 * t, -0.15 - 0.06 * t], parent: t ? `tail${t - 1}` : "root" })
    }
    const skel = skeleton(j)
    const radius = (name: string) =>
        /^f\d/.test(name) ? 0.008 : /^tail/.test(name) ? 0.03 : /root|spine|chest/.test(name) ? 0.16 : /neck/.test(name) ? 0.05
            : /head/.test(name) ? 0.1 : /clav|shoulder/.test(name) ? 0.05 : /elbow|wrist/.test(name) ? 0.04
                : /hand/.test(name) ? 0.03 : /hip|knee/.test(name) ? 0.07 : 0.05
    const segs: Array<{ a: V; b: V; r: number; name: string }> = []
    for (let c = 0; c < j.length; c++) {
        const p = j[c].parent
        if (!p) continue
        const pi = skel.index(p)
        segs.push({ a: j[pi].at, b: j[c].at, r: radius(j[pi].name), name: `${j[pi].name}-${j[c].name}` })
    }
    // A tube of s segments and r rings is 2 s r + 2 s triangles; rings
    // follow length, so long bones get more.
    const totalLen = segs.reduce((t, s) => t + Math.hypot(...sub(s.b, s.a)), 0)
    const b = new MeshBuilder()
    const segsRound = 12
    const ringsBudget = Math.max(segs.length, (triangles - segs.length * 2 * segsRound) / (2 * segsRound))
    for (const s of segs) {
        const len = Math.hypot(...sub(s.b, s.a))
        const rings = Math.max(1, Math.round((ringsBudget * len) / totalLen))
        // Each piece runs a little past both joints, so neighbours overlap.
        const d = mul(norm(sub(s.b, s.a)), s.r * 0.5)
        b.tube(s.name, sub(s.a, d), add(s.b, d), s.r, segsRound, rings, true)
    }
    return { mesh: b.mesh(), skel }
}

/** FNV-1a 32 over the weights' bytes: same input, same bytes. */
export function weightsHash(w: SkinWeights): string {
    let h = 0x811c9dc5
    const eat = (bytes: Uint8Array) => {
        for (let i = 0; i < bytes.length; i++) {
            h ^= bytes[i]
            h = Math.imul(h, 0x01000193) >>> 0
        }
    }
    eat(new Uint8Array(w.joints.buffer, w.joints.byteOffset, w.joints.byteLength))
    eat(new Uint8Array(w.weights.buffer, w.weights.byteOffset, w.weights.byteLength))
    return h.toString(16).padStart(8, "0")
}
