// The Scene editor's public types (README.md).

import type { MutableRefObject } from "react"
import type { MeshCamera, MeshViewElement } from "../magerie"
import type { ActionLog } from "../actions"
import type { ViewBarKeys, ViewBarStore } from "../action-bar"

/** The Scene node the editor is open on. */
export interface SceneEditorSession {
    nodeId: string
    label: string
    /** The node's preview camera, where the editor's view starts. */
    camera?: Partial<MeshCamera>
}

/** What the editor needs of a node to open it. */
export interface SceneEditorNode {
    id: string
    label?: string
    params?: unknown
}

export interface UseSceneEditorOptions {
    /** The editor left: keep its camera on the node (the preview's view). */
    onLeave?: (nodeId: string, camera: MeshCamera | null) => void
    onUndo?: () => void
    onRedo?: () => void
    /** The document's journal: an eye change is one step in it. */
    getLog?: () => ActionLog | null
}

/** One controller for the app: the open session, its selection, the
 *  Hierarchy's state and the history. */
export type SceneEditorTool = "select" | "move"

export interface SceneEditorController {
    session: SceneEditorSession | null
    /** Selected object ids, in the order they were picked. */
    selection: readonly number[]
    hierarchyOpen: boolean
    /** The view's tool: Select, or Move (W) with its gizmo on the selection. */
    tool: SceneEditorTool
    /** Picks the tool and turns the laser off. */
    setTool: (tool: SceneEditorTool) => void
    /** The laser (G) is on: a drag draws a fading trail instead of reaching the view. */
    laser: boolean
    setLaser: (on: boolean) => void
    editNode: (node: SceneEditorNode) => void
    leave: () => void
    setSelection: (objects: readonly number[]) => void
    setHierarchyOpen: (open: boolean) => void
    /** Eyes on objects as one undo step: each object's own flag, its folders
     *  shown too when it is shown. False when nothing changed. */
    setShown: (set: ReadonlyArray<{ object: number; shown: boolean }>) => boolean
    undo: () => void
    /** The document's journal, for an edit's undo step (null: none). */
    getLog: () => ActionLog | null
    redo: () => void
    viewRef: MutableRefObject<MeshViewElement | null>
}

export interface SceneEditorProps {
    editor: SceneEditorController
    /** The board laser's colour. */
    laserColor?: string
    /** The Scene editor's Action Bar in the document (Action Bar 2,
     *  workspace.viewBars.scene); absent (no document): no bar. */
    bar?: ViewBarStore
    /** The bar's keys while the editor is up, null as it leaves: the app
     *  runs the Action Bar's commands on them. */
    onBarKeys?: (keys: ViewBarKeys | null) => void
}

export interface SceneEditorTitleBarOptions {
    boardName: string
}
