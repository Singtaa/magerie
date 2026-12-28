// The Scene editor's App wiring (scene-editor): its history is the board's
// (an eye is a step in it), and on leaving the node's preview keeps the
// editor's camera (a param write with no undo step), as the 3D editor's.

import type { MutableRefObject } from "react"
import type { ActionLog } from "../actions"
import { useSceneEditor, useSceneEditorTitleBar } from "../scene-editor"
import type { NodeGraphAction } from "../node-graph"

interface AppSceneEditorRefs {
    dispatchGraphActionRef: MutableRefObject<((action: NodeGraphAction) => void) | null>
    graphUndoRef: MutableRefObject<(() => void) | null>
    graphRedoRef: MutableRefObject<(() => void) | null>
    historyLogRef: MutableRefObject<ActionLog | null>
}

export function useAppSceneEditor(refs: AppSceneEditorRefs, documentName: string) {
    const { dispatchGraphActionRef, graphUndoRef, graphRedoRef, historyLogRef } = refs
    const editor = useSceneEditor({
        onLeave: (nodeId, camera) => {
            if (camera) dispatchGraphActionRef.current?.({ type: "paramChange", nodeId, paramKey: "camera", value: camera, interim: false, transient: true })
        },
        onUndo: () => graphUndoRef.current?.(),
        onRedo: () => graphRedoRef.current?.(),
        getLog: () => historyLogRef.current,
    })
    const titleBar = useSceneEditorTitleBar(editor, { boardName: documentName })
    return { editor, titleBar }
}
