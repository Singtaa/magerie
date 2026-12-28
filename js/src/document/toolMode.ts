// Which tool modes put a BRUSH in hand: they paint through the brush stroke
// pipeline and show the brush ring. One list, because the hand-copied ones
// drifted: the pointer-move handler that positions the ring left out "spot",
// so with Spot Removal (J) the ring froze wherever the previous tool left it
// while NodeGraph kept drawing it, and the Action Bar's recall and highlight
// knew only Brush, Eraser and Smudge (#834).

import type { ToolMode, BrushToolMode } from "./types"

export const BRUSH_TOOL_MODES: ReadonlySet<BrushToolMode> = new Set<BrushToolMode>([
    "brush", "eraser", "smudge", "clone", "heal", "spot",
])

export function isBrushToolMode(mode: string): mode is BrushToolMode {
    return BRUSH_TOOL_MODES.has(mode as BrushToolMode)
}

/** Holding Alt with one of these picks a colour (Alt-to-pick). Clone and
 *  Heal keep Alt-click for their source; Spot has no colour. */
export function picksColorOnAlt(mode: string): boolean {
    return mode === "brush" || mode === "eraser" || mode === "smudge"
}
