// The sizes a fixed card is placed by (menuPlacement.ts): the card's own
// and a full-window View's, each from its layout. `measured` is null until
// both are in; the caller decides what shows meanwhile (Popover waits
// hidden, Select shows its list in the usual place).

import { useCallback, useRef, useState } from "react"
import type { LayoutEvent } from "../styles"

interface Size { width: number; height: number }

export function useWindowFit(): { measured: { card: Size; window: Size } | null; onCardLayout: (e: LayoutEvent) => void; onWindowLayout: (e: LayoutEvent) => void } {
    const card = useRef<Size | null>(null)
    const window = useRef<Size | null>(null)
    const [measured, setMeasured] = useState<{ card: Size; window: Size } | null>(null)
    const settle = useCallback(() => {
        const c = card.current, w = window.current
        if (!c || !w || c.width <= 0 || w.width <= 0 || w.height <= 0) return
        setMeasured(prev => prev && prev.card.width === c.width && prev.card.height === c.height && prev.window.width === w.width && prev.window.height === w.height
            ? prev
            : { card: c, window: w })
    }, [])
    const onCardLayout = useCallback((e: LayoutEvent) => { card.current = { width: e.width, height: e.height }; settle() }, [settle])
    const onWindowLayout = useCallback((e: LayoutEvent) => { window.current = { width: e.width, height: e.height }; settle() }, [settle])
    return { measured, onCardLayout, onWindowLayout }
}
