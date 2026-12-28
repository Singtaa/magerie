// Floating format bar for the selected or editing text object. Each edit
// routes through `onStyle`, which the overlay wires to BOTH the object
// (setTextObjectStyle) and the tool defaults, so the next placement inherits
// the last-used style.
//
// The BAR rides the overlay's pan-following (sharedTransform) container so it
// hovers over the object; its popovers (FontDropdownPanel / ColorPopoverPanel)
// are rendered by the overlay in SCREEN space: ScrollView and the color picker
// don't hit-test correctly inside a sharedTransform container.

import React, { useMemo, useRef } from "react"
import { View, Text, Pressable, ScrollView } from "../../components"
import { ColorPickerPanel } from "../../components"
import type { TextObject } from "../../graph-model"
import type { TextStylePatch } from "../hooks"
import { useColors, useOverlay } from "../../theme"
import type { ChangePhase } from "../../utils"

export type ToolbarPanel = "font" | "color" | null

export interface TextFormatToolbarProps {
    object: TextObject
    /** Apply a style patch. "live" previews (no history); "commit" records. */
    onStyle: (patch: TextStylePatch, phase: ChangePhase) => void
    /** Which popover the overlay is currently showing (owned there). */
    openPanel: ToolbarPanel
    onTogglePanel: (panel: Exclude<ToolbarPanel, null>) => void
}

export const TEXT_TOOLBAR_BAR_HEIGHT = 34
const FONT_SIZES = [12, 14, 16, 18, 24, 32, 48, 64, 96, 128]
const FONT_BUTTON_WIDTH = 118

/** Three stacked bars justified per alignment (crisp + centered, unlike a glyph). */
function AlignIcon({ dir, color }: { dir: "left" | "center" | "right"; color: string }) {
    const bars = [13, 8, 11]
    const items = dir === "left" ? "flex-start" : dir === "right" ? "flex-end" : "center"
    return (
        <View style={{ width: 14, height: 12, justifyContent: "space-between", alignItems: items }}>
            {bars.map((w, i) => (
                <View key={i} style={{ width: w, height: 2, borderRadius: 1, backgroundColor: color }} />
            ))}
        </View>
    )
}

/** Plus / minus drawn as BARS, not glyphs (same reasoning as AlignIcon).
 *  A "+"/"-" <Text> centres on font metrics, not on the bar itself: the
 *  minus sits above centre and the plus below it, and the offset changes
 *  between CoreText and DirectWrite. Geometry centres exactly, everywhere.
 *  Shape matches lucide's plus/minus (two crossed strokes, round caps). */
function StepIcon({ sign, color }: { sign: "plus" | "minus"; color: string }) {
    const BAR = 11
    const THICK = 2
    return (
        <View style={{ width: BAR, height: BAR, justifyContent: "center", alignItems: "center" }}>
            <View style={{ position: "absolute", width: BAR, height: THICK, borderRadius: 1, backgroundColor: color }} />
            {sign === "plus" && (
                <View style={{ position: "absolute", width: THICK, height: BAR, borderRadius: 1, backgroundColor: color }} />
            )}
        </View>
    )
}

export const TextFormatToolbar = React.memo(function TextFormatToolbar({ object, onStyle, openPanel, onTogglePanel }: TextFormatToolbarProps) {
    const colors = useColors()
    const overlay = useOverlay()
    const onStyleRef = useRef(onStyle)
    onStyleRef.current = onStyle

    const weight = object.fontWeight ?? 400
    const isBold = weight >= 600
    const isItalic = !!object.italic
    const align = object.align ?? "left"

    const stepSize = (dir: 1 | -1) => {
        const cur = object.fontSize
        let next = cur
        if (dir > 0) next = FONT_SIZES.find(s => s > cur) ?? Math.round(cur + 2)
        else { const below = [...FONT_SIZES].reverse().find(s => s < cur); next = below ?? Math.max(4, Math.round(cur - 2)) }
        onStyleRef.current({ fontSize: next }, "commit")
    }

    const iconBtn = (testID: string, label: string, active: boolean, onPress: () => void, style?: object) => (
        <Pressable
            testID={testID}
            onPress={onPress}
            style={({ hovered }) => ({
                width: 26,
                height: 26,
                borderRadius: 6,
                justifyContent: "center" as const,
                alignItems: "center" as const,
                backgroundColor: active ? colors.accentFill : (hovered ? overlay.omniItemHover : "transparent"),
            })}
        >
            <Text style={{ color: active ? "#ffffff" : colors.text, fontSize: 13, textBoxTrim: "none", ...style }}>{label}</Text>
        </Pressable>
    )

    const stepBtn = (testID: string, sign: "plus" | "minus", onPress: () => void) => (
        <Pressable
            testID={testID}
            onPress={onPress}
            style={({ hovered }) => ({
                width: 26,
                height: 26,
                borderRadius: 6,
                justifyContent: "center" as const,
                alignItems: "center" as const,
                backgroundColor: hovered ? overlay.omniItemHover : "transparent",
            })}
        >
            <StepIcon sign={sign} color={colors.text} />
        </Pressable>
    )

    const alignBtn = (testID: string, dir: "left" | "center" | "right") => {
        const active = align === dir
        return (
            <Pressable
                testID={testID}
                onPress={() => onStyleRef.current({ align: dir }, "commit")}
                style={({ hovered }) => ({
                    width: 26,
                    height: 26,
                    borderRadius: 6,
                    justifyContent: "center" as const,
                    alignItems: "center" as const,
                    backgroundColor: active ? colors.accentFill : (hovered ? overlay.omniItemHover : "transparent"),
                })}
            >
                <AlignIcon dir={dir} color={active ? "#ffffff" : colors.text} />
            </Pressable>
        )
    }

    return (
        <View
            testID="text-format-toolbar"
            style={{
                flexDirection: "row",
                alignItems: "center",
                height: TEXT_TOOLBAR_BAR_HEIGHT,
                paddingHorizontal: 6,
                gap: 4,
                backgroundColor: overlay.omniBackground,
                borderWidth: 1,
                borderColor: overlay.omniBorder,
                borderRadius: 10,
                boxShadow: overlay.omniShadow,
                pointerEvents: "auto",
            }}
            onPointerDown={(e: { stopPropagation: () => void }) => e.stopPropagation()}
        >
            {/* Font family (opens the screen-space dropdown). Fixed width +
                ellipsis so changing fonts never resizes the toolbar. */}
            <Pressable
                testID="text-fmt-font"
                onPress={() => onTogglePanel("font")}
                style={({ hovered }) => ({
                    height: 26,
                    width: FONT_BUTTON_WIDTH,
                    paddingHorizontal: 8,
                    borderRadius: 6,
                    justifyContent: "center" as const,
                    overflow: "hidden" as const,
                    backgroundColor: openPanel === "font" ? colors.accentFill : (hovered ? overlay.omniItemHover : "transparent"),
                })}
            >
                <Text numberOfLines={1} style={{ color: openPanel === "font" ? "#ffffff" : colors.text, fontSize: 12, textBoxTrim: "none" }}>{object.fontFamily}</Text>
            </Pressable>

            <View style={{ width: 1, height: 20, backgroundColor: overlay.omniBorder }} />

            {/* Size stepper. The +/- are BAR glyphs, so they optically centre
                in their 26x26 button instead of riding the font baseline. */}
            {stepBtn("text-fmt-size-dec", "minus", () => stepSize(-1))}
            <View style={{ minWidth: 24, alignItems: "center" }}>
                <Text testID="text-fmt-size-value" style={{ color: colors.text, fontSize: 12 }}>{Math.round(object.fontSize)}</Text>
            </View>
            {stepBtn("text-fmt-size-inc", "plus", () => stepSize(1))}

            <View style={{ width: 1, height: 20, backgroundColor: overlay.omniBorder }} />

            {/* Bold / Italic */}
            {iconBtn("text-fmt-bold", "B", isBold, () => onStyleRef.current({ fontWeight: isBold ? 400 : 700 }, "commit"), { fontWeight: 700 as const })}
            {iconBtn("text-fmt-italic", "I", isItalic, () => onStyleRef.current({ italic: !isItalic }, "commit"), { fontStyle: "italic" as const })}

            <View style={{ width: 1, height: 20, backgroundColor: overlay.omniBorder }} />

            {/* Alignment (applies to multi-line / area text) */}
            {alignBtn("text-fmt-align-left", "left")}
            {alignBtn("text-fmt-align-center", "center")}
            {alignBtn("text-fmt-align-right", "right")}

            <View style={{ width: 1, height: 20, backgroundColor: overlay.omniBorder }} />

            {/* Color swatch (opens the screen-space picker) */}
            <Pressable
                testID="text-fmt-color-swatch"
                onPress={() => onTogglePanel("color")}
                style={{ width: 26, height: 26, borderRadius: 6, justifyContent: "center", alignItems: "center" }}
            >
                {/* eslint-disable-next-line magerie/no-raw-hex-colors -- neutral translucent-white outline around the text object's arbitrary color */}
                <View style={{ width: 18, height: 18, borderRadius: 4, backgroundColor: object.color, borderWidth: 1, borderColor: "rgba(255,255,255,0.3)" }} />
            </Pressable>
        </View>
    )
})

const FONT_ROW_HEIGHT = 24

export function FontDropdownPanel({ fonts, current, onPick }: { fonts: string[]; current: string; onPick: (family: string) => void }) {
    const colors = useColors()
    const overlay = useOverlay()
    const list = useMemo(() => fonts, [fonts])
    return (
        <View
            testID="text-fmt-font-dropdown"
            onPointerDown={(e: { stopPropagation: () => void }) => e.stopPropagation()}
            style={{
                width: 210,
                maxHeight: 300,
                backgroundColor: overlay.omniBackground,
                borderWidth: 1,
                borderColor: overlay.omniBorder,
                borderRadius: 8,
                boxShadow: overlay.omniShadow,
                overflow: "hidden",
                pointerEvents: "auto",
            }}
        >
            {/* Absolute-positioned rows in a fixed-height content View + a plain
                onPointerDown handler — the pattern a ScrollView reliably
                hit-tests (a Pressable's down+up gets eaten by scroll capture). */}
            <ScrollView style={{ width: 208, height: 300 }} contentHeight={list.length * FONT_ROW_HEIGHT}>
                <View style={{ height: list.length * FONT_ROW_HEIGHT }}>
                    {list.map((f, i) => {
                        const selected = f === current
                        return (
                            <View
                                key={f}
                                testID={`text-fmt-font-option-${f}`}
                                onPointerDown={(e: { stopPropagation: () => void }) => { onPick(f); e.stopPropagation() }}
                                style={{
                                    position: "absolute",
                                    top: i * FONT_ROW_HEIGHT,
                                    left: 0,
                                    right: 0,
                                    height: FONT_ROW_HEIGHT,
                                    justifyContent: "center",
                                    paddingHorizontal: 10,
                                    backgroundColor: selected ? colors.accentFill : "transparent",
                                }}
                            >
                                {/* Rendered in the DEFAULT UI font, not `f`'s own
                                    font: previewing ~250 distinct fonts at once
                                    overflows the glyph atlas and corrupts text
                                    rendering globally (engine caches the failed
                                    glyph). See the atlas follow-up. */}
                                <Text numberOfLines={1} style={{ color: selected ? "#ffffff" : colors.text, fontSize: 12, textBoxTrim: "none" }}>{f}</Text>
                            </View>
                        )
                    })}
                </View>
            </ScrollView>
        </View>
    )
}

export function ColorPopoverPanel({ color, onChange, onChangeEnd, onClose }: {
    color: string
    /** Live, during a wheel drag. */
    onChange: (hex: string) => void
    onChangeEnd: (hex: string) => void
    onClose: () => void
}) {
    const overlay = useOverlay()
    return (
        <View
            testID="text-fmt-color-popover"
            onPointerDown={(e: { stopPropagation: () => void }) => e.stopPropagation()}
            style={{
                padding: 8,
                backgroundColor: overlay.omniBackground,
                borderWidth: 1,
                borderColor: overlay.omniBorder,
                borderRadius: 8,
                boxShadow: overlay.omniShadow,
                pointerEvents: "auto",
            }}
        >
            <ColorPickerPanel
                color={color.length >= 7 ? color.slice(0, 7) : color}
                onChange={onChange}
                onChangeEnd={onChangeEnd}
                onClose={onClose}
            />
        </View>
    )
}
