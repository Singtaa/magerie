// The joint edits under the Skeleton node (docs/design/3d-rigging-plan.md
// section 3): stable joint ids, the ops that name joints by them, the
// weights and tracks that follow a skeleton edit, the humanoid template, and
// the .mmesh version 5 that keeps ids, orients, rotate orders and controls
// (a version 4 file loads with ids 1, 2, 3 ...). Every mesh a test makes is
// freed.

import { describe, test, expect, afterEach, beforeEach } from "./framework"
import { checkEveryOpRoundTrips } from "./mesh-round-trip"
import type { MeshOp, MeshOpOutcome, MeshJointInfo, MeshTemplateJoint } from "../src/magerie"
import { base64Decode } from "../src/document"
import { inflate } from "../src/lottie"
import { listSkeletonTemplates, parseSkeletonTemplate, parkMeshBytes, meshForNode, releaseAllMeshes } from "../src/mesh"

/** The humanoid template's joints, as the app carries them. */
function humanoid(): MeshTemplateJoint[] {
    const t = listSkeletonTemplates().find((k) => k.id === "humanoid")
    if (!t) throw new Error(`no humanoid template: ${listSkeletonTemplates().map((k) => k.id).join(" ")}`)
    return t.joints
}

const made: string[] = []

function empty(): string {
    const id = magerie.mesh!.create()!
    made.push(id)
    return id
}

/** A body whose twist bone holds still in a clip that turns the thigh and
 *  shin, conformed onto a four-joint template with a fed twist joint: the
 *  conform adds the twist joint a track at rest. */
function stillTwistBody(): string {
    const id = empty()
    run(id, { op: "skeleton", joints: [
        { name: "hips", at: [0, 1, 0] }, { name: "thigh_l", parent: "hips", at: [0.1, 0.9, 0] },
        { name: "thigh_twist_l", parent: "thigh_l", at: [0.1, 0.7, 0] }, { name: "calf_l", parent: "thigh_l", at: [0.1, 0.5, 0] },
    ] })
    const verts: [number, number, number][] = [[0, 1, 0], [0.1, 0.8, 0], [0.12, 0.6, 0], [0.1, 0.3, 0]]
    run(id, { op: "build", verts, faces: [[0, 1, 2], [0, 2, 3]], weights: [[["hips", 1]], [["thigh_l", 1]], [["thigh_twist_l", 1]], [["calf_l", 1]]] })
    const q: [number, number, number, number] = [Math.sin(0.2), 0, 0, Math.cos(0.2)]
    run(id, { op: "clip", name: "step", fps: 30, rotations: { thigh_l: [[0, 0, 0, 1], q], calf_l: [[0, 0, 0, 1], q] } })
    run(id, { op: "conformSkeleton", symmetric: false, template: { name: "Leg", joints: [
        { name: "hips", at: [0, 1, 0] }, { name: "thigh.L", parent: "hips", at: [0.1, 0.9, 0] },
        { name: "thigh.twist.L", parent: "thigh.L", at: [0.1, 0.7, 0], aim: null, twist: { from: "thigh.L", share: 0.5 } },
        { name: "shin.L", parent: "thigh.L", at: [0.1, 0.5, 0] },
    ] }, map: { joints: { hips: "hips", "thigh.L": "thigh_l", "thigh.twist.L": "thigh_twist_l", "shin.L": "calf_l" } } })
    return id
}

function run(id: string, op: MeshOp): MeshOpOutcome {
    const out = magerie.mesh!.apply(id, op)
    if (out === null) throw new Error(magerie.mesh!.lastError())
    return out
}

function refusal(id: string, op: MeshOp): string {
    return magerie.mesh!.apply(id, op) === null ? magerie.mesh!.lastError() : "taken"
}

function joints(id: string): MeshJointInfo[] {
    return magerie.mesh!.info(id)!.skeleton ?? []
}

function joint(id: string, name: string): MeshJointInfo {
    const j = joints(id).find((k) => k.name === name)
    if (!j) throw new Error(`no joint ${name}: ${joints(id).map((k) => k.name).join(" ")}`)
    return j
}

type P = [number, number, number]
const square = (y: number): P[] => [[0.1, y, 0.1], [0.1, y, -0.1], [-0.1, y, -0.1], [-0.1, y, 0.1]]

/** A tube of three rings, one a joint, on root > mid > tip, and a clip turning tip. */
function arm(): string {
    const id = empty()
    run(id, { op: "skeleton", joints: [{ name: "root", at: [0, 0, 0] }, { name: "mid", parent: "root", at: [0, 0.5, 0] }, { name: "tip", parent: "mid", at: [0, 1, 0] }] })
    run(id, { op: "loft", rings: [square(0), square(0.5), square(1)], caps: "both", weights: [[["root", 1]], [["mid", 1]], [["tip", 1]]] })
    run(id, { op: "clip", name: "wave", rotations: { mid: [[0, 0, 0, 1], [0, 0, 0.5, 0.8660254]], tip: [[0, 0, 0, 1], [0, 0, 0, 1]] } })
    return id
}

/** Each vertex's heaviest joint name, by height (a ring a joint). */
function ringJoints(id: string): Record<string, string> {
    const a = magerie.mesh!.arrays(id)!
    const names = joints(id).map((j) => j.name)
    const out: Record<string, string> = {}
    for (let v = 0; v < a.ids.length; v++) out[a.positions[v * 3 + 1].toFixed(1)] = names[a.joints![v * 4]]
    return out
}

/** A version 4 .mmesh, written as a build before joint ids wrote it: an empty
 *  mesh with root > mid > tip and a clip "wave" turning tip. */
const V4 = "TUdNRVNIBACsAAAAY2BABYxImImBgYGFGUQwFOXnl/z///8/slJmhtzMFCS+PUSwJLOAES7WABZkZWEoTyxLZWD44MgENRtuASqAqIcZeH1zLJgPVQcA"
/** A version 5 .mmesh with one joint (id 7, rotate order ZXY) and then a
 *  layer of a kind this build does not know (99), which it reads past. */
const V5_LATER = "TUdNRVNIBQBpAAAAY2BABYxImImBgYHFGMrhZGBgYAcJMGRkFhT/////P0RDgz0DBmiwZ0pmBZvGxMzCBBEDAA=="

/** stillTwistBody() as 65999067a wrote it: the clip's rotation tracks out of
 *  joint order (thigh.twist.L's, added by the conform, last), which those
 *  builds' reader refused, so the whole mesh loaded empty. */
const BAD_ORDER = "TUdNRVNIBgACBQAAlVQ9S8NAGL6msfVzcnK9OYTW0kIDbXE2U1cpGjBpIkkampOCJRhwECfndvdniKBr+zOcdXFw0rvk7vLRRPCF4y7PPc/zvpc3FxEAsIWHgEeNrslcxaMCWISDaCKk9WrVW6/UGCCsx9ev3nJxFAMiZSwXi34EMI8KN6jQOVbHKyYVKBrXUeV7zIUijJYQOIu5M18hRxdZpouMlB4wZVSECyV4tQQXH7BTHS/26YlEYFqe/4MjRw/JOL+zXw4/3vpcTxpRB8i0xqasAvpqDcPIJMknjRIeUBWaWT6S1QrVtlqtYm0tfhpsR2vftNxERPBCEYudVJlDEKueS8oM+ePuRplDkWpLygyjTKScvaRMLiopM0lYu6V9neF5DpHueLaGdKjMoXUJFajqYyhBV3N0/nA1sVzkQ+VsznDSP7yhIQw2pKbUGAUS36SdwvueNtVdlOfLzUY2sF7u5rDjIk/ax7RzkuwP8043Gx1sjgWWAxX32rYlGBmTV2BMJ07G1TdxJqg05HaQKif+NP5dR5scahQEW/fRLfCR7gHwecIvVPZ3kzTwe3LKr8PT+82gCvKxyRFAPsLC75fyfgE="

/** A .mmesh with its body changed by `edit` and stored again (deflate's
 *  stored blocks, which any reader inflates). */
function rewrite(bytes: Uint8Array, edit: (body: Uint8Array) => void): Uint8Array {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    const body = inflate(bytes.subarray(12), view.getUint32(8, true))
    edit(body)
    const blocks: number[] = []
    for (let at = 0; at < body.length || at === 0; at += 65535) {
        const n = Math.min(65535, body.length - at)
        blocks.push(at + n >= body.length ? 1 : 0, n & 255, n >> 8, ~n & 255, (~n >> 8) & 255, ...body.subarray(at, at + n))
        if (n === 0) break
    }
    const out = new Uint8Array(12 + blocks.length)
    out.set(bytes.subarray(0, 12))
    new DataView(out.buffer).setUint32(8, body.length, true)
    out.set(blocks, 12)
    return out
}

describe("Mesh joints: ids, the joint ops, the humanoid template", () => {
    let restore = () => {}
    beforeEach(() => { restore = checkEveryOpRoundTrips() })
    afterEach(() => {
        restore()
        for (const id of made.splice(0)) magerie.mesh!.release(id)
    })

    test("joints get ids 1, 2, 3 ... that a skeleton edit never renumbers", () => {
        const id = arm()
        expect(joints(id).map((j) => `${j.id}:${j.name}<${j.parentId ?? "-"}`).join(" ")).toBe("1:root<- 2:mid<1 3:tip<2")
        // The old skeleton op again, a joint added after: the names keep their ids.
        run(id, { op: "skeleton", joints: [{ name: "root", at: [0, 0, 0] }, { name: "mid", parent: "root", at: [0, 0.6, 0] }, { name: "tip", parent: "mid", at: [0, 1, 0] }, { name: "nail", parent: "tip", at: [0, 1.1, 0] }] })
        expect(joints(id).map((j) => j.id).join(" ")).toBe("1 2 3 4")
        expect(joint(id, "mid").orient).toEqual([0, 0, 0, 1])
        expect(joint(id, "mid").rotateOrder).toBe("XYZ")
    })

    test("addJoint with mirror makes a .L / .R pair, each hung on its own side", () => {
        const id = empty()
        const chest = run(id, { op: "addJoint", name: "chest", at: [0, 1.4, 0] }).joints![0]
        const arms = run(id, { op: "addJoint", name: "arm", parent: chest, at: [0.2, 1.4, 0], mirror: true }).joints!
        expect(arms.length).toBe(2)
        const hands = run(id, { op: "addJoint", name: "hand.L", parent: arms[0], at: [0.6, 1.3, 0], mirror: true }).joints!
        const byId = new Map(joints(id).map((j) => [j.id, j]))
        expect(`${byId.get(arms[0])!.name} ${byId.get(arms[1])!.name}`).toBe("arm.L arm.R")
        expect(byId.get(arms[1])!.at.map((v) => Math.round(v * 1e5) / 1e5)).toEqual([-0.2, 1.4, 0])
        expect(`${byId.get(hands[1])!.name}<${byId.get(hands[1])!.parent}`).toBe("hand.R<arm.R")
        expect(joints(id).map((j) => j.side).join(" ")).toBe("centre left right left right")
        expect(refusal(id, { op: "addJoint", name: "arm.L", at: [1, 1, 1] })).toContain("there is a joint named arm.L already")
        expect(refusal(id, { op: "addJoint", name: "x", parent: 99, at: [1, 1, 1] })).toContain("parent is the id of a joint")
    })

    test("moveJoints: children follow, the twin moves across X, one undo step", () => {
        const id = empty()
        run(id, { op: "skeletonTemplate", joints: humanoid() })
        const arm = joint(id, "arm.L"), hand = joint(id, "hand.L"), armR = joint(id, "arm.R"), handR = joint(id, "hand.R")
        const steps = magerie.mesh!.history(id)!.undo
        run(id, { op: "moveJoints", joints: [arm.id], by: [0.1, 0.05, 0], mirror: true })
        expect(magerie.mesh!.history(id)!.undo).toBe(steps + 1)
        const near = (a: number[], b: number[]) => a.every((v, i) => Math.abs(v - b[i]) < 1e-5)
        expect(near(joint(id, "arm.L").at, [arm.at[0] + 0.1, arm.at[1] + 0.05, arm.at[2]])).toBe(true)
        expect(near(joint(id, "hand.L").at, [hand.at[0] + 0.1, hand.at[1] + 0.05, hand.at[2]])).toBe(true)
        expect(near(joint(id, "arm.R").at, [armR.at[0] - 0.1, armR.at[1] + 0.05, armR.at[2]])).toBe(true)
        expect(near(joint(id, "hand.R").at, [handR.at[0] - 0.1, handR.at[1] + 0.05, handR.at[2]])).toBe(true)
        // children: "stay" leaves the hand where it was.
        run(id, { op: "moveJoints", joints: [joint(id, "arm.L").id], to: arm.at, children: "stay" })
        expect(near(joint(id, "arm.L").at, arm.at)).toBe(true)
        expect(near(joint(id, "hand.L").at, [hand.at[0] + 0.1, hand.at[1] + 0.05, hand.at[2]])).toBe(true)
        magerie.mesh!.undo(id)
        magerie.mesh!.undo(id)
        expect(near(joint(id, "arm.R").at, armR.at)).toBe(true)
    })

    test("renameJoint keeps a pair a pair; parentJoint refuses a loop", () => {
        const id = empty()
        run(id, { op: "skeletonTemplate", joints: humanoid() })
        run(id, { op: "renameJoint", joint: joint(id, "arm.L").id, name: "upperarm.L" })
        expect(joints(id).filter((j) => j.name.startsWith("upperarm")).map((j) => j.name).join(" ")).toBe("upperarm.L upperarm.R")
        expect(refusal(id, { op: "parentJoint", joint: joint(id, "pelvis").id, parent: joint(id, "shin.L").id })).toContain("cannot hang under itself")
        expect(refusal(id, { op: "renameJoint", joint: joint(id, "head").id, name: "neck" })).toContain("there is a joint named neck already")
    })

    test("removeJoints hands a joint's weight to its parent and drops its tracks; ids stay", () => {
        const id = arm()
        expect(ringJoints(id)).toEqual({ "0.0": "root", "0.5": "mid", "1.0": "tip" })
        run(id, { op: "removeJoints", joints: [joint(id, "mid").id] })
        expect(joints(id).map((j) => `${j.id}:${j.name}<${j.parent ?? "-"}`).join(" ")).toBe("1:root<- 3:tip<root")
        expect(ringJoints(id)).toEqual({ "0.0": "root", "0.5": "root", "1.0": "tip" })
        const clip = magerie.mesh!.info(id)!.clips![0]
        expect(clip.rotations).toEqual(["tip"])
        // A new joint never takes a removed one's id.
        expect(run(id, { op: "addJoint", name: "mid2", parent: 1, at: [0, 0.5, 0] }).joints).toEqual([4])
        magerie.mesh!.undo(id)
        magerie.mesh!.undo(id)
        expect(ringJoints(id)).toEqual({ "0.0": "root", "0.5": "mid", "1.0": "tip" })
    })

    test("parentJoint that reorders the list keeps every weight on its joint", () => {
        const id = arm()
        // mid under tip: tip must come first now.
        run(id, { op: "parentJoint", joint: joint(id, "tip").id, parent: joint(id, "root").id })
        run(id, { op: "parentJoint", joint: joint(id, "mid").id, parent: joint(id, "tip").id })
        expect(joints(id).map((j) => j.name).join(" ")).toBe("root tip mid")
        expect(ringJoints(id)).toEqual({ "0.0": "root", "0.5": "mid", "1.0": "tip" })
        expect(magerie.mesh!.info(id)!.clips![0].rotations).toEqual(["tip", "mid"])
    })

    test("the humanoid template file, fitted to a box: face joints, sockets as leaves, both sides", () => {
        const id = empty()
        const ids = run(id, { op: "skeletonTemplate", joints: humanoid(), box: [-0.3, 0, -0.15, 0.3, 1.6, 0.15] }).joints!
        const list = joints(id)
        expect(ids.length).toBe(list.length)
        for (const n of ["root", "pelvis", "head", "jaw", "eye.L", "lid.R", "brow.L", "shoulder.R", "index1.R", "pinky3.L", "thumb1.L", "toe.R", "socket.head", "socket.hand.R", "socket.shoulder.L", "socket.back"]) joint(id, n)
        expect(Math.abs(joint(id, "socket.head").at[1] - 1.6)).toBeLessThan(1e-4)
        expect(joint(id, "eye.L").at[0]).toBeGreaterThan(0)
        expect(list.filter((j) => j.side === "left").length).toBe(list.filter((j) => j.side === "right").length)
        // No socket has a child.
        const parents = new Set(list.map((j) => j.parent))
        expect(list.filter((j) => j.name.startsWith("socket.") && parents.has(j.name)).length).toBe(0)
        expect(refusal(id, { op: "skeletonTemplate", joints: humanoid() })).toContain("give replace: true")
        run(id, { op: "skeletonTemplate", joints: humanoid(), height: 2, replace: true })
        expect(Math.min(...joints(id).map((j) => j.id))).toBeGreaterThan(Math.max(...ids))
    })

    test("any template is data: a four-legged one from a file's text, mirrored, no code knows it", () => {
        const text = JSON.stringify({ name: "Quadruped", joints: [
            { name: "hips", at: [0, 0.6, -0.4] }, { name: "chest", parent: "hips", at: [0, 0.62, 0.3] },
            { name: "frontLeg.L", parent: "chest", at: [0.12, 0.5, 0.3] }, { name: "hindLeg.L", parent: "hips", at: [0.12, 0.5, -0.4] },
        ] })
        const t = parseSkeletonTemplate("quadruped", text)!
        const id = empty()
        run(id, { op: "skeletonTemplate", joints: t.joints, name: t.name, height: 1 })
        expect(joints(id).map((j) => `${j.name}<${j.parent ?? "-"}`).join(" ")).toBe("hips<- chest<hips frontLeg.L<chest hindLeg.L<hips frontLeg.R<chest hindLeg.R<hips")
        expect(magerie.mesh!.history(id)!.undoLabel).toBe("Add a Quadruped skeleton")
        expect(parseSkeletonTemplate("bad", "{\"joints\": [{\"name\": 3}]}")).toBe(null)
        expect(refusal(empty(), { op: "skeletonTemplate", joints: [{ name: "a", parent: "b", at: [0, 0, 0] }] })).toContain("not listed before it")
    })

    test("controls and settings: kept, saved, undone; info shows them", () => {
        const id = arm()
        run(id, { op: "controls", controls: "[{\"kind\":\"spline\"}]", settings: "{\"scale\":2}" })
        expect(magerie.mesh!.info(id)!.controls).toBe("[{\"kind\":\"spline\"}]")
        const copy = empty()
        expect(magerie.mesh!.load(copy, magerie.mesh!.toBytes(id)!)).toBe(true)
        expect(magerie.mesh!.info(copy)!.settings).toBe("{\"scale\":2}")
        magerie.mesh!.undo(id)
        expect(magerie.mesh!.info(id)!.controls).toBe(undefined)
    })

    test("a version 5 .mmesh round-trips ids, orients and rotate orders byte-equal", () => {
        const id = empty()
        run(id, { op: "skeletonTemplate", joints: humanoid() })
        // Without twist joints the file stays version 5.
        const twists = ["arm", "forearm", "thigh"].flatMap((b) => [`${b}.twist.L`, `${b}.twist.R`])
        run(id, { op: "removeJoints", joints: [joint(id, "jaw").id, ...twists.map((n) => joint(id, n).id)] })
        const bytes = magerie.mesh!.toBytes(id)!
        expect(new Uint8Array(bytes)[6]).toBe(5)
        const back = empty()
        expect(magerie.mesh!.load(back, bytes)).toBe(true)
        expect(JSON.stringify(joints(back))).toBe(JSON.stringify(joints(id)))
        expect(magerie.mesh!.info(back)!.hash).toBe(magerie.mesh!.info(id)!.hash)
        expect(new Uint8Array(magerie.mesh!.toBytes(back)!).join(",")).toBe(new Uint8Array(bytes).join(","))
    })

    test("a version 4 .mmesh loads with ids 1, 2, 3, identity orients, and its clip runs on", () => {
        const id = empty()
        expect(magerie.mesh!.load(id, base64Decode(V4))).toBe(true)
        expect(joints(id).map((j) => `${j.id}:${j.name}:${j.orient.join(",")}:${j.rotateOrder}`).join(" ")).toBe("1:root:0,0,0,1:XYZ 2:mid:0,0,0,1:XYZ 3:tip:0,0,0,1:XYZ")
        expect(magerie.mesh!.info(id)!.clips![0].rotations).toEqual(["tip"])
        // The old ops still run on it, and the joint ops too.
        run(id, { op: "clip", name: "rest", rotations: { mid: [[0, 0, 0, 1]] } })
        run(id, { op: "renameJoint", joint: 3, name: "end" })
        expect(new Uint8Array(magerie.mesh!.toBytes(id)!)[6]).toBe(5)
    })

    test("a conform that adds a still twist joint's track writes its tracks in joint order: the body reloads whole", () => {
        const id = stillTwistBody()
        const bytes = magerie.mesh!.toBytes(id)!
        const back = empty()
        expect(magerie.mesh!.load(back, bytes)).toBe(true)
        expect(magerie.mesh!.info(back)!.vertices).toBe(magerie.mesh!.info(id)!.vertices)
        expect(magerie.mesh!.info(back)!.clips!.map((c) => `${c.name}:${c.rotations.join(",")}`)).toEqual(magerie.mesh!.info(id)!.clips!.map((c) => `${c.name}:${c.rotations.join(",")}`))
    })

    test("a .mmesh whose clip tracks are out of joint order opens whole: the tracks put in order, the clip kept (the round 5 to 7 files open again)", () => {
        const id = empty()
        expect(magerie.mesh!.load(id, base64Decode(BAD_ORDER))).toBe(true)
        expect(magerie.mesh!.info(id)!.vertices).toBe(4)
        const names = joints(id).map((j) => j.name)
        expect(names).toEqual(["hips", "thigh.L", "thigh.twist.L", "shin.L", "thigh.R", "thigh.twist.R", "shin.R"])
        const turned = magerie.mesh!.info(id)!.clips!.find((c) => c.name === "step")!.rotations
        expect(turned.includes("thigh.twist.L")).toBe(true)
        expect(turned).toEqual([...turned].sort((a, b) => names.indexOf(a) - names.indexOf(b)))
        // The same as the fixed conform makes, byte for byte.
        expect(new Uint8Array(magerie.mesh!.toBytes(id)!).join(",")).toBe(new Uint8Array(magerie.mesh!.toBytes(stillTwistBody())!).join(","))
    })

    test("a clip that cannot be read is skipped and the mesh still opens: vertices, skeleton, weights; the other clips' bytes are not touched", () => {
        const bytes = new Uint8Array(base64Decode(BAD_ORDER))
        // The clip's rate (after its name, "step") made not a number.
        const broken = rewrite(bytes, (body) => {
            const name = [4, 0, 115, 116, 101, 112]
            const at = body.findIndex((_, i) => name.every((b, k) => body[i + k] === b))
            expect(at > 0).toBe(true)
            new DataView(body.buffer, body.byteOffset).setFloat32(at + name.length, NaN, true)
        })
        const id = empty()
        expect(magerie.mesh!.load(id, broken)).toBe(true)
        const info = magerie.mesh!.info(id)!
        expect(info.vertices).toBe(4)
        expect(joints(id).length).toBe(7)
        expect(info.clips ?? []).toEqual([])
        expect(magerie.mesh!.arrays(id)!.weights!.length).toBe(16)
        // Not silent: the load leaves a notice naming the clip, and a node's
        // saved mesh that opens so says it in a toast naming the node.
        expect(magerie.mesh!.lastNotice()).toContain("\"step\"")
        try {
            parkMeshBytes("mesh-joints-gap", () => broken.slice().buffer, "the mesh \"Walker\"")
            expect(magerie.mesh!.info(meshForNode("mesh-joints-gap")!)!.vertices).toBe(4)
            const toast = magerie.progress.getSnapshot().find(e => e.label === "The mesh \"Walker\" opened with a gap")
            expect(toast?.error ?? "no toast").toContain("\"step\"")
        } finally {
            releaseAllMeshes()
        }
        // The rewrite alone changes nothing: the same body stored opens with its clip.
        const same = empty()
        expect(magerie.mesh!.load(same, rewrite(bytes, () => {}))).toBe(true)
        expect(magerie.mesh!.info(same)!.clips!.length).toBe(1)
    })

    test("a version 5 .mmesh reads past a layer kind this build does not know", () => {
        const id = empty()
        expect(magerie.mesh!.load(id, base64Decode(V5_LATER))).toBe(true)
        expect(joints(id).map((j) => `${j.id}:${j.name}:${j.rotateOrder}`).join(" ")).toBe("7:hips:ZXY")
        expect(run(id, { op: "addJoint", name: "spine", parent: 7, at: [0, 1.2, 0] }).joints).toEqual([9])
    })
})
