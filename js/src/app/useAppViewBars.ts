// The editors' Action Bars (Action Bar 2): one per kind of editor per
// document (the 3D, Skeleton and Scene editors', in the document's
// workspace), read and written at each call through the open document, each
// edit a step in the board's journal; and the keys of the bar up
// (`barKeysRef`), which App's command context runs over the board's.

import { useCallback, useMemo, useRef, type MutableRefObject } from "react"
import type { ActionLog } from "../actions"
import { createViewBarStore } from "../action-bar"
import type { ActionBarView, ViewBarKeys, ViewBarStore } from "../action-bar"
import type { DocumentHandle } from "../document"

export function useAppViewBars(docHandleRef: MutableRefObject<DocumentHandle | null>, historyLogRef: MutableRefObject<ActionLog | null>, markDirty: () => void) {
    const markDirtyRef = useRef(markDirty)
    markDirtyRef.current = markDirty
    const bars = useMemo(() => {
        const make = (view: ActionBarView): ViewBarStore => createViewBarStore({
            view,
            getWorkspace: () => docHandleRef.current?.document.workspace,
            setWorkspace: workspace => {
                const handle = docHandleRef.current
                if (handle && !handle.readOnly) handle.updateWorkspace(workspace)
                markDirtyRef.current()
            },
            actionLog: () => historyLogRef.current,
        })
        return { mesh: make("mesh"), skeleton: make("skeleton"), scene: make("scene") }
    }, [docHandleRef, historyLogRef])
    const barKeysRef = useRef<ViewBarKeys | null>(null)
    const onBarKeys = useCallback((keys: ViewBarKeys | null) => { barKeysRef.current = keys }, [])
    return { bars, barKeysRef, onBarKeys }
}
