// Dropdown for screen-space surfaces. The menu mounts in the app overlay slot
// to escape `overflow: hidden` ancestors (inline `position: "fixed"` without
// a provider). NOT for node bodies: those need SelectControl +
// DropdownOverlay so the menu tracks pan/zoom.

import React, { useCallback, useEffect, useState } from "react"
import { View } from "../../primitives"
import { Text } from "../../primitives"
import { Pressable } from "../Pressable"
import { Icon } from "../Icon"
import { useAppOverlay } from "../AppOverlay"
import { useColors, useSizing, useTypography, useEffects } from "../../theme"
import type { PointerEvent } from "../../styles"
import { SelectMenu } from "./SelectMenu"
import { useWindowFit } from "../useWindowFit"
import { placeUnder } from "../menuPlacement"
import type { SelectProps } from "./types"

const MENU_GAP = 2

export function Select({
    value,
    options,
    onChange,
    disabled = false,
    placeholder = "Select...",
    height,
    fontSize,
    testID,
}: SelectProps) {
    const colors = useColors()
    const sz = useSizing()
    const typo = useTypography()
    const fx = useEffects()
    const overlayCtx = useAppOverlay()

    // The trigger's screen rect while the list is open. The list shows under
    // it at once, and moves over it once measured if under crosses the
    // window's bottom (placeUnder): the common case never waits a frame.
    const [menuAnchor, setMenuAnchor] = useState<{ x: number; y: number; width: number; height: number } | null>(null)
    const fit = useWindowFit()
    const at = menuAnchor && fit.measured ? placeUnder(menuAnchor, MENU_GAP, fit.measured.card, fit.measured.window) : null

    const triggerHeight = height ?? sz.controlHeight
    const labelSize = fontSize ?? typo.fontSizeMd
    const currentOption = options.find((opt) => opt.value === value)
    const displayLabel = currentOption?.label ?? placeholder

    const handleTriggerDown = useCallback((e: PointerEvent) => {
        e.stopPropagation()
        if (disabled) return
        if (menuAnchor) {
            setMenuAnchor(null)
            return
        }
        const rect = e.currentTarget?.getScreenRect?.()
        if (rect) {
            setMenuAnchor({ x: rect.x, y: rect.y, width: rect.width, height: rect.height })
        }
    }, [disabled, menuAnchor])

    const handleSelect = useCallback((optionValue: string) => {
        setMenuAnchor(null)
        onChange(optionValue)
    }, [onChange])

    const closeMenu = useCallback(() => setMenuAnchor(null), [])

    const menuElement = menuAnchor ? (
        <>
            {/* Click-catcher: closes on any outside press. */}
            <View
                testID={testID ? `${testID}-backdrop` : undefined}
                style={{ position: "fixed", left: 0, top: 0, right: 0, bottom: 0 }}
                onPointerDown={closeMenu}
                onLayout={fit.onWindowLayout}
            />
            <View
                style={{ position: "fixed", left: at?.x ?? menuAnchor.x, top: at?.y ?? menuAnchor.y + menuAnchor.height + MENU_GAP }}
                onPointerDown={(e: PointerEvent) => e.stopPropagation()}
                onLayout={fit.onCardLayout}
            >
                <SelectMenu
                    testID={testID ? `${testID}-menu` : undefined}
                    options={options}
                    currentValue={value}
                    onSelect={handleSelect}
                    fontSize={labelSize}
                    width={menuAnchor.width}
                />
            </View>
        </>
    ) : null

    // Cleared on close and on unmount, so a dead Select leaves no menu behind.
    // A closed one leaves the slot alone: another's menu may be in it.
    useEffect(() => {
        if (!overlayCtx || !menuAnchor) return
        overlayCtx.setOverlay(menuElement)
        return () => overlayCtx.setOverlay(null)
        // menuElement is rebuilt per render; the states it derives from are
        // the real dependencies.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [overlayCtx, menuAnchor, at?.x, at?.y, options, value, labelSize])

    return (
        <View>
            <Pressable
                testID={testID ? `${testID}-toggle` : undefined}
                disabled={disabled}
                onPointerDown={handleTriggerDown}
                style={({ hovered }) => ({
                    height: triggerHeight,
                    backgroundColor: hovered && !disabled ? colors.backgroundTertiary : colors.background,
                    borderRadius: sz.radiusSm,
                    paddingHorizontal: 8,
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 4,
                    opacity: disabled ? fx.opacityDisabled : 1,
                })}
            >
                {/* One line: a long label truncates rather than wrapping past
                    the control height. */}
                <Text
                    numberOfLines={1}
                    style={{ color: colors.text, fontSize: labelSize, textBoxTrim: "cap", flexShrink: 1 }}
                >
                    {displayLabel}
                </Text>
                <Icon
                    name={menuAnchor ? "ui-chevron-up" : "ui-chevron-down"}
                    size={sz.iconSizeSm}
                    color={colors.textSecondary}
                />
            </Pressable>

            {/* Without an AppOverlayProvider. */}
            {!overlayCtx && menuElement}
        </View>
    )
}
