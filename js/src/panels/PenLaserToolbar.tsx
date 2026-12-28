// PenLaserToolbar — left-rail color + size controls for the Pen / Laser tools.
//
// Mounted by App in the same slot as PaintToolbar / LassoToolbar (top-left,
// below the title bar) while pen or laser is the active tool. Replaces the old
// titlebar dropdown picker so the tools-pill slot is free to open its flyout.
//
// Pen shows a color column + a size column; Laser shows only colors (it renders
// a single fixed-width glow, so it has no size ramp).

import React from "react"
import { View, Pressable, GlassPill } from "../components"
import { useColors, useOverlay, useSizing } from "../theme"

/** Pen palette: red, yellow, green, blue, near-white — bright stroke colors. */
export const PEN_COLORS: readonly string[] = ["#ef4444", "#eab308", "#22c55e", "#3b82f6", "#f5f5f5"]
/** Laser palette: red, yellow, green, blue, purple — saturated highlight colors. */
export const LASER_COLORS: readonly string[] = ["#ef4444", "#eab308", "#22c55e", "#3b82f6", "#a855f7"]
/** Size ramp for Pen only (Laser renders a single fixed-width glow). */
export const PEN_SIZES: readonly number[] = [2, 5, 10]

const TOOLBAR_WIDTH = 58
const CELL = 44

export interface PenLaserToolbarProps {
    variant: "pen" | "laser"
    color: string
    /** Stroke size (Pen only; ignored for Laser). */
    size: number
    onColorChange: (color: string) => void
    onSizeChange: (size: number) => void
    /** Optional override for the title bar height (used to offset top). */
    titlebarHeight?: number
}

export function PenLaserToolbar({
    variant, color, size, onColorChange, onSizeChange, titlebarHeight: titlebarHeightProp,
}: PenLaserToolbarProps) {
    const colors = useColors()
    const overlay = useOverlay()
    const sizing = useSizing()
    const titlebarHeight = titlebarHeightProp ?? sizing.titlebarHeight

    const palette = variant === "laser" ? LASER_COLORS : PEN_COLORS
    const showSizes = variant === "pen"
    // White ring contrasts every swatch except the near-white one (use black there).
    const ringFor = (c: string) => (c.toLowerCase() === "#f5f5f5" ? "#111111" : "#ffffff")

    return (
        <View
            testID="pen-laser-toolbar-container"
            style={{
                position: "absolute",
                top: titlebarHeight + 8,
                left: 8,
                pointerEvents: "box-none",
            }}
        >
            <GlassPill
                testID="pen-laser-toolbar"
                boxShadow={overlay.omniShadow}
                style={{
                    width: TOOLBAR_WIDTH,
                    padding: 7,
                    gap: 5,
                    alignItems: "center",
                }}
            >
                {palette.map(c => {
                    const selected = color.toLowerCase() === c.toLowerCase()
                    return (
                        <Pressable
                            key={c}
                            testID={`pen-laser-color-${c}`}
                            onPress={() => onColorChange(c)}
                            style={({ hovered }) => ({
                                width: CELL,
                                height: CELL,
                                borderRadius: 10,
                                justifyContent: "center" as const,
                                alignItems: "center" as const,
                                backgroundColor: hovered ? overlay.omniItemHover : "transparent",
                            })}
                        >
                            {/* Selection ring (transparent when unselected) keeps the
                                swatch a constant size whether or not it's selected. */}
                            <View style={{
                                width: 30, height: 30, borderRadius: 8,
                                backgroundColor: selected ? ringFor(c) : "transparent",
                                justifyContent: "center",
                                alignItems: "center",
                            }}>
                                <View style={{
                                    width: 24, height: 24, borderRadius: 6,
                                    backgroundColor: c,
                                    borderWidth: 1,
                                    // eslint-disable-next-line magerie/no-raw-hex-colors -- neutral translucent-white outline around an arbitrary swatch color
                                    borderColor: "rgba(255,255,255,0.25)",
                                }} />
                            </View>
                        </Pressable>
                    )
                })}

                {showSizes && (
                    <>
                        <View
                            testID="pen-laser-toolbar-divider"
                            style={{
                                width: CELL - 8,
                                height: 1,
                                backgroundColor: overlay.omniBorder,
                                marginVertical: 2,
                            }}
                        />
                        {PEN_SIZES.map(s => {
                            const selected = size === s
                            const dot = Math.max(4, Math.min(20, s * 2))
                            const outer = dot + 6
                            return (
                                <Pressable
                                    key={s}
                                    testID={`pen-laser-size-${s}`}
                                    onPress={() => onSizeChange(s)}
                                    style={({ hovered }) => ({
                                        width: CELL,
                                        height: CELL,
                                        borderRadius: 10,
                                        justifyContent: "center" as const,
                                        alignItems: "center" as const,
                                        backgroundColor: hovered ? overlay.omniItemHover : "transparent",
                                    })}
                                >
                                    <View style={{
                                        width: outer, height: outer, borderRadius: outer / 2,
                                        backgroundColor: selected ? colors.accent : "transparent",
                                        justifyContent: "center",
                                        alignItems: "center",
                                    }}>
                                        {/* Dot filled with the active pen color so the
                                            size preview also reflects the chosen color. */}
                                        <View style={{
                                            width: dot, height: dot, borderRadius: dot / 2,
                                            backgroundColor: color,
                                        }} />
                                    </View>
                                </Pressable>
                            )
                        })}
                    </>
                )}
            </GlassPill>
        </View>
    )
}
