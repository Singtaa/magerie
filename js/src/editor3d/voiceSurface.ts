// A 3D editor open over the board, as Voice Notes sees it (docs/design/voice-notes.md
// 10.2i): which of its panes the pointer is over, what a stroke there is on,
// and the piece of the window its picture takes. The pointer goes to the note
// through the handlers useVoiceSurface returns.

import { useLayoutEffect, useMemo, useRef } from "react"
import type { PointerEvent } from "../styles"
import { setVoiceSurface, voicePointerDown, voicePointerMove, voicePointerUp } from "../voice"
import type { VoiceSurfaceOptions } from "./types"

type Point = { x: number; y: number }
type Rect = { x: number; y: number; width: number; height: number }

const inside = (r: Rect | undefined, p: Point): boolean => !!r && p.x >= r.x && p.x <= r.x + r.width && p.y >= r.y && p.y <= r.y + r.height

export function boxOf(win: readonly Point[]): Rect {
    const xs = win.map(p => p.x), ys = win.map(p => p.y)
    const x = Math.min(...xs), y = Math.min(...ys)
    return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y }
}

/** The stroke with room round it: half the pane or more, never past it. */
function pictureRect(pane: Rect, win: readonly Point[]): Rect {
    const box = boxOf(win)
    const along = (at: number, size: number, from: number, whole: number) => {
        const length = Math.min(whole, Math.max(whole / 2, size * 1.5))
        return { at: Math.min(from + whole - length, Math.max(from, at + size / 2 - length / 2)), length }
    }
    const h = along(box.x, box.width, pane.x, pane.width), v = along(box.y, box.height, pane.y, pane.height)
    return { x: h.at, y: v.at, width: h.length, height: v.length }
}

/** Tells Voice Notes this editor is open, until it unmounts. The handlers go
 *  on what covers its views, and `onRelease` where a press ends unseen. */
export function useVoiceSurface(options: VoiceSurfaceOptions) {
    const ref = useRef(options)
    ref.current = options
    const { id, type } = options.node
    // The cleanup runs while the views are still there: a stroke in hand ends on them.
    useLayoutEffect(() => {
        const rectOf = (testID: string): Rect | undefined => magerie.findElementByTestId(testID)?.getScreenRect()
        // The last that holds the point, else the first.
        const paneAt = (p: Point) => [...ref.current.panes].reverse().find(o => inside(rectOf(o.testID), p)) ?? ref.current.panes[0]
        setVoiceSurface({
            node: ref.current.node,
            name: `${ref.current.name} on "${ref.current.node.label}"`,
            tool: () => ref.current.tool,
            placeAt: (x, y) => paneAt({ x, y }).place,
            pick: (kind, win) => ref.current.pick?.(paneAt(win[0]).testID, kind, win) ?? null,
            rect: win => {
                const pane = rectOf(paneAt(win[0]).testID)
                return pane ? pictureRect(pane, win) : boxOf(win)
            },
        })
        return () => setVoiceSurface(null)
    }, [id, type])
    return useMemo(() => ({
        onPointerDownCapture: (e: PointerEvent) => voicePointerDown(e),
        onPointerMoveCapture: (e: PointerEvent) => voicePointerMove(e),
        onRelease: (e: PointerEvent) => voicePointerUp(e),
    }), [])
}
