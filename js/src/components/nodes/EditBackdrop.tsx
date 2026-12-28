// The click-outside backdrop of an inline edit, for the app overlay slot:
// four pieces around the field, so a click or drag on the field itself
// reaches the TextInput (caret, drag-select) and only a press elsewhere
// ends the edit. One full-screen backdrop sat over the field too, so any
// click on it committed and closed the edit.
//
// The field is measured in window coordinates against a zero-size probe at
// the overlay's origin, after layout, and again on every move over the
// backdrop (the board can pan or zoom under an open edit). Until the first
// measure it covers everything, as before.

import React, { useCallback, useEffect, useState } from "react"
import { View } from "../../primitives"
import type { PointerEvent } from "../../styles"

interface Hole { x: number; y: number; width: number; height: number }

interface EditBackdropProps {
    /** On the piece above the field; `${testID}-origin` is the probe. */
    testID: string
    /** The field the hole is cut around. */
    fieldTestID: string | undefined
    onPressOutside: () => void
}

const FAR = 9999
const SPAN = 99999

function screenRect(testID: string): Hole | null {
    const el = magerie.findElementByTestId(testID) as { getScreenRect?: () => Hole } | undefined
    return el?.getScreenRect?.() ?? null
}

export function EditBackdrop({ testID, fieldTestID, onPressOutside }: EditBackdropProps) {
    const [hole, setHole] = useState<Hole | null>(null)
    const originTestID = `${testID}-origin`

    const measure = useCallback(() => {
        if (!fieldTestID) return
        const origin = screenRect(originTestID)
        const field = screenRect(fieldTestID)
        if (!origin || !field || field.width <= 0 || field.height <= 0) return
        const next = { x: field.x - origin.x, y: field.y - origin.y, width: field.width, height: field.height }
        setHole(prev => prev && prev.x === next.x && prev.y === next.y
            && prev.width === next.width && prev.height === next.height ? prev : next)
    }, [fieldTestID, originTestID])

    // After layout: the field and the probe have no rects on the mount pass.
    useEffect(() => {
        const handle = setTimeout(measure, 0)
        return () => clearTimeout(handle)
    }, [measure])

    const onPointerDown = (e: PointerEvent) => {
        e.stopPropagation()
        onPressOutside()
    }
    const piece = (key: string, left: number, top: number, width: number, height: number, id?: string) => (
        <View
            key={key}
            testID={id}
            style={{ position: "absolute", left, top, width: Math.max(0, width), height: Math.max(0, height) }}
            onPointerDown={onPointerDown}
            onPointerMove={measure}
        />
    )

    return (
        <>
            <View
                testID={originTestID}
                style={{ position: "absolute", left: 0, top: 0, width: 0, height: 0, pointerEvents: "none" }}
            />
            {hole ? [
                piece("above", -FAR, -FAR, SPAN, hole.y + FAR, testID),
                piece("below", -FAR, hole.y + hole.height, SPAN, SPAN),
                piece("left", -FAR, hole.y, hole.x + FAR, hole.height),
                piece("right", hole.x + hole.width, hole.y, SPAN, hole.height),
            ] : piece("all", -FAR, -FAR, SPAN, SPAN, testID)}
        </>
    )
}
