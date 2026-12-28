// TitleBarColorControl — the global paint/draw color control for the TitleBar
// tools pill (#356). Extracted from TitleBar.tsx to keep it under the #315
// line cap. A `useTitleBarColorControl` hook owns the picker state + the swatch
// drag gesture and returns three nodes the TitleBar drops in place:
//
//   • swatch   — the always-visible pill swatch (divider + color chip)
//   • backdrop — full-screen click-away layer (null when closed)
//   • popover  — the ColorPickerPanel popover (null when closed)
//
// The swatch is the single global color control: click opens the picker; drag
// fires Color Drop (flood-fill an image node) and the Action Bar color-slot drag
// in parallel. The backdrop covers only the area *below* the titlebar so a press
// on the swatch reaches it directly (drag dismisses + drags in one gesture); the
// TitleBar closes the picker from its other control handlers via the returned
// `close`.

import React, { useCallback, useRef, useState, useSyncExternalStore } from "react"
import { View, ColorPickerPanel, ColorPickerPopover, COLOR_PICKER_POPOVER_WIDTH, COLOR_PICKER_GAP } from "../components"
import { Tooltip } from "../tooltip"
import { useTheme } from "../theme"
import { useInternalDragOptional } from "../context"
import { hexToRgb, rgbToHex } from "../utils"
import { subscribeInterimBrushSettings, getInterimBrushSettings } from "../brush"

/** The 22px chip subscribes to the interim brush store so its fill tracks a
 *  live HSV-wheel drag (#503 P0-F): the App does not commit color state per
 *  wheel move, so without this the swatch would freeze mid-drag. Only
 *  this leaf re-renders per move. */
const SwatchChip = React.memo(function SwatchChip({ committedColor, borderColor, onPointerDown, onPointerMove, onPointerUp, onLostPointerCapture }: {
    committedColor: string
    borderColor: string
    onPointerDown: (e: any) => void
    onPointerMove: (e: any) => void
    onPointerUp: (e: any) => void
    onLostPointerCapture: (e: any) => void
}) {
    const interim = useSyncExternalStore(subscribeInterimBrushSettings, getInterimBrushSettings)
    const c = interim?.color
    const fill = c ? rgbToHex(c.r, c.g, c.b) : committedColor
    return (
        <View
            testID="titlebar-color-swatch"
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onLostPointerCapture={onLostPointerCapture}
            style={{
                width: 22,
                height: 22,
                borderRadius: 6,
                backgroundColor: fill,
                borderWidth: 2,
                borderColor,
            }}
        />
    )
})

export interface TitleBarColorControlOptions {
    /** Global color (hex) shown on the swatch and edited by the picker. */
    currentColor: string
    /** Live, during the HSV-wheel drag. Omitted: onColorChangeEnd. */
    onColorChange?: (hex: string) => void
    /** Commit a new color (picker release, recent swatch, hex submit). */
    onColorChangeEnd?: (hex: string) => void
    /** Ref into NodeGraph's Color Drop coordinator (the swatch drags from here). */
    colorDropApiRef?: React.MutableRefObject<import("../node-graph").ColorDropApi | null>
    /** Ref exposing the picker toggle to the command system. */
    toggleColorPickerRef?: React.MutableRefObject<(() => void) | null>
    /** Titlebar height — the popover anchors at titlebarHeight + 4. */
    titlebarHeight: number
    /** Shared cell wrapper style so the swatch lines up with the pill buttons. */
    cellStyle: object
}

export interface TitleBarColorControlNodes {
    swatch: React.ReactNode
    backdrop: React.ReactNode
    popover: React.ReactNode
    /** Dismiss the picker. The TitleBar calls this from its other control
     *  handlers so opening a menu / switching tools also closes the picker. */
    close: () => void
}

const COLOR_SWATCH_DRAG_THRESHOLD = 4

export function useTitleBarColorControl({
    currentColor,
    onColorChange,
    onColorChangeEnd,
    colorDropApiRef,
    toggleColorPickerRef,
    titlebarHeight,
    cellStyle,
}: TitleBarColorControlOptions): TitleBarColorControlNodes {
    const theme = useTheme()

    const [open, setOpen] = useState(false)
    const openRef = useRef(open)
    openRef.current = open
    const [pos, setPos] = useState<{ left: number; top: number }>({ left: 0, top: 0 })

    const currentColorRef = useRef(currentColor)
    currentColorRef.current = currentColor
    const onColorChangeRef = useRef(onColorChange)
    onColorChangeRef.current = onColorChange
    const onColorChangeEndRef = useRef(onColorChangeEnd)
    onColorChangeEndRef.current = onColorChangeEnd

    // Action Bar internal-drag source (same gesture as Color Drop). Held in a
    // ref so the pointer handlers stay stable across the drag's re-renders.
    const internalDrag = useInternalDragOptional()
    const internalDragRef = useRef(internalDrag)
    internalDragRef.current = internalDrag

    // Position the popover under the swatch, centered + clamped to app-root.
    const openPicker = useCallback(() => {
        const rectOf = (id: string) => (magerie.findElementByTestId?.(id) as
            { getScreenRect?: () => { x: number; y: number; width: number; height: number } } | undefined)?.getScreenRect?.()
        const swatch = rectOf("titlebar-color-swatch")
        const root = rectOf("app-root")
        if (swatch && root) {
            // Center under the swatch, clamped to the window. The swatch sits at
            // the far right of the tools pill (right edge of the titlebar on
            // macOS), so this clamp is load-bearing — and it has to use the
            // popover box, not the panel box, or the chrome hangs off-screen.
            const center = swatch.x + swatch.width / 2
            const maxLeft = root.width - COLOR_PICKER_POPOVER_WIDTH - COLOR_PICKER_GAP
            const left = Math.max(COLOR_PICKER_GAP, Math.min(center - root.x - COLOR_PICKER_POPOVER_WIDTH / 2, maxLeft))
            setPos({ left, top: titlebarHeight + 4 })
        }
        setOpen(true)
    }, [titlebarHeight])

    const close = useCallback(() => setOpen(false), [])
    const toggle = useCallback(() => {
        if (openRef.current) close()
        else openPicker()
    }, [openPicker, close])

    // Expose the toggle to the command system (CMD.TOOL_COLOR_PICKER).
    if (toggleColorPickerRef) toggleColorPickerRef.current = toggle

    const handleColorLive = useCallback((hex: string) => {
        (onColorChangeRef.current ?? onColorChangeEndRef.current)?.(hex)
    }, [])
    const handleColorCommit = useCallback((hex: string) => {
        onColorChangeEndRef.current?.(hex)
    }, [])

    // Swatch press-vs-drag gesture (4px threshold; a small wiggle = click).
    const swatchDragRef = useRef<{
        startX: number
        startY: number
        color: { r: number; g: number; b: number }
        crossed: boolean
    } | null>(null)

    const handlePointerDown = useCallback((e: any) => {
        e.stopPropagation()
        swatchDragRef.current = {
            startX: e.x,
            startY: e.y,
            color: hexToRgb(currentColorRef.current),
            crossed: false,
        }
        e.currentTarget?.setPointerCapture?.()
    }, [])

    const handlePointerMove = useCallback((e: any) => {
        const drag = swatchDragRef.current
        if (!drag) return
        if (!drag.crossed) {
            const dx = e.x - drag.startX
            const dy = e.y - drag.startY
            if ((dx * dx + dy * dy) < COLOR_SWATCH_DRAG_THRESHOLD * COLOR_SWATCH_DRAG_THRESHOLD) return
            drag.crossed = true
            // Starting a drag dismisses the picker in the same gesture (the
            // swatch lives in the titlebar row, which the backdrop leaves
            // uncovered, so this pointer-down reached the swatch directly).
            setOpen(false)
            // Start both drags: the internal drag reveals the Action Bar; the
            // Color Drop adapter draws the canvas fill preview.
            internalDragRef.current?.startDrag({ kind: "color", color: drag.color }, e.x, e.y)
            colorDropApiRef?.current?.begin(drag.color, e.x, e.y)
            return
        }
        internalDragRef.current?.updateDrag(e.x, e.y)
        colorDropApiRef?.current?.move(e.x, e.y)
    }, [colorDropApiRef])

    const handlePointerUp = useCallback((e: any) => {
        const drag = swatchDragRef.current
        swatchDragRef.current = null
        e.currentTarget?.releasePointerCapture?.()
        if (!drag) return
        if (drag.crossed) {
            // Over the Action Bar → assign a color slot (suppress the fill).
            // Otherwise the Color Drop fill commits where released.
            const overBar = internalDragRef.current?.hitTest(e.x, e.y) ?? false
            if (overBar) {
                internalDragRef.current?.notifyDrop(e.x, e.y)
                colorDropApiRef?.current?.cancel()
            } else {
                colorDropApiRef?.current?.end()
                internalDragRef.current?.endDrag()
            }
        } else {
            toggle()
        }
    }, [colorDropApiRef, toggle])

    // Pointer-capture loss (alt-tab, app blur) — clean up so the preview
    // overlay + its GPU textures don't leak.
    const handlePointerCancel = useCallback(() => {
        const drag = swatchDragRef.current
        swatchDragRef.current = null
        if (drag?.crossed) {
            colorDropApiRef?.current?.cancel()
            internalDragRef.current?.endDrag()
        }
    }, [colorDropApiRef])

    const swatch = (
        <React.Fragment>
            {/* A View (not Pressable) so the drag's pointer capture isn't blipped
                by a press-state re-render. */}
            {/* eslint-disable-next-line magerie/no-raw-hex-colors -- bespoke titlebar divider tuned between the 0.06/0.10 separator tokens; changing it is a visible design call (#421) */}
            <View style={{ width: 1, height: 20, backgroundColor: "rgba(255,255,255,0.12)", marginHorizontal: 3 }} />
            <Tooltip id="titlebar.color">
                <View style={cellStyle}>
                    <SwatchChip
                        committedColor={currentColor}
                        borderColor={open ? theme.colors.accent : "rgba(255,255,255,0.25)"}
                        onPointerDown={handlePointerDown}
                        onPointerMove={handlePointerMove}
                        onPointerUp={handlePointerUp}
                        onLostPointerCapture={handlePointerCancel}
                    />
                </View>
            </Tooltip>
        </React.Fragment>
    )

    // The backdrop starts *below* the titlebar row so a press on the swatch
    // reaches the swatch directly (a drag dismisses + drags in one gesture)
    // instead of being eaten by a full-screen backdrop. Titlebar controls close
    // the picker via their own handlers (the TitleBar wires `close` in).
    const backdrop = open ? (
        <View
            testID="titlebar-color-popover-backdrop"
            style={{ position: "absolute", top: titlebarHeight, left: 0, right: 0, bottom: 0 }}
            onPointerDown={close}
        />
    ) : null

    const popover = open ? (
        <ColorPickerPopover
            testID="titlebar-color-popover"
            variant="titlebar"
            left={pos.left}
            top={pos.top}
        >
            <ColorPickerPanel
                testID="titlebar-color-picker"
                color={currentColor}
                onChange={handleColorLive}
                onChangeEnd={handleColorCommit}
                onClose={close}
            />
        </ColorPickerPopover>
    ) : null

    return { swatch, backdrop, popover, close }
}
