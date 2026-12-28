// The pen's eraser end (#899). Flipping the pen over selects the Eraser, and
// flipping back to the tip returns to the tool the pen had, as Photoshop and
// Krita do. The Eraser keeps its own preset (document/types.ts), so the
// eraser end erases with whatever the person set the Eraser up with.
//
// The platform marks each pen event's end (PointerEvent.eraser) and App
// reports each flip once (magerie.onPenEndChange), before the event that
// flipped is dispatched and outside its input batch, so the switch renders on
// the spot and that event's handlers see it, a press included. A pen's end
// changes only when it leaves and comes back (Windows decides a Wintab pen's
// end once per visit, #899), so a flip is rare.
//
// The callback passed in must be stable (a useState setter, as App passes):
// the hook re-subscribes on a new one, and the re-subscription forgets the
// tool to return to.

import { useEffect } from "react"
import type { MutableRefObject } from "react"
import type { ActiveTool } from "../document"
import type { PenEndState, UsePenEraserEndOptions } from "./types"

export const INITIAL_PEN_END_STATE: PenEndState = { restoreTool: null }

/** One flip. `tool` is the tool to switch to, null to leave it. The Eraser
 *  needs a brush preset (`canErase`), as the toolbar and Shift+E do. A tool
 *  picked while flipped is kept when the tip returns. */
export function penEndChanged(state: PenEndState, eraser: boolean, current: ActiveTool,
                              canErase: boolean): { state: PenEndState; tool: ActiveTool | null } {
    if (eraser) {
        if (current === "eraser" || !canErase) return { state: INITIAL_PEN_END_STATE, tool: null }
        return { state: { restoreTool: current }, tool: "eraser" }
    }
    const tool = state.restoreTool !== null && current === "eraser" ? state.restoreTool : null
    return { state: INITIAL_PEN_END_STATE, tool }
}

/** Holds magerie.onPenEndChange's one slot while mounted. */
export function usePenEraserEnd({ activeToolRef, setActiveTool, canEraseRef }: UsePenEraserEndOptions): void {
    useEffect(() => {
        let state = INITIAL_PEN_END_STATE
        magerie.onPenEndChange(eraser => {
            const next = penEndChanged(state, eraser, activeToolRef.current, canEraseRef.current)
            state = next.state
            // No flushSync: the report comes before the flipping event's
            // batch, where the switch renders at once. Forcing a whole-tree
            // render from inside a pointer dispatch is what a driver that
            // flickered its eraser bit turned into one render per packet.
            if (next.tool) setActiveTool(next.tool)
        })
        return () => magerie.onPenEndChange(null)
    }, [activeToolRef, setActiveTool, canEraseRef])
}
