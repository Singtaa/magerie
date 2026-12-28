// attachPart (src/core/mesh/MeshAttach.h; docs/design/3d-body-parts.md,
// DESIGN section 3) on plain meshes with marked sockets, no body part: an
// open tube "torso" takes an open tube "arm" built elsewhere, along another
// axis, and an open box takes a box lid. Steps 1 to 7: the side, the rigid
// align, the weld or the bridge, the fit inside the band only, one rig with
// the stub merged, weights summing to 1, the sockets after, the UVs kept.

import { describe, test, expect, afterEach } from "./framework"
import type { MeshOp, MeshWeights } from "../src/magerie"

const made: string[] = []
const snapshots: string[] = []

type V3 = [number, number, number]

function fresh(): string {
    const id = magerie.mesh!.create()!
    made.push(id)
    return id
}

function run(id: string, op: MeshOp): string {
    const out = magerie.mesh!.apply(id, op)
    return out === null ? `error: ${magerie.mesh!.lastError()}` : out.label
}

/** The op's outcome with the attach's facts (MeshAttach.cpp factsJson). */
type Attached = { label: string; made: { verts: number[]; faces: number[] }; mirrored: boolean; rim: "weld" | "bridge"; band: number; renamed: Array<{ from: string; to: string }> }

function attach(id: string, from: string, socket: string): Attached {
    const out = magerie.mesh!.apply(id, { op: "attachPart", from, socket })
    if (out === null) throw new Error(`attachPart: ${magerie.mesh!.lastError()}`)
    return out as unknown as Attached
}

/** An open tube of quads, wound outward: `levels` along its axis, `n`
 *  points a ring, `place(h, turn)` a point. UVs u = k / n, v by ring. Each
 *  vertex rides the joint `joint(h)` names ("": no weights). Its rings'
 *  vertex ids, in turn. */
function tube(id: string, n: number, levels: number[], place: (h: number, a: number) => V3, joint: (h: number) => string): number[][] {
    const verts: V3[] = []
    const weights: MeshWeights[] = []
    for (const h of levels) {
        for (let k = 0; k < n; k++) {
            verts.push(place(h, (2 * Math.PI * k) / n))
            weights.push([[joint(h), 1]])
        }
    }
    const faces: number[][] = []
    const uvs: Array<Array<[number, number]>> = []
    const at = (r: number, k: number) => r * n + (k % n)
    for (let r = 0; r + 1 < levels.length; r++) {
        const v0 = r / (levels.length - 1), v1 = (r + 1) / (levels.length - 1)
        for (let k = 0; k < n; k++) {
            faces.push([at(r, k), at(r + 1, k), at(r + 1, k + 1), at(r, k + 1)])
            uvs.push([[k / n, v0], [k / n, v1], [(k + 1) / n, v1], [(k + 1) / n, v0]])
        }
    }
    const weighted = levels.every(h => joint(h) !== "")
    const out = magerie.mesh!.apply(id, { op: "build", verts, faces, uvs, ...(weighted ? { weights } : {}) })
    expect(out).not.toBeNull()
    const ids = out!.made.verts
    return levels.map((_, r) => ids.slice(r * n, r * n + n))
}

const TORSO_LEVELS = [-2, -1.5, -1, -0.5, 0]
const ARM_LEVELS = [0, 0.25, 0.5, 1, 1.5, 2, 2.5, 3]

/** A tube of radius 1 down from y = 0, its top rim the socket `socket`
 *  (on a joint of that name), its bottom rim `bottom` when named. `phase`
 *  turns where each ring starts; `top` reshapes the top rim's points. */
function torso(socket = "shoulder.L", extra: Array<{ name: string; parent: string; at: V3 }> = [], bottom?: string, shape: { phase?: number; top?: (co: V3) => V3 } = {}): { id: string; rings: number[][] } {
    const id = fresh()
    const joints = [{ name: "root", at: [0, -1, 0] as V3 }, { name: socket, parent: "root", at: [0, 0, 0] as V3 }]
    if (bottom) joints.push({ name: bottom, parent: "root", at: [0, -2, 0] })
    expect(run(id, { op: "skeleton", joints: [...joints, ...extra] })).not.toContain("error")
    const phase = shape.phase ?? 0
    const rings = tube(id, 12, TORSO_LEVELS, (h, a) => {
        const co: V3 = [Math.cos(a + phase), h, Math.sin(a + phase)]
        return h === 0 && shape.top ? shape.top(co) : co
    }, () => "root")
    expect(run(id, { op: "markSocket", name: socket, verts: rings[rings.length - 1], joint: socket, takes: "arm" })).toBe(`New socket ${socket}`)
    if (bottom) expect(run(id, { op: "markSocket", name: bottom, verts: rings[0], joint: bottom, takes: "arm" })).toBe(`New socket ${bottom}`)
    return { id, rings }
}

/** A left arm of radius 0.8 built along +x from x = 5 (a turn of the +y
 *  tube, so it is wound outward too): a stub shoulder.L at its plug rim,
 *  elbow.L 1.5 along, wrist.L at its far rim, which is a free socket. */
function arm(n = 12, blend?: number): { id: string; rings: number[][] } {
    const id = fresh()
    expect(run(id, { op: "skeleton", joints: [
        { name: "shoulder.L", at: [5, 0, 0] },
        { name: "elbow.L", parent: "shoulder.L", at: [6.5, 0, 0] },
        { name: "wrist.L", parent: "elbow.L", at: [8, 0, 0] },
    ] })).not.toContain("error")
    const rings = tube(id, n, ARM_LEVELS, (h, a) => [5 + h, 0.8 * Math.sin(a), 0.8 * Math.cos(a)], h => (h < 1.5 ? "shoulder.L" : "elbow.L"))
    expect(run(id, { op: "markSocket", name: "shoulder.L", verts: rings[0], kind: "plug", joint: "shoulder.L", ...(blend !== undefined ? { blend } : {}) })).toBe("New socket shoulder.L")
    expect(run(id, { op: "markSocket", name: "wrist.L", verts: rings[rings.length - 1], joint: "wrist.L", takes: "hand" })).toBe("New socket wrist.L")
    return { id, rings }
}

function coById(id: string): Map<number, V3> {
    return new Map(magerie.mesh!.elements(id)!.verts.map(v => [v.id, v.co]))
}

/** Each face edge's face count, by its two vertex ids. */
function edgeUses(id: string): Map<string, number> {
    const uses = new Map<string, number>()
    for (const f of magerie.mesh!.elements(id)!.faces) {
        for (let i = 0; i < f.verts.length; i++) {
            const a = f.verts[i], b = f.verts[(i + 1) % f.verts.length]
            const key = a < b ? `${a}-${b}` : `${b}-${a}`
            uses.set(key, (uses.get(key) ?? 0) + 1)
        }
    }
    return uses
}

function openEdges(id: string): number {
    return [...edgeUses(id).values()].filter(n => n === 1).length
}

/** Every edge round a rim has two faces (the join closed it). */
function rimClosed(id: string, rim: number[]): boolean {
    const uses = edgeUses(id)
    return rim.every((a, i) => {
        const b = rim[(i + 1) % rim.length]
        return uses.get(a < b ? `${a}-${b}` : `${b}-${a}`) === 2
    })
}

/** A face's corner UVs, as a sorted list (a mirror rewinds the corners). */
function uvKey(uvs: Array<[number, number]> | undefined): string {
    return (uvs ?? []).map(([u, v]) => `${u.toFixed(5)},${v.toFixed(5)}`).sort().join(" ")
}

/** The part's own faces' UVs against the attached copies' (the first of the made faces). */
function expectUVsKept(part: string, into: string, out: Attached): void {
    const own = magerie.mesh!.elements(part)!.faces.map(f => uvKey(f.uvs)).sort()
    const byId = new Map(magerie.mesh!.elements(into)!.faces.map(f => [f.id, f]))
    const copies = out.made.faces.slice(0, own.length).map(id => uvKey(byId.get(id)!.uvs)).sort()
    expect(copies).toEqual(own)
}

function jointAt(id: string, name: string): V3 {
    return magerie.mesh!.info(id)!.skeleton!.find(j => j.name === name)!.at
}

function radius(co: V3): number {
    return Math.hypot(co[0], co[2])
}

function weightsOf(id: string): Map<number, Array<[number, number]>> {
    return new Map(magerie.mesh!.elements(id)!.verts.map(v => [v.id, v.weights ?? []]))
}

function jointNames(id: string): string[] {
    return (magerie.mesh!.info(id)!.skeleton ?? []).map(j => j.name)
}

function parentOf(id: string, name: string): string | null | undefined {
    return magerie.mesh!.info(id)!.skeleton?.find(j => j.name === name)?.parent
}

function socketRows(id: string): string {
    return (magerie.mesh!.info(id)!.sockets ?? []).map(s => `${s.name} ${s.kind} ${s.joint || "-"} ${s.side || "mid"} ${s.takes || "-"} ${s.rim.length}`).join("; ")
}

describe("mesh attachPart", () => {
    afterEach(() => {
        for (const s of snapshots.splice(0)) magerie.mesh!.releaseSnapshot(s)
        for (const id of made.splice(0)) magerie.mesh!.release(id)
    })

    test("equal rims weld: the part along the socket's normal, the parent unmoved, only the band fitted", () => {
        const t = torso()
        const a = arm()
        const before = coById(t.id)
        const hash = magerie.mesh!.info(t.id)!.hash
        const out = attach(t.id, a.id, "shoulder.L")
        expect(out.label).toBe("Attach arm at shoulder.L")
        expect(out.rim).toBe("weld")
        expect(out.mirrored).toBe(false)
        expect(magerie.mesh!.info(t.id)!.hash).not.toBe(hash)

        // One vertex a rim point: the sum less the rim.
        expect(magerie.mesh!.elements(t.id)!.verts.length).toBe(60 + 96 - 12)
        expect(magerie.mesh!.elements(t.id)!.faces.length).toBe(48 + 84)
        // The join is closed: only the torso's bottom and the arm's far rim stay open.
        expect(rimClosed(t.id, t.rings[t.rings.length - 1])).toBe(true)
        expect(openEdges(t.id)).toBe(24)

        // The parent never moves.
        const after = coById(t.id)
        for (const [vid, co] of before) expect(after.get(vid)).toEqual(co)

        // The band: half the way to elbow.L (1.5 out), under the default 1.5.
        expect(out.band).toBeCloseTo(0.75, 5)
        const ys = new Set<string>()
        for (const vid of out.made.verts) {
            const co = after.get(vid)!
            ys.add(co[1].toFixed(4))
            if (co[1] >= 0.75 - 1e-5) {
                // Past the band: the arm's own radius, untouched.
                expect(Math.abs(radius(co) - 0.8)).toBeLessThan(1e-5)
            } else {
                // In the band: between the arm's 0.8 and the socket's 1.
                expect(radius(co)).toBeGreaterThan(0.8 + 1e-3)
                expect(radius(co)).toBeLessThan(1)
            }
        }
        // Rigid align: the arm rises along +y from the socket, its rings at their own spacing.
        expect([...ys].sort((p, q) => Number(p) - Number(q))).toEqual(ARM_LEVELS.slice(1).map(h => h.toFixed(4)))
        expectUVsKept(a.id, t.id, out)
    })

    test("one rig: the stub merged into the socket joint, the part's joints under it, weights four at most summing to 1", () => {
        const t = torso()
        const a = arm()
        const out = attach(t.id, a.id, "shoulder.L")
        expect(out.renamed).toEqual([])
        expect(jointNames(t.id)).toEqual(["root", "shoulder.L", "elbow.L", "wrist.L"])
        expect(parentOf(t.id, "elbow.L")).toBe("shoulder.L")
        expect(parentOf(t.id, "wrist.L")).toBe("elbow.L")
        const elbow = magerie.mesh!.info(t.id)!.skeleton!.find(j => j.name === "elbow.L")!
        expect(elbow.at[0]).toBeCloseTo(0, 5)
        expect(elbow.at[1]).toBeCloseTo(1.5, 5)
        expect(elbow.at[2]).toBeCloseTo(0, 5)

        const weights = weightsOf(t.id)
        const co = coById(t.id)
        for (const [vid, w] of weights) {
            expect(w.length).toBeGreaterThan(0)
            expect(w.length).toBeLessThan(5)
            expect(w.reduce((s, [, x]) => s + x, 0)).toBeCloseTo(1, 4)
            const y = co.get(vid)![1]
            // Past both bands each side keeps its own.
            if (y >= 1.5 - 1e-5) expect(w).toEqual([[2, 1]])
            else if (y >= 0.75 - 1e-5) expect(w).toEqual([[1, 1]])
            else if (y <= -1.5 + 1e-5) expect(w).toEqual([[0, 1]])
        }
        // The weld takes both sides' mean: root and the shoulder, half each.
        for (const vid of t.rings[t.rings.length - 1]) {
            const w = new Map(weights.get(vid)!)
            expect(w.get(0)).toBeCloseTo(0.5, 4)
            expect(w.get(1)).toBeCloseTo(0.5, 4)
        }
        // The parent's band eases toward the rim: the shoulder reaches into it.
        for (const vid of t.rings[3]) expect(new Map(weights.get(vid)!).get(1) ?? 0).toBeGreaterThan(0.05)
    })

    test("sockets after: the used socket and plug cleared, the part's free socket carried on its new joint", () => {
        const t = torso()
        const a = arm()
        attach(t.id, a.id, "shoulder.L")
        expect(socketRows(t.id)).toBe("wrist.L socket wrist.L L hand 12")
        const rim = magerie.mesh!.info(t.id)!.sockets![0].rim
        const co = coById(t.id)
        for (const vid of rim) expect(co.get(vid)![1]).toBeCloseTo(3, 5)
        // A socket takes one part.
        expect(run(t.id, { op: "attachPart", from: a.id, socket: "shoulder.L" })).toContain("no socket \"shoulder.L\"")
    })

    test("a name the parent has already takes a suffix, reported", () => {
        const t = torso("shoulder.L", [{ name: "elbow.L", parent: "root", at: [0, -1, 0] }])
        const a = arm()
        const out = attach(t.id, a.id, "shoulder.L")
        expect(out.renamed).toEqual([{ from: "elbow.L", to: "elbow_2.L" }])
        expect(jointNames(t.id)).toEqual(["root", "shoulder.L", "elbow.L", "elbow_2.L", "wrist.L"])
        expect(parentOf(t.id, "elbow_2.L")).toBe("shoulder.L")
        expect(parentOf(t.id, "wrist.L")).toBe("elbow_2.L")
    })

    test("a right socket mirrors a left part: joints and its free socket twinned, the join closed, UVs kept", () => {
        const t = torso("shoulder.R")
        const a = arm()
        const out = attach(t.id, a.id, "shoulder.R")
        expect(out.mirrored).toBe(true)
        expect(out.label).toBe("Attach arm at shoulder.R")
        expect(jointNames(t.id)).toEqual(["root", "shoulder.R", "elbow.R", "wrist.R"])
        expect(parentOf(t.id, "elbow.R")).toBe("shoulder.R")
        expect(socketRows(t.id)).toBe("wrist.R socket wrist.R R hand 12")
        expect(rimClosed(t.id, t.rings[t.rings.length - 1])).toBe(true)
        expect(openEdges(t.id)).toBe(24)
        const co = coById(t.id)
        for (const vid of out.made.verts) {
            expect(co.get(vid)![1]).toBeGreaterThan(0.2)
            if (co.get(vid)![1] >= 0.75 - 1e-5) expect(Math.abs(radius(co.get(vid)!) - 0.8)).toBeLessThan(1e-5)
        }
        expectUVsKept(a.id, t.id, out)
    })

    test("unequal rims bridge: one band of faces, the part rigid, the parent unmoved", () => {
        const t = torso()
        const a = arm(8)
        const before = coById(t.id)
        const out = attach(t.id, a.id, "shoulder.L")
        expect(out.rim).toBe("bridge")
        expect(magerie.mesh!.elements(t.id)!.verts.length).toBe(60 + 64)
        const bridge = out.made.faces.length - 56
        expect(bridge).toBeGreaterThanOrEqual(12)
        expect(bridge).toBeLessThanOrEqual(20)
        expect(rimClosed(t.id, t.rings[t.rings.length - 1])).toBe(true)
        expect(openEdges(t.id)).toBe(12 + 8)
        const after = coById(t.id)
        for (const [vid, co] of before) expect(after.get(vid)).toEqual(co)
        // No fit across a bridge: every arm point at its own radius.
        for (const vid of out.made.verts) expect(Math.abs(radius(after.get(vid)!) - 0.8)).toBeLessThan(1e-5)
        expectUVsKept(a.id, t.id, out)
        for (const w of weightsOf(t.id).values()) expect(w.reduce((s, [, x]) => s + x, 0)).toBeCloseTo(1, 4)
    })

    test("a socket rim that grows and shifts moves the part with it, never turns it", () => {
        // Point 1 off the axes (30 degrees round), so a frame from it would
        // turn as the rim stretches; x stretched 1.2 about x = -1 moves the
        // rim's centre 0.2 out.
        const phase = Math.PI / 6
        const grow = ([x, y, z]: V3): V3 => [1.2 * x + 0.2, y, z]
        const a = arm()
        const t0 = torso("shoulder.L", [], undefined, { phase })
        const t1 = torso("shoulder.L", [], undefined, { phase, top: grow })
        const out0 = attach(t0.id, a.id, "shoulder.L")
        const out1 = attach(t1.id, a.id, "shoulder.L")
        const w0 = jointAt(t0.id, "wrist.L"), w1 = jointAt(t1.id, "wrist.L")
        for (let k = 0; k < 3; k++) expect(Math.abs(w1[k] - w0[k] - [0.2, 0, 0][k])).toBeLessThan(1e-3)
        // Its direction from the rim's centre holds.
        const d0: V3 = [w0[0], w0[1], w0[2]], d1: V3 = [w1[0] - 0.2, w1[1], w1[2]]
        const cos = (d0[0] * d1[0] + d0[1] * d1[1] + d0[2] * d1[2]) / (Math.hypot(...d0) * Math.hypot(...d1))
        expect(Math.acos(Math.min(1, cos)) * 180 / Math.PI).toBeLessThan(0.5)
        // Past the band every point moved by the centre's shift alone: no turn round the arm either.
        const co0 = coById(t0.id), co1 = coById(t1.id)
        let past = 0
        out0.made.verts.forEach((vid, i) => {
            const p0 = co0.get(vid)!, p1 = co1.get(out1.made.verts[i])!
            if (p0[1] < 0.75 + 1e-5) return
            past++
            for (let k = 0; k < 3; k++) expect(Math.abs(p1[k] - p0[k] - [0.2, 0, 0][k])).toBeLessThan(1e-3)
        })
        expect(past).toBe(60)
    })

    test("the band stops half way to the nearest joint past the rim; a joint at the rim does not count", () => {
        // A limb as wide as the torso: its root ball just past the rim, an elbow `far` out.
        const limb = (far: number): string => {
            const id = fresh()
            run(id, { op: "skeleton", joints: [
                { name: "shoulder.L", at: [5, 0, 0] },
                { name: "arm.L", parent: "shoulder.L", at: [5.05, 0, 0] },
                { name: "elbow.L", parent: "arm.L", at: [5 + far, 0, 0] },
            ] })
            const rings = tube(id, 12, [0, 0.5, 1, 2, 3, 4, 6], (h, a) => [5 + h, Math.sin(a), Math.cos(a)], () => "shoulder.L")
            run(id, { op: "markSocket", name: "shoulder.L", verts: rings[0], kind: "plug", joint: "shoulder.L" })
            return id
        }
        // 5 radii out: the default 1.5 radii stands.
        expect(attach(torso().id, limb(5), "shoulder.L").band).toBeCloseTo(1.5, 5)
        // 2 radii out: half of it.
        expect(attach(torso().id, limb(2), "shoulder.L").band).toBeCloseTo(1, 5)
    })

    test("one undo step: undo restores the mesh, redo brings the part back", () => {
        const t = torso()
        const a = arm()
        const hash = magerie.mesh!.info(t.id)!.hash
        attach(t.id, a.id, "shoulder.L")
        const attached = magerie.mesh!.info(t.id)!.hash
        expect(magerie.mesh!.undo(t.id)).toBe(true)
        expect(magerie.mesh!.info(t.id)!.hash).toBe(hash)
        expect(magerie.mesh!.elements(t.id)!.verts.length).toBe(60)
        expect(socketRows(t.id)).toBe("shoulder.L socket shoulder.L L arm 12")
        expect(magerie.mesh!.redo(t.id)).toBe(true)
        expect(magerie.mesh!.info(t.id)!.hash).toBe(attached)
    })

    test("snapshot handles in a modify: both shoulders in turn, the second seeing the first's joints and sockets", () => {
        const t = torso("shoulder.L", [], "shoulder.R")
        const a = arm()
        const torsoSnap = magerie.mesh!.snapshot(t.id)!
        const armSnap = magerie.mesh!.snapshot(a.id)!
        snapshots.push(torsoSnap, armSnap)
        const result = magerie.mesh!.modify(torsoSnap, [
            { op: "attachPart", from: armSnap, socket: "shoulder.L" },
            { op: "attachPart", from: armSnap, socket: "shoulder.R" },
        ])
        expect(result).not.toBeNull()
        snapshots.push(result!.snapshot)
        expect(result!.vertices).toBe(60 + 2 * (96 - 12))
        const view = fresh()
        expect(magerie.mesh!.copyFrom(view, result!.snapshot)).toBe(true)
        expect(jointNames(view)).toEqual(["root", "shoulder.L", "shoulder.R", "elbow.L", "wrist.L", "elbow.R", "wrist.R"])
        expect(socketRows(view)).toBe("wrist.L socket wrist.L L hand 12; wrist.R socket wrist.R R hand 12")
        // Both joins closed: only the arms' far rims are open.
        expect(openEdges(view)).toBe(24)
        // The right arm hangs from the bottom rim, away from the torso.
        const co = coById(view)
        const low = [...co.values()].filter(c => c[1] < -2 - 1e-5)
        expect(low.length).toBe(84)
        expect(Math.min(...low.map(c => c[1]))).toBeCloseTo(-5, 4)
    })

    test("the part's material slots and named submeshes come with it: a slot alike shared, a new one added", () => {
        const t = torso()
        expect(run(t.id, { op: "slots", set: [{ slot: 0, name: "skin" }] })).not.toContain("error")
        const a = arm()
        expect(run(a.id, { op: "slots", set: [{ slot: 0, name: "skin" }, { slot: 1, name: "lace", mode: "alphaTest", cutoff: 0.5, twoSided: true }] })).not.toContain("error")
        // The arm's far half (rings 4 to 7) is its own submesh, "Cuff", on the lace slot.
        const armFaces = magerie.mesh!.elements(a.id)!.faces
        const far = armFaces.slice(armFaces.length / 2).map(f => f.id)
        expect(run(a.id, { op: "part", part: "new", faces: far, name: "Cuff" })).not.toContain("error")
        const cuffPart = (magerie.mesh!.info(a.id)!.parts ?? []).find(p => p.name === "Cuff")!.part
        expect(run(a.id, { op: "parts", set: [{ part: cuffPart, slot: 1 }] })).not.toContain("error")
        const torsoFaces = new Set(magerie.mesh!.elements(t.id)!.faces.map(f => f.id))

        const out = attach(t.id, a.id, "shoulder.L")
        const info = magerie.mesh!.info(t.id)!
        // skin shared (alike), lace added once.
        expect(info.slots.map(s => s.name)).toEqual(["skin", "lace"])
        const lace = info.slots[1]
        expect([lace.mode, lace.cutoff, lace.twoSided]).toEqual(["alphaTest", 0.5, true])
        const cuff = (info.parts ?? []).find(p => p.name === "Cuff")
        expect(cuff?.slot).toBe(1)
        // The cuff's faces are on its part here; the arm's others and the torso's stay part 0.
        const faces = magerie.mesh!.elements(t.id)!.faces
        const made = new Set(out.made.faces)
        const onCuff = faces.filter(f => (f.part ?? 0) === cuff!.part)
        expect(onCuff.length).toBe(far.length)
        expect(onCuff.every(f => made.has(f.id))).toBe(true)
        expect(faces.filter(f => torsoFaces.has(f.id)).every(f => (f.part ?? 0) === 0)).toBe(true)
        expect(faces.filter(f => made.has(f.id) && (f.part ?? 0) !== cuff!.part).every(f => (f.part ?? 0) === 0)).toBe(true)
    })

    test("a box takes a lid: a closed mesh after the weld, nothing past the plug's blend moved", () => {
        // A unit box open at its top (y = 1), outward.
        const box = fresh()
        run(box, { op: "skeleton", joints: [{ name: "body", at: [0, 0.5, 0] }] })
        const corners = (half: number, y: number): V3[] => [[-half, y, -half], [half, y, -half], [half, y, half], [-half, y, half]]
        const sides = [[0, 4, 5, 1], [1, 5, 6, 2], [2, 6, 7, 3], [3, 7, 4, 0]]
        const boxOut = magerie.mesh!.apply(box, {
            op: "build",
            verts: [...corners(0.5, 0), ...corners(0.5, 1)],
            faces: [[0, 1, 2, 3], ...sides],
            uvs: [0, 1, 2, 3, 4].map(f => [0, 1, 2, 3].map(k => [f * 0.1 + k * 0.01, 0.5] as [number, number])),
            weights: Array.from({ length: 8 }, () => [["body", 1]] as MeshWeights),
        })!
        const top = boxOut.made.verts.slice(4)
        run(box, { op: "markSocket", name: "lid", verts: top, joint: "body", takes: "lid" })

        // A lid of half-size 0.25, open at its bottom, built lying on its side at x = 3.
        const lid = fresh()
        const turn = ([x, y, z]: V3): V3 => [x + 3, -z, y]
        run(lid, { op: "skeleton", joints: [{ name: "stem", at: turn([0, 0, 0]) }] })
        const lidOut = magerie.mesh!.apply(lid, {
            op: "build",
            verts: [...corners(0.25, 0), ...corners(0.25, 1)].map(turn),
            faces: [[4, 7, 6, 5], ...sides],
            uvs: [0, 1, 2, 3, 4].map(f => [0, 1, 2, 3].map(k => [f * 0.1 + k * 0.01, 0.9] as [number, number])),
            weights: Array.from({ length: 8 }, () => [["stem", 1]] as MeshWeights),
        })!
        run(lid, { op: "markSocket", name: "lid", verts: lidOut.made.verts.slice(0, 4), kind: "plug", joint: "stem", blend: 0.5 })

        const before = coById(box)
        const out = attach(box, lid, "lid")
        expect(out.label).toBe("Attach lid at lid")
        expect(out.band).toBeCloseTo(0.5, 5)
        expect(magerie.mesh!.elements(box)!.verts.length).toBe(12)
        expect(openEdges(box)).toBe(0)
        const after = coById(box)
        for (const [vid, co] of before) expect(after.get(vid)).toEqual(co)
        // The lid's top, 1 above the rim, is past its blend of 0.5: its own size, above the box.
        for (const vid of out.made.verts) {
            const co = after.get(vid)!
            expect(co[1]).toBeCloseTo(2, 5)
            expect(Math.abs(co[0])).toBeCloseTo(0.25, 5)
            expect(Math.abs(co[2])).toBeCloseTo(0.25, 5)
        }
        // The stub is the socket's joint: one joint, every vertex on it.
        expect(jointNames(box)).toEqual(["body"])
        for (const w of weightsOf(box).values()) expect(w).toEqual([[0, 1]])
        expect(magerie.mesh!.info(box)!.sockets).toBeUndefined()
        expectUVsKept(lid, box, out)
    })

    test("refused in words, the mesh untouched: no socket, no plug, no skeleton, no such mesh", () => {
        const t = torso()
        const hash = magerie.mesh!.info(t.id)!.hash
        const a = arm()
        expect(run(t.id, { op: "attachPart", from: a.id, socket: "neck" })).toContain("no socket \"neck\" (its sockets: shoulder.L)")
        // The torso has sockets, no plug.
        const other = torso()
        expect(run(t.id, { op: "attachPart", from: other.id, socket: "shoulder.L" })).toContain("the part has no plug")
        // A plug with no skeleton.
        const bare = fresh()
        const rings = tube(bare, 12, ARM_LEVELS, (h, a2) => [5 + h, 0.8 * Math.sin(a2), 0.8 * Math.cos(a2)], () => "")
        expect(run(bare, { op: "markSocket", name: "shoulder.L", verts: rings[0], kind: "plug" })).toBe("New socket shoulder.L")
        expect(run(t.id, { op: "attachPart", from: bare, socket: "shoulder.L" })).toContain("the part has no skeleton")
        expect(run(t.id, { op: "attachPart", from: "meshedit_none", socket: "shoulder.L" })).toContain("names no mesh")
        expect(magerie.mesh!.info(t.id)!.hash).toBe(hash)
    })
})
