// A Skeleton node's live pose (src/core/mesh/anim/LivePose.h, the rig and
// animation design section 8): the pose its rig shows now, set by whoever
// poses it. Every view of a body wearing the node skins with it, with no
// copy of the pose in the body: the 3D editor's viewport, the board's
// preview and the Scene. Not saved, not undone; a pose set for a rig other
// than the one the body wears is not shown.

import React from "react"
import { describe, describeIf, test, expect, afterEach, mountTestHarness, advanceFrames, flushAll, readRegion, diffPixels, getRect } from "./framework"
import type { Pixels } from "./framework"
import { View } from "../src/components"
import type { MeshOp, SceneOp } from "../src/magerie"
import { releaseAllMeshes, skeletonForNode, setLivePose, noteMeshChanged } from "../src/mesh"
import { MESH_VIEW, host, mountBoard, openEditor, settle } from "./mesh-editor-harness"

type P = [number, number, number]
type Q = [number, number, number, number]

const SKELETON_NODE = "skel-1"
const JOINTS = [
    { name: "root", at: [0, 0, 0] as P },
    { name: "mid", parent: "root", at: [0, 0.5, 0] as P },
    { name: "tip", parent: "mid", at: [0, 1, 0] as P },
]
const aboutZ = (angle: number): Q => [0, 0, Math.sin(angle / 2), Math.cos(angle / 2)]
const ring = (y: number): P[] => [[0.12, y, 0.12], [0.12, y, -0.12], [-0.12, y, -0.12], [-0.12, y, 0.12]]

function apply(id: string, ops: MeshOp[]): void {
    for (const op of ops) if (!magerie.mesh!.apply(id, op)) throw new Error(magerie.mesh!.lastError())
}

/** The skeleton's rig: three joints up y and a clip that bends the middle
 *  one a quarter turn about z. */
function rigSkeleton(id: string): void {
    apply(id, [
        { op: "skeleton", joints: JOINTS },
        { op: "clip", name: "bend", fps: 2, rotations: { mid: [aboutZ(0), aboutZ(Math.PI / 2)] } },
    ])
}

/** A tube up y on the same three joints (a first wear matches them by
 *  name), wearing the skeleton as SKELETON_NODE's. */
function wornBody(id: string, skeleton: string): void {
    apply(id, [
        { op: "skeleton", joints: JOINTS },
        { op: "loft", rings: [ring(0), ring(0.25), ring(0.5), ring(0.75), ring(1)], caps: "both", weights: [[["root", 1]], [["root", 1]], [["mid", 1]], [["tip", 1]], [["tip", 1]]] },
    ])
    if (!magerie.mesh!.wear(id, skeleton, SKELETON_NODE)) throw new Error(magerie.mesh!.lastError())
    expect(magerie.mesh!.wornFrom(id)).toBe(SKELETON_NODE)
}

/** The elbow bent a quarter turn: each joint's world matrix. */
function bent(skeleton: string): Float32Array {
    return magerie.mesh!.poseLayers(skeleton, [{ clip: "bend", time: 1 }])!.joints
}

const made: string[] = []
function engine(): string {
    const id = magerie.mesh!.create()!
    made.push(id)
    return id
}

function cleanup(): void {
    mountTestHarness(null)
    magerie.mesh!.setLivePose("", SKELETON_NODE, null)
    for (const id of made.splice(0)) magerie.mesh!.release(id)
    host.left = null
    releaseAllMeshes()
}

/** The middle of the 3D editor's viewport, where the body stands (the
 *  whole viewport's read is most of a test's time). */
function shot(): Pixels {
    const r = getRect("mesh-editor-viewport")
    return readRegion({ x: r.x + r.width / 2 - 150, y: r.y + r.height / 2 - 150, width: 300, height: 300 })
}

/** How many pixels of two pictures differ by more than a little. */
const moved = (a: Pixels, b: Pixels): number => diffPixels(a, b, 40).count

describe("live pose (engine)", () => {
    afterEach(cleanup)

    test("set for the skeleton's rig, read back, cleared; the wrong size is refused", () => {
        const skeleton = engine()
        rigSkeleton(skeleton)
        expect(magerie.mesh!.livePose(SKELETON_NODE)).toBe(null)
        expect(magerie.mesh!.setLivePose(skeleton, SKELETON_NODE, new Float32Array(16))).toBe(false)
        expect(magerie.mesh!.livePose(SKELETON_NODE)).toBe(null)
        const world = bent(skeleton)
        expect(world.length).toBe(48)
        expect(magerie.mesh!.setLivePose(skeleton, SKELETON_NODE, world)).toBe(true)
        const back = magerie.mesh!.livePose(SKELETON_NODE)!
        expect(Array.from(back).every((v, i) => Math.abs(v - world[i]) < 1e-6)).toBe(true)
        expect(magerie.mesh!.setLivePose(skeleton, SKELETON_NODE, null)).toBe(true)
        expect(magerie.mesh!.livePose(SKELETON_NODE)).toBe(null)
    })

    test("the body's own mesh is untouched: the pose is shown, never kept", () => {
        const skeleton = engine()
        rigSkeleton(skeleton)
        const body = engine()
        wornBody(body, skeleton)
        const rest = magerie.mesh!.elements(body)!.verts.map(v => v.co)
        expect(magerie.mesh!.setLivePose(skeleton, SKELETON_NODE, bent(skeleton))).toBe(true)
        expect(magerie.mesh!.elements(body)!.verts.map(v => v.co)).toEqual(rest)
    })
})

describeIf(MESH_VIEW, "live pose - the 3D editor and the board preview", () => {
    afterEach(cleanup)

    /** The board's Mesh node wearing the directory's Skeleton node engine. */
    function wornNode(): { meshId: string; skeleton: string } {
        const meshId = mountBoard()
        const skeleton = skeletonForNode(SKELETON_NODE)!
        rigSkeleton(skeleton)
        const scratch = magerie.mesh!.create()!
        apply(scratch, [{ op: "skeleton", joints: JOINTS }, { op: "loft", rings: [ring(0), ring(0.25), ring(0.5), ring(0.75), ring(1)], caps: "both", weights: [[["root", 1]], [["root", 1]], [["mid", 1]], [["tip", 1]], [["tip", 1]]] }])
        magerie.mesh!.load(meshId, magerie.mesh!.toBytes(scratch)!)
        magerie.mesh!.release(scratch)
        if (!magerie.mesh!.wear(meshId, skeleton, SKELETON_NODE)) throw new Error(magerie.mesh!.lastError())
        // As the board's own load and wear say it: the preview draws the body.
        noteMeshChanged("m1")
        return { meshId, skeleton }
    }

    test("the viewport skins with the live pose with no clip playing; null is the rest again; the mesh and undo are untouched", () => {
        const { meshId, skeleton } = wornNode()
        openEditor()
        const rest = shot()
        const co = magerie.mesh!.elements(meshId)!.verts.map(v => v.co)
        const steps = host.log!.getState().undoCount

        expect(setLivePose(SKELETON_NODE, bent(skeleton))).toBe(true)
        settle()
        const posed = shot()
        console.log(`viewport: ${moved(rest, posed)} pixels moved by the bend`)
        expect(moved(rest, posed)).toBeGreaterThan(200)

        expect(setLivePose(SKELETON_NODE, null)).toBe(true)
        settle()
        expect(moved(rest, shot())).toBeLessThan(20)
        expect(magerie.mesh!.elements(meshId)!.verts.map(v => v.co)).toEqual(co)
        expect(host.log!.getState().undoCount).toBe(steps)
    })

    test("a pose set before a rig edit is not shown once the body wears the new rig", () => {
        const { meshId, skeleton } = wornNode()
        openEditor()
        const rest = shot()
        expect(setLivePose(SKELETON_NODE, bent(skeleton))).toBe(true)
        settle()
        expect(moved(rest, shot())).toBeGreaterThan(200)
        // A rig edit (one more clip) makes a new rig; the body wears it.
        apply(skeleton, [{ op: "clip", name: "still", fps: 2, rotations: { mid: [aboutZ(0), aboutZ(0)] } }])
        if (!magerie.mesh!.wear(meshId, skeleton, SKELETON_NODE)) throw new Error(magerie.mesh!.lastError())
        settle()
        expect(moved(rest, shot())).toBeLessThan(20)
        // Set again for the new rig: shown.
        expect(setLivePose(SKELETON_NODE, bent(skeleton))).toBe(true)
        settle()
        expect(moved(rest, shot())).toBeGreaterThan(200)
    })

    test("the board's preview of a wearer draws the live pose", () => {
        const { skeleton } = wornNode()
        settle()
        const rest = readRegion("mesh-preview-m1")
        expect(setLivePose(SKELETON_NODE, bent(skeleton))).toBe(true)
        settle()
        const posed = readRegion("mesh-preview-m1")
        console.log(`preview: ${moved(rest, posed)} pixels moved by the bend`)
        expect(moved(rest, posed)).toBeGreaterThan(100)
        expect(setLivePose(SKELETON_NODE, null)).toBe(true)
        settle()
        expect(moved(rest, readRegion("mesh-preview-m1"))).toBeLessThan(20)
    })
})

const SCENE_VIEW = typeof magerie !== "undefined" && magerie.scene !== undefined && (magerie.platform === "macos" || magerie.platform === "windows")

describeIf(SCENE_VIEW, "live pose - the Scene", () => {
    const scenes: string[] = []
    afterEach(() => {
        for (const s of scenes.splice(0)) magerie.scene!.release(s)
        cleanup()
    })

    function sceneSettle(): void {
        advanceFrames(2)
        flushAll()
        magerie.forceRender()
    }

    test("a body with no block shows its skeleton's live pose; null is the rest again", () => {
        const skeleton = engine()
        rigSkeleton(skeleton)
        const body = engine()
        wornBody(body, skeleton)
        const snap = magerie.mesh!.snapshot(body)!
        made.push(snap)
        const scene = magerie.scene!.create()!
        scenes.push(scene)
        magerie.scene!.setWired(scene, [{ port: "in-object-1", name: "Arm", mesh: snap, albedos: [] }])
        const set: SceneOp = { op: "set", object: "Arm", field: "position", value: [0, 0, 0] }
        if (!magerie.scene!.apply(scene, set)) throw new Error(magerie.scene!.lastError())
        mountTestHarness(
            <View style={{ width: 400, height: 300 }}>
                <magerie-mesh-view testID="vp" sceneId={scene} camera={{ yaw: 0, pitch: 0, distance: 3, target: [0, 0.5, 0], fovY: 40 }}
                                   style={{ position: "absolute", left: 20, top: 20, width: 240, height: 240 }} />
            </View>,
        )
        sceneSettle()
        const rest = readRegion("vp")
        expect(magerie.mesh!.setLivePose(skeleton, SKELETON_NODE, bent(skeleton))).toBe(true)
        sceneSettle()
        const posed = readRegion("vp")
        console.log(`scene: ${moved(rest, posed)} pixels moved by the bend`)
        expect(moved(rest, posed)).toBeGreaterThan(200)
        expect(magerie.mesh!.setLivePose(skeleton, SKELETON_NODE, null)).toBe(true)
        sceneSettle()
        expect(moved(rest, readRegion("vp"))).toBeLessThan(20)
    })
}, { platformGated: !SCENE_VIEW })
