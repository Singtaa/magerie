// The Effect editor's test harness: a board with one Fireball Effect node,
// the editor over it and the title bar, wired as App wires them
// (useAppEffectEditor), and the board's history. Shared by
// effect-editor.test.tsx and effect-editor-parts.test.tsx.

import React from "react"
import { expect, mountTestHarness, flushAll, advanceFrames, doubleClick } from "./framework"
import { ContextMenuProvider, AppOverlayProvider, View, registerUiIcons } from "../src/components"
import { SettingsProvider } from "../src/settings"
import { createGraphNode, useGraphActions, effectOpStep } from "../src/node-graph"
import type { Graph, NodeGraphAction } from "../src/node-graph/types"
import type { ActionLog } from "../src/actions"
import { TitleBar } from "../src/panels"
import { useEffectEditor, EffectEditor, useEffectEditorTitleBar } from "../src/effect-editor"
import type { EffectEditorController } from "../src/effect-editor"
import { effectForNode } from "../src/effect"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"

export const EFFECT_VIEW = typeof magerie !== "undefined" && magerie.effect !== undefined && magerie.scene !== undefined && magerie.mesh !== undefined
    && (magerie.platform === "macos" || magerie.platform === "windows")
export const NODE = "fx1"
export const SCOPE = `node:${NODE}`
export const W = 1280, H = 800

export const host: { log: ActionLog | null; editor: EffectEditorController | null } = { log: null, editor: null }

export function Host({ initial }: { initial: Graph }) {
    const { graph, handleAction, actionLog } = useGraphActions(initial)
    host.log = actionLog
    // As App wires it (useAppEffectEditor).
    const editor = useEffectEditor({ onUndo: () => actionLog.undo(), onRedo: () => actionLog.redo(), getLog: () => actionLog })
    host.editor = editor
    const editorContent = useEffectEditorTitleBar(editor, { boardName: "Spell tests" })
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
                onEditEffect={editor.editNode}
                renderAround={(board) => (
                    <ContextMenuProvider>
                        <AppOverlayProvider>
                            <View testID="editor-host" style={{ width: W, height: H }}>
                                {board}
                                <EffectEditor editor={editor} />
                                <TitleBar documentName="Spell tests" onAction={() => {}} editorContent={editorContent} />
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
    expect(effectForNode(NODE)).toBeDefined()
    expect(effectOpStep(null, NODE, { op: "preset", name: "Fireball" })).not.toBeNull()
    registerUiIcons()
    const node = { ...createGraphNode({ type: "effect", x: 80, y: 80, id: NODE, label: "Fireball" }), width: 320, height: 260 }
    mountTestHarness(<Host initial={{ nodes: [node], connections: [] }} />)
    settle()
}

export function openEditor(): void {
    doubleClick(`node-${NODE}`)
    settle()
    settle()
}

export const model = () => JSON.parse(magerie.effect!.toJson(effectForNode(NODE)!)!) as {
    emitters: Array<{ name: string; rate: number; texture: string | number; life: { size: number[][]; colour: number[][]; erosion: number[][] } }>
}
export const steps = () => host.log!.getActionsByScope(SCOPE).length
