// Which kind of pointer last moved over the board, for the brush ring (#911).
//
// Windows stops drawing the OS cursor while a pen is in use (GetCursorInfo
// reports CURSOR_SUPPRESSED until the mouse moves again), and the small-brush
// ring IS the OS cursor (magerie.setCustomCursor). So under a pen BrushCursor
// draws the ring in the frame at every size. One store per NodeGraph: the
// pointer handlers write it on each move, BrushCursor subscribes, and only a
// change of kind (the user picking up the pen or the mouse) notifies, so a
// move costs a comparison and re-renders nothing.
//
// It also holds whether a press where the pointer rests reaches the board's
// stroke (#912). A node's controls, ports and title pill keep their press
// under a paint tool, and the ring over them said a press would paint; the
// ring shows only where it would. Native reports it per move
// (PointerEvent.isPressTarget), so any press-taking element, today's or a
// later one, counts without a list.
//
// And, under a Pixel brush, how big a canvas pixel is where the pointer rests:
// its size is a width in canvas pixels, so its ring follows the canvas.

import type { RingPointerKind, RingPointerStore } from "./types"

export type { RingPointerKind, RingPointerStore }

export function createRingPointerStore(): RingPointerStore {
    let kind: RingPointerKind = "mouse"
    let pressReachesBoard = true
    let canvasPixel: number | null = null
    const listeners = new Set<() => void>()
    return {
        note(pointerType) {
            // Touch suppresses the cursor the same way.
            const next: RingPointerKind = pointerType === "pen" || pointerType === "touch" ? "pen" : "mouse"
            if (next === kind) return
            kind = next
            for (const l of listeners) l()
        },
        get: () => kind,
        notePress(isPressTarget) {
            if (isPressTarget === pressReachesBoard) return
            pressReachesBoard = isPressTarget
            for (const l of listeners) l()
        },
        pressReachesBoard: () => pressReachesBoard,
        noteCanvasPixel(boardUnits) {
            if (boardUnits === canvasPixel) return
            canvasPixel = boardUnits
            for (const l of listeners) l()
        },
        canvasPixel: () => canvasPixel,
        subscribe(listener) {
            listeners.add(listener)
            return () => { listeners.delete(listener) }
        },
    }
}
