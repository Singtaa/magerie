// The Scene editor's timeline (docs/design/shared-timeline.md, phase 3): a
// scene with anything in time docks the shared Timeline at the foot of the
// views; its rows are the scene's objects and keyed fields, its keys the
// scene's. A drag moves keys as one undo step in the board's history, a key
// mark keys a field at the playhead, a scrub sets the scene's time. The
// board is wired as App wires it (scene-editor.test.tsx's Host); the scene
// is the made tile (test-helpers/madeTileGlb.ts).

import React from "react"
import { describeIf, test, expect, afterEach, mountTestHarness, flushAll, advanceFrames, doubleClick, click, getElement, elementExists, expectElement, auditLayout, dragFromTo, pressKey } from "./framework"
import { ContextMenuProvider, AppOverlayProvider, View, registerUiIcons } from "../src/components"
import { SettingsProvider } from "../src/settings"
import { createGraphNode, useGraphActions } from "../src/node-graph"
import type { Graph, NodeGraphAction } from "../src/node-graph/types"
import type { ActionLog } from "../src/actions"
import { TitleBar } from "../src/panels"
import { useSceneEditor, SceneEditor, useSceneEditorTitleBar } from "../src/scene-editor"
import { importGlbToNode, peekSceneForNode, releaseAllScenes } from "../src/scene"
import type { MeshViewElement, SceneObjectRow, SceneOp } from "../src/magerie"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { madeTileGlb } from "./test-helpers/madeTileGlb"

const SCENE_VIEW = typeof magerie !== "undefined" && magerie.scene !== undefined && (magerie.platform === "macos" || magerie.platform === "windows")
const NODE = "s1"

const host: { log: ActionLog | null } = { log: null }
let tileCache: ReturnType<typeof madeTileGlb> | null = null
const tile = () => (tileCache ??= madeTileGlb({ pictureSize: 16 }))

function Host({ initial }: { initial: Graph }) {
    const { graph, handleAction, actionLog } = useGraphActions(initial)
    host.log = actionLog
    // As App wires it (useAppSceneEditor).
    const editor = useSceneEditor({
        onUndo: () => actionLog.undo(),
        onRedo: () => actionLog.redo(),
        getLog: () => actionLog,
    })
    const editorContent = useSceneEditorTitleBar(editor, { boardName: "Forest" })
    return (
        <SettingsProvider>
            <NodeGraphTestWrapper
                initialGraph={graph}
                actionLog={actionLog}
                onAction={(a: NodeGraphAction) => handleAction(a)}
                graphUndo={() => actionLog.undo()}
                graphRedo={() => actionLog.redo()}
                initialViewport={{ x: 0, y: 0, scale: 1 }}
                onEditMesh={() => {}}
                onEditScene={editor.editNode}
                renderAround={(board) => (
                    <ContextMenuProvider>
                        <AppOverlayProvider>
                            <View testID="editor-host" style={{ width: 1280, height: 800 }}>
                                {board}
                                <SceneEditor editor={editor} />
                                <TitleBar documentName="Forest" onAction={() => {}} editorContent={editorContent} />
                            </View>
                        </AppOverlayProvider>
                    </ContextMenuProvider>
                )}
            />
        </SettingsProvider>
    )
}

function settle(): void {
    advanceFrames(2)
    flushAll()
    magerie.forceRender()
}

const sceneId = () => peekSceneForNode(NODE)!
const picked = () => (magerie.findElementByTestId("scene-editor-viewport") as unknown as MeshViewElement).viewState()!.scene!.selected
const rows = (): SceneObjectRow[] => magerie.scene!.objects(sceneId())!
function apply(op: SceneOp) {
    const r = magerie.scene!.apply(sceneId(), op)
    if (!r) throw new Error(magerie.scene!.lastError())
    return r
}

/** Mount the board with the tile's Scene node; `keyed` keys a mesh's position at frames 0 and 30. */
function open(keyed: boolean): SceneObjectRow {
    expect(importGlbToNode(NODE, tile().bytes).ok).toBe(true)
    const mesh = rows().find(r => r.kind === "mesh")!
    if (keyed) {
        apply({ op: "key", object: mesh.id, field: "position", at: 0, value: [0, 0, 0] })
        apply({ op: "key", object: mesh.id, field: "position", at: 30, value: [3, 0, 0] })
    }
    registerUiIcons()
    const node = { ...createGraphNode({ type: "scene", x: 80, y: 80, id: NODE, label: "Grove" }), width: 320, height: 240 }
    mountTestHarness(<Host initial={{ nodes: [node], connections: [] }} />)
    settle()
    doubleClick(`node-${NODE}`)
    settle()
    settle()
    return mesh
}

type Band = { getScreenRect(): { x: number; y: number; width: number; height: number }; frameX(f: number): number; rowCenterY(id: string): number }
const band = () => getElement("scene-timeline-band") as unknown as Band
const keyFrames = (object: number, field: string) => (magerie.scene!.keys(sceneId()) ?? []).filter(k => k.object === object && k.field === field).map(k => Math.round(k.time * 30)).sort((a, b) => a - b)

describeIf(SCENE_VIEW, "Scene editor: the timeline", () => {
    afterEach(() => { mountTestHarness(null); releaseAllScenes() })

    test("a scene with nothing in time shows no timeline", () => {
        open(false)
        expectElement("scene-editor-viewport").toBeVisible()
        expect(elementExists("scene-timeline")).toBe(false)
    })

    test("with nothing in time, picking an object docks the timeline with its row, so a first block has a row to land on; letting go puts it away", () => {
        const mesh = open(false)
        expectElement("scene-editor-viewport").toBeVisible()
        expect(elementExists("scene-timeline")).toBe(false)
        click(`scene-hierarchy-object-${mesh.id}`)
        settle()
        expect(picked()).toEqual([mesh.id])
        expectElement("scene-timeline").toBeVisible()
        expectElement("scene-timeline").toBeInsideOf("scene-editor-views")
        expectElement(`scene-timeline-label-${mesh.id}`).toBeVisible()
        expectElement(`scene-timeline-label-${mesh.id}`).toMeetWCAG("AA")
        expect(auditLayout("scene-timeline").filter(i => i.severity === "error")).toHaveLength(0)
        // Only the picked one: the tile's other meshes have nothing in time.
        const other = rows().find(r => r.kind === "mesh" && r.id !== mesh.id)!
        expect(elementExists(`scene-timeline-label-${other.id}`)).toBe(false)
        // The readout rises above it.
        const readout = getElement("scene-editor-triangles").getScreenRect(), dock = getElement("scene-timeline").getScreenRect()
        expect(readout.y + readout.height <= dock.y).toBe(true)
        pressKey("Escape", "Escape", 0, { expectTaken: true })
        settle()
        expect(picked()).toEqual([])
        expect(elementExists("scene-timeline")).toBe(false)
    })

    test("a keyed scene docks the timeline in the views, its object a folded group that opens to its fields", () => {
        const mesh = open(true)
        expectElement("scene-timeline").toBeVisible()
        expectElement("scene-timeline").toBeInsideOf("scene-editor-views")
        expect(auditLayout("scene-timeline").filter(i => i.severity === "error")).toHaveLength(0)
        expectElement(`scene-timeline-label-${mesh.id}`).toMeetWCAG("AA")
        // The readout sits above the dock, not under it.
        const readout = getElement("scene-editor-triangles").getScreenRect(), dock = getElement("scene-timeline").getScreenRect()
        expect(readout.y + readout.height <= dock.y).toBe(true)
        expect(band().rowCenterY(`${mesh.id}:position`)).toBe(-1)
        click(`scene-timeline-fold-${mesh.id}`)
        settle()
        expectElement(`scene-timeline-label-${mesh.id}:position`).toBeVisible()
        expect(band().rowCenterY(`${mesh.id}:position`) > 0).toBe(true)
    })

    test("a dragged key moves in the scene as one undo step", () => {
        const mesh = open(true)
        click(`scene-timeline-fold-${mesh.id}`)
        settle()
        const b = band(), r = b.getScreenRect(), y = r.y + b.rowCenterY(`${mesh.id}:position`)
        const before = host.log!.getState().undoCount
        dragFromTo(r.x + b.frameX(30), y, r.x + b.frameX(45), y, { steps: 6 })
        settle()
        expect(keyFrames(mesh.id, "position")).toEqual([0, 45])
        expect(host.log!.getState().undoCount).toBe(before + 1)
        expect(host.log!.getState().undoLabel).toBe("Move keys in Scene")
        host.log!.undo()
        settle()
        expect(keyFrames(mesh.id, "position")).toEqual([0, 30])
        host.log!.redo()
        settle()
        expect(keyFrames(mesh.id, "position")).toEqual([0, 45])
    })

    test("a scrub sets the scene's time; a key mark keys the field there, undone in one step", () => {
        const mesh = open(true)
        click(`scene-timeline-fold-${mesh.id}`)
        settle()
        const ruler = getElement("scene-timeline-ruler").getScreenRect()
        const b = band(), r = b.getScreenRect()
        dragFromTo(r.x + b.frameX(5), ruler.y + ruler.height / 2, r.x + b.frameX(15), ruler.y + ruler.height / 2, { steps: 4 })
        settle()
        // Halfway between [0,0,0] at 0 and [3,0,0] at 30: x 1.5.
        const world = rows().find(o => o.id === mesh.id)!.world
        expect(Math.abs(world[0] - 1.5) < 1e-4).toBe(true)
        click(`scene-timeline-key-${mesh.id}:size`)
        settle()
        expect(keyFrames(mesh.id, "size")).toEqual([15])
        host.log!.undo()
        settle()
        expect(keyFrames(mesh.id, "size")).toEqual([])
    })
}, { platformGated: !SCENE_VIEW })
