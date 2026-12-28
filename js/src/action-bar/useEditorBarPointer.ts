// An editor's bar, fed the pointer from the editor's root (the 3D, Skeleton
// and Scene editors): the root's capture-phase move and leave feed the bar,
// as the board does, so it rises on a rest at the bottom edge. Also where
// the pointer last was (a menu opens there), and how far up the raised bar
// reaches in a narrow editor, so the low-left readouts can make room.

import { useCallback, useMemo, useRef, useState } from "react"
import { createActionBarPointerFeed } from "./pointerFeed"
import type { EditorBarPointer, EditorBarPointerOptions } from "./types"
import type { PointerEvent } from "../styles"

export function useEditorBarPointer({ rootID, barID, lowLeftWidth }: EditorBarPointerOptions): EditorBarPointer {
    const feed = useMemo(createActionBarPointerFeed, [])
    const last = useRef<{ x: number; y: number } | null>(null)
    const onPointerMoveCapture = useCallback((e: PointerEvent) => {
        last.current = { x: e.x, y: e.y }
        feed.emit({ x: e.x, y: e.y, pressed: e.buttons !== 0 })
    }, [feed])
    const onPointerLeave = useCallback(() => feed.emit(null), [feed])
    // The window's middle before any move.
    const pointer = useCallback(() => {
        if (last.current) return last.current
        const r = magerie.findElementByTestId(rootID)?.getScreenRect()
        return r ? { x: r.x + r.width / 2, y: r.y + r.height / 2 } : { x: 200, y: 200 }
    }, [rootID])

    // Up in a narrow editor, the bar covers the low left: `reach` is how far
    // up from the editor's bottom it comes (its container holds the place
    // while the pill slides), null while it leaves the low left alone. The
    // bar is centred, so its left end says when: nearer the editor's left
    // edge than the readouts reach.
    const [up, setUp] = useState(false)
    let reach: number | null = null
    if (up) {
        const editor = magerie.findElementByTestId(rootID)?.getScreenRect()
        const box = magerie.findElementByTestId(`${barID}-container`)?.getScreenRect()
        const bar = magerie.findElementByTestId(barID)?.getScreenRect()
        if (editor && box && bar && bar.x - editor.x < lowLeftWidth) reach = editor.y + editor.height - box.y
    }
    return { feed, onPointerMoveCapture, onPointerLeave, pointer, onUpChange: setUp, reach }
}
