// The Scene editor's test board (scene-editor, laser-capture-views): a Scene
// node holding the made tile on the board, with the editor and the title bar
// wired as App wires them, and the moves the tests make inside the viewport.

import React from "react"
import { expect, mountTestHarness, flushAll, advanceFrames, doubleClick, getRect, pointerSequence } from "./framework"
import { ContextMenuProvider, AppOverlayProvider, View, registerUiIcons } from "../src/components"
import { SettingsProvider } from "../src/settings"
import { createGraphNode, useGraphActions } from "../src/node-graph"
import type { Graph, NodeGraphAction } from "../src/node-graph/types"
import type { ActionLog } from "../src/actions"
import { TitleBar } from "../src/panels"
import { VoiceNotesPanel } from "../src/voice"
import { useSceneEditor, SceneEditor, useSceneEditorTitleBar } from "../src/scene-editor"
import type { SceneEditorController } from "../src/scene-editor"
import { importGlbToNode, peekSceneForNode } from "../src/scene"
import type { MeshCamera, MeshViewElement, MeshViewState, SceneObjectRow } from "../src/magerie"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { madeTileGlb } from "./test-helpers/madeTileGlb"

export const SCENE_VIEW = typeof magerie !== "undefined" && magerie.scene !== undefined && (magerie.platform === "macos" || magerie.platform === "windows")
export const NODE = "s1"

export const host: { log: ActionLog | null; editor: SceneEditorController | null; left: { nodeId: string; camera: MeshCamera | null } | null } = {
    log: null, editor: null, left: null,
}

let tileCache: ReturnType<typeof madeTileGlb> | null = null
export const tile = () => (tileCache ??= madeTileGlb({ pictureSize: 16 }))

export function Host({ initial }: { initial: Graph }) {
    const { graph, handleAction, actionLog } = useGraphActions(initial)
    host.log = actionLog
    // As App wires it (useAppSceneEditor).
    const editor = useSceneEditor({
        onLeave: (nodeId, camera) => { host.left = { nodeId, camera } },
        onUndo: () => actionLog.undo(),
        onRedo: () => actionLog.redo(),
        getLog: () => actionLog,
    })
    host.editor = editor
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
                                {editor.session && <VoiceNotesPanel overEditor />}
                                <TitleBar documentName="Forest" onAction={() => {}} editorContent={editorContent} />
                            </View>
                        </AppOverlayProvider>
                    </ContextMenuProvider>
                )}
            />
        </SettingsProvider>
    )
}

export function settle(): void {
    advanceFrames(2)
    flushAll()
    magerie.forceRender()
}

export function mountBoard(): void {
    expect(importGlbToNode(NODE, tile().bytes).ok).toBe(true)
    registerUiIcons()
    const node = { ...createGraphNode({ type: "scene", x: 80, y: 80, id: NODE, label: "Grove" }), width: 320, height: 240 }
    mountTestHarness(<Host initial={{ nodes: [node], connections: [] }} />)
    settle()
}

export function openEditor(): void {
    doubleClick(`node-${NODE}`)
    settle()
    settle()
}

export const view = () => magerie.findElementByTestId("scene-editor-viewport") as unknown as MeshViewElement
export const state = (): MeshViewState => view().viewState()!
export const rows = (): SceneObjectRow[] => magerie.scene!.objects(peekSceneForNode(NODE)!)!
export const rowNamed = (name: string) => rows().find(r => r.name === name)!

export function centre(): { x: number; y: number } {
    const r = getRect("scene-editor-viewport")
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
}

export function clickIn(at: { x: number; y: number }, modifiers = 0): void {
    pointerSequence([
        { type: "down", x: at.x, y: at.y, button: 0, buttons: 1, modifiers },
        { type: "up", x: at.x, y: at.y, button: 0, buttons: 0, modifiers },
    ])
    settle()
}

export function dragIn(from: { x: number; y: number }, dx: number, dy: number, button: number, modifiers = 0): void {
    const buttons = button === 0 ? 1 : button === 1 ? 4 : 2
    const events: Parameters<typeof pointerSequence>[0] = [{ type: "down", x: from.x, y: from.y, button, buttons, modifiers }]
    for (let i = 1; i <= 8; i++) events.push({ type: "move", x: from.x + dx * i / 8, y: from.y + dy * i / 8, button, buttons, modifiers })
    events.push({ type: "up", x: from.x + dx, y: from.y + dy, button, buttons: 0, modifiers })
    pointerSequence(events)
    settle()
}
