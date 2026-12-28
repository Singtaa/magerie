// The Effect editor's public types (README.md).

import type { MutableRefObject } from "react"
import type { MeshViewElement, SceneLightPreset } from "../magerie"
import type { ActionLog } from "../actions"

/** The Effect node the editor is open on. */
export interface EffectEditorSession {
    nodeId: string
    label: string
}

/** What the editor needs of a node to open it. */
export interface EffectEditorNode {
    id: string
    label?: string
}

/** A part of the effect: an emitter by its place in the draw order, or the
 *  effect's light. */
export type EffectPartKey = { kind: "emitter"; index: number } | { kind: "light" }

/** How the preview moves the effect: where it stands, or 6 m along its
 *  length, as a cast flies. */
export type EffectPreviewMotion = "still" | "moving"

export interface UseEffectEditorOptions {
    onUndo?: () => void
    onRedo?: () => void
    /** The document's journal: each edit is one step in it. */
    getLog?: () => ActionLog | null
}

/** One controller for the app: the open session, the picked part, the
 *  preview's motion, light and transport, and the history. */
export interface EffectEditorController {
    session: EffectEditorSession | null
    part: EffectPartKey | null
    motion: EffectPreviewMotion
    light: SceneLightPreset
    playing: boolean
    editNode: (node: EffectEditorNode) => void
    leave: () => void
    setPart: (part: EffectPartKey | null) => void
    setMotion: (motion: EffectPreviewMotion) => void
    setLight: (light: SceneLightPreset) => void
    setPlaying: (playing: boolean) => void
    undo: () => void
    redo: () => void
    /** The document's journal, for an edit's undo step (null: none). */
    getLog: () => ActionLog | null
    viewRef: MutableRefObject<MeshViewElement | null>
}

export interface EffectEditorProps {
    editor: EffectEditorController
}

export interface EffectEditorTitleBarOptions {
    boardName: string
}
