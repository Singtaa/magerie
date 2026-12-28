// V and G inside the Mesh, UV and Skeleton editors do what they do on the
// board: V the pointer (Select, the laser off), G the laser. Inside, the
// board's own keys are not reached (edit:mesh is modal), so V was dropped
// there, and the Scene editor, modal too, had neither. With a
// Voice Note recording they do the same. V is also the viewport's vertex snap while it is
// held through a gizmo drag; both must work.

import {
    describeIf, test, expect, afterEach, click, getRect, flushAll, pressKey, pointerSequence, mountTestHarness, doubleClick, elementExists, stubNative,
} from "./framework"
import React from "react"
import { registerUiIcons } from "../src/components"
import { createGraphNode } from "../src/node-graph"
import { releaseAllMeshes } from "../src/mesh"
import { releaseAllScenes } from "../src/scene"
import { setVoiceHost, startVoiceNote, getVoiceState, openVoicePanel, closeVoicePanel, voiceSurface } from "../src/voice"
import { _dropVoiceNotesForTests } from "../src/voice/testing"
import * as scene from "./scene-editor-harness"
import { MESH_VIEW, Host, host, mountBoard, openEditor, settle, finishMotion, state, centre, clickIn, dragIn, findHandle, flyoutRow, pickMode } from "./mesh-editor-harness"

function tap(key: string): void {
    pressKey(key, `Key${key.toUpperCase()}`)
    settle()
}

function edge(type: "down" | "up", key: string): void {
    magerie.injectKeyboardEvent(type, key, `Key${key.toUpperCase()}`)
    flushAll()
    settle()
}

/** A Voice Note recording, on a made engine: the editors' keys must not mind. */
function record(): void {
    stubNative(magerie.voice, "availability", () => "")
    stubNative(magerie.voice, "needsModel", () => false)
    stubNative(magerie.voice, "mics", () => [])
    stubNative(magerie.voice, "nowMs", () => 0)
    stubNative(magerie.voice, "start", () => true)
    stubNative(magerie.voice, "stop", () => {})
    stubNative(magerie.voice, "cancel", () => {})
    setVoiceHost({
        getBoard: () => ({ name: "Pairs", target: "4120/w1", windowId: "w1", doc: "0" }),
        getViewport: () => null, getSelection: () => [], getTool: () => "pointer",
        getGraph: () => ({ nodes: [], connections: [] }), getParams: () => ({}), subscribeEdits: () => () => {},
    })
    openVoicePanel()
    expect(startVoiceNote()).toBe(true)
    settle()
    expect(getVoiceState().phase).toBe("listening")
}

function stopRecording(): void {
    closeVoicePanel()
    setVoiceHost(null)
    _dropVoiceNotesForTests()
}

function laserThenPointer(where: string): void {
    tap("g")
    expect(`${where}: laser ${host.editor!.laser}`).toBe(`${where}: laser true`)
    tap("v")
    expect(`${where}: laser ${host.editor!.laser}, ${host.editor!.tool}`).toBe(`${where}: laser false, select`)
}

describeIf(MESH_VIEW, "3D editor - V and G, the board's pointer and laser keys", () => {
    afterEach(() => {
        host.left = null
        releaseAllMeshes()
    })

    test("over the 3D view, from any tool: G is the laser, G again keeps it, V is Select", () => {
        mountBoard()
        openEditor()
        laserThenPointer("as it opened")
        for (const tool of ["w", "e", "r", "b"]) {
            tap(tool)
            laserThenPointer(`after ${tool}`)
        }
        tap("g")
        tap("g")
        expect(host.editor!.laser).toBe(true)
        dragIn(centre(), 40, 20)
        tap("v")
        expect(host.editor!.laser).toBe(false)
        clickIn(centre())
        laserThenPointer("after a click on the mesh")
        tap("w")
        tap("q")
        expect(host.editor!.tool).toBe("select")
    })

    test("after a press in the UV Editor, on the Hierarchy and on the title bar, both keys still work", () => {
        mountBoard()
        openEditor()
        flyoutRow("mesh-editor-uv")
        const uv = getRect("mesh-editor-uv-view")
        clickIn({ x: uv.x + uv.width / 2, y: uv.y + uv.height / 2 })
        settle()
        expect(magerie.getFocusedTestId()).toBe("mesh-editor-uv-view")
        laserThenPointer("the UV Editor")
        // A gizmo tool in hand and the UV Editor holding the keys: V has no
        // snap to be there, so it picks at once.
        tap("w")
        expect(state().tool).toBe("move")
        tap("v")
        expect(host.editor!.tool).toBe("select")
        flyoutRow("mesh-editor-parts")
        const dock = getRect("mesh-editor-parts-dock")
        clickIn({ x: dock.x + dock.width / 2, y: dock.y + 20 })
        settle()
        laserThenPointer("the Hierarchy")
        click("mesh-editor-tool-laser")
        settle()
        expect(host.editor!.laser).toBe(true)
        tap("v")
        expect(host.editor!.laser).toBe(false)
    })

    test("V tapped with a gizmo up picks Select on the release, and the gizmo goes", () => {
        mountBoard()
        openEditor()
        tap("w")
        edge("down", "v")
        expect(state().tool).toBe("move")
        edge("up", "v")
        expect(`${host.editor!.tool} ${state().tool}`).toBe("select select")
    })

    test("V held before or during a gizmo drag still snaps to a vertex, and the tool stays", () => {
        for (const when of ["before", "during"] as const) {
            const meshId = mountBoard()
            openEditor()
            tap("w")
            pickMode("vertex")
            const els = magerie.mesh!.elements(meshId)!
            const left = Math.min(...els.verts.map(v => v.co[0]))
            const one = els.verts.find(v => v.co[0] === left)!
            const twin = els.verts.find(v => v.id !== one.id && v.co[0] !== left && v.co[1] === one.co[1] && v.co[2] === one.co[2])!
            const pick = (id: number) => {
                magerie.mesh!.apply(meshId, { op: "select", verts: [id] })
                settle()
                const r = getRect("mesh-editor-viewport")
                return { x: r.x + state().pivot!.x, y: r.y + state().pivot!.y }
            }
            // The gizmo sits on the one vertex selected: where the twin is on screen.
            const target = pick(twin.id)
            pick(one.id)
            const at = findHandle("x", 70)
            if (when === "before") edge("down", "v")
            pointerSequence([
                { type: "down", x: at.x, y: at.y, button: 0, buttons: 1 },
                { type: "move", x: at.x + 10, y: at.y + 10, button: 0, buttons: 1 },
            ])
            expect(`${when} ${state().drag}`).toBe(`${when} gizmo`)
            if (when === "during") edge("down", "v")
            // 3 px off the twin: only the snap lands on it exactly.
            const near = { x: target.x + 3, y: target.y + 2 }
            pointerSequence([
                { type: "move", x: near.x, y: near.y, button: 0, buttons: 1 },
                { type: "up", x: near.x, y: near.y, button: 0, buttons: 0 },
            ])
            edge("up", "v")
            const x = magerie.mesh!.elements(meshId)!.verts.find(v => v.id === one.id)!.co[0]
            expect(x).toBeCloseTo(twin.co[0], 5)
            expect(`${when} ${host.editor!.tool}`).toBe(`${when} move`)
            releaseAllMeshes()
        }
    })

    for (const recording of [false, true]) test(`in the Skeleton editor, in Build with the Joint tool and in Animate with Rotate${recording ? ", while a Voice Note records" : ""}`, () => {
        registerUiIcons()
        const nodes = [
            createGraphNode({ type: "skeleton", x: 80, y: 80, id: "s1", label: "Rig" }),
            createGraphNode({ type: "mesh", x: 420, y: 80, id: "m1", label: "Body" }),
        ]
        const connections = [{ id: "c1", fromNodeId: "m1", fromPortId: "m1-out-mesh", toNodeId: "s1", toPortId: "s1-in-mesh-1" }]
        mountTestHarness(<Host initial={{ nodes, connections }} withBoard />)
        flushAll()
        doubleClick("node-s1")
        settle()
        finishMotion()
        expect(elementExists("skeleton-editor-card")).toBe(true)
        if (recording) record()
        tap("j")
        expect(host.editor!.jointTool).toBe(true)
        laserThenPointer("Build")
        tap("j")
        tap("v")
        expect(host.editor!.jointTool).toBe(false)
        pressKey("Tab", "Tab")
        settle()
        expect(host.editor!.skeletonView).toBe("animate")
        tap("e")
        expect(host.editor!.tool).toBe("rotate")
        laserThenPointer("Animate")
        if (recording) stopRecording()
    })

    test("while a Voice Note records: the 3D view, the UV Editor, and after the laser drew", () => {
        mountBoard()
        openEditor()
        record()
        laserThenPointer("the 3D view, recording")
        tap("g")
        dragIn(centre(), 40, 20)
        tap("v")
        expect(host.editor!.laser).toBe(false)
        flyoutRow("mesh-editor-uv")
        const uv = getRect("mesh-editor-uv-view")
        clickIn({ x: uv.x + uv.width / 2, y: uv.y + uv.height / 2 })
        settle()
        laserThenPointer("the UV Editor, recording")
        expect(getVoiceState().phase).toBe("listening")
        stopRecording()
    })
}, { platformGated: !MESH_VIEW })

describeIf(scene.SCENE_VIEW, "Scene editor - V and G, the board's pointer and laser keys", () => {
    afterEach(() => {
        stopRecording()
        mountTestHarness(null)
        releaseAllScenes()
        scene.host.left = null
    })

    for (const recording of [false, true]) {
        test(`G is the laser, whose drag moves nothing; V is Select; Escape puts the laser away first${recording ? ", while a Voice Note records" : ""}`, () => {
            scene.mountBoard()
            scene.openEditor()
            if (recording) record()
            const editor = () => scene.host.editor!
            tap("w")
            expect(editor().tool).toBe("move")
            tap("g")
            tap("g")
            expect(editor().laser).toBe(true)
            const camera = JSON.stringify(scene.view().getCamera())
            scene.dragIn(scene.centre(), 60, 30, 0)
            const strokes = (magerie.getRegisteredTestIds?.() ?? []).filter((id: string) => id.startsWith("laser-stroke-core-"))
            expect(strokes.length).toBe(1)
            expect(JSON.stringify(scene.view().getCamera())).toBe(camera)
            expect(editor().selection.length).toBe(0)
            // A Voice Note says where the stroke was.
            expect(`${voiceSurface()!.name}, ${voiceSurface()!.placeAt(scene.centre().x, scene.centre().y)}`).toBe('the Scene editor on "Grove", the 3D view')
            tap("v")
            expect(`${editor().laser} ${editor().tool}`).toBe("false select")
            tap("g")
            pressKey("Escape", "Escape")
            settle()
            expect(`${editor().laser} ${editor().session !== null}`).toBe("false true")
            click("scene-editor-tool-laser")
            settle()
            expect(editor().laser).toBe(true)
        })
    }
}, { platformGated: !scene.SCENE_VIEW })
