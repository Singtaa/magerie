// Action Bar 2, phase 5 (docs/design/action-bar-2.md section 4): the bar in
// the Scene editor. The digits are the bar's: a digit replays a bound scene
// command on the objects selected then, Cmd+Alt+digit binds the last one
// run (any scene op run through the editor's runner over sceneOpStep: the
// eyes' Show and Hide, the key mark's Key, an op on objects or on the scene),
// and Cmd+digit says there is nothing to keep (no tools yet). The views moved
// into the View menu on backtick, the old keys picking inside. Over a docked
// timeline the bar rises from the window's very edge only, so a rest on the
// last row's keys leaves it down. Every key is pressed, so the route
// (edit:scene, the app's command context) is tested.

import React, { useCallback, useMemo, useRef } from "react"
import {
    describeIf, test, expect, afterEach, mountTestHarness, flushAll, advanceFrames, doubleClick, click, hover, hoverAt, pressKey, getElement,
    getText, getVisibility, elementExists, expectElement, primaryModifier, dragFromTo,
} from "./framework"
import { ContextMenuProvider, AppOverlayProvider, View, registerUiIcons } from "../src/components"
import { SettingsProvider } from "../src/settings"
import { createGraphNode, useGraphActions } from "../src/node-graph"
import type { Graph, NodeGraphAction } from "../src/node-graph/types"
import type { ActionLog } from "../src/actions"
import { TitleBar } from "../src/panels"
import { createViewBarStore, REVEAL } from "../src/action-bar"
import type { ViewBarKeys } from "../src/action-bar"
import type { DocumentWorkspace } from "../src/document"
import { useSceneEditor, SceneEditor, useSceneEditorTitleBar, runSceneOps } from "../src/scene-editor"
import { importGlbToNode, peekSceneForNode, releaseAllScenes } from "../src/scene"
import type { MeshViewElement, SceneObjectRow, SceneOp } from "../src/magerie"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { madeTileGlb } from "./test-helpers/madeTileGlb"

const SCENE_VIEW = typeof magerie !== "undefined" && magerie.scene !== undefined && (magerie.platform === "macos" || magerie.platform === "windows")
const NODE = "s1"
const BAR = "scene-editor-action-bar"
const BIND = () => primaryModifier() | magerie.Modifier.Alt

const host: { log: ActionLog | null; workspace: DocumentWorkspace } = { log: null, workspace: {} }
let tileCache: ReturnType<typeof madeTileGlb> | null = null
const tile = () => (tileCache ??= madeTileGlb({ pictureSize: 16 }))

function Host({ initial }: { initial: Graph }) {
    const { graph, handleAction, actionLog } = useGraphActions(initial)
    host.log = actionLog
    // As App wires it (useAppSceneEditor, useAppViewBars).
    const editor = useSceneEditor({
        onUndo: () => actionLog.undo(),
        onRedo: () => actionLog.redo(),
        getLog: () => actionLog,
    })
    const bar = useMemo(() => {
        host.workspace = {}
        return createViewBarStore({
            view: "scene",
            getWorkspace: () => host.workspace,
            setWorkspace: workspace => { host.workspace = workspace },
            actionLog: () => actionLog,
        })
    }, [actionLog])
    const barKeysRef = useRef<ViewBarKeys | null>(null)
    const onBarKeys = useCallback((keys: ViewBarKeys | null) => { barKeysRef.current = keys }, [])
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
                barKeysRef={barKeysRef}
                renderAround={(board) => (
                    <ContextMenuProvider>
                        <AppOverlayProvider>
                            <View testID="editor-host" style={{ width: 1280, height: 800 }}>
                                {board}
                                <SceneEditor editor={editor} bar={bar} onBarKeys={onBarKeys} />
                                <TitleBar documentName="Forest" onAction={() => {}} editorContent={editorContent} />
                            </View>
                        </AppOverlayProvider>
                    </ContextMenuProvider>
                )}
            />
        </SettingsProvider>
    )
}

/** Test time passes a frame at a time, as in the app: timers fire, the
 *  slide runs (the test clock, not a wait on the wall clock). */
function elapse(ms: number): void {
    flushAll()
    advanceFrames(Math.ceil(ms / 16))
    magerie.forceRender()
}

function settle(): void {
    advanceFrames(2)
    flushAll()
    magerie.forceRender()
}

const sceneId = () => peekSceneForNode(NODE)!
const rows = (): SceneObjectRow[] => magerie.scene!.objects(sceneId())!
const meshes = () => rows().filter(r => r.kind === "mesh")
const shown = (id: number) => !rows().find(r => r.id === id)!.hidden
function apply(op: SceneOp) {
    const r = magerie.scene!.apply(sceneId(), op)
    if (!r) throw new Error(magerie.scene!.lastError())
    return r
}
const keyFrames = (object: number, field: string) => (magerie.scene!.keys(sceneId()) ?? []).filter(k => k.object === object && k.field === field).map(k => Math.round(k.time * 30)).sort((a, b) => a - b)

/** The board with the tile's Scene node, opened; `keyed` gives every mesh
 *  a key on each field at frames 0 and 30, so the timeline docks. */
function open(keyed: boolean): void {
    expect(importGlbToNode(NODE, tile().bytes).ok).toBe(true)
    if (keyed) {
        for (const m of meshes()) {
            for (const at of [0, 30]) {
                apply({ op: "key", object: m.id, field: "position", at, value: [at / 10, 0, 0] })
                apply({ op: "key", object: m.id, field: "size", at, value: 1 })
                apply({ op: "key", object: m.id, field: "shown", at, value: true })
            }
        }
    }
    registerUiIcons()
    const node = { ...createGraphNode({ type: "scene", x: 80, y: 80, id: NODE, label: "Grove" }), width: 320, height: 240 }
    mountTestHarness(<Host initial={{ nodes: [node], connections: [] }} />)
    settle()
    doubleClick(`node-${NODE}`)
    settle()
    settle()
}

function barUp(): string {
    return getVisibility(BAR).visible ? "up" : "down"
}

/** The bar's container: where it sits up, its bottom the window's. */
function barBox() {
    return getElement(`${BAR}-container`)!.getScreenRect()
}

function notice(): string | null {
    return elementExists(`${BAR}-notice`) ? getText(`${BAR}-notice-text`) : null
}

const slots = () => host.workspace.viewBars?.scene?.slots ?? []

/** Selects one object by its Hierarchy row. */
function select(id: number): void {
    click(`scene-hierarchy-object-${id}`)
    settle()
}

/** The object's eye in the Hierarchy (shown while its row is hovered). */
function eye(id: number): void {
    hover(`scene-hierarchy-object-${id}`)
    click(`scene-hierarchy-object-eye-${id}`)
    settle()
}

type Band = { getScreenRect(): { x: number; y: number; width: number; height: number }; frameX(f: number): number; rowCenterY(id: string): number }
const band = () => getElement("scene-timeline-band") as unknown as Band

describeIf(SCENE_VIEW, "Action Bar in the Scene editor", () => {
    afterEach(() => { mountTestHarness(null); releaseAllScenes() })

    test("empty, it rises on a rest at the bottom with ten empty cells inside the editor; Cmd+1 says there is nothing to keep", () => {
        open(false)
        expect(elementExists(BAR)).toBe(true)
        const box = barBox()
        hoverAt(box.x + box.width / 2, box.y - 200)
        elapse(500)
        expect(`far above: ${barUp()}`).toBe("far above: down")
        hoverAt(box.x + box.width / 2, box.y + box.height - 8)
        elapse(500)
        expect(`resting at the bottom: ${barUp()}`).toBe("resting at the bottom: up")
        for (let i = 0; i < 10; i++) expect(elementExists(`${BAR}-slot-${i}`)).toBe(true)
        expectElement(BAR).toBeInsideOf("scene-editor")
        pressKey("1", "Digit1", primaryModifier())
        elapse(50)
        expect(notice()).toBe("The Scene editor has no tools to keep yet.")
        expect(slots().filter(Boolean).length).toBe(0)
    })

    test("Cmd+Alt+1 after an eye binds Hide; 1 hides another selected object as one undo step, undone in one", () => {
        open(false)
        const [a, b] = meshes()
        expect(b !== undefined).toBe(true)
        eye(a.id)
        expect(shown(a.id)).toBe(false)
        pressKey("1", "Digit1", BIND())
        elapse(50)
        const hide = slots()[0]
        expect(hide?.kind === "command" ? hide.command.label : null).toBe("Hide")
        select(b.id)
        expect(shown(b.id)).toBe(true)
        const steps = host.log!.getActions().length
        pressKey("1", "Digit1")
        settle()
        expect(shown(b.id)).toBe(false)
        expect(host.log!.getActions().length).toBe(steps + 1)
        host.log!.undo()
        settle()
        expect(shown(b.id)).toBe(true)
        // A bare digit does nothing to the view's camera (the number row is the bar's).
        expect(shown(a.id)).toBe(false)
    })

    test("a key mark on Size, then Cmd+Alt+2, binds Key Size; after a scrub, 2 keys the selection's size at the playhead", () => {
        open(true)
        const m = meshes()[0]
        select(m.id)
        click(`scene-timeline-fold-${m.id}`)
        settle()
        // The key mark at the playhead (frame 0), already keyed there: a new frame first.
        const ruler = getElement("scene-timeline-ruler").getScreenRect()
        const b = band(), r = b.getScreenRect()
        const scrubTo = (f: number) => {
            dragFromTo(r.x + b.frameX(0), ruler.y + ruler.height / 2, r.x + b.frameX(f), ruler.y + ruler.height / 2, { steps: 4 })
            settle()
        }
        scrubTo(10)
        click(`scene-timeline-key-${m.id}:size`)
        settle()
        expect(keyFrames(m.id, "size")).toEqual([0, 10, 30])
        pressKey("2", "Digit2", BIND())
        elapse(50)
        const slot = slots()[1]
        expect(slot?.kind === "command" ? [slot.command.label, slot.command.detail] : null).toEqual(["Key Size", "Size"])
        scrubTo(20)
        const steps = host.log!.getActions().length
        pressKey("2", "Digit2")
        settle()
        expect(keyFrames(m.id, "size")).toEqual([0, 10, 20, 30])
        expect(keyFrames(m.id, "position")).toEqual([0, 30])
        expect(host.log!.getActions().length).toBe(steps + 1)
        host.log!.undo()
        settle()
        expect(keyFrames(m.id, "size")).toEqual([0, 10, 30])
    })

    test("an op on an object run through the editor binds: Set Size 2, then 3 sets another selected object's size as one undo step", () => {
        open(false)
        const [a, b] = meshes()
        const size = (id: number) => rows().find(r => r.id === id)!.scale[0]
        // As an agent or a panel would run it: one op, one step.
        expect(runSceneOps(host.log, NODE, [{ op: "set", object: a.id, field: "size", value: 2 }])).toBe(true)
        expect(size(a.id)).toBeCloseTo(2, 6)
        pressKey("3", "Digit3", BIND())
        elapse(50)
        const slot = slots()[2]
        expect(slot?.kind === "command" ? [slot.command.label, slot.command.detail, slot.command.needs] : null).toEqual(["Set Size 2", "2", "objects"])
        select(b.id)
        const before = size(b.id)
        expect(before).not.toBeCloseTo(2, 6)
        const steps = host.log!.getActions().length
        pressKey("3", "Digit3")
        settle()
        expect(size(b.id)).toBeCloseTo(2, 6)
        expect(host.log!.getActions().length).toBe(steps + 1)
        host.log!.undo()
        settle()
        expect(size(b.id)).toBeCloseTo(before, 6)
        // The first object's own step is untouched by that undo.
        expect(size(a.id)).toBeCloseTo(2, 6)
    })

    test("an op on the scene replays as it was, with nothing selected: Mark hit lands at the playhead, undone back where it was", () => {
        open(true)
        const hit = () => (magerie.scene!.events(sceneId()) ?? []).filter(e => e.name === "hit").map(e => Math.round(e.time * 30))
        expect(runSceneOps(host.log, NODE, [{ op: "mark", name: "hit", at: 5 }])).toBe(true)
        expect(hit()).toEqual([5])
        pressKey("4", "Digit4", BIND())
        elapse(50)
        const slot = slots()[3]
        expect(slot?.kind === "command" ? [slot.command.label, slot.command.needs] : null).toEqual(["Mark hit", "none"])
        const ruler = getElement("scene-timeline-ruler").getScreenRect()
        const b = band(), r = b.getScreenRect()
        dragFromTo(r.x + b.frameX(0), ruler.y + ruler.height / 2, r.x + b.frameX(20), ruler.y + ruler.height / 2, { steps: 4 })
        settle()
        const steps = host.log!.getActions().length
        pressKey("4", "Digit4")
        settle()
        expect(hit()).toEqual([20])
        expect(host.log!.getActions().length).toBe(steps + 1)
        host.log!.undo()
        settle()
        expect(hit()).toEqual([5])
    })

    test("over a docked timeline, a rest on the last row's key leaves the bar down; a rest on the window's very edge raises it", () => {
        open(true)
        // Bottom up, so a group opening pushes none still to open out of the band.
        const shownBand = band().getScreenRect()
        for (const m of [...meshes()].reverse()) {
            const fold = getElement(`scene-timeline-fold-${m.id}`)?.getScreenRect()
            if (!fold || fold.y + fold.height > shownBand.y + shownBand.height) continue
            click(`scene-timeline-fold-${m.id}`)
            settle()
        }
        const box = barBox()
        const bottom = box.y + box.height
        const b = band(), r = b.getScreenRect()
        // The last row the band shows: the lowest track whose middle is in it.
        let lowest = -Infinity, rowH = Infinity
        for (const m of meshes()) {
            const ys = ["position", "turn", "size", "shown"].map(f => b.rowCenterY(`${m.id}:${f}`))
            for (let i = 0; i < ys.length; i++) {
                if (ys[i] < r.y + r.height && ys[i] > lowest) lowest = ys[i]
                if (i > 0 && ys[i] - ys[i - 1] > 0) rowH = Math.min(rowH, ys[i] - ys[i - 1])
            }
        }
        // On the last row, at its key, as low as the old zone (the bottom 24 pt)
        // reaches into it: there a rest would have raised the bar over the row.
        const key = { x: r.x + b.frameX(30), y: Math.max(lowest, bottom - REVEAL.zone + 2) }
        // Liveness: still on the row and in the band, and in the old zone.
        expect(key.y - lowest).toBeLessThan(rowH / 2)
        expect(key.y).toBeLessThan(r.y + r.height)
        expect(bottom - key.y).toBeLessThan(REVEAL.zone)
        expect(key.x > box.x - REVEAL.zoneSide && key.x < box.x + box.width + REVEAL.zoneSide).toBe(true)
        hoverAt(key.x, key.y)
        elapse(800)
        expect(`resting on the last row's key: ${barUp()}`).toBe("resting on the last row's key: down")
        hoverAt(key.x, bottom - 2)
        elapse(500)
        expect(`resting on the edge: ${barUp()}`).toBe("resting on the edge: up")
    })

    test("a bare 1 leaves the view as it is; backtick opens the View menu, and 1 inside turns to Front", () => {
        open(false)
        const view = () => (magerie.findElementByTestId("scene-editor-viewport") as unknown as MeshViewElement).viewState()!.camera
        const before = view()
        pressKey("1", "Digit1")
        settle()
        expect([view().yaw, view().pitch, view().ortho]).toEqual([before.yaw, before.pitch, before.ortho])
        pressKey("`", "Backquote")
        settle()
        expect(elementExists("context-menu")).toBe(true)
        pressKey("1", "Digit1")
        settle()
        const cam = view()
        expect([Math.round(cam.yaw), Math.round(cam.pitch), cam.ortho]).toEqual([0, 0, true])
        expect(elementExists("context-menu")).toBe(false)
    })
}, { platformGated: !SCENE_VIEW })
