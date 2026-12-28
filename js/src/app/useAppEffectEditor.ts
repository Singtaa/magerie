// The Effect editor's App wiring (effect-editor): its history is the board's
// (each edit is a step in it).

import type { MutableRefObject } from "react"
import type { ActionLog } from "../actions"
import { useEffectEditor, useEffectEditorTitleBar } from "../effect-editor"

interface AppEffectEditorRefs {
    graphUndoRef: MutableRefObject<(() => void) | null>
    graphRedoRef: MutableRefObject<(() => void) | null>
    historyLogRef: MutableRefObject<ActionLog | null>
}

export function useAppEffectEditor(refs: AppEffectEditorRefs, documentName: string) {
    const { graphUndoRef, graphRedoRef, historyLogRef } = refs
    const editor = useEffectEditor({
        onUndo: () => graphUndoRef.current?.(),
        onRedo: () => graphRedoRef.current?.(),
        getLog: () => historyLogRef.current,
    })
    const titleBar = useEffectEditorTitleBar(editor, { boardName: documentName })
    return { editor, titleBar }
}
