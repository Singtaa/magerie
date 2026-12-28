// Automatic skin weights (src/core/mesh/bind/, magerie.skin): geodesic voxel
// binding, heat diffusion, rigid pieces, partial rebinds, smoothing, pruning,
// mirroring and transfer, on box-modeled shapes made of separate,
// overlapping pieces. A bend is judged by numbers: weights change smoothly
// across a joint, and nothing binds across a gap to the wrong limb. Each
// measure is also run on a control that must fail it (straight-line
// distance, or one joint a vertex), so a measure that cannot fail is caught.

import { describe, test, expect, skip, runState, platform } from "./framework"
import type { SkinMesh, SkinSkeleton, SkinWeights } from "../src/magerie"
import { MeshBuilder, skeleton, pos, weightOf, rowHealth, straightLineWeights, bend, edgeRatios, creature, weightsHash } from "./skin-shapes"

const skin = () => magerie.skin!

function bound(m: SkinMesh, s: SkinSkeleton, options?: Parameters<NonNullable<typeof magerie.skin>["bind"]>[2]) {
    const r = skin().bind(m, s, options)
    expect(r === null ? skin().lastError() : "bound").toBe("bound")
    return r!
}

// The sleeved torso bound at the defaults, once for the file. Five tests read
// it and none writes to it, and the bind is deterministic (pinned below), so a
// bind for each was about a second of native work apiece (four on Windows).
let sleeved: (ReturnType<typeof torso> & { r: ReturnType<typeof bound> }) | undefined
function sleevedTorso() {
    if (!sleeved) {
        const t = torso(false)
        sleeved = { ...t, r: bound(t.m, t.s) }
    }
    return sleeved
}

// A capped tube along x: shoulder at 0, elbow at 1, wrist at 2.
function arm() {
    const b = new MeshBuilder().tube("arm", [-0.1, 0, 0], [2.1, 0, 0], 0.15, 16, 44, true)
    const s = skeleton([
        { name: "shoulder", at: [0, 0, 0] },
        { name: "elbow", at: [1, 0, 0], parent: "shoulder" },
        { name: "wrist", at: [2, 0, 0], parent: "elbow" },
    ])
    return { b, m: b.mesh(), s }
}

/** The elbow's weight ring by ring along the arm: [x, mean weight]. */
function ringProfile(m: SkinMesh, w: SkinWeights, joint: number): Array<[number, number]> {
    const rings = new Map<number, number[]>()
    for (let v = 0; v < m.positions.length / 3; v++) {
        const p = pos(m, v)
        if (Math.hypot(p[1], p[2]) < 0.14) continue  // the caps' centres
        const key = Math.round(p[0] * 1000)
        if (!rings.has(key)) rings.set(key, [])
        rings.get(key)!.push(weightOf(w, v, joint))
    }
    return [...rings.entries()].sort((a, b) => a[0] - b[0]).map(([x, ws]) => [x / 1000, ws.reduce((t, y) => t + y, 0) / ws.length])
}

function largestRingStep(profile: Array<[number, number]>): number {
    let worst = 0
    for (let i = 1; i < profile.length; i++) worst = Math.max(worst, Math.abs(profile[i][1] - profile[i - 1][1]))
    return worst
}

function at(profile: Array<[number, number]>, x: number): number {
    let best = profile[0]
    for (const p of profile) if (Math.abs(p[0] - x) < Math.abs(best[0] - x)) best = p
    return best[1]
}

// The torso with arms hanging down, shoulder blocks, open sleeves over the
// upper arms and, with `cape`, an open cape behind: every piece separate.
function torso(cape: boolean, unevenLeft = 0, armX = 0.46, sleeves = true) {
    const b = new MeshBuilder()
    b.box("torso", [-0.3, 0, -0.15], [0.3, 1, 0.15], 6)
    for (const sx of [1, -1]) {
        const side = sx > 0 ? "L" : "R"
        const lo = sx > 0 ? 0.2 : -0.56, hi = sx > 0 ? 0.56 : -0.2
        b.box(`shoulderBlock${side}`, [lo, 0.8, -0.1], [hi, 0.96, 0.1], 4)
        b.tube(`arm${side}`, [sx * armX, 0.92, 0], [sx * armX, 0.08, 0], 0.08, 16, 34, true)
        if (sleeves) b.tube(`sleeve${side}`, [sx * armX, 0.88, 0], [sx * armX, 0.55, 0], 0.1, 16, 12, false)
    }
    if (cape) b.sheet("cape", [-0.3, 0.95, -0.155], [0.6, 0, 0], [0, -0.85, -0.1], 12, 16)
    if (unevenLeft) {
        for (let v = 0; v < b.pos.length / 3; v++) if (b.pos[v * 3] > 0.01) b.pos[v * 3 + 1] += unevenLeft
    }
    const s = skeleton([
        { name: "hips", at: [0, 0.1, 0] },
        { name: "spine", at: [0, 0.5, 0], parent: "hips" },
        { name: "chest", at: [0, 0.85, 0], parent: "spine" },
        { name: "shoulderL", at: [armX, 0.88, 0], parent: "chest" },
        { name: "elbowL", at: [armX, 0.5, 0], parent: "shoulderL" },
        { name: "wristL", at: [armX, 0.12, 0], parent: "elbowL" },
        { name: "shoulderR", at: [-armX, 0.88, 0], parent: "chest" },
        { name: "elbowR", at: [-armX, 0.5, 0], parent: "shoulderR" },
        { name: "wristR", at: [-armX, 0.12, 0], parent: "elbowR" },
    ])
    return { b, m: b.mesh(), s }
}

/** Across the arm-to-torso gap, both ways: the most forearm weight on the
 *  torso's sides and the most hips or spine weight on the arms' inner sides,
 *  away from the shoulders. */
function armTorsoBleed(b: MeshBuilder, m: SkinMesh, s: ReturnType<typeof skeleton>, w: SkinWeights): { torsoSide: number; armInner: number } {
    // The forearms (elbow and wrist joints) hang beside the torso; the
    // shoulders sit on it, and their weight on the upper torso is the bind's.
    const armJoints = ["elbowL", "wristL", "elbowR", "wristR"].map(n => s.index(n))
    const torsoJoints = ["hips", "spine"].map(n => s.index(n))
    const sum = (v: number, js: number[]) => js.reduce((t, j) => t + weightOf(w, v, j), 0)
    let torsoSide = 0, armInner = 0
    for (const v of b.piece("torso")) {
        const p = pos(m, v)
        if (Math.abs(p[0]) > 0.29 && p[1] > 0.2 && p[1] < 0.6) torsoSide = Math.max(torsoSide, sum(v, armJoints))
    }
    for (const side of ["L", "R"]) {
        for (const v of b.piece(`arm${side}`)) {
            const p = pos(m, v)
            if (p[1] > 0.2 && p[1] < 0.6 && Math.abs(p[0]) < Math.abs(s.at[s.index(`elbow${side}`) * 3])) armInner = Math.max(armInner, sum(v, torsoJoints))
        }
    }
    return { torsoSide, armInner }
}

// A palm and four fingers, each a separate box overlapping the palm, `gap` apart.
function hand(gap: number) {
    const b = new MeshBuilder()
    const width = 0.12
    const zs = [0, 1, 2, 3].map(i => (i - 1.5) * (width + gap))
    b.box("palm", [0, -0.04, zs[0] - 0.08], [0.62, 0.04, zs[3] + 0.08], 8)
    zs.forEach((z, i) => b.box(`finger${i}`, [0.55, -0.035, z - width / 2], [1.3, 0.035, z + width / 2], 8))
    const joints: Array<{ name: string; at: [number, number, number]; parent?: string }> = [{ name: "wrist", at: [0, 0, 0] }]
    zs.forEach((z, i) => {
        joints.push({ name: `knuckle${i}`, at: [0.6, 0, z], parent: "wrist" })
        joints.push({ name: `middle${i}`, at: [0.95, 0, z], parent: `knuckle${i}` })
        joints.push({ name: `tip${i}`, at: [1.28, 0, z], parent: `middle${i}` })
    })
    return { b, m: b.mesh(), s: skeleton(joints) }
}

/** The most weight any finger's outer half takes from another finger's joints. */
function fingerBleed(b: MeshBuilder, m: SkinMesh, s: ReturnType<typeof skeleton>, w: SkinWeights): number {
    let worst = 0
    for (let i = 0; i < 4; i++) {
        const others = [0, 1, 2, 3].filter(k => k !== i).flatMap(k => [`knuckle${k}`, `middle${k}`, `tip${k}`].map(n => s.index(n)))
        for (const v of b.piece(`finger${i}`)) {
            if (pos(m, v)[0] < 0.75) continue
            worst = Math.max(worst, others.reduce((t, j) => t + weightOf(w, v, j), 0))
        }
    }
    return worst
}

describe("Skin bind: a capsule arm with an elbow", () => {
    test("geodesic weights sum to 1 and change smoothly across the elbow", () => {
        const { m, s } = arm()
        const r = bound(m, s)
        const h = rowHealth(r)
        expect(h.empty).toBe(0)
        expect(h.worstSum).toBeLessThan(1e-5)
        expect(h.descending).toBe(true)
        expect(r.report.fellBack.length).toBe(0)
        expect(r.report.shells.map(x => x.method).join()).toBe("geodesic")
        const elbow = ringProfile(m, r, 1)
        console.log(`SKIN arm elbow profile: ${elbow.filter((_, i) => i % 4 === 0).map(([x, y]) => `${x.toFixed(2)}:${y.toFixed(2)}`).join(" ")}`)
        expect(at(elbow, 0.4)).toBeLessThan(0.15)
        expect(at(elbow, 1.0)).toBeGreaterThan(0.3)
        expect(at(elbow, 1.0)).toBeLessThan(0.75)
        expect(at(elbow, 1.6)).toBeGreaterThan(0.75)
        expect(largestRingStep(elbow)).toBeLessThan(0.12)
        // The control, one joint a vertex, steps at the elbow: the measure can fail.
        const rigid = bound(m, s, { maxInfluences: 1 })
        expect(largestRingStep(ringProfile(m, rigid, 1))).toBeGreaterThan(0.5)
    })

    test("a 90 degree elbow bend stretches no edge past 2.2x and squashes none flat", () => {
        const { m, s } = arm()
        const r = bound(m, s)
        const smooth = edgeRatios(m, bend(m, s, r, 1, [0, 0, 1], 90))
        const rigid = edgeRatios(m, bend(m, s, bound(m, s, { maxInfluences: 1 }), 1, [0, 0, 1], 90))
        console.log(`SKIN arm bend edges: smooth ${smooth.min.toFixed(2)}..${smooth.max.toFixed(2)}, rigid ${rigid.min.toFixed(2)}..${rigid.max.toFixed(2)}`)
        expect(smooth.max).toBeLessThan(2.2)
        expect(smooth.min).toBeGreaterThan(0.1)
        expect(rigid.max).toBeGreaterThan(2.2)
    })

    test("the same input gives the same bytes", () => {
        const { m, s } = arm()
        const a = bound(m, s), b2 = bound(m, s)
        expect(weightsHash(a)).toBe(weightsHash(b2))
        const heat = bound(m, s, { method: "heat" })
        expect(weightsHash(heat)).toBe(weightsHash(bound(m, s, { method: "heat" })))
        console.log(`SKIN arm hashes: geodesic ${weightsHash(a)} heat ${weightsHash(heat)}`)
        // Both platforms give these bytes (recorded on the Mac): a Windows
        // mismatch is float drift (a fused multiply-add, a library sqrt, an
        // unstable sort), not noise.
        expect(weightsHash(a)).toBe("d97cd07a")
        expect(weightsHash(heat)).toBe("23596d5a")
    })

    test("heat diffusion binds the closed arm smoothly too", () => {
        const { m, s } = arm()
        const r = bound(m, s, { method: "heat" })
        expect(r.report.shells.map(x => x.method).join()).toBe("heat")
        expect(r.report.fellBack.length).toBe(0)
        expect(r.report.noVisibleBone.length).toBe(0)
        const elbow = ringProfile(m, r, 1)
        expect(at(elbow, 0.4)).toBeLessThan(0.15)
        expect(at(elbow, 1.6)).toBeGreaterThan(0.75)
        expect(largestRingStep(elbow)).toBeLessThan(0.16)
    })
})

describe("Skin bind: a torso with separate overlapping sleeves", () => {
    test("no vertex binds across the arm-to-torso gap, either way; the control does", () => {
        const { b, m, s } = torso(false, 0, 0.41, false)
        const r = bound(m, s)
        expect(rowHealth(r).empty).toBe(0)
        expect(r.report.fellBack.length).toBe(0)
        expect(r.report.shells.length).toBe(5)
        const bleed = armTorsoBleed(b, m, s, r)
        const control = armTorsoBleed(b, m, s, straightLineWeights(m, s))
        console.log(`SKIN arm-to-torso bleed (gap 0.03, voxel ${r.report.voxelSize.toFixed(4)}): geodesic ${JSON.stringify(bleed)}, straight line ${JSON.stringify(control)}`)
        expect(bleed.torsoSide).toBeLessThan(0.005)
        expect(bleed.armInner).toBeLessThan(0.005)
        expect(control.torsoSide).toBeGreaterThan(0.05)
    })

    test("the sleeved torso: seven pieces, none fell back", () => {
        const { r } = sleevedTorso()
        expect(r.report.shells.length).toBe(7)
        expect(r.report.fellBack.length).toBe(0)
        expect(rowHealth(r).empty).toBe(0)
    })

    test("each sleeve follows the arm under it", () => {
        const { b, m, s, r } = sleevedTorso()
        const elbow = s.index("elbowL"), shoulder = s.index("shoulderL")
        // The arm's elbow weight at each height, then the sleeve's at the same height.
        const armAt = new Map<number, number[]>()
        for (const v of b.piece("armL")) {
            const key = Math.round(pos(m, v)[1] * 100)
            if (!armAt.has(key)) armAt.set(key, [])
            armAt.get(key)!.push(weightOf(r, v, elbow))
        }
        let worst = 0
        let sleeveShoulder = 0
        for (const v of b.piece("sleeveL")) {
            const y = pos(m, v)[1]
            const ws = armAt.get(Math.round(y * 100))
            if (!ws) continue
            const mean = ws.reduce((t, x) => t + x, 0) / ws.length
            worst = Math.max(worst, Math.abs(weightOf(r, v, elbow) - mean))
            sleeveShoulder += weightOf(r, v, shoulder)
        }
        console.log(`SKIN sleeve vs arm: worst elbow difference ${worst.toFixed(3)}`)
        expect(worst).toBeLessThan(0.15)
        expect(sleeveShoulder).toBeGreaterThan(0)
    })
})

describe("Skin bind: a hand with thin fingers", () => {
    test("no finger takes weight from the next finger's joints; the control does", () => {
        const { b, m, s } = hand(0.04)
        const r = bound(m, s)
        expect(rowHealth(r).empty).toBe(0)
        expect(r.report.fellBack.length).toBe(0)
        const bleed = fingerBleed(b, m, s, r)
        const control = fingerBleed(b, m, s, straightLineWeights(m, s))
        console.log(`SKIN finger-to-finger bleed (gap 0.04, voxel ${r.report.voxelSize.toFixed(4)}): geodesic ${bleed.toFixed(4)}, straight line ${control.toFixed(4)}`)
        expect(bleed).toBeLessThan(0.01)
        expect(control).toBeGreaterThan(0.01)
    })

    test("fingers closer than a voxel or two run together until the resolution is raised", () => {
        const { b, m, s } = hand(0.012)
        const coarse = fingerBleed(b, m, s, bound(m, s, { resolution: 64 }))
        const fine = bound(m, s, { resolution: 384 })
        const fineBleed = fingerBleed(b, m, s, fine)
        console.log(`SKIN finger bleed at gap 0.012: res 64 ${coarse.toFixed(4)}, res 384 ${fineBleed.toFixed(4)} (${fine.report.milliseconds.toFixed(0)} ms)`)
        expect(coarse).toBeGreaterThan(0.01)
        expect(fineBleed).toBeLessThan(0.01)
    })

    test("heat diffusion on the hand: separate finger pieces still see their bones", () => {
        const { b, m, s } = hand(0.04)
        const r = bound(m, s, { method: "heat" })
        expect(rowHealth(r).empty).toBe(0)
        console.log(`SKIN hand heat: fell back ${r.report.fellBack.length}, no visible bone ${r.report.noVisibleBone.length}, bleed ${fingerBleed(b, m, s, r).toFixed(4)}`)
        expect(fingerBleed(b, m, s, r)).toBeLessThan(0.01)
    })
})

describe("Skin bind: an open cape", () => {
    test("the cape binds through its collar, as the collar is bound, not to the forearms beside it", () => {
        const { b, m, s } = torso(true)
        const r = bound(m, s)
        expect(rowHealth(r).empty).toBe(0)
        const armJoints = ["shoulderL", "elbowL", "wristL", "shoulderR", "elbowR", "wristR"].map(n => s.index(n))
        const forearmJoints = ["elbowL", "wristL", "elbowR", "wristR"].map(n => s.index(n))
        // The arms' weight on the cape at its collar and below it, and the
        // forearms' (which hang beside its lower half) on its lower half.
        const armOn = (w: SkinWeights) => {
            let forearm = 0, collar = 0, below = 0
            for (const v of b.piece("cape")) {
                const p = pos(m, v)
                const a = armJoints.reduce((t, j) => t + weightOf(w, v, j), 0)
                if (p[1] < 0.5) forearm = Math.max(forearm, forearmJoints.reduce((t, j) => t + weightOf(w, v, j), 0))
                if (p[1] > 0.88) collar = Math.max(collar, a)
                else below = Math.max(below, a)
            }
            return { forearm, collar, below }
        }
        const capeShell = r.report.shells.find(x => x.firstVertex === b.piece("cape")[0])!
        const got = armOn(r), control = armOn(straightLineWeights(m, s))
        console.log(`SKIN cape: method ${capeShell.method}, arm weight ${JSON.stringify(got)}, straight line ${JSON.stringify(control)}`)
        expect(capeShell.method).toBe("geodesic")
        // No forearm reaches the cape; nothing below the collar takes more of
        // an arm than the collar it hangs from.
        expect(got.forearm).toBeLessThan(0.05)
        expect(got.below).toBeLessThanOrEqual(got.collar + 0.02)
        expect(control.forearm).toBeGreaterThan(0.05)
        expect(control.below).toBeGreaterThan(control.collar + 0.02)
    })

    test("a cape hung clear of the body falls back, and says so", () => {
        const b = new MeshBuilder().box("torso", [-0.3, 0, -0.15], [0.3, 1, 0.15], 6)
        b.sheet("cape", [-0.3, 0.95, -0.3], [0.6, 0, 0], [0, -0.85, -0.1], 12, 16)
        const m = b.mesh()
        const s = skeleton([{ name: "hips", at: [0, 0.1, 0] }, { name: "spine", at: [0, 0.5, 0], parent: "hips" }, { name: "chest", at: [0, 0.9, 0], parent: "spine" }])
        const r = bound(m, s)
        expect(r.report.fellBack.length).toBe(1)
        const note = r.report.shells[r.report.fellBack[0]]
        expect(note.method).toBe("nearest")
        expect(note.reason.length).toBeGreaterThan(0)
        expect(note.firstVertex).toBe(b.piece("cape")[0])
        expect(r.report.notices.some(n => n.includes("fell back"))).toBe(true)
        expect(rowHealth(r).empty).toBe(0)
    })
})

describe("Skin bind: heat diffusion's known failure is reported", () => {
    test("a belt outside the body sees no bone: it falls back to geodesic, named", () => {
        const b = new MeshBuilder().box("torso", [-0.3, 0, -0.15], [0.3, 1, 0.15], 6)
        // A belt: an open band hugging the torso, its own piece.
        b.begin("belt")
        const ring = [[-0.31, -0.16], [0.31, -0.16], [0.31, 0.16], [-0.31, 0.16]]
        const vs: number[][] = [0.45, 0.55].map(y => ring.map(([x, z]) => b.vert([x, y, z])))
        for (let i = 0; i < 4; i++) {
            const j = (i + 1) % 4
            b.face(vs[0][i], vs[0][j], vs[1][j])
            b.face(vs[0][i], vs[1][j], vs[1][i])
        }
        const m = b.mesh()
        const s = skeleton([{ name: "hips", at: [0, 0.1, 0] }, { name: "spine", at: [0, 0.5, 0], parent: "hips" }, { name: "chest", at: [0, 0.9, 0], parent: "spine" }])
        const r = bound(m, s, { method: "heat" })
        const belt = r.report.shells.find(x => x.firstVertex === b.piece("belt")[0])!
        expect(belt.method).toBe("geodesic")
        expect(belt.reason.includes("heat")).toBe(true)
        expect(r.report.fellBack.length).toBe(1)
        expect(r.report.noVisibleBone.length).toBeGreaterThanOrEqual(8)
        expect(rowHealth(r).empty).toBe(0)
    })
})

describe("Skin bind: pieces, selections and passes", () => {
    test("rigid: a piece wholly on one joint, the nearest when none is named", () => {
        const { b, m, s, r } = sleevedTorso()
        const sel = new Uint8Array(m.positions.length / 3)
        for (const v of b.piece("shoulderBlockL")) sel[v] = 1
        const out = skin().rigid(m, s, r, sel, -1)!
        expect(out === null ? skin().lastError() : "ok").toBe("ok")
        expect(s.names[out.joint]).toBe("chest")
        for (const v of b.piece("shoulderBlockL")) {
            expect(out.joints[v * 4]).toBe(out.joint)
            expect(out.weights[v * 4]).toBe(1)
            expect(out.weights[v * 4 + 1]).toBe(0)
        }
        const named = skin().rigid(m, s, r, sel, s.index("shoulderL"))!
        expect(named.joints[b.piece("shoulderBlockL")[0] * 4]).toBe(s.index("shoulderL"))
        // Vertices outside the piece are untouched.
        const v0 = b.piece("armL")[5]
        expect(Array.from(named.weights.slice(v0 * 4, v0 * 4 + 4))).toEqual(Array.from(r.weights.slice(v0 * 4, v0 * 4 + 4)))
    })

    test("rebinding a selection leaves every other vertex's bytes alone", () => {
        const { b, m, s } = torso(false)
        const before = bound(m, s, { maxInfluences: 1 })
        const sel = new Uint8Array(m.positions.length / 3)
        for (const v of b.piece("armL")) sel[v] = 1
        const after = bound(m, s, { vertices: sel, previous: before })
        let changedOutside = 0, changedInside = 0
        for (let v = 0; v < sel.length; v++) {
            let same = true
            for (let k = 0; k < 4; k++) {
                if (before.joints[v * 4 + k] !== after.joints[v * 4 + k] || before.weights[v * 4 + k] !== after.weights[v * 4 + k]) same = false
            }
            if (!same && sel[v]) changedInside++
            if (!same && !sel[v]) changedOutside++
        }
        expect(changedOutside).toBe(0)
        expect(changedInside).toBeGreaterThan(50)
        expect(after.report.shells.filter(x => x.method === "kept").length).toBe(6)
        // Without previous weights a selection is refused, not guessed.
        expect(skin().bind(m, s, { vertices: sel })).toBe(null)
        expect(skin().lastError().includes("previous")).toBe(true)
    })

    test("a joint left out takes no weight; a joint outside the mesh is reported", () => {
        const { m } = arm()
        const s = skeleton([
            { name: "shoulder", at: [0, 0, 0] },
            { name: "elbow", at: [1, 0, 0], parent: "shoulder" },
            { name: "wrist", at: [2, 0, 0], parent: "elbow" },
            { name: "socket", at: [2, 2, 0], parent: "wrist" },
        ])
        const r = bound(m, s)
        expect(r.report.jointsOutside).toEqual([3])
        expect(r.report.jointsWithNoVertices).toEqual([3])
        expect(r.report.notices.some(n => n.includes("outside"))).toBe(true)
        const left = bound(m, s, { joints: new Uint8Array([1, 1, 0, 0]) })
        let wrist = 0
        for (let v = 0; v < m.positions.length / 3; v++) wrist += weightOf(left, v, 2) + weightOf(left, v, 3)
        expect(wrist).toBe(0)
        expect(left.report.jointsOutside).toEqual([])
    })

    test("smooth softens a hard step and never writes an unselected vertex", () => {
        const { m, s } = arm()
        const hard = bound(m, s, { maxInfluences: 1 })
        const step = largestRingStep(ringProfile(m, hard, 1))
        const sel = new Uint8Array(m.positions.length / 3)
        for (let v = 0; v < sel.length; v++) if (pos(m, v)[0] < 1.5) sel[v] = 1
        const soft = skin().smooth(m, hard, { iterations: 10, strength: 0.5, vertices: sel })!
        const after = largestRingStep(ringProfile(m, soft, 1))
        console.log(`SKIN smooth: step ${step.toFixed(3)} -> ${after.toFixed(3)}`)
        expect(after).toBeLessThan(step * 0.5)
        for (let v = 0; v < sel.length; v++) {
            if (sel[v]) continue
            for (let k = 0; k < 4; k++) expect(soft.weights[v * 4 + k]).toBe(hard.weights[v * 4 + k])
        }
        expect(rowHealth(soft).worstSum).toBeLessThan(1e-5)
    })

    test("prune keeps at most N joints, drops the small ones, rows still sum to 1", () => {
        const { m, s } = hand(0.04)
        const r = bound(m, s, { minWeight: 0 })
        const count = (w: SkinWeights, v: number) => [0, 1, 2, 3].filter(k => w.weights[v * 4 + k] > 0).length
        let over2 = 0
        for (let v = 0; v < m.positions.length / 3; v++) if (count(r, v) > 2) over2++
        expect(over2).toBeGreaterThan(0)
        const p = skin().prune(r, 2, 0.05)!
        expect(p.changed).toBeGreaterThan(0)
        for (let v = 0; v < m.positions.length / 3; v++) {
            expect(count(p, v)).toBeLessThanOrEqual(2)
            for (let k = 1; k < 4; k++) if (p.weights[v * 4 + k] > 0) expect(p.weights[v * 4 + k]).toBeGreaterThanOrEqual(0.05)
        }
        expect(rowHealth(p).worstSum).toBeLessThan(1e-5)
    })

    test("mirror across X: each far vertex takes its twin's weights with L and R swapped, on an uneven mesh too", () => {
        for (const uneven of [0, 0.004]) {
            const { m, s, r } = uneven ? (t => ({ ...t, r: bound(t.m, t.s) }))(torso(false, uneven)) : sleevedTorso()
            const nv = m.positions.length / 3
            // Wipe the right side, then mirror the left onto it.
            const wiped = { joints: r.joints.slice(), weights: r.weights.slice() }
            for (let v = 0; v < nv; v++) {
                if (pos(m, v)[0] < -1e-4) for (let k = 0; k < 4; k++) { wiped.joints[v * 4 + k] = 0; wiped.weights[v * 4 + k] = k ? 0 : 1 }
            }
            const out = skin().mirror(m, s, wiped, { from: "+x", tolerance: 1e-4 })!
            expect(out === null ? skin().lastError() : "ok").toBe("ok")
            expect(out.jointMap.map(j => s.names[j]).join()).toBe("hips,spine,chest,shoulderR,elbowR,wristR,shoulderL,elbowL,wristL")
            expect(out.unpairedJoints).toEqual([])
            expect(out.offSurface).toBe(0)
            const swap = out.jointMap
            // Each far vertex's twin, the nearest left vertex to its mirror:
            // a search over every pair, so once per mesh, not once per weights.
            const twins: Array<[number, number]> = []
            for (let v = 0; v < nv; v++) {
                const p = pos(m, v)
                if (p[0] >= -1e-4) continue
                let twin = -1, best = Infinity
                for (let u = 0; u < nv; u++) {
                    const q = pos(m, u)
                    if (q[0] <= 1e-4) continue
                    const d = Math.hypot(q[0] + p[0], q[1] - p[1], q[2] - p[2])
                    if (d < best) { best = d; twin = u }
                }
                twins.push([v, twin])
            }
            const twinDiff = (w: SkinWeights) => {
                let worst = 0
                for (const [v, twin] of twins) {
                    for (let j = 0; j < s.names.length; j++) worst = Math.max(worst, Math.abs(weightOf(w, v, swap[j]) - weightOf(r, twin, j)))
                }
                return worst
            }
            const got = twinDiff(out), control = twinDiff(wiped)
            console.log(`SKIN mirror (uneven ${uneven}): ${out.written} written, ${out.twins} by twin, worst difference from the twin ${got.toFixed(5)}, unmirrored ${control.toFixed(3)}`)
            expect(got).toBeLessThan(uneven ? 0.05 : 1e-6)
            if (!uneven) expect(out.twins).toBe(out.written)
            else expect(out.twins).toBe(0)
            expect(control).toBeGreaterThan(0.5)
        }
    })
})

describe("Skin bind: mirror pairs joints by name", () => {
    // The torso with its right arm's joints set 0.05 higher than the left's:
    // no right joint sits at a left one's mirror, so pairing by place leaves
    // them unpaired and the mirrored weights land on the left arm's joints.
    function lopsided() {
        const t = torso(false)
        for (const n of ["shoulderR", "elbowR", "wristR"]) t.s.at[t.s.index(n) * 3 + 1] += 0.05
        return t
    }
    const side = (name: string) => name.endsWith("L") ? { side: 1, rest: name.slice(0, -1) } : name.endsWith("R") ? { side: -1, rest: name.slice(0, -1) } : { side: 0, rest: name }
    function leftOnRight(b: MeshBuilder, m: SkinMesh, s: ReturnType<typeof skeleton>, w: SkinWeights) {
        const left = ["shoulderL", "elbowL", "wristL"].map(n => s.index(n))
        let worst = 0
        for (const v of b.piece("armR")) worst = Math.max(worst, left.reduce((t, j) => t + weightOf(w, v, j), 0))
        return worst
    }

    test("by name the right arm takes the right joints; by place (the control) it takes the left ones", () => {
        const { b, m, s } = lopsided()
        const r = bound(m, s)
        const byPlace = skin().mirror(m, s, r, { from: "+x" })!
        const byName = skin().mirror(m, s, r, { from: "+x", names: s.names, side })!
        expect(byName === null ? skin().lastError() : "ok").toBe("ok")
        const place = leftOnRight(b, m, s, byPlace), name = leftOnRight(b, m, s, byName)
        console.log(`SKIN mirror by name: left joints on the right arm ${name.toFixed(3)} by name, ${place.toFixed(3)} by place; ${byName.pairedByName} named, far pairs ${byName.farPairs.map(j => s.names[j]).join(",")}`)
        expect(byPlace.unpairedJoints.length).toBe(6)
        expect(place).toBeGreaterThan(0.9)
        expect(name).toBe(0)
        expect(byName.jointMap.map(j => s.names[j]).join()).toBe("hips,spine,chest,shoulderR,elbowR,wristR,shoulderL,elbowL,wristL")
        expect(byName.pairedByName).toBe(9)
        expect(byName.farPairs.map(j => s.names[j]).sort().join()).toBe("elbowL,elbowR,shoulderL,shoulderR,wristL,wristR")
        expect(byName.notices.join(" ")).toContain("not symmetric")
        // A pairs list gives the same bytes as the names it came from.
        const byList = skin().mirror(m, s, r, { from: "+x", pairs: Int32Array.from(byName.jointMap) })!
        expect(weightsHash(byList)).toBe(weightsHash(byName))
        // Names alone pair by the one side rule (MeshSides, ThighL and
        // ThighR): the same joints, the same bytes; the centre goes by place.
        const byRule = skin().mirror(m, s, r, { from: "+x", names: s.names })!
        expect(byRule === null ? skin().lastError() : "ok").toBe("ok")
        expect(byRule.jointMap.map(j => s.names[j]).join()).toBe(byName.jointMap.map(j => s.names[j]).join())
        expect(byRule.pairedByName).toBe(6)
        expect(weightsHash(byRule)).toBe(weightsHash(byName))
    })

    test("a pairs list that is not mutual, a name count off or a side that throws is refused", () => {
        const { m, s } = lopsided()
        const r = bound(m, s)
        const pairs = Int32Array.from(s.names.map((_, j) => j))
        pairs[3] = 6
        expect(skin().mirror(m, s, r, { pairs })).toBe(null)
        expect(skin().lastError()).toContain("mutual")
        expect(skin().mirror(m, s, r, { names: s.names.slice(1), side })).toBe(null)
        expect(skin().lastError()).toContain("a name a joint")
        expect(skin().mirror(m, s, r, { names: s.names, side: () => { throw new Error("no sides") } })).toBe(null)
        expect(skin().lastError()).toContain("no sides")
    })
})

describe("Skin bind: weight transfer by nearest surface point", () => {
    test("a cuff over the wrist takes the arm's weights where it lies", () => {
        const { m, s } = arm()
        const r = bound(m, s)
        const cuff = new MeshBuilder().tube("cuff", [1.55, 0, 0], [1.95, 0, 0], 0.17, 16, 8, false)
        cuff.tube("far", [5, 5, 5], [5.2, 5, 5], 0.05, 8, 2, true)
        const cm = cuff.mesh()
        const t = skin().transfer(m, r, cm)!
        expect(t === null ? skin().lastError() : "ok").toBe("ok")
        // The far piece matches nothing: reported, still weighted.
        expect(t.fellBack).toEqual([1])
        expect(t.notices.length).toBeGreaterThan(0)
        expect(rowHealth(t).empty).toBe(0)
        let worst = 0
        for (const v of cuff.piece("cuff")) {
            const p = pos(cm, v)
            // The arm's elbow weight on its ring nearest this x.
            const ring = ringProfile(m, r, 1)
            worst = Math.max(worst, Math.abs(weightOf(t, v, 1) - at(ring, p[0])))
        }
        expect(t.matched).toBeGreaterThanOrEqual(cuff.piece("cuff").length)
        expect(worst).toBeLessThan(0.05)
    })

    test("a skirt facing away from the legs is filled in from its matched neighbours", () => {
        const { m, r } = sleevedTorso()
        // A flared skirt hanging off the hips: its top hugs the torso, its hem is far out.
        const sk = new MeshBuilder()
        sk.tube("skirt", [0, 0.35, 0], [0, 0.0, 0], 0.36, 24, 10, false)
        for (let v = 0; v < sk.pos.length / 3; v++) {
            const y = sk.pos[v * 3 + 1], flare = 1 + (0.35 - y) * 1.6
            sk.pos[v * 3] *= flare
            sk.pos[v * 3 + 2] *= flare * 0.5
        }
        const sm = sk.mesh()
        const t = skin().transfer(m, r, sm)!
        console.log(`SKIN skirt transfer: matched ${t.matched}, inpainted ${t.inpainted}, fell back ${t.fellBack.length}, ${t.milliseconds.toFixed(1)} ms`)
        expect(t.inpainted).toBeGreaterThan(0)
        expect(t.fellBack).toEqual([])
        expect(rowHealth(t).empty).toBe(0)
    })
})

describe("Skin bind: input is checked, never guessed", () => {
    test("bad meshes and skeletons are refused with a reason", () => {
        const { m, s } = arm()
        expect(skin().bind({ positions: m.positions, triangles: new Uint32Array([0, 1, 99999]) }, s)).toBe(null)
        expect(skin().lastError().includes("vertex")).toBe(true)
        expect(skin().bind(m, { at: new Float32Array([0, 0, 0, 1, 0, 0]), parents: new Int32Array([1, -1]) })).toBe(null)
        expect(skin().lastError().includes("parent")).toBe(true)
        expect(skin().bind(m, s, { joints: new Uint8Array([0, 0, 0]) })).toBe(null)
        expect(skin().lastError().includes("no joint")).toBe(true)
    })
})

describe("Skin bind: the resolution picked from the thinnest gap", () => {
    test("fingers 0.012 apart raise it until they part; the default leaves them together, and says so", () => {
        const { b, m, s } = hand(0.012)
        const pick = skin().pickResolution(m, s, { budgetMs: 60000 })!
        expect(pick === null ? skin().lastError() : "ok").toBe("ok")
        const auto = bound(m, s, { resolution: "auto", budgetMs: 60000 })
        const fixed = bound(m, s)
        const autoBleed = fingerBleed(b, m, s, auto), fixedBleed = fingerBleed(b, m, s, fixed)
        console.log(`SKIN auto resolution, fingers 0.012 apart: picked ${auto.report.resolution} (gap ${auto.report.thinnestGap.toFixed(4)}, predicted ${auto.report.predictedMs.toFixed(0)} ms, took ${auto.report.milliseconds.toFixed(0)} ms, pick ${auto.report.pickMs.toFixed(1)} ms), bleed ${autoBleed.toFixed(4)}; at 128 bleed ${fixedBleed.toFixed(4)}, ${fixed.report.closeVertices} close vertices`)
        expect(auto.report.resolution).toBe(pick.resolution)
        expect(auto.report.resolution).toBeGreaterThan(128)
        expect(pick.thinnestGap).toBeGreaterThan(0.008)
        expect(pick.thinnestGap).toBeLessThan(0.016)
        expect(autoBleed).toBeLessThan(0.01)
        expect(auto.report.closeVertices).toBe(0)
        // The control: the default resolution runs them together, and the report says why.
        expect(fixedBleed).toBeGreaterThan(0.01)
        expect(fixed.report.closeVertices).toBeGreaterThan(0)
        expect(fixed.report.notices.join(" ")).toContain("may cross the gap")
    })

    test("creases and sleeves are not gaps: the sleeved torso, arms 0.03 off it and the 0.04 hand keep the default", () => {
        const cases = [
            { name: "sleeved torso", ...torso(false) },
            { name: "torso, arms 0.03 off", ...torso(false, 0, 0.41, false) },
            { name: "hand 0.04", ...hand(0.04) },
        ]
        for (const c of cases) {
            const pick = skin().pickResolution(c.m, c.s)!
            console.log(`SKIN auto resolution, ${c.name}: ${pick.resolution} (wanted ${pick.wanted}, gap ${pick.thinnestGap.toFixed(4)}, ${pick.closeVertices} close, predicted ${pick.predictedMs.toFixed(0)} ms)`)
            expect(pick.resolution).toBe(128)
            expect(pick.closeVertices).toBe(0)
        }
    })

    test("the budget holds it, and says so", () => {
        const { m, s } = hand(0.012)
        const r = bound(m, s, { resolution: "auto", budgetMs: 1 })
        expect(r.report.wantedResolution).toBeGreaterThan(128)
        expect(r.report.resolution).toBe(128)
        expect(r.report.closeVertices).toBeGreaterThan(0)
        expect(r.report.notices.join(" ")).toContain("budget held it to 128")
    })
})

describe("Skin bind: progress and cancel", () => {
    test("progress rises to 1 through named phases, and never changes the bytes", () => {
        const { m, s } = arm()
        for (const [method, hash, phases] of [
            ["geodesic", "d97cd07a", ["resolution", "voxels", "solid", "distances", "vertices", "weights", "done"]],
            ["heat", "23596d5a", ["visibility", "factor", "solve", "weights", "done"]],
        ] as const) {
            const calls: Array<[number, string]> = []
            const r = bound(m, s, { method, onProgress: (f, phase) => { calls.push([f, phase]) } })
            const seen = [...new Set(calls.map(c => c[1]))]
            console.log(`SKIN progress ${method}: ${calls.length} calls, phases ${seen.join(" ")}`)
            expect(weightsHash(r)).toBe(hash)
            expect(seen).toEqual([...phases])
            for (let i = 1; i < calls.length; i++) expect(calls[i][0]).toBeGreaterThanOrEqual(calls[i - 1][0])
            expect(calls[0][0]).toBe(0)
            expect(calls[calls.length - 1][0]).toBe(1)
            expect(calls.length).toBeLessThan(70 * phases.length)
        }
    })

    test("false from the hook cancels at once; a throw cancels too", () => {
        const { m, s } = arm()
        let after = 0, cancelledAt = -1
        const r = skin().bind(m, s, {
            onProgress: (f, phase) => {
                if (cancelledAt >= 0) after++
                if (phase === "distances" && cancelledAt < 0) { cancelledAt = f; return false }
                return true
            },
        })
        expect(cancelledAt).toBeGreaterThan(0)
        expect(r).toBe(null)
        expect(skin().lastError()).toBe("cancelled")
        expect(after).toBe(0)
        const thrown = skin().bind(m, s, { onProgress: () => { throw new Error("stop here") } })
        expect(thrown).toBe(null)
        expect(skin().lastError()).toContain("stop here")
        // The control: the same bind without a cancel binds.
        expect(bound(m, s, { onProgress: () => true }).report.cancelled).toBe(false)
    })
})

describe("Skin bind: timing", () => {
    type Bound = NonNullable<ReturnType<NonNullable<typeof magerie.skin>["bind"]>>
    type Timed = { r: Bound; again: () => Bound }
    // A full on either platform binds one small creature, for the empty-row
    // check and the 3 s bound (#1272: all twenty binds were 30 s of every Mac
    // full and 67 s of every Windows one). The 20k bodies, the 75 joint rigs
    // and the 256 and 384 grids are the wall-time study: the Mac's timing job
    // runs them (./test.sh --timing), where both tests share them (about 40 s).
    const timingRun = magerie.getenv?.("MAGERIE_TIMING_RUN") === "1"
    let made: { results: Timed[]; autos: Timed[] } | null = null
    function measure(): { results: Timed[]; autos: Timed[] } {
        if (made) return made
        const rows: string[] = []
        // Each bind with a way to run it again: a timing outside the band is
        // timed once more and the faster one kept, as a shared machine slows
        // a pass it happens to share with another process (the box runs
        // several suites at once).
        const results: Array<{ r: Bound; again: () => Bound }> = []
        const autos: Array<{ r: Bound; again: () => Bound }> = []
        for (const tris of timingRun ? [5000, 20000] : [5000]) {
            for (const [joints, fingers] of (timingRun ? [[25, 0], [75, 5]] : [[25, 0]]) as Array<[number, number]>) {
                const { mesh, skel } = creature(tris, fingers, joints)
                for (const method of ["geodesic", "heat"] as const) {
                    const again = () => bound(mesh, skel, { method })
                    const r = again()
                    const rep = r.report
                    rows.push(`| ${rep.triangles} | ${rep.joints} | ${method} | ${rep.milliseconds.toFixed(0)} | ${rep.pickMs.toFixed(0)} | ${rep.voxelMs.toFixed(0)} | ${rep.distanceMs.toFixed(0)} | ${rep.predictedMs.toFixed(0)} | ${rep.solveMs.toFixed(0)} | ${rep.weightMs.toFixed(0)} | ${rep.fellBack.length} |`)
                    rows.push(`|   | empty rows ${rowHealth(r).empty}, shells ${rep.shells.length}, grid ${rep.grid.join("x")}, solid ${rep.solidVoxels} |`)
                    results.push({ r, again })
                }
                // The pick on the same creature, and what it costs against the prediction.
                const againAuto = () => bound(mesh, skel, { resolution: "auto" })
                const auto = againAuto()
                const a = auto.report
                rows.push(`| ${a.triangles} | ${a.joints} | auto (${a.resolution}, wanted ${a.wantedResolution}, gap ${a.thinnestGap.toFixed(3)}) | ${a.milliseconds.toFixed(0)} | ${a.pickMs.toFixed(0)} | ${a.voxelMs.toFixed(0)} | ${a.distanceMs.toFixed(0)} | ${a.predictedMs.toFixed(0)} | 0 | ${a.weightMs.toFixed(0)} | ${a.fellBack.length} |`)
                autos.push({ r: auto, again: againAuto })
                for (const res of timingRun ? [256, 384] : []) {
                    const againBig = () => bound(mesh, skel, { resolution: res })
                    const big = againBig()
                    const g = big.report
                    rows.push(`| ${g.triangles} | ${g.joints} | geodesic ${res} | ${g.milliseconds.toFixed(0)} | ${g.pickMs.toFixed(0)} | ${g.voxelMs.toFixed(0)} | ${g.distanceMs.toFixed(0)} | ${g.predictedMs.toFixed(0)} | 0 | ${g.weightMs.toFixed(0)} | ${g.fellBack.length} |`)
                    results.push({ r: big, again: againBig })
                }
            }
        }
        console.log(`SKIN timing\n| triangles | joints | method | total ms | pick ms | voxel ms | distance ms | predicted ms | heat solve ms | weights ms | fell back |\n|---|---|---|---|---|---|---|---|---|---|---|\n${rows.join("\n")}`)
        made = { results, autos }
        return made
    }

    test("5k and 20k triangles with 25 and 75 joints: no empty row, the small binds under 3 s", () => {
        const { results, autos } = measure()
        // Liveness: geodesic, heat and auto on the small creature at least.
        expect(results.length + autos.length).toBeGreaterThan(2)
        for (const { r } of [...results, ...autos]) {
            expect(rowHealth(r).empty).toBe(0)
            if (r.report.triangles < 6000 && r.report.solveMs === 0 && r.report.resolution <= 128) expect(r.report.milliseconds).toBeLessThan(3000)
        }
    })

    // The prediction against the measured pass is wall time: it runs only in
    // a lane timing-test job on the Mac (./test.sh --timing, which holds the
    // machine and prints its load), once per merge (docs/merge-gate.md), and
    // kit-verdicts refuses a merge without a green one (#1261: at a load past
    // 60 the ratio fell to 0.28 on every run). A Windows full is four shards
    // on a shared box and has no timing job: the ratio read 0.31 there on a
    // healthy tree (17 Nov), so it is the Mac's to judge.
    test("the predicted time is within 3x of the voxel pass, and the auto bind within 3x of its prediction", { mustRun: "#1261's bind-time prediction, wall time" }, () => {
        if (magerie.platform !== "macos") return skip(platform("macos", "wall time: the Mac's timing job judges it, ./test.sh --timing (docs/merge-gate.md)"))
        if (!timingRun) return skip(runState("shared machine", "wall time: a lane timing-test job runs it, ./test.sh --timing (docs/merge-gate.md)"))
        const { results, autos } = measure()
        const pass = (rep: Bound["report"]) => rep.voxelMs + rep.distanceMs
        for (const { r, again } of [...results, ...autos]) {
            if (r.report.solveMs !== 0) continue
            let actual = pass(r.report)
            if (r.report.predictedMs / actual <= 1 / 3) actual = Math.min(actual, pass(again().report))
            expect(r.report.predictedMs / actual).toBeGreaterThan(1 / 3)
            expect(r.report.predictedMs / actual).toBeLessThan(3)
        }
        for (const { r: a } of autos) expect(a.report.milliseconds).toBeLessThan(a.report.predictedMs * 3 + a.report.pickMs + 500)
    })
})
