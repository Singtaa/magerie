// The cast stand-in: a body of ours for the Scene's cast tests, timed like a
// game's cast so a test stages it the way a real body is staged. A plain
// figure (castBodyOps: round, tapered limbs, one torso from hips to skull,
// smooth) on the made body's Mixamo skeleton (made-body.ts), conformed onto
// the shipped humanoid template, a
// made socket on the left hand (socket.cast.L) that only the Cast clip
// moves, and two clips: Idle, a breath that loops, and Cast, frames 0-30 at
// 30 fps, the arm raised forward by the release frame (4), held, lowered.
// The release is no clip marker: the stage puts it on its timeline as an
// event (the Cast block's start + CAST.release frames), as for any body.

import type { MeshOp, MeshWeights } from "../src/magerie"
import { conformOp, listSkeletonMaps, listSkeletonTemplates } from "../src/mesh"
import { bodyOps, P } from "./made-body"

/** The Cast clip's timing: frames 0 to `last` at `fps`, the release at frame `release`. */
export const CAST = { name: "Cast", fps: 30, last: 30, release: 4 } as const
/** The Idle clip: frames 0 to `last` at `fps`, looping. */
export const IDLE = { name: "Idle", fps: 30, last: 60 } as const
/** The wind-up: the arm half raised, held (looping). */
export const READY = { name: "ReadySpell", fps: 30, last: 15, raise: 0.4 } as const
/** The socket the cast leaves from: under hand.L, moved only by Cast. */
export const CAST_SOCKET = "socket.cast.L"

type Q = [number, number, number, number]
const aboutX = (radians: number): Q => [Math.sin(radians / 2), 0, 0, Math.cos(radians / 2)]
const ease = (t: number) => t * t * (3 - 2 * t)

/** The names a body's clips and socket go by; a game export names them otherwise. */
export interface CastNames { cast: string; idle: string; ready: string; socket: string }
const OURS: CastNames = { cast: CAST.name, idle: IDLE.name, ready: READY.name, socket: CAST_SOCKET }

/** Makes the stand-in into `meshId` (a mesh from magerie.mesh.create()), its clips and socket named `names`. */
export function makeCastStandIn(meshId: string, names: CastNames = OURS): void {
    const engine = magerie.mesh!
    const run = (op: MeshOp) => { if (!engine.apply(meshId, op)) throw new Error(engine.lastError()) }
    for (const op of castBodyOps()) run(op)
    const map = listSkeletonMaps().find(m => m.id === "mixamo")!
    const template = listSkeletonTemplates().find(t => t.id === "humanoid")!
    run(conformOp(map, template, {}))

    const joints = engine.info(meshId)!.skeleton!
    const hand = joints.find(j => j.name === "hand.L")!
    const middle = joints.find(j => j.name === "middle1.L")!
    // In the palm, a third of the way to the middle finger's base.
    const at: [number, number, number] = [0, 1, 2].map(k => hand.at[k] + (middle.at[k] - hand.at[k]) / 3) as [number, number, number]
    run({ op: "addJoint", name: names.socket, parent: hand.id, at })
    const rest = [0, 1, 2].map(k => at[k] - hand.at[k]) as [number, number, number]

    // Cast: the arm forward (the template's +Z) by the release, held, lowered by the last frame;
    // the socket pushed out of the palm along the hand by the release, back by the end.
    // From the wind-up's pose (READY.raise), so a ReadySpell before it blends without a drop.
    const raise = (f: number) => f <= CAST.release ? READY.raise + (1 - READY.raise) * ease(f / CAST.release) : f <= 16 ? 1 : 1 - ease((f - 16) / (CAST.last - 16))
    const arm: Q[] = [], socket: Array<[number, number, number]> = []
    for (let f = 0; f <= CAST.last; f++) {
        arm.push(aboutX(-1.2 * raise(f)))
        socket.push([rest[0], rest[1] - 0.08 * raise(f), rest[2]])
    }
    run({ op: "clip", name: names.cast, fps: CAST.fps, rotations: { "arm.L": arm }, translations: { [names.socket]: socket } })

    // ReadySpell: the arm half raised and held, the hand a little forward.
    const held: Q[] = []
    for (let f = 0; f <= READY.last; f++) held.push(aboutX(-1.2 * READY.raise))
    run({ op: "clip", name: names.ready, fps: READY.fps, loop: true, rotations: { "arm.L": held } })

    // Idle: the chest breathes, the last frame the first so the loop has no seam.
    const chest: Q[] = []
    for (let f = 0; f <= IDLE.last; f++) chest.push(aboutX(0.03 * Math.sin((2 * Math.PI * f) / IDLE.last)))
    run({ op: "clip", name: names.idle, fps: IDLE.fps, loop: true, rotations: { chest } })
}

type V = [number, number, number]
/** A cross-section: its centre, its half widths across (rx) and front to back (rz). */
type Ring = { at: V; rx: number; rz: number }

const SIDES = 12

/** A plain figure on the made body's skeleton (its joints, Mixamo's names):
 *  one tube from the hips to the crown, a tapered tube down each arm to the
 *  fingers and each leg to the ankle, a foot each; capped, smooth. Each ring
 *  weighted along its chain: a joint's bone, shared half and half at a joint,
 *  fading out over the bone's last and first 30%. */
export function castBodyOps(): MeshOp[] {
    const skeleton = bodyOps()[0] as Extract<MeshOp, { op: "skeleton" }>
    const at = new Map(skeleton.joints.map(j => [j.name, j.at as V]))
    const verts: V[] = [], faces: number[][] = [], weights: MeshWeights[] = []

    /** Weights for a point along a chain of joints (names without the prefix). */
    const along = (chain: string[], p: V): MeshWeights => {
        const pts = chain.map(n => at.get(P + n)!)
        let best = { i: 0, t: 0, d: Infinity }
        for (let i = 0; i + 1 < pts.length; i++) {
            const a = pts[i], b = pts[i + 1]
            const ab = [0, 1, 2].map(k => b[k] - a[k]), ap = [0, 1, 2].map(k => p[k] - a[k])
            const len2 = ab[0] * ab[0] + ab[1] * ab[1] + ab[2] * ab[2]
            const raw = (ap[0] * ab[0] + ap[1] * ab[1] + ap[2] * ab[2]) / len2
            const t = Math.min(1, Math.max(0, raw))
            const d = Math.hypot(...[0, 1, 2].map(k => a[k] + ab[k] * t - p[k]))
            // Past the chain's ends: the end joints hold it.
            if (d < best.d - 1e-9) best = { i, t: i === 0 ? Math.max(raw, 0) : i === pts.length - 2 && raw > 1 ? 2 : t, d }
        }
        const { i, t } = best
        const name = (k: number) => P + chain[Math.min(chain.length - 1, k)]
        if (t > 1) return [[name(i + 1), 1]]
        if (t > 0.7 && i + 1 < chain.length - 1) {
            const b = ((t - 0.7) / 0.3) * 0.5
            return [[name(i), 1 - b], [name(i + 1), b]]
        }
        if (t < 0.3 && i > 0) {
            const b = ((0.3 - t) / 0.3) * 0.5
            return [[name(i), 1 - b], [name(i - 1), b]]
        }
        return [[name(i), 1]]
    }

    /** A capped tube through `rings`, its cross-sections square to its overall direction. */
    const tube = (rings: Ring[], chain: string[]) => {
        const first = rings[0].at, last = rings[rings.length - 1].at
        const d: V = [last[0] - first[0], last[1] - first[1], last[2] - first[2]]
        const len = Math.hypot(...d)
        const u: V = [d[0] / len, d[1] / len, d[2] / len]
        // Across: the figure's x where the tube runs up or down, else square to it and up.
        const vertical = Math.abs(u[1]) > 0.7
        const ref: V = vertical ? [0, 0, 1] : [0, 1, 0]
        const cr = (a: V, b: V): V => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
        const norm = (a: V): V => { const l = Math.hypot(...a); return [a[0] / l, a[1] / l, a[2] / l] }
        const e1 = norm(cr(ref, u)), e2 = norm(cr(u, e1))
        const base = verts.length
        for (const r of rings) {
            const w = along(chain, r.at)
            for (let k = 0; k < SIDES; k++) {
                const a = (2 * Math.PI * k) / SIDES
                verts.push([0, 1, 2].map(c => r.at[c] + r.rx * Math.cos(a) * e1[c] + r.rz * Math.sin(a) * e2[c]) as V)
                weights.push(w)
            }
        }
        for (let i = 0; i + 1 < rings.length; i++) {
            for (let k = 0; k < SIDES; k++) {
                const a0 = base + i * SIDES + k, a1 = base + i * SIDES + ((k + 1) % SIDES)
                faces.push([a0, a1, a1 + SIDES, a0 + SIDES])   // outward: around, then along
            }
        }
        // The caps: a centre each, the first facing back along the tube, the last on.
        for (const [ring, flip] of [[0, true], [rings.length - 1, false]] as const) {
            const c = verts.length
            verts.push(rings[ring].at)
            weights.push(along(chain, rings[ring].at))
            for (let k = 0; k < SIDES; k++) {
                const a0 = base + ring * SIDES + k, a1 = base + ring * SIDES + ((k + 1) % SIDES)
                faces.push(flip ? [c, a1, a0] : [c, a0, a1])
            }
        }
    }

    const ring = (x: number, y: number, z: number, rx: number, rz = rx): Ring => ({ at: [x, y, z], rx, rz })
    // Hips to crown.
    tube([
        ring(0, 0.82, 0, 0.165, 0.1), ring(0, 0.88, 0, 0.165, 0.108), ring(0, 0.96, 0, 0.16, 0.11), ring(0, 1.06, 0, 0.135, 0.1),
        ring(0, 1.17, 0, 0.15, 0.11), ring(0, 1.28, 0, 0.17, 0.115), ring(0, 1.37, 0, 0.18, 0.105), ring(0, 1.42, 0, 0.15, 0.09),
        ring(0, 1.46, 0, 0.06, 0.055), ring(0, 1.52, 0, 0.05, 0.05), ring(0, 1.56, 0, 0.07, 0.08), ring(0, 1.61, 0.01, 0.088, 0.1),
        ring(0, 1.67, 0.01, 0.09, 0.1), ring(0, 1.72, 0, 0.07, 0.08), ring(0, 1.75, 0, 0.035, 0.04),
    ], ["Hips", "Spine", "Spine1", "Spine2", "Neck", "Head", "HeadTop_End"])
    for (const [side, x] of [["Left", 1], ["Right", -1]] as const) {
        const arm = ["Shoulder", "Arm", "ForeArm", "Hand", "HandMiddle1"].map(n => side + n)
        tube([
            ring(0.13 * x, 1.41, 0, 0.055), ring(0.18 * x, 1.38, 0, 0.052), ring(0.215 * x, 1.27, 0, 0.046), ring(0.25 * x, 1.15, 0, 0.04),
            ring(0.28 * x, 1.04, 0, 0.038), ring(0.305 * x, 0.94, 0, 0.03), ring(0.315 * x, 0.9, 0, 0.034, 0.02),
            ring(0.33 * x, 0.84, 0, 0.032, 0.018), ring(0.34 * x, 0.79, 0, 0.012, 0.01),
        ], arm)
        const leg = ["UpLeg", "Leg", "Foot", "ToeBase"].map(n => side + n)
        tube([
            ring(0.09 * x, 0.96, 0, 0.074), ring(0.095 * x, 0.86, 0, 0.078), ring(0.1 * x, 0.76, 0, 0.074), ring(0.1 * x, 0.62, 0, 0.062), ring(0.1 * x, 0.5, 0, 0.052),
            ring(0.1 * x, 0.36, -0.01, 0.055), ring(0.1 * x, 0.2, 0, 0.042), ring(0.1 * x, 0.09, 0, 0.036),
        ], leg)
        tube([
            ring(0.1 * x, 0.06, -0.05, 0.035, 0.04), ring(0.1 * x, 0.05, 0.02, 0.045, 0.045), ring(0.1 * x, 0.035, 0.12, 0.04, 0.03), ring(0.1 * x, 0.03, 0.16, 0.02, 0.015),
        ], leg)
    }
    return [skeleton, { op: "build", verts, faces, weights, smooth: true }]
}
