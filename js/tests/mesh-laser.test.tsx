// The laser in the 3D editor: G (the board's laser key) turns it on over the
// viewport, a drag draws the board laser's fading trail instead of reaching
// the viewport, and Cmd held keeps the strokes until its release copies the
// window to the clipboard, as on the board (laser-pointer-overlay.test.tsx).

import {
    describeIf, test, expect, afterEach, expectElement, click, elementExists, pressKey, advanceFrames, pixelAt,
} from "./framework"
import { releaseAllMeshes } from "../src/mesh"
import { MESH_VIEW, host, mountBoard, view, state, openEditor, settle, centre, dragIn } from "./mesh-editor-harness"
import { clipboardPngSize, expectedCaptureEdge, visualTokens } from "./laser-capture-utils"

// 800 ms fade plus the removal's buffer, at 16 ms a frame.
const FADE_FRAMES = 60

function strokes(): number {
    return (magerie.getRegisteredTestIds?.() ?? []).filter((id: string) => id.startsWith("laser-stroke-core-")).length
}

function laserOn(): boolean {
    return host.editor!.laser
}

describeIf(MESH_VIEW, "3D editor - the laser", () => {
    afterEach(() => {
        magerie.injectModifierState(0)
        releaseAllMeshes()
    })

    test("G turns it on: a drag over the mesh draws a glowing trail, the camera and selection stay, the trail fades", () => {
        mountBoard()
        openEditor()
        pressKey("q", "KeyQ")
        pressKey("g", "KeyG")
        settle()
        expect(laserOn()).toBe(true)
        expectElement("mesh-editor-laser-pointer-input-layer").toBeVisible()
        expectElement("mesh-editor-laser-pointer-input-layer").toBeInsideOf("mesh-editor")
        const camera = JSON.stringify(view().getCamera())
        const selected = state().selected.length
        const at = centre()
        const before = pixelAt(at.x, at.y)
        dragIn(at, 60, 30)
        settle()
        expect(strokes()).toBe(1)
        // The trail's near-white core over the mesh, where it started.
        const lit = pixelAt(at.x, at.y)
        expect(lit.r).toBeGreaterThan(200)
        expect(lit.r + lit.g + lit.b).toBeGreaterThan(before.r + before.g + before.b + 120)
        // The drag drew; the viewport saw none of it.
        expect(JSON.stringify(view().getCamera())).toBe(camera)
        expect(state().selected.length).toBe(selected)
        advanceFrames(FADE_FRAMES)
        settle()
        expect(strokes()).toBe(0)
    })

    test("Alt held keeps the strokes, and an Alt-drag draws, not orbits; its release copies the window at the capture size, then they fade", () => {
        mountBoard()
        openEditor()
        pressKey("g", "KeyG")
        settle()
        magerie.injectModifierState(magerie.Modifier.Alt)
        advanceFrames(1)
        const camera = JSON.stringify(view().getCamera())
        const at = centre()
        dragIn(at, 50, 0, 0, magerie.Modifier.Alt)
        dragIn({ x: at.x - 80, y: at.y + 40 }, 30, 30, 0, magerie.Modifier.Alt)
        advanceFrames(FADE_FRAMES)
        expect(strokes()).toBe(2)
        // Alt is the editor's orbit; the laser's layer took both drags.
        expect(JSON.stringify(view().getCamera())).toBe(camera)
        const count = magerie.getClipboardChangeCount()
        magerie.injectModifierState(0)
        advanceFrames(1)
        expect(magerie.getClipboardChangeCount()).toBeGreaterThan(count)
        const size = clipboardPngSize()
        expect(size).not.toBe(null)
        expect(Math.max(size!.width, size!.height)).toBe(expectedCaptureEdge())
        expect(visualTokens(size!)).toBeLessThan(4785)
        advanceFrames(FADE_FRAMES)
        expect(strokes()).toBe(0)

        // The laser off, an Alt-drag orbits again.
        pressKey("v", "KeyV")
        settle()
        expect(laserOn()).toBe(false)
        dragIn(centre(), 80, 0, 0, magerie.Modifier.Alt)
        settle()
        expect(strokes()).toBe(0)
        expect(JSON.stringify(view().getCamera())).not.toBe(camera)
    })

    test("Escape turns the laser off and the editor stays; a tool key and V turn it off too, G again does not", () => {
        mountBoard()
        openEditor()
        pressKey("g", "KeyG")
        settle()
        expect(laserOn()).toBe(true)
        pressKey("Escape", "Escape")
        settle()
        expect(laserOn()).toBe(false)
        expect(elementExists("mesh-editor")).toBe(true)
        pressKey("g", "KeyG")
        settle()
        expect(laserOn()).toBe(true)
        pressKey("e", "KeyE")
        settle()
        expect(laserOn()).toBe(false)
        expect(state().tool).toBe("rotate")
        // G only turns it on, as on the board; V turns it off.
        pressKey("g", "KeyG")
        pressKey("g", "KeyG")
        settle()
        expect(laserOn()).toBe(true)
        pressKey("v", "KeyV")
        settle()
        expect(laserOn()).toBe(false)
        // Off, a drag reaches the viewport again: Rotate's drag orbits nothing
        // and draws no trail.
        dragIn(centre(), 40, 0)
        settle()
        expect(strokes()).toBe(0)
    })

    test("the title bar's laser button sits in the tools pill and turns it on and off", () => {
        mountBoard()
        openEditor()
        expectElement("mesh-editor-tool-laser").toBeVisible()
        expectElement("mesh-editor-tool-laser").toBeInsideOf("titlebar-tools-pill")
        click("mesh-editor-tool-laser")
        settle()
        expect(laserOn()).toBe(true)
        click("mesh-editor-tool-laser")
        settle()
        expect(laserOn()).toBe(false)
    })
})
