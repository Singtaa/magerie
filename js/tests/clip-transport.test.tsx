// Clip playback (the scene stage design, the rig half): the blend and the
// marks every player uses (the scene stage reads the same native calls), and
// the 3D editor's transport: a clip plays in the viewport, pauses, steps a
// frame, scrubs, and leaves the mesh and the undo history as they were.

import { describe, describeIf, test, expect, afterEach, getText, elementExists, expectElement, auditLayout, click, readRegion } from "./framework"
import type { MeshOp } from "../src/magerie"
import { releaseAllMeshes } from "../src/mesh"
import { MESH_VIEW, host, mountBoard, openEditor, settle, view } from "./mesh-editor-harness"

type P = [number, number, number]
type Q = [number, number, number, number]

const square = (y: number): P[] => [[0.1, y, 0.1], [0.1, y, -0.1], [-0.1, y, -0.1], [-0.1, y, 0.1]]
const aboutZ = (angle: number): Q => [0, 0, Math.sin(angle / 2), Math.cos(angle / 2)]
const near = (x: number, y: number, eps = 1e-5) => Math.abs(x - y) < eps

/** The rig ops of a tube of three rings on three joints, with two clips:
 *  "bend" turns the middle joint a quarter over one second (fps 2, three
 *  keys) and holds, with a mark at half a second; "wave" turns it the other
 *  way and loops, a mark a quarter second in. */
function armOps(): MeshOp[] {
    return [
        { op: "skeleton", joints: [
            { name: "root", at: [0, 0, 0] },
            { name: "mid", parent: "root", at: [0, 0.5, 0] },
            { name: "tip", parent: "mid", at: [0, 1, 0] },
        ] },
        { op: "loft", rings: [square(0), square(0.5), square(1)], caps: "both", weights: [[["root", 1]], [["mid", 1]], [["tip", 1]]] },
        { op: "clip", name: "bend", fps: 2, markers: { cast: 0.5 }, rotations: { mid: [aboutZ(0), aboutZ(Math.PI / 4), aboutZ(Math.PI / 2)] } },
        { op: "clip", name: "wave", fps: 2, loop: true, markers: { swing: 0.25 }, rotations: { mid: [aboutZ(0), aboutZ(-Math.PI / 4), aboutZ(-Math.PI / 2)] } },
    ]
}

function apply(id: string, ops: MeshOp[]): void {
    for (const op of ops) if (!magerie.mesh!.apply(id, op)) throw new Error(magerie.mesh!.lastError())
}

describe("clip playback (engine)", () => {
    const made: string[] = []
    afterEach(() => { for (const id of made.splice(0)) magerie.mesh!.release(id) })
    const arm = () => {
        const id = magerie.mesh!.create()!
        made.push(id)
        apply(id, armOps())
        return id
    }

    test("one layer at full weight is posed's answer; no layer is the rest", () => {
        const id = arm()
        for (const t of [0, 0.3, 0.75, 1]) {
            const a = magerie.mesh!.posed(id, "bend", t)!
            const b = magerie.mesh!.poseLayers(id, [{ clip: "bend", time: t }])!
            expect(Array.from(b.positions).every((v, i) => near(v, a.positions[i]))).toBe(true)
            expect(Array.from(b.joints).every((v, i) => near(v, a.joints[i]))).toBe(true)
        }
        const rest = magerie.mesh!.posed(id)!
        const none = magerie.mesh!.poseLayers(id, [])!
        expect(Array.from(none.positions).every((v, i) => near(v, rest.positions[i]))).toBe(true)
    })

    test("a cross-fade turns by the weights: bend and wave half and half cancel; bend over rest at a half is half the turn", () => {
        const id = arm()
        // The tip joint is at joints[32 + 12..14]. A quarter one way and a quarter the other, half each: back at rest.
        // (A looping clip at its length is back at its start, so wave is read just before.)
        const both = magerie.mesh!.poseLayers(id, [{ clip: "bend", time: 1, weight: 0.5 }, { clip: "wave", time: 0.75, weight: 0.5 }, { clip: "wave", time: 0.75, weight: 0 }])! // a weight 0 layer counts for nothing
        const wave = magerie.mesh!.posed(id, "wave", 0.75)!
        const bend = magerie.mesh!.posed(id, "bend", 0.75)!
        // bend at its end (+90) and wave at 0.75 (-67.5): half each is +11.25 degrees about the middle joint.
        const tipAngle = (pose: { joints: Float32Array }) => Math.atan2(-pose.joints[44], pose.joints[45] - 0.5)
        console.log(`tip angles: both ${tipAngle(both)}, wave ${tipAngle(wave)}, bend ${tipAngle(bend)}`)
        expect(near(tipAngle(both), (Math.PI / 2 - 3 * Math.PI / 8) / 2, 1e-4)).toBe(true)
        expect(near(tipAngle(wave), -3 * Math.PI / 8, 1e-3) && near(tipAngle(bend), 3 * Math.PI / 8, 1e-3)).toBe(true)
        // The same turn the other way, half each: back at rest.
        const cancel = magerie.mesh!.poseLayers(id, [{ clip: "bend", time: 0.75, weight: 0.5 }, { clip: "wave", time: 0.75, weight: 0.5 }])!
        expect(near(cancel.joints[44], 0) && near(cancel.joints[45], 1)).toBe(true)
        // A quarter turn faded half in over the rest: an eighth turn, slerped (not the chord's midpoint).
        const half = magerie.mesh!.poseLayers(id, [{ clip: null, time: 0, weight: 0.5 }, { clip: "bend", time: 1, weight: 0.5 }])!
        expect(near(half.joints[44], -0.5 * Math.SQRT1_2) && near(half.joints[45], 0.5 + 0.5 * Math.SQRT1_2)).toBe(true)
        // A weight's scale does not matter, only the share.
        const scaled = magerie.mesh!.poseLayers(id, [{ clip: null, time: 0, weight: 3 }, { clip: "bend", time: 1, weight: 3 }])!
        expect(Array.from(scaled.positions).every((v, i) => near(v, half.positions[i]))).toBe(true)
        expect(magerie.mesh!.poseLayers(id, [{ clip: "nope", time: 0 }])).toBe(null)
        expect(magerie.mesh!.lastError()).toBe("the mesh has no clip named nope")
    })

    test("a clip's marks in a span of a play, half-open, each lap of a loop", () => {
        const id = arm()
        expect(magerie.mesh!.clipMarks(id, "bend", 0, 0.5)).toEqual([])
        expect(magerie.mesh!.clipMarks(id, "bend", 0.5, 0.6)).toEqual([{ name: "cast", time: 0.5 }])
        // A clip that holds has its mark once; three laps of a one-second loop have it at each.
        expect(magerie.mesh!.clipMarks(id, "bend", 0, 3)!.map(m => m.time)).toEqual([0.5])
        expect(magerie.mesh!.clipMarks(id, "wave", 0, 3)).toEqual([{ name: "swing", time: 0.25 }, { name: "swing", time: 1.25 }, { name: "swing", time: 2.25 }])
    })
})

/** Waits real time while the app ticks: playback reads the wall clock. */
function playFor(ms: number): void {
    const start = Date.now()
    while (Date.now() - start < ms) settle()
}

function frameText(): string {
    return getText("mesh-editor-transport-frame")
}

describeIf(MESH_VIEW, "clip playback - the 3D editor's transport", () => {
    afterEach(() => {
        host.left = null
        releaseAllMeshes()
    })

    test("play moves the mesh in the viewport, pause holds, a step is one frame, a scrub lands exactly; the mesh and undo are untouched", () => {
        const meshId = mountBoard()
        const scratch = magerie.mesh!.create()!
        apply(scratch, armOps())
        magerie.mesh!.load(meshId, magerie.mesh!.toBytes(scratch)!)
        magerie.mesh!.release(scratch)
        openEditor()
        expectElement("mesh-editor-transport").toBeVisible()
        // Two clips: a menu of them, the first chosen.
        expectElement("mesh-editor-transport-clip-toggle").toBeVisible()
        expect(frameText()).toBe("0 / 2")
        for (const id of ["mesh-editor-transport-frame", "mesh-editor-transport-speed-text"]) {
            expectElement(id).toMeetWCAG("AA", "mesh-editor-transport")
            expectElement(id).toBeInsideOf("mesh-editor-transport")
        }
        expectElement("mesh-editor-transport").toBeInsideOf("mesh-editor-viewport")
        // At time 0 the scrub's fill is empty by design.
        expect(auditLayout("mesh-editor-transport").filter(i => i.severity === "error" && i.testId !== "mesh-editor-transport-slider-fill")).toHaveLength(0)
        const restCo = magerie.mesh!.elements(meshId)!.verts.map(v => v.co)
        const steps = host.log!.getState().undoCount
        const atRest = readRegion("mesh-editor-viewport").data

        // Play: the clock runs on its own and the viewport draws the pose.
        click("mesh-editor-transport-play")
        settle()
        playFor(400)
        expect(view().viewState()!.drag).toBe("none")
        const moving = readRegion("mesh-editor-viewport").data
        let differ = 0
        for (let i = 0; i < moving.length; i += 4) if (Math.abs(moving[i] - atRest[i]) + Math.abs(moving[i + 1] - atRest[i + 1]) > 40) ++differ
        console.log(`playing: ${differ} pixels moved, ${frameText()}`)
        expect(differ).toBeGreaterThan(200)

        // Pause holds the time.
        click("mesh-editor-transport-play")
        settle()
        const held = frameText()
        playFor(200)
        expect(frameText()).toBe(held)

        // Scrub to the start, then a step forward is one frame.
        view().setPlayback({ clip: "bend", time: 0 })
        settle()
        expect(frameText()).toBe("0 / 2")
        click("mesh-editor-transport-forward")
        settle()
        expect(frameText()).toBe("1 / 2")
        click("mesh-editor-transport-back")
        settle()
        expect(frameText()).toBe("0 / 2")
        // At time 0 the pose is the rest: the viewport is the rest's picture again.
        const back = readRegion("mesh-editor-viewport").data
        let off = 0
        for (let i = 0; i < back.length; i += 4) if (Math.abs(back[i] - atRest[i]) > 40) ++off
        expect(off).toBeLessThan(20)

        // Shown, never kept.
        expect(magerie.mesh!.elements(meshId)!.verts.map(v => v.co)).toEqual(restCo)
        expect(host.log!.getState().undoCount).toBe(steps)
    })

    test("speed cycles 1x 0.5x 0.25x 2x; a mesh with no clips shows no transport", () => {
        mountBoard()
        openEditor()
        // The Cube has no rig.
        expect(elementExists("mesh-editor-transport")).toBe(false)
        host.left = null
        releaseAllMeshes()
        const second = mountBoard()
        const scratch = magerie.mesh!.create()!
        apply(scratch, armOps())
        magerie.mesh!.load(second, magerie.mesh!.toBytes(scratch)!)
        magerie.mesh!.release(scratch)
        openEditor()
        const seen: string[] = [getText("mesh-editor-transport-speed-text")]
        for (let i = 0; i < 4; i++) {
            click("mesh-editor-transport-speed")
            settle()
            seen.push(getText("mesh-editor-transport-speed-text"))
        }
        expect(seen).toEqual(["1x", "0.5x", "0.25x", "2x", "1x"])
    })
})
