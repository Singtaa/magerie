// The laser's Alt capture holds what the person sees in whichever view is
// open: the board, the 3D editor, the Skeleton editor, the Scene editor.
// Each test draws a held stroke, reads the window
// while the stroke is held (the scene the capture is taken of), lets Alt up,
// and checks the clipboard's picture against that window, pixel for pixel at
// a grid and along the stroke: the whole window, at the window's device size
// shrunk to the capture's edge. In an editor, the viewport's own pass must be
// in the picture too: the capture is unlike the viewport aimed at nothing.
// A board picture seen after an Alt try in the Skeleton editor on Windows was
// an older picture left on the clipboard by a build with no Windows PNG
// writer, and these hold the views to it on both.

import React from "react"
import {
    describe, describeIf, test, expect, afterEach, mountTestHarness, advanceFrames, pointerSequence, pressKey, doubleClick, elementExists, pixelAt,
    getRect,
} from "./framework"
import type { Pixels } from "./framework"
import type { MeshViewElement } from "../src/magerie"
import { View } from "magerie-react"
import { NodeGraph, createGraphNode } from "../src/node-graph"
import { ThemeProvider } from "../src/theme"
import { SettingsProvider } from "../src/settings"
import { TooltipProvider } from "../src/tooltip"
import { registerUiIcons } from "../src/components"
import { releaseAllMeshes } from "../src/mesh"
import { MESH_VIEW, Host, host, mountBoard, openEditor, settle, finishMotion, centre, dragIn, view } from "./mesh-editor-harness"
import { clipboardPicture, windowFrame, expectCaptureIsTheWindow, shareUnlike } from "./laser-capture-utils"
import { releaseAllScenes } from "../src/scene"
import { SCENE_VIEW, host as sceneHost, mountBoard as mountSceneBoard, openEditor as openSceneEditor, centre as sceneCentre, view as sceneView } from "./scene-editor-harness"

// Past the 800 ms fade, at 16 ms a frame: a held stroke outlives it.
const FADE_FRAMES = 60

function strokes(): number {
    return (magerie.getRegisteredTestIds?.() ?? []).filter((id: string) => id.startsWith("laser-stroke-core-")).length
}

/** Lets Alt up after the held strokes: the window as it stood, then the
 *  clipboard's picture of it. */
function releaseAndCapture(points: Array<{ x: number; y: number }>): Pixels {
    // Liveness: the stroke is on screen, held, in the laser's near-white core.
    const lit = pixelAt(points[0].x, points[0].y)
    expect(lit.r, "the held stroke is drawn where it started").toBeGreaterThan(200)
    const frame = windowFrame()
    const count = magerie.getClipboardChangeCount()
    magerie.injectModifierState(0)
    advanceFrames(1)
    expect(magerie.getClipboardChangeCount(), "Alt up wrote the clipboard").toBeGreaterThan(count)
    const shot = clipboardPicture()
    expect(shot, "the clipboard holds a picture").not.toBe(null)
    expectCaptureIsTheWindow(shot!, frame, points)
    return shot!
}

/** The camera aimed far from anything: the viewport's pass draws its
 *  backdrop alone. */
function lookAway(v: MeshViewElement): void {
    v.setCamera({ target: [5000, 5000, 5000] })
}

/** The open editor's viewport pass is in the picture: with the viewport
 *  emptied after the capture (and the strokes and the flash faded), the
 *  window over the viewport's middle shows what the pass drew there, and the
 *  capture must be unlike it. A pass the capture missed (the viewport drawn
 *  on a surface of its own, the board under it in the read) leaves them
 *  alike. */
function expectViewportInCapture(shot: Pixels, viewport: string, empty: () => void): void {
    const r = getRect(viewport)
    empty()
    advanceFrames(FADE_FRAMES)
    settle()
    const emptied = windowFrame()
    const middle = { x: r.x + r.width / 4, y: r.y + r.height / 4, width: r.width / 2, height: r.height / 2 }
    expect(shareUnlike(shot, emptied, middle), "the capture over the viewport's middle is unlike the viewport emptied").toBeGreaterThan(0.25)
}

/** A drag the laser keeps a point of at each move: its overlay keeps one at
 *  most every 16 ms of WALL clock, which the test clock does not move. */
function drawBoardStroke(points: Array<{ x: number; y: number }>, modifiers: number): void {
    pointerSequence([{ type: "down", x: points[0].x, y: points[0].y, modifiers }], { flush: "none" })
    for (let i = 1; i < points.length; i++) {
        const t0 = Date.now()
        while (Date.now() - t0 < 18) { /* spin: the gate reads Date.now() */ }
        pointerSequence([{ type: "move", x: points[i].x, y: points[i].y, modifiers }])
    }
    const last = points[points.length - 1]
    pointerSequence([{ type: "up", x: last.x, y: last.y, modifiers }])
}

function Board() {
    return (
        <SettingsProvider>
            <ThemeProvider>
                <TooltipProvider>
                    <View testID="laser-views-root" style={{ width: 1280, height: 800 }}>
                        <NodeGraph initialGraph={{ nodes: [], connections: [] }} activeDesignTool="laser-pointer" />
                    </View>
                </TooltipProvider>
            </ThemeProvider>
        </SettingsProvider>
    )
}

describe("Laser capture: the board", () => {
    afterEach(() => { magerie.injectModifierState(0) })

    test("Alt up copies the whole window as drawn, the held stroke in it, at the window's device size", () => {
        mountTestHarness(<Board />)
        advanceFrames(2)
        magerie.injectModifierState(magerie.Modifier.Alt)
        advanceFrames(1)
        const points = [{ x: 300, y: 300 }, { x: 380, y: 340 }, { x: 460, y: 380 }, { x: 540, y: 400 }, { x: 620, y: 420 }]
        drawBoardStroke(points, magerie.Modifier.Alt)
        advanceFrames(FADE_FRAMES)
        expect(strokes()).toBe(1)
        releaseAndCapture(points)
    })
})

/** A held stroke across the open editor's viewport, by the laser's G. */
function editorStroke(at = centre(), layer = "mesh-editor-laser-pointer-input-layer"): Array<{ x: number; y: number }> {
    pressKey("g", "KeyG")
    settle()
    expect(elementExists(layer), "the laser is on over the viewport").toBe(true)
    magerie.injectModifierState(magerie.Modifier.Alt)
    advanceFrames(1)
    dragIn(at, 120, 40, 0, magerie.Modifier.Alt)
    advanceFrames(FADE_FRAMES)
    expect(strokes()).toBe(1)
    return [at, { x: at.x + 60, y: at.y + 20 }, { x: at.x + 120, y: at.y + 40 }]
}

describeIf(MESH_VIEW, "Laser capture: the 3D editors", () => {
    afterEach(() => {
        magerie.injectModifierState(0)
        host.left = null
        releaseAllMeshes()
    })

    test("in the 3D editor, Alt up copies the editor as drawn, the viewport's mesh and the stroke", () => {
        mountBoard()
        openEditor()
        expect(host.editor!.session?.kind).toBe("mesh")
        expectViewportInCapture(releaseAndCapture(editorStroke()), "mesh-editor-viewport", () => { lookAway(view()) })
    })

    test("in the Skeleton editor, Alt up copies the editor as drawn, the glass body and the stroke", () => {
        const nodes = [
            createGraphNode({ type: "skeleton", x: 80, y: 80, id: "s1", label: "Rig" }),
            createGraphNode({ type: "mesh", x: 420, y: 80, id: "m1", label: "Body" }),
        ]
        const connections = [{ id: "c1", fromNodeId: "m1", fromPortId: "m1-out-mesh", toNodeId: "s1", toPortId: "s1-in-mesh-1" }]
        registerUiIcons()
        mountTestHarness(<Host initial={{ nodes, connections }} withBoard />)
        settle()
        doubleClick("node-s1")
        settle()
        finishMotion()
        expect(host.editor!.session?.kind).toBe("skeleton")
        expectViewportInCapture(releaseAndCapture(editorStroke()), "mesh-editor-viewport", () => { lookAway(view()) })
    })
})

describeIf(SCENE_VIEW, "Laser capture: the Scene editor", () => {
    afterEach(() => { magerie.injectModifierState(0); mountTestHarness(null); releaseAllScenes(); sceneHost.left = null })

    test("the capture copies the Scene editor as drawn, the viewport's scene in it", () => {
        mountSceneBoard()
        openSceneEditor()
        expect(elementExists("scene-editor-viewport")).toBe(true)
        expectViewportInCapture(releaseAndCapture(editorStroke(sceneCentre(), "scene-editor-laser-pointer-input-layer")), "scene-editor-viewport", () => { lookAway(sceneView()) })
    })
}, { platformGated: !SCENE_VIEW })
