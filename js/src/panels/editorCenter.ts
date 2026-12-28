// The editor's centre pill (the 3D editor's breadcrumb, modes and Done) is
// centred on the window while it clears both side pills, else moved just
// clear of the nearer one: a wider tools pill (a button more, or
// DirectWrite's wider text) never slides under the breadcrumb. Narrower than
// even its floor (#1265), the row wraps: the pill goes to its own row under
// the bar, centred on the window.

import { useCallback, useRef, useState } from "react"

/** Title bar pixels: the left pill's right edge, the right pill's left edge,
 *  the bar's width and the centre pill's. */
export interface CenterEdges { left: number; right: number; width: number; center: number }

const CENTER_CLEARANCE = 8
/** The centre pill's side padding and border (TitleBar's centre pill). */
export const CENTER_PILL_PADDING = 6
const CENTER_PILL_CHROME = 2 * (CENTER_PILL_PADDING + 1)

/** How far the centre pill moves from the window's centre to clear the side
 *  pills by CENTER_CLEARANCE: 0 while it fits between them; when the gap is
 *  narrower than the pill, its left edge goes just clear of the left pill. */
export function editorCenterShift(e: CenterEdges): number {
    if (e.width <= 0 || e.center <= 0 || e.right <= 0) return 0
    const at = (e.width - e.center) / 2
    const lo = e.left + CENTER_CLEARANCE
    const hi = e.right - CENTER_CLEARANCE - e.center
    const placed = hi < lo ? lo : Math.min(Math.max(at, lo), hi)
    return Math.round(placed - at)
}

/** Whether the centre pill, `full` wide with everything in it, misses the
 *  room between the side pills: then it goes compact (TitleBarEditorContent
 *  `center`), the board's name first. */
export function editorCenterCompact(e: CenterEdges, full: number): boolean {
    if (e.width <= 0 || e.right <= 0 || full <= 0) return false
    return e.right - e.left - 2 * CENTER_CLEARANCE < full
}

/** The widest the centre pill may be, clear of both side pills: still too
 *  wide when compact, it is cut to this and the editor's flexible part (the
 *  node's name) truncates. Only once compact: capped before, the pill would
 *  never measure wider than the room and never go compact. Undefined until
 *  the edges are known. */
export function editorCenterRoom(e: CenterEdges): number | undefined {
    if (e.width <= 0 || e.right <= 0) return undefined
    return Math.max(0, Math.floor(e.right - e.left - 2 * CENTER_CLEARANCE))
}

/** Whether the room between the side pills is narrower than the centre
 *  pill's floor (`floor`: its content at the narrowest, the editor's
 *  TitleBarEditorContent.centerFloor, plus the pill's padding and border):
 *  then the row wraps and the pill takes its own row under the bar. The floor
 *  holds still whichever row the pill is on, so the call never flickers. */
export function editorCenterWrapped(e: CenterEdges, floor: number | undefined): boolean {
    const room = editorCenterRoom(e)
    if (room === undefined || floor === undefined || floor <= 0) return false
    return room < floor + CENTER_PILL_CHROME
}

/** The edges as the title bar's onLayout reports them, the shift, the bar's
 *  width, whether the centre pill is compact, the room it has, and whether
 *  it wrapped to its own row (`floor`, editorCenterWrapped). Wrapped, it
 *  is centred on the window and its room is the window's width. `full` is
 *  the pill's width as last measured whole, so dropping the name never brings
 *  it back on the next layout (no flicker). */
export function useEditorCenterShift(floor?: number): { shift: number; width: number; compact: boolean; room: number | undefined; wrapped: boolean; note: (key: keyof CenterEdges, value: number) => void } {
    const [edges, setEdges] = useState<CenterEdges>({ left: 0, right: 0, width: 0, center: 0 })
    const [full, setFull] = useState(0)
    const wrapped = editorCenterWrapped(edges, floor)
    // On its own row the pill's only neighbours are the window's edges.
    const row = wrapped ? { left: 0, right: edges.width, width: edges.width, center: edges.center } : edges
    const compact = editorCenterCompact(row, full)
    const compactRef = useRef(compact)
    compactRef.current = compact
    const note = useCallback((key: keyof CenterEdges, value: number) => {
        if (key === "center" && !compactRef.current) setFull(prev => (Math.abs(prev - value) < 0.5 ? prev : value))
        setEdges(prev => (Math.abs(prev[key] - value) < 0.5 ? prev : { ...prev, [key]: value }))
    }, [])
    return { shift: editorCenterShift(row), width: edges.width, compact, room: editorCenterRoom(row), wrapped, note }
}
