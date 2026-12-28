// Conform on a modern skeleton: newer base bodies carry 200 to 290 bones,
// real fingers, twist and helper bones and a face of dozens. A made body of
// 250 such bones on a made map pins what the conform does with them: the
// face, a tail and cloth flaps kept as extra joints (the map's keep) with
// their weights and motion; twist bones folded into their limb's joint;
// unweighted helpers dropped; the report grouped, not listed; and the whole
// op quick.

import { describe, test, expect, afterEach, beforeEach } from "./framework"
import { checkEveryOpRoundTrips } from "./mesh-round-trip"
import type { MeshOp, MeshWeights } from "../src/magerie"
import { CLIP_DRIFT, SKIN_DRIFT, conformSummary, conformToTemplate, embeddedTemplate, listSkeletonTemplates, releaseAllMeshes } from "../src/mesh"
import type { SkeletonMap } from "../src/mesh"

type V = [number, number, number]
type J = [name: string, parent: string | null, at: V]

const FACE = 155

/** 250 joints, UE-style names: the core, fingers, twists, a face under the
 *  head in chains of three, a tail, two cloth flaps, IK helpers. */
function skeleton(): J[] {
    const j: J[] = [
        ["root", null, [0, 0, 0]], ["pelvis", "root", [0, 0.95, 0]], ["spine_01", "pelvis", [0, 1.05, 0]],
        ["spine_02", "spine_01", [0, 1.17, 0]], ["spine_03", "spine_02", [0, 1.3, 0]], ["neck_01", "spine_03", [0, 1.45, 0]],
        ["head", "neck_01", [0, 1.55, 0]],
    ]
    for (const [s, x] of [["l", 1], ["r", -1]] as const) {
        j.push([`clavicle_${s}`, "spine_03", [0.05 * x, 1.4, 0]], [`upperarm_${s}`, `clavicle_${s}`, [0.17 * x, 1.4, 0]],
            [`lowerarm_${s}`, `upperarm_${s}`, [0.25 * x, 1.15, 0]], [`hand_${s}`, `lowerarm_${s}`, [0.31 * x, 0.92, 0]])
        const fingers = ["thumb", "index", "middle", "ring", "pinky"]
        fingers.forEach((f, i) => {
            for (let k = 1; k <= 3; k++) {
                j.push([`${f}_0${k}_${s}`, k === 1 ? `hand_${s}` : `${f}_0${k - 1}_${s}`, [(0.31 + 0.01 * i) * x, 0.9 - 0.025 * k, 0.02 * (i - 2)]])
            }
        })
        j.push([`upperarm_twist_01_${s}`, `upperarm_${s}`, [0.2 * x, 1.32, 0]], [`upperarm_twist_02_${s}`, `upperarm_${s}`, [0.23 * x, 1.23, 0]],
            [`lowerarm_twist_01_${s}`, `lowerarm_${s}`, [0.27 * x, 1.07, 0]], [`lowerarm_twist_02_${s}`, `lowerarm_${s}`, [0.29 * x, 0.99, 0]])
        j.push([`thigh_${s}`, "pelvis", [0.1 * x, 0.9, 0]], [`calf_${s}`, `thigh_${s}`, [0.1 * x, 0.5, 0]],
            [`foot_${s}`, `calf_${s}`, [0.1 * x, 0.08, 0]], [`ball_${s}`, `foot_${s}`, [0.1 * x, 0.02, 0.12]])
        j.push([`thigh_twist_01_${s}`, `thigh_${s}`, [0.1 * x, 0.77, 0]], [`thigh_twist_02_${s}`, `thigh_${s}`, [0.1 * x, 0.63, 0]],
            [`calf_twist_01_${s}`, `calf_${s}`, [0.1 * x, 0.3, 0]])
    }
    for (let k = 1; k <= 10; k++) j.push([`tail_${String(k).padStart(2, "0")}`, k === 1 ? "pelvis" : `tail_${String(k - 1).padStart(2, "0")}`, [0, 0.92 - 0.04 * k, -0.12 - 0.05 * k]])
    for (const side of [1, -1]) {
        const s = side > 0 ? "a" : "b"
        for (let k = 1; k <= 5; k++) j.push([`cloth_${s}_0${k}`, k === 1 ? "spine_01" : `cloth_${s}_0${k - 1}`, [0.08 * side, 1.0 - 0.08 * k, 0.1]])
    }
    for (const h of ["ik_foot_root", "ik_foot_l", "ik_foot_r", "ik_hand_root", "ik_hand_gun", "ik_hand_l", "ik_hand_r", "interaction"]) {
        // ik_foot_root is a second root, as some exports have: its helpers
        // hang from no joint the map names.
        const parent = h === "ik_foot_root" ? null : h === "ik_hand_root" || h === "interaction" ? "root" : h.startsWith("ik_foot") ? "ik_foot_root" : "ik_hand_root"
        j.push([h, parent, [0, 0, 0]])
    }
    for (let i = 0; i < FACE; i++) {
        const chain = Math.floor(i / 3), k = i % 3
        const a = (chain / Math.ceil(FACE / 3)) * Math.PI - Math.PI / 2
        j.push([`FACIAL_${String(chain).padStart(2, "0")}_${k}`, k === 0 ? "head" : `FACIAL_${String(chain).padStart(2, "0")}_${k - 1}`,
            [0.06 * Math.sin(a), 1.6 + 0.05 * Math.cos(a) - 0.01 * k, 0.08 + 0.005 * k]])
    }
    return j
}

/** A tube on each weighted bone (to its first child, or a short stub), its
 *  vertices weighted to the bone alone. IK helpers carry nothing. */
/** `blended`: each tube's first ring shares its weight half and half with
 *  the parent's bone and its second a quarter, as a real skin does at a
 *  joint (one joint a vertex hides what a rest change does to a skin). */
function bodyOps(joints: J[], blended = false): MeshOp[] {
    const at = new Map(joints.map(([n, , a]) => [n, a]))
    const parentOf = new Map(joints.map(([n, p]) => [n, p]))
    const tube = (n: string | null | undefined) => !!n && n !== "root" && !n.startsWith("ik_") && n !== "interaction"
    const child = new Map<string, string>()
    for (const [n, p] of joints) if (p && !child.has(p)) child.set(p, n)
    const verts: V[] = [], faces: number[][] = [], weights: MeshWeights[] = []
    const len = (a: V) => Math.hypot(a[0], a[1], a[2])
    const cross = (a: V, b: V): V => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
    const unit = (a: V): V => [a[0] / len(a), a[1] / len(a), a[2] / len(a)]
    for (const [name] of joints) {
        if (name === "root" || name.startsWith("ik_") || name === "interaction") continue
        const a = at.get(name)!
        const next = child.get(name)
        let d: V = next ? [at.get(next)![0] - a[0], at.get(next)![1] - a[1], at.get(next)![2] - a[2]] : [0, 0.03, 0.01]
        if (len(d) < 1e-4) d = [0, 0.03, 0.01]
        const r = name.startsWith("FACIAL") ? 0.006 : name.includes("spine") || name === "pelvis" ? 0.1 : 0.02
        const e1 = unit(cross(d, Math.abs(d[1]) / len(d) > 0.7 ? [1, 0, 0] : [0, 1, 0])), e2 = unit(cross(d, e1))
        const first = verts.length, rings = 6
        for (let i = 0; i <= rings; i++) {
            for (const [s1, s2] of [[1, 1], [1, -1], [-1, -1], [-1, 1]]) {
                verts.push([0, 1, 2].map(k => a[k] + d[k] * i / rings + r * (s1 * e1[k] + s2 * e2[k])) as V)
                const parent = parentOf.get(name)
                const share = blended && tube(parent) ? [0.5, 0.25][i] ?? 0 : 0
                weights.push(share > 0 ? [[name, 1 - share], [parent!, share]] : [[name, 1]])
            }
        }
        for (let i = 0; i < rings; i++) for (let k = 0; k < 4; k++) {
            const a0 = first + i * 4 + k, a1 = first + i * 4 + ((k + 1) % 4)
            faces.push([a0, a1, a1 + 4, a0 + 4])
        }
    }
    return [
        { op: "skeleton", joints: joints.map(([n, p, a]) => ({ name: n, parent: p ?? undefined, at: a })) },
        { op: "build", verts, faces, weights },
    ]
}

/** A made map for these names: the left side, the right by the side swap. */
const MAP: SkeletonMap = {
    id: "modern", name: "Modern", description: "test", template: "humanoid",
    joints: {
        root: "root", pelvis: "pelvis", spine: "spine_01", chest: "spine_03", neck: "neck_01", head: "head",
        "shoulder.L": "clavicle_l", "arm.L": "upperarm_l", "forearm.L": "lowerarm_l", "hand.L": "hand_l",
        "thumb1.L": "thumb_01_l", "thumb2.L": "thumb_02_l", "thumb3.L": "thumb_03_l",
        "index1.L": "index_01_l", "index2.L": "index_02_l", "index3.L": "index_03_l",
        "middle1.L": "middle_01_l", "middle2.L": "middle_02_l", "middle3.L": "middle_03_l",
        "ring1.L": "ring_01_l", "ring2.L": "ring_02_l", "ring3.L": "ring_03_l",
        "pinky1.L": "pinky_01_l", "pinky2.L": "pinky_02_l", "pinky3.L": "pinky_03_l",
        "thigh.L": "thigh_l", "shin.L": "calf_l", "foot.L": "foot_l", "toe.L": "ball_l",
        // The template's twist joints fed from the body's twist bones (the
        // one nearer the shoulder, hip and wrist); the others fold.
        "arm.twist.L": "upperarm_twist_01_l", "forearm.twist.L": "lowerarm_twist_02_l", "thigh.twist.L": "thigh_twist_01_l",
        // Five face joints fed from face bones; the rest stay chains.
        jaw: "FACIAL_20_0", nose: "FACIAL_25_0", "lip.upper": "FACIAL_30_0", "lipCorner.L": "FACIAL_35_0", "lipCorner.R": "FACIAL_15_0",
    },
    keep: ["tail_01", "cloth_*", { under: "head" }],
}

/** The same map with no twist bone named: the twist joints sit on their
 *  limbs and share the limb's weight. */
const PLACED: SkeletonMap = {
    ...MAP,
    joints: Object.fromEntries(Object.entries(MAP.joints).filter(([k]) => !k.includes("twist"))),
}

const FED = new Set(["jaw", "nose", "lip.upper", "lipCorner.L", "lipCorner.R"])

function makeBody(blended = false): { id: string; joints: J[] } {
    const engine = magerie.mesh!
    const id = engine.create()!
    const joints = skeleton()
    for (const op of bodyOps(joints, blended)) if (!engine.apply(id, op)) throw new Error(engine.lastError())
    return { id, joints }
}

/** Rows of the drawn arrays whose heaviest weight is a face bone (or a
 *  face joint one fed). */
function faceRows(id: string): number {
    const engine = magerie.mesh!
    const skeleton = engine.info(id)!.skeleton!
    const arrays = engine.arrays(id)!
    const face = new Set(skeleton.map((j, i) => j.name.startsWith("FACIAL") || FED.has(j.name) ? i : -1).filter(i => i >= 0))
    let n = 0
    for (let r = 0; r * 4 < arrays.joints!.length; r++) if (arrays.weights![r * 4] > 0.99 && face.has(arrays.joints![r * 4])) ++n
    return n
}

describe("Conform on a modern skeleton: 250 bones, fingers, twists, a face", () => {
    let restore = () => {}
    beforeEach(() => { restore = checkEveryOpRoundTrips() })
    afterEach(() => {
        restore()
        releaseAllMeshes()
    })

    test("the made body is the size the new base bodies are", () => {
        const { id, joints } = makeBody()
        expect(joints.length).toBe(250)
        const info = magerie.mesh!.info(id)!
        expect(info.skeleton!.length).toBe(250)
        expect(info.triangles > 6800).toBe(true)
    })

    test("twist and face joints fed from the body; the other face bones kept as chains; folded, dropped and grouped; quick", () => {
        const { id } = makeBody()
        const faceBefore = faceRows(id)
        expect(faceBefore > 0).toBe(true)
        const started = Date.now()
        const result = conformToTemplate(id, MAP)
        const took = Date.now() - started
        if (!result.ok) throw new Error(result.error)
        const r = result.report
        console.log(`conform of 250 bones, ${r.weights.vertices} vertices: ${took} ms`)
        expect(took < 1000).toBe(true)
        // 78 template joints, then 150 face bones + 10 tail + 10 cloth kept.
        const joints = magerie.mesh!.info(id)!.skeleton!
        const KEPT = FACE - 5 + 20
        expect(joints.length).toBe(78 + KEPT)
        expect(r.kept.joints).toBe(KEPT)
        expect(Object.entries(r.kept.under).sort()).toEqual(Object.entries({ head: FACE - 15, pelvis: 10, spine: 10, jaw: 2, nose: 2, "lip.upper": 2, "lipCorner.L": 2, "lipCorner.R": 2 }).sort())
        expect(r.twist).toEqual({ joints: 6, fed: 6, placed: 0 })
        expect(r.face).toEqual({ joints: 14, fed: 5, placed: 9 })
        // A face chain hangs from the template's head, its links from each
        // other; a chain below a fed bone hangs from the joint it fed.
        const byName = new Map(joints.map(j => [j.name, j]))
        expect(byName.get("FACIAL_00_0")!.parent).toBe("head")
        expect(byName.get("FACIAL_00_1")!.parent).toBe("FACIAL_00_0")
        expect(byName.get("FACIAL_20_1")!.parent).toBe("jaw")
        expect(byName.get("FACIAL_20_0")).toBe(undefined)
        expect(byName.get("tail_01")!.parent).toBe("pelvis")
        expect(byName.get("cloth_b_03")!.parent).toBe("cloth_b_02")
        // Fed joints stand on their bones; kept ones stay where they were.
        const made = new Map(skeleton().map(([n, , a]) => [n, a]))
        const at = (joint: string, bone: string) => Math.max(...byName.get(joint)!.at.map((v, k) => Math.abs(v - made.get(bone)![k])))
        // (A pair is made symmetric and a centre joint put on the middle, so
        // within the body's own asymmetry.)
        expect(at("forearm.twist.L", "lowerarm_twist_02_l") < 2e-3).toBe(true)
        const jaw = byName.get("jaw")!.at, bone = made.get("FACIAL_20_0")!
        expect(Math.abs(jaw[0] - r.fit.middle) < 1e-5 && Math.abs(jaw[1] - bone[1]) < 1e-5 && Math.abs(jaw[2] - bone[2]) < 1e-5).toBe(true)
        for (const name of ["FACIAL_00_0", "FACIAL_40_2", "tail_07", "cloth_a_05"]) expect(at(name, name) < 1e-6).toBe(true)
        // Twist joints follow their driver by the template's share.
        expect(byName.get("forearm.twist.R")!.twist).toEqual({ from: "hand.R", share: 0.5 })
        expect(byName.get("arm.twist.L")!.twist).toEqual({ from: "arm.L", share: -0.5 })
        // The twist bones the map leaves out, and spine_02, fold into the
        // joint their parent became.
        expect(r.weights.folded).toBe(9)
        expect(r.weights.foldedInto).toEqual({ "arm.L": 1, "arm.R": 1, "forearm.L": 1, "forearm.R": 1, "thigh.L": 1, "thigh.R": 1, "shin.L": 1, "shin.R": 1, spine: 1 })
        expect(r.weights.helpers).toBe(8)
        expect(r.weights.lost).toBe(0)
        expect(r.weights.unweighted).toBe(0)
        // Lists stay short however many bones there are.
        expect(r.weights.viaAncestor.length <= 16).toBe(true)
        // The helpers under the second root went to no ancestor: not here.
        expect(r.weights.viaAncestorCount).toBe(9 + 5)
        // In plain words: a handful of lines, not 250.
        const lines = conformSummary(r)
        expect(lines.length <= 11).toBe(true)
        expect(lines[0].startsWith("Fault: jaw is a centre joint fed from FACIAL_20_0, one of a pair with FACIAL_32_0")).toBe(true)
        expect(lines).toContain("Twist joints: 6 fed from the body's twist bones, 0 placed on their limbs.")
        expect(lines).toContain("Face joints: 5 fed from the body, 9 placed with no weight.")
        expect(lines).toContain(`Kept as extra joints: ${KEPT} (${FACE - 15} under head, 10 under pelvis, 10 under spine and 5 more).`)
        expect(lines).toContain("Folded into their parent joint: 9 bones (1 into arm.L, 1 into arm.R, 1 into forearm.L and 6 more).")
        expect(lines).toContain("Dropped: 8 helper bones with no weight or motion.")
        // No face weight is lost: as many rows follow a face bone as before.
        expect(faceRows(id)).toBe(faceBefore)
    })

    test("twist joints the map leaves out sit on their limbs and share them: a wrist or arm turn spreads down the bone", () => {
        const { id } = makeBody()
        const result = conformToTemplate(id, PLACED)
        if (!result.ok) throw new Error(result.error)
        expect(result.report.twist).toEqual({ joints: 6, fed: 0, placed: 6 })
        const joints = magerie.mesh!.info(id)!.skeleton!
        const byName = new Map(joints.map(j => [j.name, j]))
        // On the limb's line, a quarter from the shoulder, three quarters to the wrist.
        const onLine = (twist: string, a: string, b: string, t: number) => {
            const p = byName.get(a)!.at, q = byName.get(b)!.at, j = byName.get(twist)!.at
            return Math.max(...[0, 1, 2].map(k => Math.abs(j[k] - (p[k] + (q[k] - p[k]) * t)))) < 2e-3
        }
        expect(onLine("arm.twist.L", "arm.L", "forearm.L", 0.25)).toBe(true)
        expect(onLine("forearm.twist.R", "forearm.R", "hand.R", 0.75)).toBe(true)
        const rest = magerie.mesh!.posed(id, null, 0)!.positions
        // Each vertex around the limb's bone, by how far along it is: its turn
        // about the bone from rest, in degrees, and its distance kept.
        const arrays = magerie.mesh!.arrays(id)!
        const names = joints.map(j => j.name)
        const spread = (clip: string, a: string, b: string) => {
            const posed = magerie.mesh!.posed(id, clip, 1 / 30)!.positions
            // The limb's own skin: rows whose heaviest weight is the limb or its twist.
            const limb = new Set([a, a.replace(".", ".twist.")])
            const p = byName.get(a)!.at, q = byName.get(b)!.at
            const axis = [0, 1, 2].map(k => q[k] - p[k]), length = Math.hypot(...axis)
            const u = axis.map(c => c / length)
            const bins = [0, 0, 0, 0, 0].map(() => ({ sum: 0, n: 0 }))
            let shrink = 1
            for (let v = 0; v * 3 < rest.length; v++) {
                const r0 = [0, 1, 2].map(k => rest[v * 3 + k] - p[k]), r1 = [0, 1, 2].map(k => posed[v * 3 + k] - p[k])
                const t = (r0[0] * u[0] + r0[1] * u[1] + r0[2] * u[2]) / length
                const a0 = r0.map((c, k) => c - t * length * u[k])
                const along1 = r1[0] * u[0] + r1[1] * u[1] + r1[2] * u[2]
                const a1 = r1.map((c, k) => c - along1 * u[k])
                const d0 = Math.hypot(...a0)
                if (t < 0.05 || t > 0.95 || d0 > 0.03 || d0 < 0.01 || !limb.has(names[arrays.joints![v * 4]])) continue
                const cross = [a0[1] * a1[2] - a0[2] * a1[1], a0[2] * a1[0] - a0[0] * a1[2], a0[0] * a1[1] - a0[1] * a1[0]]
                const angle = (Math.atan2(cross[0] * u[0] + cross[1] * u[1] + cross[2] * u[2], a0[0] * a1[0] + a0[1] * a1[1] + a0[2] * a1[2]) * 180) / Math.PI
                const bin = bins[Math.min(4, Math.floor(t * 5))]
                bin.sum += angle
                bin.n++
                shrink = Math.min(shrink, Math.hypot(...a1) / d0)
            }
            return { turns: bins.map(b => (b.n ? b.sum / b.n : NaN)), shrink }
        }
        const turn = (joint: string, a: string, b: string, degrees: number): [number, number, number, number] => {
            const p = byName.get(a)!.at, q = byName.get(b)!.at
            const axis = [0, 1, 2].map(k => q[k] - p[k]), length = Math.hypot(...axis), h = (degrees * Math.PI) / 360
            return [axis[0] / length * Math.sin(h), axis[1] / length * Math.sin(h), axis[2] / length * Math.sin(h), Math.cos(h)]
        }
        // The hand turned 90 degrees about the forearm: the elbow end of the
        // forearm stays, the wrist end turns half, nothing pinches.
        magerie.mesh!.apply(id, { op: "clip", name: "wrist", rotations: { "hand.L": [[0, 0, 0, 1], turn("hand.L", "forearm.L", "hand.L", 90)] } })
        const wrist = spread("wrist", "forearm.L", "hand.L")
        console.log(`wrist turn 90: forearm turns ${wrist.turns.map(t => t.toFixed(1)).join(" ")}, shrink ${wrist.shrink.toFixed(3)}`)
        expect(Math.abs(wrist.turns[0]) < 3).toBe(true)
        expect(wrist.turns[4] > 40 && wrist.turns[4] < 46).toBe(true)
        expect(wrist.shrink > 0.9).toBe(true)
        // The arm rolled 60 degrees: its shoulder end turns half, its elbow end all.
        magerie.mesh!.apply(id, { op: "clip", name: "roll", rotations: { "arm.L": [[0, 0, 0, 1], turn("arm.L", "arm.L", "forearm.L", 60)] } })
        const roll = spread("roll", "arm.L", "forearm.L")
        console.log(`arm roll 60: upper arm turns ${roll.turns.map(t => t.toFixed(1)).join(" ")}, shrink ${roll.shrink.toFixed(3)}`)
        expect(roll.turns[0] > 27 && roll.turns[0] < 33).toBe(true)
        expect(roll.turns[4] > 57 && roll.turns[4] < 61).toBe(true)
        expect(roll.shrink > 0.9).toBe(true)
    })

    test("a clip on kept, mapped, twist and folded bones moves every vertex the same after: a twist bone's track carries onto its twist joint, a moving unmapped bone is kept; the card's skin drift says so", () => {
        const { id } = makeBody()
        const engine = magerie.mesh!
        const s = Math.sin(0.25), c = Math.cos(0.25)
        engine.apply(id, {
            op: "clip", name: "talk", fps: 30,
            rotations: {
                upperarm_l: [[0, 0, 0, 1], [0, 0, s, c]],
                // The forearm turns about its bone, so the twist rule adds a share.
                lowerarm_l: [[0, 0, 0, 1], [0.6 * s, -0.8 * s, 0, c]],
                tail_03: [[0, 0, 0, 1], [s, 0, 0, c]],
                FACIAL_05_1: [[0, 0, 0, 1], [0, s, 0, c]],
                // An unmapped bone with weight and motion of its own.
                lowerarm_twist_01_l: [[0, 0, 0, 1], [0, s, 0, c]],
                // The bone the map feeds forearm.twist.L from, with its own track.
                lowerarm_twist_02_l: [[0, 0, 0, 1], [0, s, 0, c]],
                // A second spine bone folded for its weight, turning.
                spine_02: [[0, 0, 0, 1], [0, 0, s, c]],
            },
        })
        const before = engine.posed(id, "talk", 1 / 30)!.positions
        const result = conformToTemplate(id, MAP)
        if (!result.ok) throw new Error(result.error)
        expect(result.report.clips.carried).toBe(1)
        expect(result.report.clips.lostFrom).toEqual([])
        expect(result.report.clips.twistTracks).toBe(1)
        // spine_02 and lowerarm_twist_01_l are kept for their motion.
        expect(result.report.kept.forMotion).toBe(2)
        const after = engine.posed(id, "talk", 1 / 30)!.positions
        let worst = 0
        for (let v = 0; v * 3 < before.length; v++) for (let k = 0; k < 3; k++) worst = Math.max(worst, Math.abs(before[v * 3 + k] - after[v * 3 + k]))
        console.log(`talk: every vertex off by ${(worst * 1000).toFixed(4)} mm at most; card ${(result.report.clips.skinDrift.worst * 1000).toFixed(4)} mm`)
        expect(worst < 1e-4).toBe(true)
        // The card's number is the skin's.
        expect(Math.abs(result.report.clips.skinDrift.worst - Math.hypot(0, worst)) < 2e-4).toBe(true)
        expect(result.report.clips.skinDrift.frames).toBe(2)
        expect(result.report.clips.skinDrift.vertices).toBe(before.length / 3)
        const lines = conformSummary(result.report)
        // The made face feeds jaw, nose and lip.upper from one side of a
        // ring: that fault is the map's, not the animation's.
        expect(lines.filter(l => l.startsWith("Fault") && !l.includes("is a centre joint fed from"))).toEqual([])
        expect(lines.some(l => l.startsWith("Animation kept: no shown vertex moves over 1 mm in 2 frames."))).toBe(true)
    })

    test("the skin drift names where the skin went wrong: a moving bone the map folds anyway shows on the card", () => {
        const { id } = makeBody()
        const engine = magerie.mesh!
        const s = Math.sin(0.3), c = Math.cos(0.3)
        engine.apply(id, { op: "clip", name: "bend", fps: 30, rotations: { upperarm_l: [[0, 0, 0, 1], [0, 0, s, c]] } })
        // The map puts upperarm_l's weight on the shoulder: the arm's tube
        // stays with the shoulder while the arm joints swing.
        const wrong: SkeletonMap = { ...MAP, joints: { ...MAP.joints, "arm.L": { at: "upperarm_l", weights: "clavicle_l" } } }
        const result = conformToTemplate(id, wrong)
        if (!result.ok) throw new Error(result.error)
        const d = result.report.clips.skinDrift
        expect(d.worst > 0.01).toBe(true)
        expect(d.joint).toBe("upperarm_l")
        expect(d.clip).toBe("bend")
        expect(d.frame).toBe(1)
        const fault = conformSummary(result.report).find(l => l.startsWith("Fault: the skin moves"))!
        expect(fault.includes("a vertex on upperarm_l") && fault.includes("in bend, frame 1")).toBe(true)
    })

    test("Pose Check before against after: the pose put on the old skeleton through the conform's map; an exact conform adds no fault, a wrong weight does, named by part", () => {
        const engine = magerie.mesh!
        const humanoid = listSkeletonTemplates().find(t => t.id === "humanoid")!
        const armsUp = humanoid.poses.find(p => p.name === "Arms up")!
        const conformed = (map: SkeletonMap) => {
            const { id } = makeBody()
            // A fault of the body's own: a hand vertex weighted to the spine,
            // pulled out of the hand when the arm goes up.
            const names = engine.info(id)!.skeleton!.map(j => j.name)
            const hand = engine.elements(id)!.verts.find(v => v.weights?.[0] && names[v.weights[0][0]] === "hand_l")!
            expect(engine.apply(id, { op: "weights", verts: [hand.id], weights: [["spine_01", 1]] })).toBeTruthy()
            const before = engine.create()!
            engine.load(before, engine.toBytes(id)!)
            const result = conformToTemplate(id, map)
            if (!result.ok) throw new Error(result.error)
            expect(result.report.from["arm.L"]).toBe("upperarm_l")
            return { id, before: { mesh: before, map: result.report.from } }
        }
        // Exact: the old skeleton in the same pose bends the skin the same,
        // so every fault now was one before.
        const exact = conformed(MAP)
        const same = engine.posePreview(exact.id, armsUp, { before: exact.before })!
        engine.release(same.mesh)
        console.log(`pose check exact: ${same.vertices} vertices at fault, ${same.added!.vertices} added, before ${same.before!.vertices}; parts ${JSON.stringify(same.parts)}`)
        expect(same.vertices > 0).toBe(true)
        expect(same.added!.vertices).toBe(0)
        expect(same.marks).toEqual([])
        expect(same.kept.length).toBe(same.vertices * 3)
        expect(same.before!.vertices).toBe(same.vertices)
        // Uncompared, every fault is red, none amber.
        const alone = engine.posePreview(exact.id, armsUp)!
        engine.release(alone.mesh)
        expect(alone.added).toBe(undefined)
        expect(alone.marks.length).toBe(same.vertices * 3)
        expect(alone.kept).toEqual([])
        // The forearm's weight on the spine: its tube stays while the arm
        // turns up, so the conform added faults there.
        const wrong = conformed({ ...MAP, joints: { ...MAP.joints, "forearm.L": { at: "lowerarm_l", weights: "spine_01" } } })
        const worse = engine.posePreview(wrong.id, armsUp, { before: wrong.before })!
        engine.release(worse.mesh)
        console.log(`pose check wrong: ${worse.vertices} at fault, added ${JSON.stringify(worse.added)}, parts ${JSON.stringify(worse.parts)}`)
        expect(worse.added!.vertices > 20).toBe(true)
        expect(worse.before!.vertices > 0).toBe(true)
        expect(worse.marks.length).toBe(worse.added!.vertices * 3)
        expect(worse.kept.length).toBe((worse.vertices - worse.added!.vertices) * 3)
        const byPart = worse.parts.reduce((n, p) => n + p.added!, 0)
        expect(byPart).toBe(worse.added!.vertices)
        expect(worse.parts.reduce((n, p) => n + p.vertices, 0)).toBe(worse.vertices)
        // The same answer from poseCheck, every pose.
        const all = engine.poseCheck(wrong.id, humanoid.poses, { before: wrong.before })!
        expect(all.poses.find(p => p.name === "Arms up")!.added).toEqual(worse.added)
        // The floor: past the line by more drops faults; far past, none.
        const floored = engine.posePreview(wrong.id, armsUp, { before: wrong.before, floor: 0.25 })!
        engine.release(floored.mesh)
        expect(floored.floor).toBe(0.25)
        expect(floored.vertices <= worse.vertices).toBe(true)
        const none = engine.posePreview(wrong.id, armsUp, { floor: 10 })!
        engine.release(none.mesh)
        expect(none.flipped + none.stretched + none.crushed).toBe(0)
        for (const id of [exact.id, exact.before.mesh, wrong.id, wrong.before.mesh]) engine.release(id)
    })

    test("a centre joint fed from one bone of a mirrored pair is a fault that names the pair and the map's fix (the woman's lip.upper from Head.18)", () => {
        const { id } = makeBody()
        const result = conformToTemplate(id, { ...MAP, joints: { ...MAP.joints, neck: "clavicle_l" } })
        if (!result.ok) throw new Error(result.error)
        const fit = result.report.fit
        // The made face's jaw, nose and lip.upper bones sit on a ring about
        // the head, each with a twin across it: the made map has the
        // woman's fault three times already.
        expect(fit.centreFromPairs).toBe(4)
        expect(fit.centreFromPair).toEqual([
            { joint: "neck", bone: "clavicle_l", twin: "clavicle_r" },
            { joint: "jaw", bone: "FACIAL_20_0", twin: "FACIAL_32_0" },
            { joint: "nose", bone: "FACIAL_25_0", twin: "FACIAL_27_0" },
            { joint: "lip.upper", bone: "FACIAL_30_0", twin: "FACIAL_22_0" },
        ])
        expect(conformSummary(result.report)[0]).toBe('Fault: neck is a centre joint fed from clavicle_l, one of a pair with clavicle_r, so it was put on the middle away from it (and 3 more). Map it { "between": ["clavicle_l", "clavicle_r"] }.')
        // The map's fix takes the fault away: neck between the clavicles,
        // and each face joint between its bone and its twin.
        const { id: fixed } = makeBody()
        const good = conformToTemplate(fixed, { ...MAP, joints: { ...MAP.joints, neck: { between: ["clavicle_l", "clavicle_r"] }, jaw: { between: ["FACIAL_20_0", "FACIAL_32_0"] }, nose: { between: ["FACIAL_25_0", "FACIAL_27_0"] }, "lip.upper": { between: ["FACIAL_30_0", "FACIAL_22_0"] } } })
        if (!good.ok) throw new Error(good.error)
        expect(good.report.fit.centreFromPairs).toBe(0)
        expect(good.report.fit.centreFromPair).toEqual([])
    })

    test("a twist bone with no turn in a clip keeps still there: its twist joint gets no share of the limb's twist (the man's thigh, 43.5 mm)", () => {
        const engine = magerie.mesh!
        const { id } = makeBody()
        // The thigh twists about its bone (down -Y) by 40 degrees; its twist
        // bone has only a translation track here, as the man's Leg1Twist3
        // has in Attack1H and Death.
        const h = 40 * Math.PI / 360
        engine.apply(id, {
            op: "clip", name: "death", fps: 30,
            rotations: { thigh_l: [[0, 0, 0, 1], [0, -Math.sin(h), 0, Math.cos(h)]] },
            translations: { thigh_twist_01_l: [[0, -0.13, 0], [0, -0.13, 0]] },
        })
        const result = conformToTemplate(id, MAP)
        if (!result.ok) throw new Error(result.error)
        const d = result.report.clips.skinDrift
        console.log(`still twist: skin drift ${(d.worst * 1000).toFixed(4)} mm on ${d.joint} in ${d.clip}`)
        expect(d.worst < SKIN_DRIFT).toBe(true)
    })

    test("a helper bone kept because it moves is no rest fault: its weight along its parent's bone is not 'far' (far rose 89 to 161 on the man)", () => {
        const engine = magerie.mesh!
        // A thigh helper weighting half of the whole thigh, as a real
        // body's leg twist bones do; it moves in one body's clip and not in
        // the other's.
        const conformed = (moving: boolean) => {
            const { id } = makeBody()
            const names = engine.info(id)!.skeleton!.map(j => j.name)
            const thigh = engine.elements(id)!.verts.filter(v => v.weights?.[0] && names[v.weights[0][0]] === "thigh_l").map(v => v.id)
            expect(thigh.length > 20).toBe(true)
            expect(engine.apply(id, { op: "weights", verts: thigh, weights: [["thigh_l", 0.5], ["thigh_twist_02_l", 0.5]] })).toBeTruthy()
            const s = Math.sin(0.2), c = Math.cos(0.2)
            engine.apply(id, { op: "clip", name: "leg", fps: 30, rotations: { thigh_twist_02_l: [[0, 0, 0, 1], moving ? [0, s, 0, c] : [0, 0, 0, 1]] } })
            const result = conformToTemplate(id, MAP)
            if (!result.ok) throw new Error(result.error)
            return { id, kept: result.report.kept.forMotion, far: engine.poseCheck(id, [])!.rest.far }
        }
        const folded = conformed(false), kept = conformed(true)
        console.log(`rest far: helper folded ${folded.far} (kept ${folded.kept}), helper kept ${kept.far} (kept ${kept.kept})`)
        expect(folded.kept).toBe(0)
        expect(kept.kept).toBe(1)
        expect(kept.far <= folded.far).toBe(true)
    })

    test("Match the template's rest pose on a blended skin: refused while the body has clips, dropClips drops them; each limb bone points the template's way, the skin baked with it (hidden parts too), the blended rings measured, and Fists closes the thumb", () => {
        const engine = magerie.mesh!
        const humanoid = listSkeletonTemplates().find(t => t.id === "humanoid")!
        const fists = humanoid.poses.find(p => p.name === "Fists")!
        // A body with a clip on the arm, the hand, a finger and a twist bone,
        // and its left hand's faces in a hidden part.
        const body = () => {
            const { id } = makeBody(true)
            const q = (a: number): [number, number, number, number] => [Math.sin(a / 2), 0, 0, Math.cos(a / 2)]
            engine.apply(id, { op: "clip", name: "wave", fps: 30, rotations: { upperarm_l: [q(0), q(0.6)], lowerarm_l: [q(0), q(0.8)], hand_l: [q(0), q(-0.4)], index_01_l: [q(0), q(0.5)], upperarm_twist_01_l: [q(0), q(0.3)] } })
            const els = engine.elements(id)!
            const names = engine.info(id)!.skeleton!.map(j => j.name)
            const index = new Map(els.verts.map((v, i) => [v.id, i]))
            const hand = new Set(els.verts.map((v, i) => v.weights?.[0] && /^(hand|thumb|index|middle|ring|pinky).*_l$/.test(names[v.weights[0][0]]) ? i : -1).filter(i => i >= 0))
            const faces = els.faces.filter(f => f.verts.every(v => hand.has(index.get(v)!))).map(f => f.id)
            engine.apply(id, { op: "part", part: 1, faces })
            engine.apply(id, { op: "parts", set: [{ part: 1, name: "glove", visible: false }] })
            return { id, hand }
        }
        const plain = body(), matched = body()
        const restBefore = engine.elements(matched.id)!.verts.map(v => v.co)
        const namesBefore = engine.info(matched.id)!.skeleton!.map(j => j.name)
        const a = conformToTemplate(plain.id, MAP)
        if (!a.ok) throw new Error(a.error)
        expect(a.report.fit.matchRest.joints).toBe(0)
        expect(a.report.dropped.clips).toBe(0)
        // A clip keyed on the old rest cannot follow a blended skin into a
        // baked one (3.7 mm here, 9.6 and 23.6 on real bodies): refused,
        // the body untouched, until asked to drop it.
        const refused = conformToTemplate(matched.id, MAP, { matchRest: true })
        expect(refused.ok).toBe(false)
        if (!refused.ok) expect(refused.error).toContain("1 clip cannot follow it exactly. Pass dropClips: true")
        expect(engine.info(matched.id)!.skeleton!.map(j => j.name)).toEqual(namesBefore)
        expect(engine.elements(matched.id)!.verts.map(v => v.co)).toEqual(restBefore)
        const b = conformToTemplate(matched.id, MAP, { matchRest: true, dropClips: true })
        if (!b.ok) throw new Error(b.error)
        expect(b.report.dropped.clips).toBe(1)
        expect(b.report.clips.carried).toBe(0)
        expect(engine.info(matched.id)!.clips ?? []).toEqual([])
        const r = b.report.fit.matchRest
        console.log(`match rest: ${r.joints} joints, worst ${r.worstTurn.toFixed(1)} deg on ${r.joint}, stayed ${r.stayed}`)
        expect(r.joints > 20).toBe(true)
        expect(r.stayed).toBe(0)
        expect(conformSummary(b.report).some(l => l.startsWith("Rest pose matched to the template's:") && l.includes("1 clip dropped"))).toBe(true)
        // Each made tube's 28 vertices in skeleton order, 4 a ring.
        const tubeAt = new Map<string, number>()
        let next = 0
        for (const [name] of skeleton()) {
            if (name === "root" || name.startsWith("ik_") || name === "interaction") continue
            tubeAt.set(name, next)
            next += 28
        }
        const restAfter = engine.elements(matched.id)!.verts.map(v => v.co)
        const ring = (co: number[][], body: string, i: number) => [0, 1, 2].map(k => [0, 1, 2, 3].reduce((sum, c) => sum + co[tubeAt.get(body)! + i * 4 + c][k], 0) / 4)
        const ringArea = (co: number[][], body: string, i: number) => {
            const v = (c: number) => co[tubeAt.get(body)! + i * 4 + c]
            const p = [0, 1, 2].map(k => v(2)[k] - v(0)[k]), q = [0, 1, 2].map(k => v(3)[k] - v(1)[k])
            return Math.hypot(p[1] * q[2] - p[2] * q[1], p[2] * q[0] - p[0] * q[2], p[0] * q[1] - p[1] * q[0]) / 2
        }
        // Each turned bone points the template's way, the right the left's
        // mirror, and its tube's unblended rings run along it.
        const at = new Map(engine.info(matched.id)!.skeleton!.map(j => [j.name, j.at]))
        const tpl = new Map(humanoid.joints.map(j => [j.name, j.at]))
        const unit = (v: number[]) => v.map(c => c / Math.hypot(...v))
        const bodyOf = (t: string) => MAP.joints[t] as string
        for (const [j, aim] of [["arm.L", "forearm.L"], ["forearm.L", "hand.L"], ["hand.L", "middle1.L"], ["thumb1.L", "thumb2.L"], ["index2.L", "index3.L"], ["thigh.L", "shin.L"], ["foot.L", "toe.L"]]) {
            const got = unit([0, 1, 2].map(k => at.get(aim)![k] - at.get(j)![k]))
            const want = unit([0, 1, 2].map(k => tpl.get(aim)![k] - tpl.get(j)![k]))
            expect(Math.hypot(...got.map((c, k) => c - want[k])) < 1e-4).toBe(true)
            const right = (n: string) => at.get(n.replace(".L", ".R"))!
            const mirrored = unit([0, 1, 2].map(k => right(aim)[k] - right(j)[k]))
            expect(Math.hypot(mirrored[0] + got[0], mirrored[1] - got[1], mirrored[2] - got[2]) < 1e-4).toBe(true)
            // The hand's tube runs to the thumb, not along this bone.
            if (j === "hand.L") continue
            const off = [2, 3, 4, 5, 6].map(i => {
                const c = ring(restAfter, bodyOf(j), i).map((x, k) => x - at.get(j)![k])
                const along = c[0] * got[0] + c[1] * got[1] + c[2] * got[2]
                return Math.hypot(...c.map((x, k) => x - along * got[k]))
            })
            // Parallel: the fit sets the joint about a millimetre off the
            // made tube's line, so the rings keep one distance from it.
            expect(Math.max(...off) - Math.min(...off) < 1e-5).toBe(true)
        }
        // The skin moved with it, the hidden glove too.
        const moved = (i: number) => Math.hypot(...[0, 1, 2].map(k => restAfter[i][k] - restBefore[i][k])) > 1e-3
        expect([...matched.hand].every(moved)).toBe(true)
        // What the bake keeps of a linear-blend skin: a ring shared between
        // two bones turned unlike shrinks (measured here). Each blended
        // ring's area after over before, the worst and the shoulder's and
        // elbow's first rings.
        let worst = { ratio: 1, body: "", ring: 0 }
        for (const body of tubeAt.keys()) for (const i of [0, 1]) {
            const ratio = ringArea(restAfter, body, i) / ringArea(restBefore, body, i)
            if (ratio < worst.ratio) worst = { ratio, body, ring: i }
        }
        const ratioOf = (body: string) => ringArea(restAfter, body, 0) / ringArea(restBefore, body, 0)
        console.log(`match rest blended rings: worst area ${worst.ratio.toFixed(3)} (${worst.body} ring ${worst.ring}); shoulder ${ratioOf("upperarm_l").toFixed(3)}, elbow ${ratioOf("lowerarm_l").toFixed(3)}, wrist ${ratioOf("hand_l").toFixed(3)}, thumb ${ratioOf("thumb_01_l").toFixed(3)}, knee ${ratioOf("calf_l").toFixed(3)}`)
        // Two bones turned by t, half and half: the ring narrows to about
        // cos(t / 2) across the bend (0.927 at the thumb's 44 degrees).
        expect(worst.ratio > 0.9).toBe(true)
        expect(ratioOf("upperarm_l") > 0.99 && ratioOf("lowerarm_l") > 0.99).toBe(true)
        // Fists, measured as: thumb3's place from the mean of
        // index2/3 and middle2/3, in hand lengths (middle1 from hand). A
        // joint's posed place is its parent tube's last ring (unblended).
        const parentBody = new Map(skeleton().map(([n, p]) => [n, p]))
        const thumbMiss = (id: string) => {
            const preview = engine.posePreview(id, fists, { hidden: true })!
            const posed = engine.elements(preview.mesh)!.verts.map(v => v.co)
            engine.release(preview.mesh)
            const placeOf = (t: string) => ring(posed, parentBody.get(bodyOf(t))!, 6)
            const over = [0, 1, 2].map(k => ["index2.L", "index3.L", "middle2.L", "middle3.L"].reduce((sum, n) => sum + placeOf(n)[k], 0) / 4)
            const joints = new Map(engine.info(id)!.skeleton!.map(j => [j.name, j.at]))
            const hand = Math.hypot(...[0, 1, 2].map(k => joints.get("middle1.L")![k] - joints.get("hand.L")![k]))
            return Math.hypot(...[0, 1, 2].map(k => placeOf("thumb3.L")[k] - over[k])) / hand
        }
        const missPlain = thumbMiss(plain.id), missMatched = thumbMiss(matched.id)
        console.log(`match rest fists: thumb3 from the fingers, in hand lengths: as conformed ${missPlain.toFixed(3)}, rest matched ${missMatched.toFixed(3)}`)
        expect(missMatched < missPlain).toBe(true)
    })

    test("Pose Check noise: the rest check reads shown parts only; blending with a joint two steps away is no 'far'; a sliver edge is not measured", () => {
        const engine = magerie.mesh!
        const { id } = makeBody()
        const result = conformToTemplate(id, MAP)
        if (!result.ok) throw new Error(result.error)
        const names = engine.info(id)!.skeleton!.map(j => j.name)
        for (const n of ["hand.L", "forearm.L", "shoulder.L", "thigh.R", "thigh.L"]) expect(names.includes(n)).toBe(true)
        const els = engine.elements(id)!
        const arrays = engine.arrays(id)!
        const heaviest = (i: number) => names[arrays.joints![i * 4]]
        const rows = (name: string) => [...arrays.ids].map((vid, i) => ({ vid, i })).filter(r => heaviest(r.i) === name)
        expect(engine.poseCheck(id, [])!.rest.far).toBe(0)
        // A forearm vertex sharing a fifth with the shoulder (two steps up)
        // is a skin blending as skins do; a fifth on the other thigh is not.
        const [nearRow, farRow] = rows("forearm.L")
        engine.apply(id, { op: "weights", verts: [nearRow.vid], weights: [[["forearm.L", 0.8], ["shoulder.L", 0.2]]] })
        engine.apply(id, { op: "weights", verts: [farRow.vid], weights: [[["forearm.L", 0.8], ["thigh.L", 0.2]]] })
        const blended = engine.poseCheck(id, [])!.rest
        expect(`${blended.far} ${blended.sample.includes(farRow.i)} ${blended.sample.includes(nearRow.i)}`).toBe("1 true false")
        // Stray weights on the left hand, then the hand hidden in a part:
        // shown only, the rest check does not count them; hidden: true does.
        const hand = rows("hand.L").slice(0, 4)
        engine.apply(id, { op: "weights", verts: hand.map(r => r.vid), weights: hand.map(() => [["thigh.R", 0.6], ["hand.L", 0.4]] as MeshWeights) })
        const stray = engine.poseCheck(id, [])!.rest
        expect(`${stray.crossSide} ${stray.far}`).toBe("4 5")
        const handIds = new Set(rows("hand.L").map(r => r.vid))
        engine.apply(id, { op: "part", part: 1, faces: els.faces.filter(f => f.verts.every(v => handIds.has(v))).map(f => f.id) })
        engine.apply(id, { op: "parts", set: [{ part: 1, name: "glove", visible: false }] })
        const shownOnly = engine.poseCheck(id, [])!.rest
        expect(`${shownOnly.crossSide} ${shownOnly.far}`).toBe("0 1")
        const all = engine.poseCheck(id, [], { hidden: true })!.rest
        expect(`${all.crossSide} ${all.far}`).toBe("4 5")
        // A sliver: two vertices a fifth of a millimetre apart across a
        // bending joint stretch hundreds of times over; 4 cm apart they are
        // a real stretch.
        const strip = (gap: number) => {
            const s = engine.create()!
            const run = (op: MeshOp) => { if (!engine.apply(s, op)) throw new Error(engine.lastError()) }
            run({ op: "skeleton", joints: [{ name: "upper", at: [0, 2, 0] }, { name: "lower", parent: "upper", at: [0, 1, 0] }, { name: "tip", parent: "lower", at: [0, 0, 0] }] })
            run({ op: "build", verts: [[0.1, 1.2, 0], [0.1, 1 + gap / 2, 0], [0.1, 1 - gap / 2, 0], [0.1, 0.8, 0]], faces: [[0, 1, 2], [2, 3, 0]], weights: [[["upper", 1]], [["upper", 1]], [["lower", 1]], [["lower", 1]]] })
            const bend = engine.poseCheck(s, [{ name: "bend", turns: { lower: [0, 0, 90] } }])!.poses[0]
            engine.release(s)
            return bend
        }
        const sliver = strip(0.0002), edge = strip(0.04)
        console.log(`pose check strip: sliver stretched ${sliver.stretched} worst ${sliver.worstStretch.toFixed(2)}; 4 cm stretched ${edge.stretched} worst ${edge.worstStretch.toFixed(2)}`)
        expect(sliver.stretched).toBe(0)
        expect(edge.stretched).toBe(1)
    })

    test("Pose Check counts shown parts only unless asked: a hidden part's faults are not counted, hidden: true counts them", () => {
        const engine = magerie.mesh!
        const { id } = makeBody()
        const result = conformToTemplate(id, { ...MAP, joints: { ...MAP.joints, "forearm.L": { at: "lowerarm_l", weights: "spine_01" } } })
        if (!result.ok) throw new Error(result.error)
        const armsUp = listSkeletonTemplates().find(t => t.id === "humanoid")!.poses.find(p => p.name === "Arms up")!
        const shown = engine.posePreview(id, armsUp)!
        engine.release(shown.mesh)
        expect(shown.hidden).toBe(false)
        expect(shown.vertices > 20).toBe(true)
        // Every face touching one of the first vertices at fault goes in
        // part 1, hidden.
        const bad = new Set(shown.sample)
        const els = engine.elements(id)!
        const index = new Map(els.verts.map((v, i) => [v.id, i]))
        const faces = els.faces.filter(f => f.verts.some(v => bad.has(index.get(v)!))).map(f => f.id)
        expect(faces.length > 0).toBe(true)
        engine.apply(id, { op: "part", part: 1, faces })
        engine.apply(id, { op: "parts", set: [{ part: 1, name: "sleeve", visible: false }] })
        const hiddenOut = engine.posePreview(id, armsUp)!
        engine.release(hiddenOut.mesh)
        const counted = engine.posePreview(id, armsUp, { hidden: true })!
        engine.release(counted.mesh)
        console.log(`pose check hidden: shown ${shown.vertices}, with sleeve hidden ${hiddenOut.vertices}, hidden counted ${counted.vertices}; ${JSON.stringify(counted.parts)}`)
        expect(hiddenOut.vertices < shown.vertices).toBe(true)
        expect(hiddenOut.parts.some(p => p.name === "sleeve")).toBe(false)
        expect(counted.hidden).toBe(true)
        expect(counted.vertices).toBe(shown.vertices)
        expect(counted.parts.some(p => p.name === "sleeve")).toBe(true)
    })

    test("root motion and the turns of a folded in-between joint reach the joints below: hands, feet and head land where they did; a lost move is a fault", () => {
        const { id } = makeBody()
        const engine = magerie.mesh!
        type Q = [number, number, number, number]
        const turn = (x: number, y: number, z: number, deg: number): Q => {
            const h = deg * Math.PI / 360, n = Math.hypot(x, y, z)
            return [x / n * Math.sin(h), y / n * Math.sin(h), z / n * Math.sin(h), Math.cos(h)]
        }
        const still: Q = [0, 0, 0, 1]
        engine.apply(id, {
            op: "clip", name: "walk", fps: 30,
            rotations: {
                // The root walks and turns; the map below gives it no heir.
                root: [still, turn(0, 1, 0, 20), turn(0, 1, 0, 40)],
                // spine_02 folds into spine for its weight: its turn must
                // still carry the chest, arms and head.
                spine_02: [still, turn(0, 0, 1, 15), turn(1, 0, 0, 25)],
                upperarm_l: [still, turn(0, 0, 1, 30), turn(0, 0, 1, 50)],
                lowerarm_twist_01_l: [still, turn(0, 1, 0, 30), turn(0, 1, 0, 30)],
            },
            translations: {
                root: [[0, 0, 0], [0, 0, 0.3], [0.1, -0.2, 0.6]],
                // A helper nothing new stands on: its move is lost.
                ik_hand_gun: [[0.3, 1.2, 0.2], [0.35, 1.2, 0.2], [0.4, 1.2, 0.2]],
            },
        })
        const poses = [1, 2].map(f => engine.posed(id, "walk", f / 30)!.positions)
        const noRoot: SkeletonMap = { ...MAP, joints: Object.fromEntries(Object.entries(MAP.joints).filter(([k]) => k !== "root")) }
        const result = conformToTemplate(id, noRoot)
        if (!result.ok) throw new Error(result.error)
        // Every vertex of the hands, feet and head, both frames.
        const tubes = skeleton().filter(([n]) => !(n === "root" || n.startsWith("ik_") || n === "interaction")).map(([n]) => n)
        const ends = ["hand_l", "hand_r", "foot_l", "foot_r", "head"].map(n => 28 * tubes.indexOf(n))
        let worst = 0
        for (const [f, before] of poses.entries()) {
            const after = engine.posed(id, "walk", (f + 1) / 30)!.positions
            for (const t of ends) for (let v = t; v < t + 28; v++) for (let k = 0; k < 3; k++) worst = Math.max(worst, Math.abs(before[v * 3 + k] - after[v * 3 + k]))
        }
        console.log(`walk: hands, feet and head off by ${(worst * 1000).toFixed(4)} mm at most`)
        expect(worst < 1e-4).toBe(true)
        const clips = result.report.clips
        expect(clips.composedFrom.includes("root")).toBe(true)
        // spine_02 and the forearm's twist bone carry weight and move: kept
        // as joints of their own, so their skin follows too.
        expect(result.report.kept.forMotion).toBe(2)
        expect(clips.composedFrom.includes("spine_02")).toBe(false)
        expect(clips.lostFrom).toEqual(["ik_hand_gun"])
        expect(clips.lostTranslations).toBe(1)
        expect(clips.skinDrift.worst < 1e-4 && clips.skinDrift.worst < SKIN_DRIFT).toBe(true)
        console.log(`walk: skin drift ${(clips.skinDrift.worst * 1000).toFixed(4)} mm over ${clips.skinDrift.frames} frames`)
        expect(clips.drift.worst < CLIP_DRIFT).toBe(true)
        console.log(`walk: drift check ${(clips.drift.worst * 1000).toFixed(4)} mm`)
        const lines = conformSummary(result.report)
        expect(lines[0].startsWith("Fault: 1 joint moved in the clips and reached no new joint")).toBe(true)
        expect(lines.some(l => l.startsWith("Fault: clips drift"))).toBe(false)
    })

    test("symmetric means exact about the skin's plane: a skeleton exported half a millimetre off its mirrored skin comes out exact, kept joints and the side rule's names too", () => {
        const engine = magerie.mesh!
        const id = engine.create()!
        // This body's face is not mirrored, so it goes: the skin mirrors.
        const joints = skeleton().filter(([n]) => !n.startsWith("FACIAL"))
        // The joints half a millimetre to the left of the skin, one kept
        // cloth joint (no side in its name: paired by place) a millimetre
        // higher than its twin.
        const off: J[] = joints.map(([n, p, a]) => [n, p, [a[0] + 0.0005, a[1] + (n === "cloth_a_02" ? 0.001 : 0), a[2]]])
        const ops = bodyOps(joints)
        ops[0] = bodyOps(off)[0]
        for (const op of ops) if (!engine.apply(id, op)) throw new Error(engine.lastError())
        const result = conformToTemplate(id, MAP)
        if (!result.ok) throw new Error(result.error)
        const fit = result.report.fit
        expect(fit.plane).toBe("mesh")
        expect(fit.middle).toBe(0)
        const made = engine.info(id)!.skeleton!
        // Each joint near the plane is on it; each with a joint near its
        // mirror has one exactly there.
        let worst = 0, pairs = 0
        for (const j of made) {
            if (Math.abs(j.at[0]) < 0.002) {
                worst = Math.max(worst, Math.abs(j.at[0]))
                continue
            }
            const near = made.map(k => Math.hypot(k.at[0] + j.at[0], k.at[1] - j.at[1], k.at[2] - j.at[2])).reduce((m, d) => Math.min(m, d), Infinity)
            if (near < 0.003) {
                worst = Math.max(worst, near)
                ++pairs
            }
        }
        console.log(`symmetric: ${pairs} paired joints, ${fit.snapped} snapped (farthest ${(fit.worstSnap * 1000).toFixed(2)} mm), worst left ${worst}`)
        expect(worst).toBe(0)
        expect(fit.snapped > 0).toBe(true)
        const a = made.find(j => j.name === "cloth_a_02")!.at, b = made.find(j => j.name === "cloth_b_02")!.at
        expect([a[0], a[1], a[2]]).toEqual([-b[0], b[1], b[2]])
        // Sides by the one rule (MeshSides.h), names the old rule missed.
        const named = engine.create()!
        engine.apply(named, { op: "skeleton", joints: [
            { name: "Head", at: [0, 1.6, 0] }, { name: "EXP_L1_Brow", parent: "Head", at: [0.03, 1.7, 0.08] },
            { name: "EXP_R1_Brow", parent: "Head", at: [-0.03, 1.7, 0.08] }, { name: "ThighL", parent: "Head", at: [0.1, 0.9, 0] },
        ] })
        expect(engine.info(named)!.skeleton!.map(j => j.side)).toEqual(["centre", "left", "right", "left"])
    })

    test("the raw conformSkeleton op carries its template in the skeleton, as the editor's Conform does, so Pose Check finds it", () => {
        const engine = magerie.mesh!
        const id = engine.create()!
        for (const op of bodyOps(skeleton())) if (!engine.apply(id, op)) throw new Error(engine.lastError())
        const humanoid = listSkeletonTemplates().find(t => t.id === "humanoid")!
        const out = engine.apply(id, { op: "conformSkeleton", template: { name: humanoid.name, joints: humanoid.joints, orient: humanoid.orient, rotateOrder: humanoid.rotateOrder }, map: { prefix: MAP.prefix, joints: MAP.joints, ...(MAP.keep ? { keep: MAP.keep } : {}) } })
        expect(out?.conform).toBeTruthy()
        const carried = embeddedTemplate(id)!
        expect(carried.name).toBe("Humanoid")
        expect(carried.id).toBe("Humanoid")
        expect(carried.joints.length).toBe(humanoid.joints.length)
        expect(carried.poses?.length ?? 0).toBe(0)
        // A settings the caller gives wins (the editor's, empty for a shipped template).
        const given = engine.create()!
        for (const op of bodyOps(skeleton())) engine.apply(given, op)
        engine.apply(given, { op: "conformSkeleton", template: { name: humanoid.name, joints: humanoid.joints }, map: { prefix: MAP.prefix, joints: MAP.joints }, settings: "" })
        expect(embeddedTemplate(given)).toBe(undefined)
    })

    test("symmetric reads the shown skin: one-sided gear hidden in a part does not stop the plane, and the card says which plane and why", () => {
        const engine = magerie.mesh!
        const id = engine.create()!
        // The face (and the head's tube, which aims at its first face bone)
        // is not mirrored: hidden, as one-sided gear would be.
        const joints = skeleton()
        const off: J[] = joints.map(([n, p, a]) => [n, p, [a[0] + 0.0005, a[1], a[2]]])
        const ops = bodyOps(joints)
        ops[0] = bodyOps(off)[0]
        for (const op of ops) if (!engine.apply(id, op)) throw new Error(engine.lastError())
        const els = engine.elements(id)!
        const names = engine.info(id)!.skeleton!.map(j => j.name)
        const faceVerts = new Set(els.verts.filter(v => (v.weights ?? []).some(([j]) => names[j]?.startsWith("FACIAL") || names[j] === "head")).map(v => v.id))
        const faceFaces = els.faces.filter(f => f.verts.every(v => faceVerts.has(v))).map(f => f.id)
        expect(faceFaces.length > 100).toBe(true)
        expect(engine.apply(id, { op: "part", part: 1, faces: faceFaces })).toBeTruthy()
        // Shown, the face keeps the skin from mirroring.
        const shownCopy = engine.create()!
        engine.load(shownCopy, engine.toBytes(id)!)
        const shown = conformToTemplate(shownCopy, MAP)
        if (!shown.ok) throw new Error(shown.error)
        expect(shown.report.fit.plane).toBe("joints")
        // Still made symmetric, about the joints' own middle: this face's
        // bones are off true, so the middle moves off the skin's and a
        // mapped centre joint is pulled onto it, far from its bone. The card
        // says where the middle is and which joint moved most (the woman's
        // lip.upper, 6.8 mm).
        const shownLines = conformSummary(shown.report)
        console.log(`shown gear: ${shownLines.join(" | ")}`)
        const pulled = shown.report.fit.restMove
        expect(shownLines.includes(`Skin not mirrored (6561 of 6748 shown vertices, 99% needed): made symmetric about the joints' middle, x = ${(shown.report.fit.middle * 1000).toFixed(2)} mm.`)).toBe(true)
        expect(pulled.why).toBe("middle")
        expect(pulled.worst > 0.01).toBe(true)
        expect(shownLines.includes(`Moved at rest to be symmetric: ${pulled.moved} mapped joints, up to ${(pulled.worst * 1000).toFixed(1)} mm (${pulled.joint}, put on the middle).`)).toBe(true)
        // Hidden, it does not count.
        expect(engine.apply(id, { op: "parts", set: [{ part: 1, name: "gear", visible: false }] })).toBeTruthy()
        const result = conformToTemplate(id, MAP)
        if (!result.ok) throw new Error(result.error)
        const fit = result.report.fit
        console.log(`hidden gear: ${fit.mirrored} of ${fit.shown} shown mirror (shown: ${shown.report.fit.mirrored} of ${shown.report.fit.shown}); ${faceVerts.size} face vertices, ${els.verts.length} in all`)
        expect(fit.plane).toBe("mesh")
        expect(fit.mirrored).toBe(fit.shown)
        expect(fit.shown).toBe(els.verts.length - faceVerts.size)
        const lines = conformSummary(result.report)
        expect(lines.includes(`Made symmetric about the middle: ${fit.mirrored} of ${fit.shown} shown vertices mirror there.`)).toBe(true)
        // The skin's middle: every mapped joint moved the half millimetre to
        // it (the jaw, its face bone off true, further), and the card says so.
        const move = fit.restMove
        console.log(`hidden gear: rest move ${(move.worst * 1000).toFixed(3)} mm on ${move.joint} (${move.why}), ${move.moved} of ${fit.mapped} moved`)
        expect(move.moved).toBe(fit.mapped)
        expect(lines.includes(`Moved at rest to be symmetric: ${move.moved} mapped joints, up to ${(move.worst * 1000).toFixed(1)} mm (${move.joint}, put on the middle).`)).toBe(true)
    })

    test("a map entry may take several body bones' weight; a joint the map feeds that took none is a fault on the card", () => {
        // eye.L sits at a bone that carries no skin (an IK helper here, a
        // face's empty eye bone in a real body): fed, and empty.
        const { id: a } = makeBody()
        const empty = conformToTemplate(a, { ...MAP, joints: { ...MAP.joints, "eye.L": "ik_hand_gun", "eye.R": null } })
        if (!empty.ok) throw new Error(empty.error)
        expect(empty.report.weights.emptyFed).toEqual(["eye.L"])
        expect(conformSummary(empty.report)[0]).toBe("Fault: 1 joint fed from the body took no weight, so turning it moves nothing (eye.L).")
        // The skin around it was weighted to two face bones: a list sends
        // both to eye.L, the first leading.
        const { id: b } = makeBody()
        const both = conformToTemplate(b, { ...MAP, joints: { ...MAP.joints, "eye.L": { at: "FACIAL_10_0", weights: ["FACIAL_10_0", "FACIAL_11_0"] }, "eye.R": null } })
        if (!both.ok) throw new Error(both.error)
        expect(both.report.weights.emptyFed.includes("eye.L")).toBe(false)
        const names = magerie.mesh!.info(b)!.skeleton!.map(j => j.name)
        const arrays = magerie.mesh!.arrays(b)!
        let onEye = 0
        for (let r = 0; r * 4 < arrays.joints!.length; r++) if (names[arrays.joints![r * 4]] === "eye.L" && arrays.weights![r * 4] > 0.99) ++onEye
        // Two face tubes, 28 vertices each.
        expect(onEye).toBe(56)
        expect(names.includes("FACIAL_11_0")).toBe(false)
    })

    test("Pose Check skips a pose that turns a joint the skeleton lacks, with a note; the rest check and the other poses still answer", () => {
        const { id } = makeBody()
        const template = listSkeletonTemplates().find(t => t.id === "humanoid")!
        // The body's own skeleton, before a conform: every pose that turns a
        // joint it lacks skipped (all but the head's own, its neck and head
        // named as the Humanoid's), the rest figures there.
        const own = new Set(magerie.mesh!.info(id)!.skeleton!.map(j => j.name))
        const runs = template.poses.filter(p => Object.keys(p.turns).every(j => own.has(j))).map(p => p.name)
        expect(runs.length < template.poses.length).toBe(true)
        const before = magerie.mesh!.poseCheck(id, template.poses)!
        expect(before.poses.map(p => p.name)).toEqual(runs)
        expect(before.skipped.map(p => p.name)).toEqual(template.poses.map(p => p.name).filter(n => !runs.includes(n)))
        expect(before.rest.unweighted).toBe(0)
        const result = conformToTemplate(id, MAP)
        if (!result.ok) throw new Error(result.error)
        const read = magerie.mesh!.poseCheck(id, [...template.poses, { name: "Wings", turns: { "wing.L": [0, 0, 30], "arm.L": [0, 0, 10] } }])!
        expect(read.poses.length).toBe(template.poses.length)
        expect(read.skipped).toEqual([{ name: "Wings", missing: ["wing.L"], missingCount: 1 }])
        // A turn that is no [x, y, z] still refuses the read.
        expect(magerie.mesh!.poseCheck(id, [{ name: "Bad", turns: { "arm.L": [1, 2] as unknown as [number, number, number] } }])).toBe(null)
    })

    test("Pose Check on the conformed body: every stock pose runs, Open jaw moves the jaw's skin and the face chains under it", () => {
        const { id } = makeBody()
        const result = conformToTemplate(id, MAP)
        if (!result.ok) throw new Error(result.error)
        const template = listSkeletonTemplates().find(t => t.id === "humanoid")!
        expect(template.poses.map(p => p.name).filter(n => n === "Blink" || n === "Open jaw")).toEqual(["Blink", "Open jaw"])
        const names = magerie.mesh!.info(id)!.skeleton!.map(j => j.name)
        const rest = magerie.mesh!.arrays(id)!
        // Rows on the jaw (fed from FACIAL_20_0) and on the chain kept under it.
        const onJaw = (r: number) => ["jaw", "FACIAL_20_1", "FACIAL_20_2"].includes(names[rest.joints![r * 4]])
        const started = Date.now()
        for (const pose of template.poses) {
            const preview = magerie.mesh!.posePreview(id, pose)
            if (!preview) throw new Error(magerie.mesh!.lastError())
            if (pose.name === "Open jaw") {
                const posed = magerie.mesh!.arrays(preview.mesh)!.positions
                let moved = 0, still = 0
                for (let r = 0; r * 3 < posed.length; r++) {
                    const d = Math.hypot(...[0, 1, 2].map(k => posed[r * 3 + k] - rest.positions[r * 3 + k]))
                    if (onJaw(r) && d > 1e-3) ++moved
                    if (!onJaw(r) && d > 1e-6) ++still
                }
                expect(moved).toBe(3 * 28)
                expect(still).toBe(0)
            }
            magerie.mesh!.release(preview.mesh)
        }
        const took = Date.now() - started
        console.log(`8 pose previews on the conformed body: ${took} ms`)
        expect(took < 2000).toBe(true)
    })
})
