// The 3D editor's test board (mesh-editor*.test.tsx): a Mesh node on the
// board with the editor, the title bar and the menu wired as App wires them,
// and the moves the tests make inside the viewport.

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { createViewBarStore } from "../src/action-bar"
import type { ViewBarKeys } from "../src/action-bar"
import type { DocumentWorkspace } from "../src/document"
import {
    expect, mountTestHarness, flushAll, doubleClick, click, rightClick, getRect, getText, elementExists, pointerSequence, moveTo, advanceFrames, pressKey,
} from "./framework"
import type { ActionLog } from "../src/actions"
import type { BrushSettings } from "../src/brush"
import { flushSync } from "magerie-react"
import { View, ContextMenuProvider, AppOverlayProvider, registerUiIcons } from "../src/components"
import { SettingsProvider } from "../src/settings"
import { DocumentProvider } from "../src/context"
import type { DocumentHandle } from "../src/document"
import { createGraphNode, useGraphActions } from "../src/node-graph"
import { skeletonMeshOneWired, skeletonWearers } from "../src/mesh"
import type { Graph, GraphCommandBridge, NodeGraphAction } from "../src/node-graph/types"
import { peekMeshForNode } from "../src/mesh"
import { useMeshEditor, MeshEditor, useMeshEditorTitleBar, MESH_EDITOR_MOTION_MS, addUVLayoutToPicture, boardModelPaint, slotPictureName } from "../src/mesh-editor"
import { TitleBar } from "../src/panels"
import type { MeshEditorController, MeshEditorBoard, MeshImagePlanes } from "../src/mesh-editor"
import type { MeshCamera, MeshViewElement, MeshViewState } from "../src/magerie"
import type { MeshNodeParams } from "../src/node-types"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"

// The renderers with the mesh view pass: Metal and D3D11.
export const MESH_VIEW = typeof magerie !== "undefined" && (magerie.platform === "macos" || magerie.platform === "windows")

export const host: {
    log: ActionLog | null
    editor: MeshEditorController | null
    left: { nodeId: string; camera: MeshCamera | null } | null
    /** With a board: each node's picture, as the pipeline would have it (an
     *  Image node's output; a Mesh node's material albedo). Any entry mounts
     *  the board. */
    textures: Map<string, string>
    /** Each Mesh node's further slots' pictures, by slot. */
    slotTextures: Map<string, Array<string | undefined>>
    /** Each node's settle count, as the pipeline keeps it; `notify` says it moved. */
    revisions: Map<string, number>
    /** Calls the board's listeners, as a pipeline flush does. */
    notify: () => void
    graph: Graph | null
    /** The board's own action handler (a param change, a wire), as the board's UI sends them. */
    act: ((a: NodeGraphAction) => void) | null
    /** The nodes Export glb... was picked on. */
    exported: string[]
    /** The board's command bridge, as App holds it. */
    bridge: GraphCommandBridge | null
    /** Each Mesh node's live canvas (MeshEditorBoard.liveCanvasOf). */
    liveCanvases: Map<string, string>
    /** The colours picked off the model (MeshEditorBoard.pickColor). */
    picked: string[]
    /** The board's brush, set before the mount (undefined: the default). */
    brush: BrushSettings | undefined
    /** The document the board embeds into (a file drop's pictures), set
     *  before the mount; null: none, as most tests have it. */
    document: DocumentHandle | null
    /** The document's workspace, where the editors' bars keep their slots. */
    workspace: DocumentWorkspace
} = {
    log: null, editor: null, left: null, textures: new Map(), slotTextures: new Map(), revisions: new Map(), notify: () => {}, graph: null, exported: [], bridge: null,
    liveCanvases: new Map(), picked: [], brush: undefined, document: null, workspace: {}, act: null,
}

/** The board as App's useAppMeshEditor builds it, over the test's graph. */
function useTestBoard(graph: Graph, handleAction: (a: NodeGraphAction) => void): MeshEditorBoard {
    const graphRef = useRef(graph)
    graphRef.current = graph
    const listeners = useRef(new Set<() => void>())
    useEffect(() => { for (const l of listeners.current) l() }, [graph])
    host.notify = () => { for (const l of listeners.current) l() }
    return useMemo<MeshEditorBoard>(() => ({
        subscribe(l) { listeners.current.add(l); return () => { listeners.current.delete(l) } },
        planes: id => ((graphRef.current.nodes.find(n => n.id === id)?.params as { planes?: MeshImagePlanes } | undefined)?.planes) ?? {},
        pictures: () => graphRef.current.nodes.filter(n => n.type === "image").map(n => ({ id: n.id, label: n.label || "Image" })),
        textureOf: id => host.textures.get(id),
        revisionOf: id => host.revisions.get(id) ?? 0,
        // As App's: the Mesh nodes wired into the Skeleton, by input number.
        wearers: id => skeletonWearers(graphRef.current.connections, id),
        meshOneWired: id => skeletonMeshOneWired(graphRef.current.connections, id),
        labelOf: id => graphRef.current.nodes.find(n => n.id === id)?.label ?? "",
        meshNodes: () => graphRef.current.nodes.filter(n => n.type === "mesh").map(n => ({
            id: n.id, label: n.label || "Mesh", camera: (n.params as MeshNodeParams | undefined)?.camera,
        })),
        liveCanvasOf: id => host.liveCanvases.get(id) ?? null,
        pickColor: hex => { host.picked.push(hex) },
        paint: boardModelPaint(() => graphRef.current, () => host.bridge),
        setPlanes: (nodeId, planes, live) => handleAction({ type: "paramChange", nodeId, paramKey: "planes", value: planes, interim: live === true }),
        // As App's (useAppMeshEditor): the shared rule, through the bridge.
        slotTexturesOf: id => host.slotTextures.get(id) ?? [],
        slotPictureName: (id, slot) => slotPictureName(graphRef.current, id, slot),
        addLayout: (nodeId, meshId, slots) => host.bridge
            ? addUVLayoutToPicture({
                graph: graphRef.current,
                textureOf: id => host.textures.get(id),
                layerAction: (id, action) => host.bridge!.imageLayerAction(id, action),
                addNodes: (nodes, connections) => {
                    // As App's: the actions, rendered before it returns.
                    flushSync(() => {
                        for (const node of nodes) handleAction({ type: "addNode", node })
                        for (const connection of connections) handleAction({ type: "addConnection", connection })
                    })
                    return host.graph
                },
            }, nodeId, meshId, slots)
            : { ok: false, message: "The board is not ready yet." },
    }), [handleAction])
}

export function Host({ initial, withBoard = false }: { initial: Graph; withBoard?: boolean }) {
    // A board just mounted has left no editor: host.left outlives the mount,
    // so a test in the file run before this one leaves it set.
    useState(() => { host.left = null })
    const { graph, handleAction, actionLog } = useGraphActions(initial)
    host.log = actionLog
    host.graph = graph
    host.act = handleAction
    const meshBoard = useTestBoard(graph, handleAction)
    // As App wires it (App.tsx: useMeshEditor).
    const editor = useMeshEditor({
        onLeave: (nodeId, camera) => { host.left = { nodeId, camera } },
        onUndo: () => actionLog.undo(),
        onRedo: () => actionLog.redo(),
        getLog: () => actionLog,
    })
    host.editor = editor
    const editorContent = useMeshEditorTitleBar(editor, { boardName: "Balloon Festival" })
    // As App's useAppMeshEditor: one store a kind of editor, over the
    // document's workspace, each edit a step in the board's log.
    const logRef = useRef(actionLog)
    logRef.current = actionLog
    const bars = useMemo(() => {
        host.workspace = {}   // each mount, a fresh document
        const make = (view: "mesh" | "skeleton") => createViewBarStore({
            view,
            getWorkspace: () => host.workspace,
            setWorkspace: workspace => { host.workspace = workspace },
            actionLog: () => logRef.current,
        })
        return { mesh: make("mesh"), skeleton: make("skeleton") }
    }, [])
    const barKeysRef = useRef<ViewBarKeys | null>(null)
    const onBarKeys = useCallback((keys: ViewBarKeys | null) => { barKeysRef.current = keys }, [])
    return (
        <SettingsProvider>
            <NodeGraphTestWrapper
                initialGraph={graph}
                actionLog={actionLog}
                onAction={(a: NodeGraphAction) => handleAction(a)}
                graphUndo={() => actionLog.undo()}
                graphRedo={() => actionLog.redo()}
                initialViewport={{ x: 0, y: 0, scale: 1 }}
                barKeysRef={barKeysRef}
                onEditMesh={editor.editNode}
                onExportMesh={id => { host.exported.push(id) }}
                onBridgeReady={(b: GraphCommandBridge | null) => { host.bridge = b }}
                brushSettings={host.brush}
                // The menu inside the keybindings, as App has it: an open
                // menu is a modal overlay, so its Escape is its own.
                renderAround={(board) => (
                    <ContextMenuProvider>
                        <AppOverlayProvider>
                            <View testID="editor-host" style={{ flex: 1 }}>
                                {board}
                                <MeshEditor editor={editor} board={withBoard ? meshBoard : undefined} bars={bars} onBarKeys={onBarKeys} />
                                <TitleBar documentName="Balloon Festival" onAction={() => {}} editorContent={editorContent} />
                            </View>
                        </AppOverlayProvider>
                    </ContextMenuProvider>
                )}
            />
        </SettingsProvider>
    )
}

/** `board`: the editor sees the board (pictures, Add Layout to Picture)
 *  though the test adds the other nodes itself, by hand. */
export function mountBoard(id = "m1", extra: Graph["nodes"] = [], connections: Graph["connections"] = [], board = false): string {
    const node = createGraphNode({ type: "mesh", x: 80, y: 80, id, label: "Tower" })
    registerUiIcons()
    const tree = <Host initial={{ nodes: [node, ...extra], connections }} withBoard={board || extra.length > 0 || host.textures.size > 0} />
    mountTestHarness(host.document ? <DocumentProvider handle={host.document}>{tree}</DocumentProvider> : tree)
    flushAll()
    const meshId = peekMeshForNode(id)
    expect(meshId === undefined ? "no mesh" : "mesh").toBe("mesh")
    return meshId!
}

export function view(): MeshViewElement {
    return magerie.findElementByTestId("mesh-editor-viewport") as unknown as MeshViewElement
}

export function state(): MeshViewState {
    return view().viewState()!
}

/** Opens the editor by a double-click on the node, and lets it draw once. */
export function openEditor(id = "m1"): void {
    doubleClick(`node-${id}`)
    settle()
    finishMotion()
}

/** Runs the editor's way in or out to its end on the test clock. */
export function finishMotion(): void {
    magerie.advanceTime(MESH_EDITOR_MOTION_MS + 40)
    settle()
    magerie.advanceTime(100)
    settle()
}

/** Lets the open editor take focus (a frame after mount) and draw. */
export function settle(): void {
    advanceFrames(2)
    flushAll()
    magerie.forceRender()
}

/** The open menu's row with this label, by its item index (a separator
 *  takes an index too). */
export function menuIndex(label: string): number {
    for (let i = 0; i < 40; i++) {
        if (elementExists(`context-menu-item-${i}-label`) && getText(`context-menu-item-${i}-label`) === label) return i
    }
    throw new Error(`no menu row "${label}"`)
}

/** Opens the Snap or Symmetry flyout from its title bar button and picks
 *  the row with this label; the pick closes it. */
export function titleMenuRow(button: "mesh-editor-snap" | "mesh-editor-symmetry", label: string): void {
    click(button)
    settle()
    const prefix = `${button}-row-`
    const ids = (magerie.getRegisteredTestIds?.() ?? []).filter((id: string) => id.startsWith(prefix) && elementExists(`${id}-label`))
    const row = ids.find((id: string) => getText(`${id}-label`) === label)
    if (!row) throw new Error(`no row "${label}" in ${button}'s flyout (${ids.map((id: string) => getText(`${id}-label`)).join(", ")})`)
    click(row)
    settle()
}

/** Tab until the editor is in `mode` (Tab steps Object, Vertex, Edge, Face). */
export function pickMode(mode: MeshViewState["mode"]): void {
    for (let i = 0; i < 4 && state().mode !== mode; i++) pressKey("Tab", "Tab")
    expect(state().mode).toBe(mode)
}

export function centre(): { x: number; y: number } {
    const r = getRect("mesh-editor-viewport")
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
}

/** A drag inside the viewport with one button held (0 left, 1 middle, 2 right). */
export function dragIn(from: { x: number; y: number }, dx: number, dy: number, button = 0, modifiers = 0): void {
    const buttons = button === 0 ? 1 : button === 1 ? 4 : 2
    const events: Parameters<typeof pointerSequence>[0] = [{ type: "down", x: from.x, y: from.y, button, buttons, modifiers }]
    for (let i = 1; i <= 8; i++) events.push({ type: "move", x: from.x + dx * i / 8, y: from.y + dy * i / 8, button, buttons, modifiers })
    events.push({ type: "up", x: from.x + dx, y: from.y + dy, button, buttons: 0, modifiers })
    pointerSequence(events)
}

export function clickIn(at: { x: number; y: number }, modifiers = 0): void {
    pointerSequence([
        { type: "down", x: at.x, y: at.y, button: 0, buttons: 1, modifiers },
        { type: "up", x: at.x, y: at.y, button: 0, buttons: 0, modifiers },
    ])
}

export function centreX(meshId: string): number {
    const b = magerie.mesh!.info(meshId)!.bounds!
    return (b.min[0] + b.max[0]) / 2
}

/** The screen point of a gizmo handle: hover a ring around the pivot until
 *  the viewport says the handle is under the pointer. */
export function findHandle(handle: string, radius: number): { x: number; y: number } {
    const pivot = state().pivot
    if (!pivot) throw new Error("no pivot")
    const r = getRect("mesh-editor-viewport")
    for (let a = 0; a < 360; a += 4) {
        const x = r.x + pivot.x + radius * Math.cos(a * Math.PI / 180)
        const y = r.y + pivot.y + radius * Math.sin(a * Math.PI / 180)
        moveTo(x, y)
        if (state().handle === handle) return { x, y }
    }
    throw new Error(`no ${handle} handle within ${radius}px of the pivot`)
}

/** The tools pill's flyout slots and the rows each holds (MeshEditorTitleBar). */
const FLYOUT_OF: Record<string, string> = {
    "mesh-editor-parts": "mesh-editor-panels", "mesh-editor-uv": "mesh-editor-panels", "mesh-editor-planes": "mesh-editor-panels",
    "mesh-editor-soft": "mesh-editor-tool-transform", "mesh-editor-tool-move": "mesh-editor-tool-transform",
    "mesh-editor-tool-rotate": "mesh-editor-tool-transform", "mesh-editor-tool-scale": "mesh-editor-tool-transform",
    "mesh-editor-orientation-global": "mesh-editor-tool-transform", "mesh-editor-orientation-normal": "mesh-editor-tool-transform",
    "mesh-editor-orientation-custom": "mesh-editor-tool-transform", "mesh-editor-orientation-set": "mesh-editor-tool-transform",
}

/** Picks a row of a tools-pill flyout (Panels' Hierarchy, Transform's Soft
 *  Select...): a right click on its slot opens it whatever is in use. */
export function flyoutRow(row: string): void {
    const slot = FLYOUT_OF[row]
    if (!slot) throw new Error(`no flyout holds ${row}`)
    rightClick(slot)
    settle()
    click(row)
    settle()
}

/** Opens the viewport's right-click menu at `at`; its rows' labels. */
export function openMenu(at: { x: number; y: number }): string[] {
    pointerSequence([
        { type: "down", x: at.x, y: at.y, button: 2, buttons: 2 },
        { type: "up", x: at.x, y: at.y, button: 2, buttons: 0 },
    ])
    // The menu takes the keys a frame after it opens.
    settle()
    const rows: string[] = []
    for (let i = 0; i < 40; i++) if (elementExists(`context-menu-item-${i}-label`)) rows.push(getText(`context-menu-item-${i}-label`))
    return rows
}

/** Closes the open menu with Escape. A menu that shifted up to fit the
 *  window opens under the pointer, and the row there may have opened its
 *  submenu: the first Escape closes that, the next the menu. */
export function closeMenu(): void {
    expect(elementExists("context-menu-item-0")).toBe(true)
    for (let i = 0; i < 3 && elementExists("context-menu-item-0"); i++) {
        pressKey("Escape", "Escape")
        settle()
    }
    expect(elementExists("context-menu-item-0")).toBe(false)
}

/** The open menu's submenu `group`, opened by a click on its row: its row labels. */
export function submenuRows(group: string): string[] {
    click(`context-menu-item-${menuIndex(group)}`)
    settle()
    const rows: string[] = []
    for (let i = 0; i < 20; i++) if (elementExists(`context-menu-submenu-item-${i}-label`)) rows.push(getText(`context-menu-submenu-item-${i}-label`))
    return rows
}

/** Picks a row of the open menu: a top row by its label, or a submenu's by its group and label. */
export function pickRow(...path: [string] | [string, string]): void {
    if (path.length === 1) {
        click(`context-menu-item-${menuIndex(path[0])}`)
        settle()
        return
    }
    const rows = submenuRows(path[0])
    const i = rows.indexOf(path[1])
    if (i < 0) throw new Error(`no row "${path[1]}" in ${path[0]} (${rows.join(", ")})`)
    click(`context-menu-submenu-item-${i}`)
    settle()
}

/** Vertices, edges and faces, "8/12/6". */
export function counts(meshId: string): string {
    const info = magerie.mesh!.info(meshId)!
    return `${info.vertices}/${info.edges}/${info.faces}`
}
