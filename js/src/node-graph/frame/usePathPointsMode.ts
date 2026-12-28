// Points mode (docs/frame-path-box-design.md): a selected path in a Frame
// shows its box; its points open on Enter or a double-click, and close on
// Enter, Shift+Enter or Escape (VectorEditOverlay), or once the path is no
// longer the one selected thing, the tool changes or its Frame plays. Board
// state only: not saved, not undoable. A path loose on the board has no box,
// so its points stay open as before.

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import type { MutableRefObject } from "react"
import type { PointerEvent } from "../../styles"
import type { VectorPath, VectorGroup } from "../../graph-model"
import type { DesignTool } from "../../components"
import { resolveEditPathId } from "./frameStates"
import { memberFlagsOf } from "./frameMemberFlags"
import { useMemberKey } from "../nodeKeys"
import type { PathPointsMode, PointBoxStart, FrameStateRenderData } from "./types"

export interface UsePathPointsModeOptions {
    activeDesignTool: DesignTool | null
    selectedVectorPathIds: Set<string>
    /** Images, texts and groups selected beside the paths. */
    otherSelectedCount: number
    vectorPaths: VectorPath[]
    /** A locked or hidden path never opens its points. */
    vectorGroups: readonly VectorGroup[]
    frameStateData: Map<string, FrameStateRenderData> | undefined
    statePreviewFrameId: string | null
}

export function usePathPointsMode(o: UsePathPointsModeOptions): PathPointsMode {
    const [wanted, setWanted] = useState<string | null>(null)
    // The one framed path whose points could open now: alone in the
    // selection, its points editable (resolveEditPathId's rule), pickable,
    // not playing.
    const candidate = useMemo(() => {
        if (o.activeDesignTool !== "pointer" || o.otherSelectedCount > 0) return null
        const id = resolveEditPathId(o.selectedVectorPathIds, 0, 0, 0, o.vectorPaths, o.frameStateData)
        const p = id ? o.vectorPaths.find(v => v.id === id) : undefined
        if (!p?.frameId || p.frameId === o.statePreviewFrameId || !memberFlagsOf(o.vectorGroups).pickable(p)) return null
        return p.id
    }, [o.activeDesignTool, o.otherSelectedCount, o.selectedVectorPathIds, o.vectorPaths, o.vectorGroups, o.frameStateData, o.statePreviewFrameId])
    const pathId = wanted !== null && wanted === candidate ? wanted : null
    // Once it closes it stays closed: selecting the path again shows its box.
    useEffect(() => {
        if (wanted !== null && pathId === null) setWanted(null)
    }, [wanted, pathId])
    const open = useCallback((id: string) => setWanted(id), [])
    const close = useCallback(() => setWanted(null), [])
    const box = useRef<PointBoxStart | null>(null)
    // A members key: the open points' own keys sit above it, in
    // VectorEditOverlay's edit:path. The group keys' Enter never shares a
    // press with it (a candidate is alone in the selection).
    useMemberKey("members.selectInside", () => { if (candidate) setWanted(candidate) }, { enabled: candidate !== null && pathId === null })
    return useMemo(() => ({ pathId, open, close, box }), [pathId, open, close])
}
