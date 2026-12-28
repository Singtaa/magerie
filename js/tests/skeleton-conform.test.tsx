// From a body's own skeleton to the standard humanoid (src/core/mesh/
// retarget): the template's frames, the fit by a name map (symmetric, the
// unmapped joints by proportion), the weights moved across (split, merged,
// handed to an ancestor, normalised, the losses counted), one undo step, and
// the pose check that reads weight faults by number. Every body here is
// made in the test, with a made-up game's joint names; every mesh is freed.

import { describe, test, expect, afterEach, beforeEach } from "./framework"
import { checkEveryOpRoundTrips } from "./mesh-round-trip"
import type { MeshJointInfo, MeshOp, MeshOpOutcome, MeshWeights } from "../src/magerie"
import { checkPoses, conformToTemplate, listSkeletonMaps, listSkeletonTemplates, parseSkeletonMap } from "../src/mesh"
import type { SkeletonMap, SkeletonTemplate } from "../src/mesh"

type V = [number, number, number]
type Q = [number, number, number, number]

const made: string[] = []

function humanoid(): SkeletonTemplate {
    const t = listSkeletonTemplates().find((k) => k.id === "humanoid")
    if (!t) throw new Error(`no humanoid template: ${listSkeletonTemplates().map((k) => k.id).join(" ")}`)
    return t
}

function run(id: string, op: MeshOp): MeshOpOutcome {
    const out = magerie.mesh!.apply(id, op)
    if (out === null) throw new Error(magerie.mesh!.lastError())
    return out
}

function joints(id: string): MeshJointInfo[] {
    return magerie.mesh!.info(id)!.skeleton ?? []
}

function joint(id: string, name: string): MeshJointInfo {
    const j = joints(id).find((k) => k.name === name)
    if (!j) throw new Error(`no joint ${name}: ${joints(id).map((k) => k.name).join(" ")}`)
    return j
}

const sub = (a: V, b: V): V => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
const len = (a: V) => Math.hypot(a[0], a[1], a[2])
const near = (a: V, b: V, eps = 1e-4) => len(sub(a, b)) < eps

function rotate(q: Q, v: V): V {
    const [x, y, z, w] = q
    const t: V = [2 * (y * v[2] - z * v[1]), 2 * (z * v[0] - x * v[2]), 2 * (x * v[1] - y * v[0])]
    return [v[0] + w * t[0] + (y * t[2] - z * t[1]), v[1] + w * t[1] + (z * t[0] - x * t[2]), v[2] + w * t[2] + (x * t[1] - y * t[0])]
}

function mul(a: Q, b: Q): Q {
    return [
        a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
        a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
        a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
        a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
    ]
}

/** A pose's turn of one joint in world axes: degrees about its orient's X, then Y, then Z. */
function worldTurn(j: MeshJointInfo, deg: V): Q {
    let local: Q = [0, 0, 0, 1]
    for (let k = 0; k < 3; k++) {
        const h = (deg[k] * Math.PI) / 360
        const step: Q = [0, 0, 0, Math.cos(h)]
        step[k] = Math.sin(h)
        local = mul(step, local)
    }
    const o = j.orient as Q
    return mul(mul(o, local), [-o[0], -o[1], -o[2], o[3]])
}

// A made-up game's skeleton: no collarbones, two spine joints, one finger
// joint a hand, a forearm twist joint, end joints; the right side a little
// off the left's mirror.
const GAME: Array<{ name: string; parent?: string; at: V }> = [
    { name: "Bip_Root", at: [0, 0, 0] },
    { name: "Bip_Pelvis", parent: "Bip_Root", at: [0, 0.95, 0] },
    { name: "Bip_Spine1", parent: "Bip_Pelvis", at: [0, 1.1, 0] },
    { name: "Bip_Spine2", parent: "Bip_Spine1", at: [0, 1.3, 0] },
    { name: "Bip_Neck", parent: "Bip_Spine2", at: [0, 1.52, 0] },
    { name: "Bip_Head", parent: "Bip_Neck", at: [0, 1.6, 0] },
    { name: "Bip_HeadEnd", parent: "Bip_Head", at: [0, 1.8, 0] },
]
for (const [side, sx, off] of [["L", 1, 0], ["R", -1, 0.006]] as const) {
    const n = (s: string) => `Bip_${side}_${s}`
    GAME.push(
        { name: n("UpperArm"), parent: "Bip_Spine2", at: [sx * 0.2, 1.45, 0] },
        { name: n("Forearm"), parent: n("UpperArm"), at: [sx * (0.27 + off), 1.15, 0] },
        { name: n("ForearmTwist"), parent: n("Forearm"), at: [sx * (0.3 + off), 1.02, 0] },
        { name: n("Hand"), parent: n("Forearm"), at: [sx * (0.33 + off), 0.88, 0] },
        { name: n("Fingers"), parent: n("Hand"), at: [sx * (0.345 + off), 0.8, 0] },
        { name: n("FingersEnd"), parent: n("Fingers"), at: [sx * (0.355 + off), 0.72, 0] },
        { name: n("Thigh"), parent: "Bip_Pelvis", at: [sx * 0.1, 0.92, 0] },
        { name: n("Calf"), parent: n("Thigh"), at: [sx * 0.105, 0.5, 0.01] },
        { name: n("Foot"), parent: n("Calf"), at: [sx * 0.11, 0.08, 0] },
        { name: n("Toe"), parent: n("Foot"), at: [sx * 0.11, 0.02, 0.17] },
    )
}

// The game's map, as a private map file would hold it: left joints only,
// the right taken by swapping each name's side.
const MAP: SkeletonMap = {
    id: "game", name: "Game", description: "", template: "humanoid", prefix: "Bip_",
    joints: {
        root: "Root", pelvis: "Pelvis", spine: "Spine1", chest: "Spine2", neck: "Neck", head: "Head",
        "shoulder.L": { between: ["Spine2", "L_UpperArm"], t: 0.3, weights: "L_UpperArm" },
        "arm.L": "L_UpperArm", "forearm.L": "L_Forearm", "hand.L": "L_Hand",
        "middle1.L": "L_Fingers", "index1.L": { weights: "L_Fingers" }, "ring1.L": { weights: "L_Fingers" }, "pinky1.L": { weights: "L_Fingers" },
        "thigh.L": "L_Thigh", "shin.L": "L_Calf", "foot.L": "L_Foot", "toe.L": "L_Toe",
        "eye.L": "L_Eye",
    },
}

/** Each bone of the game skeleton as a tube of square rings, the rings
 *  weighted to the bone's joint, blended with the next bone's near the
 *  joint between them (straight-line skinning, as an export would carry). */
function gameBody(extra: Array<{ name: string; parent: string; at: V }> = []): string {
    const id = magerie.mesh!.create()!
    made.push(id)
    // Extra joints carry no weight: no tube is made for them.
    run(id, { op: "skeleton", joints: [...GAME, ...extra].map((j) => ({ name: j.name, parent: j.parent ?? null, at: j.at })) })
    const at = new Map(GAME.map((j) => [j.name, j.at]))
    const child = new Map<string, string>()
    for (const j of GAME) if (j.parent && !child.has(j.parent) && !j.name.includes("Twist")) child.set(j.parent, j.name)
    const verts: V[] = []
    const faces: number[][] = []
    const weights: MeshWeights[] = []
    const tube = (from: string, to: string, r: number, rings: number) => {
        const a = at.get(from)!, b = at.get(to)!
        const d = sub(b, a)
        const l = len(d)
        // Two directions across the bone.
        const u: V = Math.abs(d[1]) / l > 0.7 ? [1, 0, 0] : [0, 1, 0]
        const c1: V = [d[1] * u[2] - d[2] * u[1], d[2] * u[0] - d[0] * u[2], d[0] * u[1] - d[1] * u[0]]
        const n1 = len(c1)
        const e1: V = [c1[0] / n1, c1[1] / n1, c1[2] / n1]
        const c2: V = [d[1] * e1[2] - d[2] * e1[1], d[2] * e1[0] - d[0] * e1[2], d[0] * e1[1] - d[1] * e1[0]]
        const n2 = len(c2)
        const e2: V = [c2[0] / n2, c2[1] / n2, c2[2] / n2]
        const first = verts.length
        for (let i = 0; i <= rings; i++) {
            const t = i / rings
            const p: V = [a[0] + d[0] * t, a[1] + d[1] * t, a[2] + d[2] * t]
            for (const [s1, s2] of [[1, 1], [1, -1], [-1, -1], [-1, 1]]) {
                verts.push([p[0] + r * (s1 * e1[0] + s2 * e2[0]), p[1] + r * (s1 * e1[1] + s2 * e2[1]), p[2] + r * (s1 * e1[2] + s2 * e2[2])])
                // Near the far end the next bone's joint takes a share.
                const blend = Math.max(0, (t - 0.75) / 0.25) * 0.5
                weights.push(blend > 0 ? [[from, 1 - blend], [to, blend]] : [[from, 1]])
            }
        }
        for (let i = 0; i < rings; i++) {
            for (let k = 0; k < 4; k++) {
                const a0 = first + i * 4 + k, a1 = first + i * 4 + ((k + 1) % 4)
                faces.push([a0, a1, a1 + 4, a0 + 4])
            }
        }
        faces.push([first + 3, first + 2, first + 1, first], [first + rings * 4, first + rings * 4 + 1, first + rings * 4 + 2, first + rings * 4 + 3])
    }
    for (const [from, to] of child) {
        if (from === "Bip_Root") continue
        tube(from, to, from.includes("Finger") ? 0.012 : from.includes("Spine") || from === "Bip_Pelvis" ? 0.12 : 0.04, 6)
    }
    // The twist joint weighs the lower forearm, as a game's twist bone does.
    for (let v = 0; v < verts.length; v++) {
        for (const side of ["L", "R"]) {
            const w = weights[v]
            if (w.length === 1 && w[0][0] === `Bip_${side}_Forearm` && verts[v][1] < 1.04) weights[v] = [[`Bip_${side}_Forearm`, 0.5], [`Bip_${side}_ForearmTwist`, 0.5]]
        }
    }
    run(id, { op: "build", verts, faces, weights })
    return id
}

function rows(id: string): Array<Array<[number, number]>> {
    return magerie.mesh!.elements(id)!.verts.map((v) => (v.weights ?? []) as Array<[number, number]>)
}

describe("Skeleton conform: an imported body onto the standard humanoid", () => {
    let restore = () => {}
    beforeEach(() => { restore = checkEveryOpRoundTrips() })
    afterEach(() => {
        restore()
        for (const id of made.splice(0)) magerie.mesh!.release(id)
    })

    test("the humanoid template: collarbones, five fingers of three joints, a face set, twist joints, 78 joints, frames down each bone", () => {
        const t = humanoid()
        expect(`${t.rest} ${t.poses.length}`).toBe("A-pose 12")
        const id = magerie.mesh!.create()!
        made.push(id)
        run(id, { op: "skeletonTemplate", joints: t.joints, orient: t.orient, rotateOrder: t.rotateOrder, height: 1.8 })
        const list = joints(id)
        expect(list.length).toBe(78)
        for (const f of ["thumb", "index", "middle", "ring", "pinky"]) {
            expect(`${joint(id, `${f}3.L`).parent} ${joint(id, `${f}2.R`).parent}`).toBe(`${f}2.L ${f}1.R`)
        }
        expect(joint(id, "arm.L").parent).toBe("shoulder.L")
        // Each frame's +Y runs down its bone to its aim, both sides.
        for (const [j, aim] of [["arm.L", "forearm.L"], ["arm.R", "forearm.R"], ["thigh.L", "shin.L"], ["hand.L", "middle1.L"], ["index1.R", "index2.R"], ["foot.L", "toe.L"]]) {
            const a = joint(id, j), b = joint(id, aim)
            const d = sub(b.at as V, a.at as V)
            const y = rotate(a.orient as Q, [0, 1, 0])
            expect(len(sub(y, [d[0] / len(d), d[1] / len(d), d[2] / len(d)])) < 1e-4).toBe(true)
        }
        // A leaf has its parent's frame; the arm's +Z leans forward.
        expect(joint(id, "socket.hand.L").orient).toEqual(joint(id, "hand.L").orient)
        expect(joint(id, "index3.L").orient).toEqual(joint(id, "index2.L").orient)
        expect(rotate(joint(id, "arm.L").orient as Q, [0, 0, 1])[2] > 0.9).toBe(true)
        // A template with no frame data keeps the identity.
        const plain = magerie.mesh!.create()!
        made.push(plain)
        run(plain, { op: "skeletonTemplate", joints: [{ name: "a", at: [0, 0, 0] }, { name: "b", parent: "a", at: [0, 1, 0] }] })
        expect(joint(plain, "a").orient).toEqual([0, 0, 0, 1])
    })

    test("the stock poses turn the way their names say, through the joints' frames", () => {
        const t = humanoid()
        const id = magerie.mesh!.create()!
        made.push(id)
        run(id, { op: "skeletonTemplate", joints: t.joints, height: 1.8 })
        const pose = (name: string) => t.poses.find((p) => p.name === name)!.turns
        const bone = (a: string, b: string) => sub(joint(id, b).at as V, joint(id, a).at as V)
        // Arms up: the upper arm swings up and out.
        const up = rotate(worldTurn(joint(id, "arm.L"), pose("Arms up")["arm.L"]), bone("arm.L", "forearm.L"))
        expect(up[1] > bone("arm.L", "forearm.L")[1] + 0.1 && up[0] > 0).toBe(true)
        // Reach forward: the arm swings toward +Z.
        expect(rotate(worldTurn(joint(id, "arm.L"), pose("Reach forward")["arm.L"]), bone("arm.L", "forearm.L"))[2] > 0.2).toBe(true)
        // Squat: the thigh comes forward, the shin folds back under it.
        expect(rotate(worldTurn(joint(id, "thigh.L"), pose("Squat")["thigh.L"]), bone("thigh.L", "shin.L"))[2] > 0.3).toBe(true)
        expect(rotate(worldTurn(joint(id, "shin.L"), pose("Squat")["shin.L"]), bone("shin.L", "foot.L"))[2] < -0.2).toBe(true)
        // Fists: a finger curls toward the palm, which faces the body (-X on the left).
        const finger = bone("index1.L", "index2.L")
        expect(rotate(worldTurn(joint(id, "index1.L"), pose("Fists")["index1.L"]), finger)[0] < finger[0] - 0.01).toBe(true)
    })

    test("Fists closes the thumb over the index and middle fingers: its tip ends in front of them, across the palm", () => {
        const t = humanoid()
        const id = magerie.mesh!.create()!
        made.push(id)
        run(id, { op: "skeletonTemplate", joints: t.joints, orient: t.orient, rotateOrder: t.rotateOrder, height: 1.8 })
        const fists = t.poses.find((p) => p.name === "Fists")!.turns
        // Each joint's turn about its rest place, the innermost first: the
        // chain from the hand down, as the pose function composes it.
        const posed = (chain: string[], p: V): V => {
            let q = p
            for (let k = chain.length - 1; k >= 0; k--) {
                const j = joint(id, chain[k])
                const turn = fists[chain[k]]
                if (!turn) continue
                const at = j.at as V
                const r = rotate(worldTurn(j, turn as V), sub(q, at))
                q = [at[0] + r[0], at[1] + r[1], at[2] + r[2]]
            }
            return q
        }
        const tip = (f: string): V => {
            const a = joint(id, `${f}2.L`).at as V, b = joint(id, `${f}3.L`).at as V
            return [2 * b[0] - a[0], 2 * b[1] - a[1], 2 * b[2] - a[2]]
        }
        const chain = (f: string) => [`${f}1.L`, `${f}2.L`, `${f}3.L`]
        const thumb = posed(chain("thumb"), tip("thumb"))
        // A joint moves with the turns above it only.
        const fingerPoints = (f: string) => [...chain(f).map((j, i) => posed(chain(f).slice(0, i), joint(id, j).at as V)), posed(chain(f), tip(f))]
        const index = fingerPoints("index"), middle = fingerPoints("middle")
        // In a fist the thumb lies across the middle phalanges of the index
        // and middle fingers, on their outside: the palm faces the body, so
        // outside is -X on the left, a finger's thickness (8 mm) out.
        const over: V = [0, 1, 2].map(k => (index[1][k] + index[2][k] + middle[1][k] + middle[2][k]) / 4 - (k === 0 ? 0.008 : 0)) as V
        const miss = len(sub(thumb, over))
        console.log(`fists thumb: tip ${thumb.map(c => c.toFixed(3))} from where it lies over the fingers ${(miss * 1000).toFixed(1)} mm (rest tip ${(len(sub(tip("thumb"), over)) * 1000).toFixed(1)} mm)`)
        expect(miss < 0.015).toBe(true)
        // Outside the fist, not through it: past the fingers' middle
        // phalanges toward -X.
        expect(thumb[0] < over[0] + 0.008).toBe(true)
        // The measure real bodies are read by: thumb3's place from the mean
        // of index2/3 and middle2/3, over the hand's length (middle1 from
        // hand). It read 0.286 here.
        const thumb3 = posed(chain("thumb").slice(0, 2), joint(id, "thumb3.L").at as V)
        const mean: V = [0, 1, 2].map(k => (index[1][k] + index[2][k] + middle[1][k] + middle[2][k]) / 4) as V
        const hand = len(sub(joint(id, "middle1.L").at as V, joint(id, "hand.L").at as V))
        const handLengths = len(sub(thumb3, mean)) / hand
        console.log(`fists thumb: ${handLengths.toFixed(4)} hand lengths`)
        expect(Math.abs(handLengths - 0.286) < 0.005).toBe(true)
    })

    test("conform: the template placed through the map, symmetric, unmapped joints by proportion, one undo step", () => {
        const id = gameBody()
        const steps = magerie.mesh!.history(id)!.undo
        const result = conformToTemplate(id, MAP)
        if (!result.ok) throw new Error(result.error)
        const r = result.report
        expect(joints(id).length).toBe(78)
        expect(result.joints.length).toBe(78)
        expect(magerie.mesh!.history(id)!.undo).toBe(steps + 1)
        expect(magerie.mesh!.history(id)!.undoLabel).toBe("Conform to the Humanoid skeleton")
        // Mapped joints sit on the body's: the centre on the middle, the
        // pairs the mean of each side and the other's mirror.
        expect(near(joint(id, "pelvis").at as V, [0, 0.95, 0])).toBe(true)
        expect(near(joint(id, "hand.L").at as V, [0.333, 0.88, 0])).toBe(true)
        expect(near(joint(id, "hand.R").at as V, [-0.333, 0.88, 0])).toBe(true)
        expect(r.fit.pairs).toBe(33)
        expect(r.fit.worstAsymmetry > 0.005 && r.fit.worstAsymmetry < 0.007).toBe(true)
        // The collarbone is 0.3 of the way from the chest's joint to the arm's.
        expect(near(joint(id, "shoulder.L").at as V, [0.06, 1.345, 0])).toBe(true)
        // A knuckle with no place of its own sits by the template's
        // proportions off the hand: below the wrist, beside the middle knuckle.
        const index = joint(id, "index1.L").at as V, middle = joint(id, "middle1.L").at as V
        expect(index[1] < 0.88 && Math.abs(index[1] - middle[1]) < 0.03 && index[2] > middle[2]).toBe(true)
        expect(r.unmapped.includes("jaw") && r.unmapped.includes("index2.L") && !r.unmapped.includes("hand.L")).toBe(true)
        // The map's eye names a joint this body lacks: reported, placed by proportion.
        expect(r.missing).toEqual(["L_Eye"])
        // The body joints that became no joint of their own, not all of
        // them: HeadEnd, the two forearm twists and the two finger ends.
        expect(r.dropped.joints).toBe(5)
        // Undo gives the body its own skeleton and weights back.
        magerie.mesh!.undo(id)
        expect(joints(id).length).toBe(GAME.length)
        expect(near(joint(id, "Bip_L_Hand").at as V, [0.33, 0.88, 0])).toBe(true)
    })

    test("a joint with no side under a side (a shield socket on the left forearm) keeps its place; the centre still goes on the middle", () => {
        const id = gameBody()
        const t = humanoid()
        const shield = { name: "socket.shield", parent: "forearm.L", at: [0.17, 0.6, 0] as V, aim: null }
        const result = conformToTemplate(id, MAP, { template: { ...t, joints: [...t.joints, shield] } })
        if (!result.ok) throw new Error(result.error)
        const at = joint(id, "socket.shield").at as V
        const forearm = joint(id, "forearm.L").at as V, hand = joint(id, "hand.L").at as V
        // Off the middle, out on the left between the elbow and the wrist.
        expect(at[0] > Math.min(forearm[0], hand[0]) - 0.05 && at[0] > 0.15).toBe(true)
        expect(near(joint(id, "pelvis").at as V, [0, 0.95, 0])).toBe(true)
        expect(result.report.fit.pairs).toBe(33)
    })

    test("a socket with no weight resting far from its hand (at the origin, where a file keeps an attachment point) is placed in the hand; its twin too; a kept one at its parent; the report names them", () => {
        // The game body with a hand socket and a spell helper under the
        // left hand, both at the origin with no weight.
        const id = gameBody([
            { name: "Bip_L_HandSocket", parent: "Bip_L_Hand", at: [0, 0, 0] as V },
            { name: "Bip_L_Spell", parent: "Bip_L_Hand", at: [0, 0, 0] as V },
            { name: "Bip_L_SpellTip", parent: "Bip_L_Spell", at: [0, 0, 0.01] as V },
        ])
        // The file's clip carries both into the hand: a place keyed near it.
        const inHand: [number, number, number] = [0.01, -0.04, 0]
        run(id, { op: "clip", name: "Cast", fps: 30, translations: { Bip_L_HandSocket: [inHand, inHand], Bip_L_Spell: [inHand, inHand] } })
        const map: SkeletonMap = { ...MAP, joints: { ...MAP.joints, "socket.hand.L": "L_HandSocket" }, keep: ["L_Spell", "L_SpellTip"] }
        const result = conformToTemplate(id, map)
        if (!result.ok) throw new Error(result.error)
        const hand = joint(id, "hand.L").at as V
        const socket = joint(id, "socket.hand.L").at as V
        // In the hand, a few centimetres off it as the template has it, not at the feet.
        expect(len(sub(socket, hand)) < 0.12).toBe(true)
        const spell = joints(id).find((j) => j.name.includes("Spell") && !j.name.includes("Tip"))!
        expect(near(spell.at as V, hand)).toBe(true)
        // Its child moved with it: still 1 cm off it.
        const tip = joints(id).find((j) => j.name.includes("SpellTip"))!
        expect(Math.abs(len(sub(tip.at as V, spell.at as V)) - 0.01) < 1e-4).toBe(true)
        // In the carried clip they still ride the hand, as the file's did:
        // not off by the distance the conform moved them.
        const names = joints(id).map((j) => j.name)
        const world = magerie.mesh!.poseLayers(id, [{ clip: "Cast", time: 0 }])!.joints
        const placeOf = (n: string): V => { const i = names.indexOf(n); return [world[i * 16 + 12], world[i * 16 + 13], world[i * 16 + 14]] }
        for (const n of ["socket.hand.L", spell.name]) expect(len(sub(placeOf(n), placeOf("hand.L"))) < 0.06).toBe(true)
        expect(result.report.clips.drift.worst < 1e-3).toBe(true)
        // The right socket, by symmetry the left one's mirror at the origin, too.
        expect([...result.report.placedOnBody].sort()).toEqual(["socket.hand.L", "socket.hand.R", spell.name].sort())
        expect(len(sub(joint(id, "socket.hand.R").at as V, joint(id, "hand.R").at as V)) < 0.12).toBe(true)
    })

    test("the weights move across: split by nearness, merged, an ancestor's for an unmapped joint, every row summing 1", () => {
        const id = gameBody()
        const before = rows(id)
        const result = conformToTemplate(id, MAP)
        if (!result.ok) throw new Error(result.error)
        const w = result.report.weights
        expect(`${w.vertices} lost ${w.lost} unweighted ${w.unweighted} before ${w.underWeightedBefore}`).toBe(`${before.length} lost 0 unweighted 0 before 0`)
        // The upper arm splits between collarbone and arm on both sides, the
        // fingers (and their end joints, through them) across four knuckles,
        // the upper arm, forearm and thigh with their twist joints; the
        // body's twist and end joints go to their parents' heirs.
        expect(w.split).toBe(12)
        expect(w.viaAncestor.slice().sort()).toEqual(["Bip_HeadEnd", "Bip_L_FingersEnd", "Bip_L_ForearmTwist", "Bip_R_FingersEnd", "Bip_R_ForearmTwist"].sort())
        expect(w.merged >= 2).toBe(true)
        expect(w.orphaned).toEqual([])
        expect(w.empty.includes("thumb1.L") && w.empty.includes("socket.hand.R") && w.empty.includes("eye.L")).toBe(true)
        const after = rows(id)
        const names = joints(id).map((j) => j.name)
        let worst = 0
        for (const row of after) worst = Math.max(worst, Math.abs(row.reduce((s, [, x]) => s + x, 0) - 1))
        expect(worst < 1e-5).toBe(true)
        const weightOn = (v: number, name: string) => after[v].find(([j]) => names[j] === name)?.[1] ?? 0
        const verts = magerie.mesh!.elements(id)!.verts
        // A vertex at the top of the upper arm leans to the collarbone, one
        // lower down to the arm
        const topArm = verts.findIndex((v) => v.co[0] > 0.19 && v.co[0] < 0.25 && v.co[1] > 1.4)
        const lowArm = verts.findIndex((v) => v.co[0] > 0.2 && v.co[1] > 1.28 && v.co[1] < 1.34)
        expect(weightOn(topArm, "shoulder.L") > 0.4).toBe(true)
        // (the arm's weight shared with its twist joint, which takes the half
        // nearer the shoulder).
        expect(weightOn(lowArm, "arm.L") + weightOn(lowArm, "arm.twist.L") > 0.9).toBe(true)
        // The lower forearm keeps all of its weight on the forearm (its own
        // and the body's twist bone's), shared with the template's forearm
        // twist, which takes the wrist half; the right side mirrors the left.
        const wrist = verts.findIndex((v) => v.co[0] > 0.29 && v.co[1] > 0.95 && v.co[1] < 1.0)
        expect(weightOn(wrist, "forearm.L") + weightOn(wrist, "forearm.twist.L") > 0.99).toBe(true)
        expect(weightOn(wrist, "forearm.twist.L") > 0.5).toBe(true)
        const finger = verts.findIndex((v) => v.co[0] < -0.34 && v.co[1] < 0.78)
        expect(after[finger].every(([j]) => names[j].endsWith(".R"))).toBe(true)
    })

    test("the pose check: a clean body reads few faults, stray weights read as numbers", () => {
        const id = gameBody()
        const result = conformToTemplate(id, MAP)
        if (!result.ok) throw new Error(result.error)
        const clean = checkPoses(id, humanoid())!
        expect(clean.poses.map((p) => p.name).join(", ")).toBe("Arms up, Reach forward, Squat, Blink, Open jaw, Twist arms and legs, Twist and look, Look 30, Look 60, Nod, Tilt, Fists")
        expect(`${clean.rest.unweighted} ${clean.rest.underWeighted} ${clean.rest.crossSide} ${clean.rest.far}`).toBe("0 0 0 0")
        // A handful of left-hand vertices weighted to the right thigh.
        const names = joints(id).map((j) => j.name)
        const verts = magerie.mesh!.elements(id)!.verts
        const hand = verts.filter((v) => v.co[0] > 0.33 && v.co[1] < 0.86 && v.co[1] > 0.8).slice(0, 4)
        expect(hand.length).toBe(4)
        run(id, { op: "weights", verts: hand.map((v) => v.id), weights: [[names.indexOf("thigh.R"), 0.6], [names.indexOf("hand.L"), 0.4]] })
        const bad = checkPoses(id, humanoid())!
        expect(`${bad.rest.crossSide} ${bad.rest.far}`).toBe("4 4")
        const arms = (c: typeof bad) => c.poses.find((p) => p.name === "Arms up")!
        expect(arms(bad).spikes + arms(bad).stretched > arms(clean).spikes + arms(clean).stretched).toBe(true)
        expect(bad.faults > clean.faults).toBe(true)
        // A mesh with no rig is refused with the reason.
        const bare = magerie.mesh!.create()!
        made.push(bare)
        expect(magerie.mesh!.poseCheck(bare, humanoid().poses)).toBe(null)
        expect(magerie.mesh!.lastError()).toContain("no skeleton")
    })

    test("refusals: no skeleton to conform from, a map naming a joint the template lacks", () => {
        const bare = magerie.mesh!.create()!
        made.push(bare)
        const none = conformToTemplate(bare, MAP)
        expect(none.ok ? "taken" : none.error).toContain("no skeleton of its own")
        const id = gameBody()
        const wrong = conformToTemplate(id, { ...MAP, joints: { ...MAP.joints, elbow: "L_Forearm" } })
        expect(wrong.ok ? "taken" : wrong.error).toContain("names elbow, which the template does not list")
        const few = conformToTemplate(id, { ...MAP, joints: { pelvis: "Pelvis" } })
        expect(few.ok ? "taken" : few.error).toContain("at least two")
        expect(joints(id).length).toBe(GAME.length)
    })

    test("the shipped Mixamo map names only the humanoid's joints, and a map file's text parses", () => {
        const names = new Set(humanoid().joints.map((j) => j.name))
        const mixamo = listSkeletonMaps().find((m) => m.id === "mixamo")
        if (!mixamo) throw new Error(`no mixamo map: ${listSkeletonMaps().map((m) => m.id).join(" ")}`)
        expect(`${mixamo.template} ${mixamo.prefix}`).toBe("humanoid mixamorig_")
        expect(Object.keys(mixamo.joints).filter((k) => !names.has(k))).toEqual([])
        const parsed = parseSkeletonMap("x", "{\"template\": \"humanoid\", \"joints\": {\"pelvis\": \"Hips\"}}")
        expect("map" in parsed ? parsed.map.joints.pelvis : parsed.error).toBe("Hips")
        const bad = parseSkeletonMap("y", "{\"joints\": []}")
        expect("error" in bad ? bad.error : "parsed").toContain("joints is not")
    })
})
