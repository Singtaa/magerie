// Phase 2c, the view cube (docs/design/3d-mesh.md 9.3, 10): top right under
// the title bar. A click on an axis disc shows that side at once, with no
// turn, orthographic until the next orbit; a click on the cube switches
// perspective and orthographic; a drag on it orbits. The view's name shows
// under it for a moment.

import {
    describeIf, test, expect, afterEach, expectElement, getRect, getText, elementExists, moveTo, pressKey, pointerSequence, pixelAt,
    readRegion, diffPixels,
} from "./framework"
import { releaseAllMeshes } from "../src/mesh"
import type { MeshViewCubePart } from "../src/magerie"
import { MESH_VIEW, mountBoard, state, openEditor, settle, pickMode, clickIn, dragIn, findHandle } from "./mesh-editor-harness"

/** A cube part on screen. */
function part(name: MeshViewCubePart): { x: number; y: number } {
    const r = getRect("mesh-editor-viewport")
    const p = state().cube.parts[name]
    return { x: r.x + p.x, y: r.y + p.y }
}

/** Where a vertex lands on screen: selected alone, the pivot is it. */
function vertexAt(meshId: string, co: [number, number, number]): { x: number; y: number } {
    const v = magerie.mesh!.elements(meshId)!.verts.find(w => w.co.every((c, k) => Math.abs(c - co[k]) < 1e-6))!
    magerie.mesh!.apply(meshId, { op: "select", verts: [v.id] })
    settle()
    return state().pivot!
}

describeIf(MESH_VIEW, "3D editor - the view cube", () => {
    afterEach(() => releaseAllMeshes())

    test("it sits top right under the tools pill, its +Y disc green; hovering a disc lights it and nothing of the mesh", () => {
        mountBoard()
        openEditor()
        const r = getRect("mesh-editor-viewport")
        const cube = state().cube
        const pill = getRect("titlebar-tools-pill")
        expect(r.y + cube.y - 46).toBeGreaterThan(pill.y + pill.height)
        expect(r.x + r.width - (r.x + cube.x)).toBeLessThan(80)
        const y = part("y")
        const ink = pixelAt(y.x, y.y)
        expect(ink.g - ink.r).toBeGreaterThan(50)
        expect(ink.g - ink.b).toBeGreaterThan(50)
        moveTo(y.x, y.y)
        expect(state().cube.hover).toBe("y")
        expect(state().objectHover).toBe(false)
        moveTo(r.x + 40, r.y + r.height - 40)
        expect(state().cube.hover).toBe("none")
    })

    test("+Z turns to Front, flat on: a front corner and the back corner behind it land on one pixel; the name shows", () => {
        const meshId = mountBoard()
        openEditor()
        pressKey("q", "KeyQ")
        clickIn(part("z"))
        expect(getText("mesh-editor-view-name")).toBe("Front")
        expectElement("mesh-editor-view-name").toBeVisible()
        expectElement("mesh-editor-view-name").toBeInsideOf("mesh-editor")
        const cam = state().camera
        expect(cam.yaw).toBeCloseTo(0, 6)
        expect(cam.pitch).toBeCloseTo(0, 6)
        expect(cam.ortho).toBe(true)
        // The name sits under the cube.
        const name = getRect("mesh-editor-view-name")
        const r = getRect("mesh-editor-viewport")
        expect(Math.abs(name.x + name.width / 2 - (r.x + state().cube.x))).toBeLessThan(2)
        pickMode("vertex")
        // The new cube rests on the ground: its top corners at y 1.
        const front = vertexAt(meshId, [0.5, 1, 0.5])
        const back = vertexAt(meshId, [0.5, 1, -0.5])
        expect(front.x).toBeCloseTo(back.x, 3)
        expect(front.y).toBeCloseTo(back.y, 3)
    })

    // The bug: Front took about a second; a view change must be instant. The
    // turn ticked only inside a render, and that render cleared its own
    // repaint, so once the button was up nothing asked for a frame: the view
    // sat mid-turn until another frame came (the name's fade, 0.9 s later).
    // The forced renders here hid it. The press now lands the view itself, so
    // the first frame is the last.
    test("from perspective, the first frame after a click on Front is Front, flat on, and nothing moves after it", () => {
        const meshId = mountBoard()
        openEditor()
        expect(state().camera.ortho).toBe(false)
        const r = getRect("mesh-editor-viewport")
        // The middle of the viewport: the mesh, clear of the cube and its name.
        const middle = { x: r.x + r.width / 4, y: r.y + r.height / 4, width: r.width / 2, height: r.height / 2 }
        const before = readRegion(middle)
        const z = part("z")
        pointerSequence([
            { type: "down", x: z.x, y: z.y, button: 0, buttons: 1 },
            { type: "up", x: z.x, y: z.y, button: 0, buttons: 0 },
        ], { flush: "none" })
        // readRegion draws one frame: the first after the release.
        const first = readRegion(middle)
        const cam = state().camera
        expect(cam.yaw).toBeCloseTo(0, 6)
        expect(cam.pitch).toBeCloseTo(0, 6)
        expect(cam.ortho).toBe(true)
        expect(diffPixels(before, first, 8).count).toBeGreaterThan(0)
        // A second later, on both clocks, the same picture: no turn, no blend.
        const until = Date.now() + 300
        while (Date.now() < until) magerie.forceRender()
        magerie.advanceTime(1000)
        settle()
        expect(diffPixels(first, readRegion(middle), 2).count).toBe(0)
        // Flat on: the back corner lands on the front one.
        pickMode("vertex")
        // The new cube rests on the ground: its top corners at y 1.
        const front = vertexAt(meshId, [0.5, 1, 0.5])
        const back = vertexAt(meshId, [0.5, 1, -0.5])
        expect(front.x).toBeCloseTo(back.x, 3)
        expect(front.y).toBeCloseTo(back.y, 3)
    })

    test("+Y turns to Top: a box select takes all eight, the bottom four behind the top too; an Alt orbit goes back to perspective", () => {
        mountBoard()
        openEditor()
        pressKey("q", "KeyQ")
        clickIn(part("y"))
        expect(state().camera.pitch).toBeCloseTo(90, 6)
        expect(state().camera.ortho).toBe(true)
        pickMode("vertex")
        const r = getRect("mesh-editor-viewport")
        // From under the cube's widget to the bottom left: the whole mesh.
        const cube = state().cube
        dragIn({ x: r.x + 30, y: r.y + cube.y + 60 }, r.width - 220, r.height - cube.y - 90)
        // A flat view: the box selects through.
        expect(state().selected.length).toBe(8)
        dragIn({ x: r.x + 300, y: r.y + r.height - 100 }, 40, -20, 0, magerie.Modifier.Alt)
        expect(state().camera.ortho).toBe(false)
        expect(state().camera.pitch).toBeLessThan(90)
    })

    // Blender's number-pad views on the number row.
    test("1, 3 and 7 turn to Front, Right and Top, flat on, with the name shown; 5 switches the flat view off and on", () => {
        mountBoard()
        openEditor()
        const turns: Array<[string, string, number, number]> = [["1", "Digit1", 0, 0], ["3", "Digit3", 90, 0], ["7", "Digit7", 0, 90]]
        for (const [key, code, yaw, pitch] of turns) {
            pressKey("`", "Backquote")
            pressKey(key, code)
            settle()
            const cam = state().camera
            expect([key, Math.round(cam.yaw), Math.round(cam.pitch), cam.ortho]).toEqual([key, yaw, pitch, true])
        }
        expect(getText("mesh-editor-view-name")).toBe("Top")
        const yaw = state().camera.yaw
        pressKey("`", "Backquote")
        pressKey("5", "Digit5")
        settle()
        expect(state().camera.ortho).toBe(false)
        expect(state().camera.yaw).toBe(yaw)
        pressKey("`", "Backquote")
        pressKey("5", "Digit5")
        settle()
        expect(state().camera.ortho).toBe(true)
    })

    test("a small orbit from Front stays above the ground; an orbit begun off a flat view still goes under", () => {
        mountBoard()
        openEditor()
        pressKey("`", "Backquote")
        pressKey("1", "Digit1")
        settle()
        expect(state().camera.pitch).toBe(0)
        const r = getRect("mesh-editor-viewport")
        const from = { x: r.x + 300, y: r.y + r.height - 150 }
        // Up and to the right: the eye would go under the ground.
        dragIn(from, 30, -40, 0, magerie.Modifier.Alt)
        const held = state().camera
        expect([held.pitch, held.ortho, held.yaw === 0]).toEqual([0, false, false])
        // A new orbit, not from a flat view: free to look from below.
        dragIn(from, 0, -40, 0, magerie.Modifier.Alt)
        expect(state().camera.pitch).toBeLessThan(0)
    })

    test("a click on the cube switches orthographic and back, with no turn; a drag on it orbits and selects nothing", () => {
        mountBoard()
        openEditor()
        const before = state().camera
        clickIn(part("cube"))
        expect(state().camera.ortho).toBe(true)
        expect(getText("mesh-editor-view-name")).toBe("Orthographic")
        expect(state().camera.yaw).toBe(before.yaw)
        // An orbit keeps a projection chosen on the cube.
        const c = part("cube")
        pointerSequence([{ type: "down", x: c.x, y: c.y, button: 0, buttons: 1 }])
        expect(state().drag).toBe("cube")
        pointerSequence([
            { type: "move", x: c.x + 10, y: c.y, button: 0, buttons: 1 },
            { type: "move", x: c.x + 40, y: c.y + 5, button: 0, buttons: 1 },
        ])
        expect(state().drag).toBe("orbit")
        pointerSequence([{ type: "up", x: c.x + 40, y: c.y + 5, button: 0, buttons: 0 }])
        expect(state().camera.yaw).not.toBe(before.yaw)
        expect(state().camera.ortho).toBe(true)
        expect(state().objectSelected).toBe(true)
        const c2 = part("cube")
        clickIn(c2)
        expect(state().camera.ortho).toBe(false)
        expect(getText("mesh-editor-view-name")).toBe("Perspective")
    })

    test("orthographic Front: a Move on the X arrow goes as far as the pointer, at the view's metres per pixel", () => {
        const meshId = mountBoard()
        openEditor()
        clickIn(part("z"))
        pressKey("w", "KeyW")
        const cam = state().camera
        const r = getRect("mesh-editor-viewport")
        const perPixel = 2 * cam.distance * Math.tan(cam.fovY * Math.PI / 360) / r.height
        const at = findHandle("x", 70)
        const x0 = magerie.mesh!.info(meshId)!.bounds!.min[0]
        // Along the arrow (screen right in Front), with a little drift off it.
        dragIn(at, 100, 7)
        const moved = magerie.mesh!.info(meshId)!.bounds!.min[0] - x0
        expect(moved).toBeCloseTo(100 * perPixel, 4)
        expect(elementExists("mesh-editor")).toBe(true)
    })
}, { platformGated: !MESH_VIEW })
