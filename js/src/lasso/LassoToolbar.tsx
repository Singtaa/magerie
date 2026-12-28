import React from "react"
import { View, Pressable, Icon, GlassPill } from "../components"
import { Tooltip } from "../tooltip"
import { useColors, useOverlay, useSizing } from "../theme"
import type { LassoMode } from "./types"

export interface LassoToolbarProps {
    mode: LassoMode
    onModeChange: (mode: LassoMode) => void
    transformActive: boolean
    /** False dims the Transform button and ignores presses. */
    selectionExists: boolean
    onTransformToggle: () => void
    titlebarHeight?: number
}

interface ModeDef {
    mode: LassoMode
    iconName: string
    tooltipId: string
}

// Without the `ui-` bundle prefix the registry returns no glyph and the button
// renders empty.
const MODES: ReadonlyArray<ModeDef> = [
    { mode: "freeform", iconName: "ui-lasso", tooltipId: "lasso.mode.freeform" },
    { mode: "rect", iconName: "ui-square-dashed", tooltipId: "lasso.mode.rect" },
]

const TOOLBAR_WIDTH = 58
const BUTTON_SIZE = 44

export function LassoToolbar({ mode, onModeChange, transformActive, selectionExists, onTransformToggle, titlebarHeight: titlebarHeightProp }: LassoToolbarProps) {
    const colors = useColors()
    const overlay = useOverlay()
    const sizing = useSizing()
    const titlebarHeight = titlebarHeightProp ?? sizing.titlebarHeight

    const accentR = parseInt(colors.accent.slice(1, 3), 16)
    const accentG = parseInt(colors.accent.slice(3, 5), 16)
    const accentB = parseInt(colors.accent.slice(5, 7), 16)
    const accentTint = `rgba(${accentR},${accentG},${accentB},0.55)`
    const pressedR = parseInt(colors.accentPressed.slice(1, 3), 16)
    const pressedG = parseInt(colors.accentPressed.slice(3, 5), 16)
    const pressedB = parseInt(colors.accentPressed.slice(5, 7), 16)
    const accentPressedTint = `rgba(${pressedR},${pressedG},${pressedB},0.55)`

    return (
        <View
            testID="lasso-toolbar-container"
            style={{
                position: "absolute",
                top: titlebarHeight + 8,
                left: 8,
                pointerEvents: "box-none",
            }}
        >
            <GlassPill
                testID="lasso-toolbar"
                boxShadow={overlay.omniShadow}
                style={{
                    width: TOOLBAR_WIDTH,
                    padding: 7,
                    gap: 5,
                    alignItems: "center",
                }}
            >
                {MODES.map(def => {
                    const isSelected = mode === def.mode
                    return (
                        <Tooltip key={def.mode} id={def.tooltipId}>
                            <Pressable
                                testID={`lasso-mode-${def.mode}`}
                                onPress={() => onModeChange(def.mode)}
                                style={({ pressed, hovered }) => ({
                                    width: BUTTON_SIZE,
                                    height: BUTTON_SIZE,
                                    borderRadius: 10,
                                    justifyContent: "center" as const,
                                    alignItems: "center" as const,
                                    backgroundColor: pressed
                                        ? accentPressedTint
                                        : isSelected
                                            ? accentTint
                                            : hovered
                                                ? overlay.omniItemHover
                                                : "transparent",
                                })}
                            >
                                <Icon name={def.iconName} size={20} color={overlay.omniItemText} />
                            </Pressable>
                        </Tooltip>
                    )
                })}
                <View
                    testID="lasso-toolbar-divider"
                    style={{
                        width: BUTTON_SIZE - 8,
                        height: 1,
                        backgroundColor: overlay.omniBorder,
                        marginVertical: 2,
                    }}
                />
                <Tooltip id={selectionExists ? "lasso.transform" : "lasso.transform.disabled"}>
                    <Pressable
                        testID="lasso-transform-toggle"
                        onPress={() => { if (selectionExists) onTransformToggle() }}
                        style={({ pressed, hovered }) => ({
                            width: BUTTON_SIZE,
                            height: BUTTON_SIZE,
                            borderRadius: 10,
                            justifyContent: "center" as const,
                            alignItems: "center" as const,
                            opacity: selectionExists ? 1 : 0.35,
                            backgroundColor: !selectionExists
                                ? "transparent"
                                : pressed
                                    ? accentPressedTint
                                    : transformActive
                                        ? accentTint
                                        : hovered
                                            ? overlay.omniItemHover
                                            : "transparent",
                        })}
                    >
                        <Icon name="ui-transform" size={20} color={overlay.omniItemText} />
                    </Pressable>
                </Tooltip>
            </GlassPill>
        </View>
    )
}
