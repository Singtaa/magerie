// A shape tool's drag (Rectangle, Ellipse, Line, Arrow, Polygon, Star) and the Pen's
// finished path end as in Figma: the new shape is selected and the tool goes
// back to Move. The freehand Path tool keeps drawing, as Figma's Pencil does.
// A text the Text tool places is the only selection too.

import { useCallback, useRef } from "react"
import type { TextObject, VectorPath } from "../../graph-model"
import type { DesignTool } from "../../components"
import type { FrameMemberStore } from "./types"

const FINISHING_TOOLS: ReadonlySet<DesignTool> = new Set<DesignTool>(["rect", "ellipse", "line", "arrow", "polygon", "star", "pen-path"])

export interface UseShapeToolFinishOptions {
    /** Adds the drawn path to the board (NodeGraph's handleVectorPathCommit). */
    commit: (path: VectorPath) => void
    /** The tool that drew it. */
    tool: DesignTool | null
    memberStore: FrameMemberStore
    /** Back to Move; the host owns the tool. */
    onActivatePointerTool?: () => void
}

/** The commit the drawing overlays call. */
export function useShapeToolFinish(options: UseShapeToolFinishOptions): (path: VectorPath) => void {
    const o = useRef(options)
    o.current = options
    return useCallback((path: VectorPath) => {
        const s = o.current
        s.commit(path)
        if (!s.tool || !FINISHING_TOOLS.has(s.tool)) return
        s.memberStore.replace({ paths: [path.id] })
        s.onActivatePointerTool?.()
    }, [])
}

/** The placement the Text tool calls. The tool stays the Text tool: the text
 *  is being typed. */
export function useTextToolPlace(options: Omit<UseShapeToolFinishOptions, "commit" | "tool" | "onActivatePointerTool"> & {
    /** Places it as the selected text, editing (useTextTool's handleTextCreate). */
    create: (text: TextObject) => void
}): (text: TextObject) => void {
    const o = useRef(options)
    o.current = options
    return useCallback((text: TextObject) => {
        const s = o.current
        s.create(text)
        s.memberStore.replace({ texts: [text.id] })
    }, [])
}
