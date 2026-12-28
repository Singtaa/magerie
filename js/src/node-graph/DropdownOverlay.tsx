// SelectControl dropdowns in screen space, at graph level. Options are the
// shared SelectMenu at the node control scale (fontSizeLg, as the trigger).

import React, { memo, useMemo } from "react"
import { View, SelectMenu, selectMenuFitWidth, selectMenuHeight } from "../components"
import type { SelectOption } from "../components"
import type { PointerEvent } from "../styles"
import { useSizing, useTypography } from "../theme"
import { useScope, useShortcut } from "../keybindings"

export interface DropdownState {
    nodeId: string
    paramKey: string
    worldPosition: { x: number; y: number }
    width: number
    options: SelectOption[]
    currentValue: string
    parseValue?: (value: string) => unknown
    /** Replaces the paramKey write, for values INSIDE a structured param
     *  (the Frame's transitions[i]) that a paramChange cannot express. */
    onSelect?: (value: string) => void
}

export interface DropdownOverlayProps {
    dropdown: DropdownState
    screenPosition: { x: number; y: number }
    /** The board's screen rect: the list moves up or left to stay inside. */
    bounds?: { x: number; y: number; width: number; height: number }
    onSelect: (value: string) => void
    onClose: () => void
}

/** The parent converts world to screen each render, so it tracks pan / zoom. */
export const DropdownOverlay = memo(function DropdownOverlay({
    dropdown,
    screenPosition,
    bounds,
    onSelect,
    onClose,
}: DropdownOverlayProps) {
    const typo = useTypography()
    const sz = useSizing()
    const fontSize = typo.fontSizeLg
    // The trigger's width zooms with the board and the labels don't, so a
    // zoomed-out list would cut them.
    const width = useMemo(
        () => Math.max(dropdown.width, selectMenuFitWidth(dropdown.options, fontSize)),
        [dropdown.width, dropdown.options, fontSize],
    )
    let { x, y } = screenPosition
    if (bounds) {
        const height = selectMenuHeight(dropdown.options.length, sz.controlHeight)
        x = Math.max(bounds.x, Math.min(x, bounds.x + bounds.width - width))
        y = Math.max(bounds.y, Math.min(y, bounds.y + bounds.height - height))
    }
    // A keybinding: the global key handler runs before React handlers.
    useScope("overlay:dropdown")
    useShortcut("Escape", onClose, { scope: "overlay:dropdown", suppressInTextInput: false })

    return (
        <>
            {/* Outside-click backdrop: the press only closes the list. Passed
                on, the board read it as a press on empty board, and a second
                click on the list's own trigger let go of the picked member. */}
            <View
                style={{
                    position: "fixed",
                    left: 0,
                    top: 0,
                    right: 0,
                    bottom: 0,
                }}
                onPointerDown={(e: PointerEvent) => {
                    e.stopPropagation()
                    onClose()
                }}
            />
            {/* Dropdown menu */}
            <View
                style={{
                    position: "fixed",
                    left: x,
                    top: y,
                }}
                onPointerDown={(e: PointerEvent) => e.stopPropagation()}
            >
                <SelectMenu
                    testID="node-dropdown"
                    options={dropdown.options}
                    currentValue={dropdown.currentValue}
                    onSelect={onSelect}
                    fontSize={fontSize}
                    width={width}
                />
            </View>
        </>
    )
})
