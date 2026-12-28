// Phase 2c, the way in and out (docs/design/3d-mesh.md 9.2): the viewport
// grows from the node's preview to the window in 280 ms while the backdrop
// fades in, and on leaving shrinks back into the node, with the board live
// under it from the first frame. Driven on the test clock.

import { describeIf, test, expect, beforeEach, afterEach, click, doubleClick, elementExists, flushAll, getRect, pixelAt } from "./framework"
import { releaseAllMeshes } from "../src/mesh"
import { MESH_EDITOR_MOTION_MS } from "../src/mesh-editor"
import { MESH_VIEW, host, mountBoard, state, settle } from "./mesh-editor-harness"

function near(a: number, b: number, within = 1.5): boolean {
    return Math.abs(a - b) <= within
}

// The transitions run on a host clock here, so a frame's phase is the time
// pushed, not how long the machine took to draw it (setAnimationClockMs).
let clock = 0

/** Moves the animations and the JS timers on by `ms` together, then draws
 *  (a frame of its own, not settle's, which runs the timers on alone). */
function step(ms: number): void {
    clock += ms
    magerie.setAnimationClockMs(clock)
    magerie.advanceTime(ms)
    flushAll()
    magerie.forceRender()
}

describeIf(MESH_VIEW, "3D editor - the way in and out", () => {
    beforeEach(() => {
        clock = 1000
        magerie.setAnimationClockMs(clock)
    })
    afterEach(() => {
        magerie.setAnimationClockMs(null)
        releaseAllMeshes()
    })

    test("opening grows the viewport from the node's preview to the window", () => {
        mountBoard()
        settle()
        const preview = getRect("mesh-preview-m1")
        expect(preview.width).toBeGreaterThan(20)
        doubleClick("node-m1")
        // The first frame: exactly over the preview.
        const start = getRect("mesh-editor-stage")
        expect(near(start.x, preview.x)).toBe(true)
        expect(near(start.y, preview.y)).toBe(true)
        expect(near(start.width, preview.width)).toBe(true)
        expect(near(start.height, preview.height)).toBe(true)
        // Drawn as the preview draws it: no grid, gizmo, view cube or outline.
        settle()
        expect(state().bare).toBe(true)
        const stage = getRect("mesh-editor-stage")
        const disc = state().cube.parts.y
        const ink = pixelAt(stage.x + disc.x, stage.y + disc.y)
        expect(ink.g - ink.r).toBeLessThan(40)
        settle()
        const full = getRect("mesh-editor")
        // Half way: between the two.
        step(MESH_EDITOR_MOTION_MS / 2)
        const mid = getRect("mesh-editor-stage")
        expect(mid.width).toBeGreaterThan(preview.width + 20)
        expect(mid.width).toBeLessThan(full.width - 20)
        expect(mid.x).toBeLessThan(preview.x)
        step(MESH_EDITOR_MOTION_MS)
        const end = getRect("mesh-editor-stage")
        expect(end).toEqual(full)
        expect(getRect("mesh-editor-viewport")).toEqual(full)
        expect(state().rendered).toBe(true)
        expect(state().bare).toBe(false)
        const landed = state().cube.parts.y
        const green = pixelAt(end.x + landed.x, end.y + landed.y)
        expect(green.g - green.r).toBeGreaterThan(50)
    })

    test("the picture that shrinks into the node wears the node's material", () => {
        const red = magerie.gpu!.createBlankTexture(64, 64, 1, 0, 0, 1)
        host.textures.set("m1", red)
        try {
            mountBoard()
            settle()
            doubleClick("node-m1")
            settle()
            step(MESH_EDITOR_MOTION_MS + 40)
            const reds = (id: string) => {
                const r = getRect(id)
                const p = pixelAt(r.x + r.width * 0.45, r.y + r.height * 0.5)
                return p.r > p.g + 60 && p.r > p.b + 60 ? "red" : JSON.stringify(p)
            }
            expect(reds("mesh-editor-stage")).toBe("red")
            click("mesh-editor-done")
            step(0)
            step(0)
            step(MESH_EDITOR_MOTION_MS / 2)
            expect(elementExists("mesh-editor-closing")).toBe(true)
            expect(reds("mesh-editor-closing-stage")).toBe("red")
        } finally {
            host.textures.clear()
            magerie.gpu!.releaseTexture(red)
        }
    })

    test("leaving hands the board back at once, and the picture shrinks into the node", () => {
        mountBoard()
        settle()
        const preview = getRect("mesh-preview-m1")
        doubleClick("node-m1")
        settle()
        step(MESH_EDITOR_MOTION_MS + 40)
        click("mesh-editor-done")
        // Its first frames lay it out at the window, then the shrink starts.
        step(0)
        step(0)
        // The editor is gone; its picture is not interactive.
        expect(elementExists("mesh-editor")).toBe(false)
        expect(elementExists("mesh-editor-closing")).toBe(true)
        const full = getRect("mesh-editor-closing")
        const start = getRect("mesh-editor-closing-stage")
        expect(near(start.width, full.width)).toBe(true)
        step(MESH_EDITOR_MOTION_MS / 2)
        const mid = getRect("mesh-editor-closing-stage")
        expect(mid.width).toBeLessThan(full.width - 20)
        expect(mid.width).toBeGreaterThan(preview.width + 20)
        // Nearly there: closing on the preview.
        step(MESH_EDITOR_MOTION_MS / 2 - 40)
        const late = getRect("mesh-editor-closing-stage")
        expect(near(late.x, preview.x, 30)).toBe(true)
        expect(near(late.width, preview.width, 30)).toBe(true)
        expect(late.width).toBeLessThan(mid.width)
        // Landed: the picture is the preview's, and goes.
        step(60)
        step(0)
        expect(elementExists("mesh-editor-closing")).toBe(false)
        // Opening again straight away works as the first time.
        doubleClick("node-m1")
        settle()
        step(MESH_EDITOR_MOTION_MS + 40)
        expect(getRect("mesh-editor-stage")).toEqual(getRect("mesh-editor"))
    })
}, { platformGated: !MESH_VIEW })
