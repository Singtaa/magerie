// A board's pan/zoom <-> the saved board view (workspace.view).
//
// The viewport is a pan offset in screen pixels: it only means something for
// the container it was taken in. A saved view is the world point at the
// centre of the visible board plus the zoom, so a reopened document puts the
// same thing in the middle at the same zoom whatever the window size. The
// visible centre leaves out the top inset (the titlebar overlay), the same
// centre F's framing uses (useGraphFraming.frameToBounds).

import type { BoardView } from "../document"
import { MIN_SCALE, MAX_SCALE } from "./hooks/useViewport"

interface Viewport { x: number; y: number; scale: number }
interface Container { width: number; height: number }

function visibleCenter(container: Container, topInset: number): { x: number; y: number } {
    return { x: container.width / 2, y: (container.height + topInset) / 2 }
}

/** The view to save for a viewport taken in `container`. */
export function viewportToBoardView(vp: Viewport, container: Container, topInset: number): BoardView {
    const c = visibleCenter(container, topInset)
    return { centerX: (c.x - vp.x) / vp.scale, centerY: (c.y - vp.y) / vp.scale, scale: vp.scale }
}

/** The viewport that shows a saved view in `container` (zoom clamped to the
 *  board's range). */
export function boardViewToViewport(view: BoardView, container: Container, topInset: number): Viewport {
    const scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, view.scale))
    const c = visibleCenter(container, topInset)
    return { x: c.x - view.centerX * scale, y: c.y - view.centerY * scale, scale }
}
