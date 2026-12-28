import { afterEach, auditLayout, click, describe, describeIf, drag, expect, expectElement, getElement, getRect, getText, readRegion, test } from "./framework"
import type { MeshCamera, MeshOp, MeshRetargetProfile, MeshViewElement } from "../src/magerie"
import { listSkeletonTemplates, meshForNode, releaseAllMeshes } from "../src/mesh"
import { createGraphNode, meshStep } from "../src/node-graph"
import { MESH_VIEW, host, mountBoard, openEditor, settle, view } from "./mesh-editor-harness"

type Joint = Extract<MeshOp, { op: "skeleton" }>["joints"][number]
type Point = [number, number, number]

function rig(id: string, longLegs: boolean, clip: boolean, scale = 1, loop = false, yaw = 0, palmYaw?: number, palmScale = 1, toeReach = 0.13): void {
    const joints: Joint[] = []
    const cos = Math.cos(yaw), sin = Math.sin(yaw)
    const scaled = ([x, y, z]: Point): Point => [(x * cos + z * sin) * scale, y * scale, (z * cos - x * sin) * scale]
    const add = (name: string, at: Point, parent?: string) => joints.push({ name, at: scaled(at), parent })
    const h = longLegs ? 1.02 : 0.9
    add("root", [0, 0, 0])
    add("pelvis", [0, h, 0], "root")
    add("spine", [0, h + 0.15, 0], "pelvis")
    add("chest", [0, 1.28, 0], "spine")
    add("neck", [0, 1.43, 0], "chest")
    add("head", [0, 1.55, 0], "neck")
    for (const s of ["L", "R"]) {
        const sign = s === "L" ? 1 : -1
        add(`shoulder.${s}`, [sign * 0.065, 1.34, 0], "chest")
        add(`arm.${s}`, [sign * 0.16, 1.32, 0], `shoulder.${s}`)
        add(`forearm.${s}`, [sign * 0.35, 1.26, 0.1], `arm.${s}`)
        add(`hand.${s}`, [sign * 0.49, 1.20, 0.24], `forearm.${s}`)
        if (palmYaw !== undefined) {
            const depth = Math.sin(palmYaw) * palmScale, span = Math.cos(palmYaw) * palmScale
            add(`thumb1.${s}`, [sign * 0.52, 1.16, 0.27], `hand.${s}`)
            add(`index1.${s}`, [sign * (0.49 + 0.07 * span), 1.215, 0.24 + 0.07 * depth], `hand.${s}`)
            add(`middle1.${s}`, [sign * (0.49 + 0.08 * span), 1.20, 0.24 + 0.08 * depth], `hand.${s}`)
            add(`pinky1.${s}`, [sign * (0.49 + 0.07 * span), 1.185, 0.24 + 0.07 * depth], `hand.${s}`)
        }
        add(`thigh.${s}`, [sign * 0.1, h, 0], "pelvis")
        add(`shin.${s}`, [sign * 0.1, h * 0.55, 0.15], `thigh.${s}`)
        add(`foot.${s}`, [sign * 0.1, 0.055, 0], `shin.${s}`)
        add(`toe.${s}`, [sign * 0.1, 0.02, toeReach], `foot.${s}`)
    }
    add("tool", [0, 1.28, 0.4], "hand.R")
    const ring = (y: number): Point[] => ([[0.12, y, 0.08], [0.12, y, -0.08], [-0.12, y, -0.08], [-0.12, y, 0.08]] as Point[]).map(scaled)
    const ops: MeshOp[] = [
        { op: "clear" },
        { op: "skeleton", joints },
        { op: "loft", rings: [ring(0.06), ring(h), ring(1.43)], caps: "both", weights: [[["foot.L", 1]], [["pelvis", 1]], [["neck", 1]]] },
    ]
    if (clip) {
        const ankle = 0.055 - h * 0.55
        const translations: Record<string, Point[]> = {
            pelvis: [[0, h, 0], [0, h - 0.05, 0], [0, h - 0.10, 0]],
            "foot.L": [[0, ankle, -0.15], [0, ankle + 0.05, -0.15], [0, ankle + 0.10, -0.15]],
            "foot.R": [[0, ankle, -0.15], [0, ankle + 0.05, -0.15], [0, ankle + 0.10, -0.15]],
            tool: [[0.49, 0.08, 0.16], [0.47, 0.10, 0.18], [0.43, 0.13, 0.19]],
        }
        ops.push({ op: "clip", name: "craft", fps: 2, loop, markers: { contact: 0.5 },
            rotations: { neck: [[0, 0, 0, 1], [0, 0.0998334, 0, 0.9950042], [0, 0.1986693, 0, 0.9800666]] },
            translations: Object.fromEntries(Object.entries(translations).map(([joint, points]) => [joint, points.map(scaled)])),
        })
    }
    for (const op of ops) if (!magerie.mesh!.apply(id, op)) throw new Error(magerie.mesh!.lastError())
}

const template = () => listSkeletonTemplates().find(t => t.id === "humanoid")!

// The knee's bend in degrees: 0 when the thigh and shin are in line.
function kneeBend(id: string, clip: string, time: number, side: string): number {
    const [a, b, c] = ["thigh", "shin", "foot"].map(name => at(id, clip, time, `${name}.${side}`))
    const u = a.map((v, i) => v - b[i]), w = c.map((v, i) => v - b[i])
    const cos = u.reduce((sum, v, i) => sum + v * w[i], 0) / Math.hypot(...u) / Math.hypot(...w)
    return 180 - Math.acos(Math.max(-1, Math.min(1, cos))) * 180 / Math.PI
}

function at(id: string, clip: string, time: number, name: string): Point {
    const j = magerie.mesh!.info(id)!.skeleton!.findIndex(x => x.name === name)
    if (j < 0) throw new Error(`No joint ${name}`)
    const world = magerie.mesh!.posed(id, clip, time)!.joints
    return [world[j * 16 + 12], world[j * 16 + 13], world[j * 16 + 14]]
}

describe("animation retargeting", () => {
    afterEach(releaseAllMeshes)

    test("maps both sides, scales the hips by leg length and preserves a planted forefoot", () => {
        const source = meshForNode("retarget-source")!
        const target = meshForNode("retarget-target")!
        rig(source, false, true)
        rig(target, true, false)
        const profile = { template: template(), clip: "craft", name: "working", sourceNode: "retarget-source" }
        const before = magerie.mesh!.info(target)!
        const inspect = magerie.mesh!.retargetClip(target, source, { ...profile, mode: "inspect" })
        if (!inspect) throw new Error(magerie.mesh!.lastError())
        expect(inspect.hipsScale).toBeGreaterThan(1.1)
        expect(inspect.chains["arm.R"].ik).toBe(true)
        expect(inspect.joints["hand.R"].target).toBe("hand.R")
        expect(inspect.joints["hand.L"].target).toBe("hand.L")
        expect(magerie.mesh!.retargetClip(target, source, { ...profile, mode: "preview" })?.clip).toBe("working")
        expect(magerie.mesh!.info(target)!.hash).toBe(before.hash)
        const applied = magerie.mesh!.retargetClip(target, source, { ...profile, mode: "apply" })
        if (!applied) throw new Error(magerie.mesh!.lastError())
        expect(applied.chains["leg.L"].maxMm!).toBeLessThan(0.1)
        expect(applied.chains["leg.L"].errorMm).toHaveLength(3)
        expect(applied.gripFrameErrorMm).toHaveLength(3)
        expect(magerie.mesh!.info(target)!.clips?.[0].markers).toEqual({ contact: 0.5 })
        expect(magerie.mesh!.info(target)!.clips?.[0].frames).toBe(3)
        const toe = at(source, "craft", 0, "toe.L")
        for (const time of [0, 0.5, 1]) {
            const foot = at(target, "working", time, "toe.L")
            expect(Math.hypot(...foot.map((v, i) => v - toe[i]))).toBeLessThan(0.0001)
        }
        const rise = at(target, "working", 1, "pelvis")[1] - at(target, "working", 0, "pelvis")[1]
        expect(Math.abs(rise + 0.1 * applied.hipsScale)).toBeLessThan(0.0001)
        expect(magerie.mesh!.retargetProfiles(target)!.working.sourceNode).toBe("retarget-source")
        expect(magerie.mesh!.undo(target)).toBe(true)
        expect(magerie.mesh!.info(target)!.hash).toBe(before.hash)
        expect(magerie.mesh!.retargetProfiles(target)).toEqual({})
        expect(magerie.mesh!.redo(target)).toBe(true)
        expect(magerie.mesh!.retargetProfiles(target)!.working.sourceNode).toBe("retarget-source")
    })

    test("a retarget run again over its clip keeps the clip's edit (ClipEdit.h)", () => {
        const source = meshForNode("retarget-source")!
        const target = meshForNode("retarget-target")!
        rig(source, false, true)
        rig(target, true, false)
        const profile = { template: template(), clip: "craft", name: "working", sourceNode: "retarget-source", mode: "apply" as const }
        if (!magerie.mesh!.retargetClip(target, source, profile)) throw new Error(magerie.mesh!.lastError())
        const ops: MeshOp[] = [
            { op: "retime", clip: "working", pins: [{ from: 1, to: 2 }] },
            { op: "clipLayer", clip: "working", layer: "Lift", add: true },
            { op: "layerKey", clip: "working", layer: "Lift", at: 0, set: [{ joint: "pelvis", move: [0, 0.05, 0] }] },
        ]
        for (const o of ops) if (!magerie.mesh!.apply(target, o)) throw new Error(magerie.mesh!.lastError())
        const lifted = at(target, "working", 2, "pelvis")[1]
        if (!magerie.mesh!.retargetClip(target, source, profile)) throw new Error(magerie.mesh!.lastError())
        const info = magerie.mesh!.info(target)!.clips!.find(c => c.name === "working")!
        expect(info.edit!.pins).toEqual([{ from: 1, to: 2 }])
        expect(info.edit!.layers.map(l => l.name)).toEqual(["Lift"])
        expect(info.length).toBeCloseTo(2, 5)
        expect(at(target, "working", 2, "pelvis")[1]).toBeCloseTo(lifted, 4)
    })

    test("preserves every joint and skinned vertex on identical and uniformly scaled rigs", () => {
        const mesh = magerie.mesh!
        const source = meshForNode("retarget-exact-source")!
        rig(source, false, true)
        for (const scale of [1, 1.5]) {
            const target = meshForNode(`retarget-exact-${scale}`)!
            rig(target, false, false, scale)
            const chains = Object.fromEntries(["arm.L", "arm.R", "leg.L", "leg.R"].map(chain => [chain, { matchSource: scale === 1 ? 1 : 0 }]))
            const result = mesh.retargetClip(target, source, { template: template(), clip: "craft", name: "transfer", chains, loop: true, mode: "apply" })
            if (!result) throw new Error(mesh.lastError())
            expect(result.frames).toBe(3)
            for (let frame = 0; frame < result.frames; frame++) {
                const from = mesh.posed(source, "craft", 0, frame)!
                const to = mesh.posed(target, "transfer", 0, frame)!
                let joints = 0
                for (let j = 12; j < from.joints.length; j += 16) {
                    joints = Math.max(joints, Math.hypot(...[0, 1, 2].map(k => to.joints[j + k] - from.joints[j + k] * scale)))
                }
                let skin = 0
                for (let i = 0; i < from.positions.length; i += 3) {
                    skin = Math.max(skin, Math.hypot(...[0, 1, 2].map(k => to.positions[i + k] - from.positions[i + k] * scale)))
                }
                expect(joints).toBeLessThan(0.0001)
                expect(skin).toBeLessThan(0.0001)
            }
            const seam = mesh.posed(target, "transfer", 1)!
            const last = mesh.posed(target, "transfer", 0, 2)!
            expect(Math.max(...last.positions.map((value, i) => Math.abs(value - seam.positions[i])))).toBeGreaterThan(0.05)
        }
    })

    test("keeps the source's knee bend when the feet differ in length and the goal is proportional", () => {
        // A source foot far longer than the target's, as on a vendor rig
        // beside a game character, with Foot IK at Match Source 0.
        const mesh = magerie.mesh!
        const source = meshForNode("retarget-feet-source")!
        const target = meshForNode("retarget-feet-target")!
        rig(source, false, false, 1, false, 0, undefined, 1, 0.3)
        rig(target, false, false, 1, false, 0, undefined, 1, 0.1)
        const turn = (degrees: number): [number, number, number, number] => [Math.sin(degrees * Math.PI / 360), 0, 0, Math.cos(degrees * Math.PI / 360)]
        const bends = [0, -10, -20]
        if (!mesh.apply(source, { op: "clip", name: "crouch", fps: 2, rotations: {
            "thigh.L": bends.map(d => turn(d)), "shin.L": bends.map(d => turn(-2 * d)),
            "thigh.R": bends.map(d => turn(d)), "shin.R": bends.map(d => turn(-2 * d)),
        } })) throw new Error(mesh.lastError())
        const chains = { "leg.L": { matchSource: 0, reach: 1 }, "leg.R": { matchSource: 0, reach: 1 } }
        if (!mesh.retargetClip(target, source, { template: template(), clip: "crouch", chains, mode: "apply" })) throw new Error(mesh.lastError())
        for (const time of [0, 0.5, 1]) {
            for (const side of ["L", "R"]) {
                const wanted = kneeBend(source, "crouch", time, side)
                expect(wanted).toBeGreaterThan(30)
                expect(Math.abs(kneeBend(target, "crouch", time, side) - wanted)).toBeLessThan(1)
            }
        }
    })

    test("preserves the initial hip heading when a clip-only rest is already turned", () => {
        const mesh = magerie.mesh!
        const source = meshForNode("retarget-turned-source")!
        const target = meshForNode("retarget-turned-target")!
        rig(source, false, true, 1, false, Math.PI / 4)
        rig(target, false, false)
        const settings = { template: template(), clip: "craft", mode: "apply" as const,
            chains: { "leg.L": { reach: 0 }, "leg.R": { reach: 0 } } }
        if (!mesh.retargetClip(target, source, settings)) throw new Error(mesh.lastError())
        expect(Math.abs(at(target, "craft", 0, "thigh.L")[2])).toBeLessThan(0.0001)
        if (!mesh.retargetClip(target, source, { ...settings, groundYaw: 0 })) throw new Error(mesh.lastError())
        const original = at(source, "craft", 0, "thigh.L")
        const retargeted = at(target, "craft", 0, "thigh.L")
        expect(Math.hypot(...original.map((v, i) => v - retargeted[i]))).toBeLessThan(0.0001)
    })

    test("aligns the palm from its centre and knuckle row when the thumb stays at a different angle", () => {
        const mesh = magerie.mesh!
        const source = meshForNode("retarget-palm-source")!
        const target = meshForNode("retarget-palm-target")!
        rig(source, false, true, 1, false, 0, Math.PI / 4)
        rig(target, true, false, 1, false, 0, -Math.PI / 6)
        const chains = { "arm.L": { reach: 0 }, "arm.R": { reach: 0 } }
        if (!mesh.retargetClip(target, source, { template: template(), clip: "craft", mode: "apply", chains })) {
            throw new Error(mesh.lastError())
        }
        for (const side of ["L", "R"]) {
            for (const [a, b] of [["hand", "middle1"], ["pinky1", "index1"]]) {
                const vector = (id: string) => at(id, "craft", 0.5, `${b}.${side}`).map((v, i) => v - at(id, "craft", 0.5, `${a}.${side}`)[i])
                const wanted = vector(source)
                const actual = vector(target)
                expect(Math.hypot(...actual.map((v, i) => v - wanted[i]))).toBeLessThan(0.0001)
            }
        }
    })

    test("reaches a moving left grip in the right hand's tool frame", () => {
        const mesh = magerie.mesh!
        const source = meshForNode("retarget-grip-source")!
        const target = meshForNode("retarget-grip-target")!
        rig(source, false, true)
        rig(target, true, false)
        const offset: Point = [0.20, -0.05, -0.14]
        const report = mesh.retargetClip(target, source, { template: template(), clip: "craft", mode: "apply",
            grips: { "arm.L": { joint: "tool", offset } },
        })
        if (!report) throw new Error(mesh.lastError())
        expect(Math.max(...report.gripFrameErrorMm)).toBeLessThan(0.1)
        for (const time of [0, 0.5, 1]) {
            const tool = at(source, "craft", time, "tool")
            const wrist = at(target, "craft", time, "hand.L")
            expect(Math.hypot(...wrist.map((v, i) => v - tool[i] - offset[i]))).toBeLessThan(0.0001)
        }
    })

    test("keeps a two-hand grip when both goals must move into reach", () => {
        const mesh = magerie.mesh!
        const source = meshForNode("retarget-coupled-source")!
        const target = meshForNode("retarget-coupled-target")!
        rig(source, false, true)
        rig(target, true, false)
        const profile: MeshRetargetProfile = {
            template: template(), clip: "craft", name: "coupled",
            chains: { "arm.L": { offset: [0.1, 0, 0.8] }, "arm.R": { offset: [-0.1, 0, 0.8] } },
        }
        const independent = mesh.retargetClip(target, source, { ...profile, mode: "apply" })
        const coupled = mesh.retargetClip(target, source, { ...profile, mode: "apply", holdGrip: true })
        if (!independent || !coupled) throw new Error(mesh.lastError())
        expect(Math.max(...independent.gripFrameErrorMm)).toBeGreaterThan(5)
        expect(Math.max(...coupled.gripFrameErrorMm)).toBeLessThan(0.1)
    })

    test("aims the support wrist at the target's mounted tool and leaves the holding wrist in place", () => {
        const mesh = magerie.mesh!
        const source = meshForNode("retarget-mounted-source")!
        const target = meshForNode("retarget-mounted-target")!
        rig(source, false, true)
        rig(target, true, false)
        const settings = { template: template(), clip: "craft", mode: "apply" as const,
            chains: { "arm.R": { offset: [0.08, 0.06, -0.12] as Point } } }
        if (!mesh.retargetClip(target, source, { ...settings, name: "free" })) throw new Error(mesh.lastError())
        const offset: Point = [0.80, 0, 0]
        const mounted = mesh.retargetClip(target, source, { ...settings, name: "mounted",
            toolGrip: { offset, rotation: [Math.sin(Math.PI / 12), 0, 0, Math.cos(Math.PI / 12)] } })
        if (!mounted) throw new Error(mesh.lastError())
        expect(mounted.chains["arm.L"].maxMm!).toBeLessThan(0.1)
        const left = mesh.info(target)!.skeleton!.findIndex(joint => joint.name === "hand.L") * 16
        for (const time of [0, 0.5, 1]) {
            const hold = at(target, "mounted", time, "hand.R")
            const free = at(target, "free", time, "hand.R")
            expect(Math.hypot(...hold.map((v, i) => v - free[i]))).toBeLessThan(0.0001)
            const support = at(target, "mounted", time, "hand.L")
            expect(Math.hypot(...support.map((v, i) => v - hold[i] - offset[i]))).toBeLessThan(0.0001)
            const matrix = mesh.posed(target, "mounted", time)!.joints
            expect(Math.abs(Math.atan2(matrix[left + 6], matrix[left + 5]) - Math.PI / 6)).toBeLessThan(0.0001)
        }
    })

    test("copies the source's changing hand pose around the solved holding wrist", () => {
        const mesh = magerie.mesh!
        const source = meshForNode("retarget-hand-pose-source")!
        const target = meshForNode("retarget-hand-pose-target")!
        rig(source, false, false, 1, false, 0, 0)
        rig(target, false, false, 0.9, false, 0, 0, 0.8)
        const clip: MeshOp = { op: "clip", name: "hands", fps: 2,
            translations: { "hand.L": [[-0.12, -0.06, 0.20], [-0.20, -0.02, 0.18], [-0.29, 0.03, 0.17]] },
            rotations: { "hand.L": [[0, 0, 0, 1], [0.5, 0, 0, 0.8660254], [0.7071068, 0, 0, 0.7071068]] },
        }
        if (!mesh.apply(source, clip)) throw new Error(mesh.lastError())
        const profile: MeshRetargetProfile & { mode: "apply" } = { template: template(), clip: "hands", mode: "apply",
            chains: { "arm.R": { matchSource: 0, reach: 0 }, "arm.L": { matchSource: 0 },
                "leg.L": { reach: 0 }, "leg.R": { reach: 0 } },
        }
        if (!mesh.retargetClip(target, source, { ...profile, name: "independent" })) throw new Error(mesh.lastError())
        const linked = { ...profile, name: "linked", handPose: true }
        const copied = mesh.retargetClip(target, source, linked)
        if (!copied) throw new Error(mesh.lastError())
        expect(Math.max(...copied.handSpanErrorMm)).toBeLessThan(0.1)
        expect(Math.max(...copied.gripFrameErrorMm)).toBeLessThan(0.1)
        expect(copied.handDirectionErrorDeg).toHaveLength(3)
        expect(Math.max(...copied.handDirectionErrorDeg.map(angle => angle ?? 180))).toBeLessThan(0.1)
        const clear = mesh.retargetClip(target, source, { ...linked, name: "clear",
            chains: { ...profile.chains, "arm.L": { matchSource: 0, swivel: 15 } } })
        if (!clear) throw new Error(mesh.lastError())
        expect(clear.chains["arm.L"].swivel).toBe(15)
        for (const time of [0, 0.5, 1]) {
            const span = (id: string, name: string) => {
                const right = at(id, name, time, "hand.R")
                return at(id, name, time, "hand.L").map((p, i) => p - right[i])
            }
            const expected = span(source, "hands").map(p => p * 0.72)
            const error = (clipName: string) => Math.hypot(...span(target, clipName).map((p, i) => p - expected[i]))
            expect(error("independent")).toBeGreaterThan(0.020)
            expect(error("linked")).toBeLessThan(0.0001)
            expect(error("clear")).toBeLessThan(0.0001)
            const held = at(target, "linked", time, "hand.R")
            expect(held).toEqual(at(target, "independent", time, "hand.R"))
            expect(held).toEqual(at(target, "clear", time, "hand.R"))
            const elbow = at(target, "linked", time, "forearm.L")
            expect(Math.hypot(...at(target, "clear", time, "forearm.L").map((p, i) => p - elbow[i]))).toBeGreaterThan(0.005)
            const palm = (id: string, clipName: string) => {
                const wrist = at(id, clipName, time, "hand.L")
                return at(id, clipName, time, "middle1.L").map((p, i) => p - wrist[i])
            }
            expect(Math.hypot(...palm(target, "linked").map((p, i) => p - 0.72 * palm(source, "hands")[i]))).toBeLessThan(0.0001)
            expect(Math.hypot(...palm(target, "clear").map((p, i) => p - palm(target, "linked")[i]))).toBeLessThan(0.0001)
        }
    })

    test("centres a two-hand clasp on the torso and closes the skinned hand gap", () => {
        const mesh = magerie.mesh!
        const source = meshForNode("retarget-contact-source")!
        const target = meshForNode("retarget-contact-target")!
        for (const [id, halfWidth] of [[source, 0.09], [target, 0.06]] as const) {
            rig(id, false, false, 1, false, 0, 0)
            for (const [side, x] of [["L", 0.49], ["R", -0.49]] as const) {
                const ring = (y: number): Point[] => [[x + halfWidth, y, 0.275], [x + halfWidth, y, 0.205],
                    [x - halfWidth, y, 0.205], [x - halfWidth, y, 0.275]]
                const weights: [string, number][] = id === source
                    ? [[`hand.${side}`, 1]]
                    : [[`hand.${side}`, 0.95], [`forearm.${side}`, 0.05]]
                if (!mesh.apply(id, { op: "loft", rings: [ring(1.16), ring(1.24)], caps: "both", weights: [weights, weights] })) {
                    throw new Error(mesh.lastError())
                }
            }
        }
        if (!mesh.apply(source, { op: "clip", name: "clasp", fps: 2, translations: {
            "hand.L": [[-0.19, -0.06, 0.14], [-0.12, -0.06, 0.14]],
            "hand.R": [[0.35, -0.06, 0.14], [0.28, -0.06, 0.14]],
        } })) throw new Error(mesh.lastError())
        const result = mesh.retargetClip(target, source, { template: template(), clip: "clasp", name: "contact", mode: "apply", handPose: true })
        if (!result) throw new Error(mesh.lastError())
        expect(Math.max(...result.handMidpointErrorMm)).toBeLessThan(0.1)
        expect(result.sourceHandGapMm[0]!).toBeLessThan(-19)
        expect(result.targetHandGapMm[0]!).toBeGreaterThan(0)
        expect(result.targetHandGapMm[0]!).toBeLessThan(1)
        expect(Math.abs(result.targetHandGapMm[1]! - result.sourceHandGapMm[1]!)).toBeLessThan(0.1)
        expect(Math.max(...result.handContactErrorMm.map(gap => gap ?? 1000))).toBeLessThan(0.1)
        for (const time of [0, 0.5]) {
            const left = at(target, "contact", time, "hand.L")
            const right = at(target, "contact", time, "hand.R")
            expect(Math.abs((left[0] + right[0]) / 2 - 0.08)).toBeLessThan(0.0001)
        }
    })
})

describeIf(MESH_VIEW, "animation retarget review", () => {
    afterEach(() => { host.left = null; releaseAllMeshes() })

    test("opens the three-way preview, scrubs visibly and applies a chain edit as one undo step", () => {
        const sourceCamera: MeshCamera = { yaw: -30, pitch: 15, distance: 5, fovY: 35, ortho: false, target: [0, 0.75, 0] }
        const sourceNode = createGraphNode({ type: "mesh", x: 350, y: 80, id: "rt-source", label: "Explosive Crafting Clip Source",
            params: { camera: sourceCamera } })
        const referenceNode = createGraphNode({ type: "mesh", x: 650, y: 80, id: "rt-reference", label: "Unity Mecanim" })
        const target = mountBoard("rt-target", [sourceNode, referenceNode])
        rig(meshForNode(sourceNode.id)!, false, true)
        rig(meshForNode(referenceNode.id)!, true, true, 1, true)
        rig(target, true, false)
        const profile: MeshRetargetProfile & { sourceNode: string } = {
            sourceNode: sourceNode.id, referenceNode: referenceNode.id, referenceClip: "craft", clip: "craft", name: "working",
            chains: { "arm.R": { offset: [0.06, 0.05, -0.04] } },
        }
        const baked = meshStep(host.log!, "rt-target", [{ op: "retargetClip", profile }])
        if (baked.error) throw new Error(baked.error)
        openEditor("rt-target")
        expectElement("mesh-retarget-source-view").toBeVisible()
        expectElement("mesh-retarget-source-view").toBeInsideOf("mesh-editor-views")
        expectElement("mesh-retarget-reference-view").toBeVisible()
        expectElement("mesh-retarget-reference-view").toBeInsideOf("mesh-editor-views")
        const original = getElement("mesh-retarget-source-view") as MeshViewElement
        const peer = getElement("mesh-retarget-reference-view") as MeshViewElement
        expect(original.getCamera()).toEqual(sourceCamera)
        expect(peer.getCamera()).toEqual(view().getCamera())
        const mainBefore = view().getCamera()
        drag("mesh-editor-viewport", 20, 0, { modifiers: magerie.Modifier.Alt })
        settle()
        const mainAfter = view().getCamera()
        const sourceAfter = original.getCamera()
        if (!mainBefore || !mainAfter || !sourceAfter) throw new Error("The review cameras are unavailable")
        expect(Math.abs(mainAfter.yaw - mainBefore.yaw)).toBeGreaterThan(1)
        expect(Math.abs(sourceAfter.yaw - sourceCamera.yaw - (mainAfter.yaw - mainBefore.yaw))).toBeLessThan(0.01)
        expect(peer.getCamera()).toEqual(mainAfter)
        for (const kind of ["source", "target", "reference"]) {
            const id = `mesh-retarget-${kind}-label`
            expectElement(id).toBeVisible()
            expectElement(id).toBeInsideOf("mesh-editor-views")
            expectElement(id).toMeetWCAG("AA", `mesh-retarget-${kind}-caption`)
        }
        expect(getText("mesh-retarget-source-label")).toBe("Original")
        expect(getText("mesh-retarget-reference-label")).toBe("Unity Mecanim")
        view().setPlayback({ clip: "working", time: 0, playing: false })
        settle()
        const first = readRegion("mesh-retarget-reference-view").data
        const originalFirst = readRegion("mesh-retarget-source-view").data
        click("mesh-editor-transport-forward")
        settle()
        expect(getText("mesh-editor-transport-frame")).toBe("1 / 2")
        const second = readRegion("mesh-retarget-reference-view").data
        expect(second.some((value, i) => Math.abs(value - first[i]) > 40)).toBe(true)
        expect(readRegion("mesh-retarget-source-view").data.some((value, i) => Math.abs(value - originalFirst[i]) > 40)).toBe(true)
        view().setPlayback({ clip: "working", time: 1, playing: false, loop: false })
        settle()
        const last = readRegion("mesh-retarget-reference-view").data
        expect(last.some((value, i) => Math.abs(value - first[i]) > 40)).toBe(true)
        view().setPlayback({ clip: "working", time: 0.5, playing: false })
        settle()

        click("mesh-retarget-open")
        settle()
        expectElement("mesh-retarget-panel").toBeVisible()
        const panel = getRect("mesh-retarget-panel")
        expect(getRect("mesh-retarget-source-toggle").width).toBeGreaterThan(230)
        expectElement("mesh-retarget-source-toggle").toBeVisible()
        expectElement("mesh-retarget-source-toggle").toBeInsideOf("mesh-retarget-panel")
        expect(getRect("mesh-retarget-source-view").x).toBeGreaterThan(panel.x + panel.width - 1)
        expectElement("mesh-retarget-apply").toBeInsideOf("mesh-retarget-panel")
        expectElement("mesh-retarget-apply-label").toMeetWCAG("AA", "mesh-retarget-apply")
        expectElement("mesh-retarget-error-chart").toBeVisible()
        expectElement("mesh-retarget-error-chart").toBeInsideOf("mesh-retarget-panel")
        expectElement("mesh-retarget-error-mm").toMeetWCAG("AA", "mesh-retarget-panel")
        expectElement("mesh-retarget-hand-pose").toBeVisible()
        expectElement("mesh-retarget-hand-pose").toBeInsideOf("mesh-retarget-panel")
        expectElement("mesh-retarget-hand-pose-label").toMeetWCAG("AA", "mesh-retarget-panel")
        expectElement("mesh-retarget-swivel").toBeVisible()
        expectElement("mesh-retarget-swivel").toBeInsideOf("mesh-retarget-panel")
        expectElement("mesh-retarget-swivel-text").toMeetWCAG("AA", "mesh-retarget-swivel")
        expect(auditLayout("editor-host").filter(i => i.severity === "error" && i.testId?.startsWith("mesh-retarget"))).toHaveLength(0)
        const steps = host.log!.getState().undoCount
        click("mesh-retarget-hand-pose")
        settle()
        expect(getText("mesh-retarget-error-mm")).toContain("Hand spacing error")
        expect(getText("mesh-editor-transport-frame")).toBe("1 / 2")
        drag("mesh-retarget-swivel", 12, 0)
        settle()
        expect(getText("mesh-retarget-swivel-text")).not.toBe("0°")
        click("mesh-retarget-chain-toggle")
        click("mesh-retarget-chain-menu-option-leg.L")
        drag("mesh-retarget-reach", -40, 0)
        settle()
        expect(host.log!.getState().undoCount).toBe(steps)
        expectElement("mesh-retarget-plant-mm").toBeInsideOf("mesh-retarget-panel")
        click("mesh-retarget-apply")
        settle()
        expect(host.log!.getState().undoCount).toBe(steps + 1)
        expect(magerie.mesh!.retargetProfiles(target)!.working.chains?.["leg.L"]?.reach ?? 1).toBeLessThan(1)
        expect(magerie.mesh!.retargetProfiles(target)?.working.handPose).toBe(true)
        expect(magerie.mesh!.retargetProfiles(target)?.working.chains?.["arm.L"]?.swivel ?? 0).toBeGreaterThan(0)
        expect(getText("mesh-editor-transport-frame")).toBe("1 / 2")
    })
})
