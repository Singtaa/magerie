// The Brush node's Backdrop row: what its thumbnail and preview show the
// stroke on, as swatches drawn in each backdrop's own colours.

import React from "react"
import { View, Pressable, NodeParamRow } from "../../components"
import { useColors } from "../../theme"
import type { PointerEvent } from "../../styles"
import { Tooltip } from "../../tooltip"
import { BLEND_SCENE_BANDS, LIGHT_SCENE_BASE, LIGHT_SCENE_COLOR } from "../brushAutoPreview"
import type { BrushPreviewBackdrop } from "../../brush"

export interface BrushBackdropControlProps {
    /** The backdrop in effect (the brush's own, or its effect's default). */
    value: BrushPreviewBackdrop
    onChange: (value: BrushPreviewBackdrop) => void
    testID: string
}

const SWATCH = 22
/** Inside the 2px border and 2px padding. */
const FACE = SWATCH - 8

const OPTIONS: Array<{ value: BrushPreviewBackdrop; label: string; description: string }> = [
    { value: "plain", label: "Plain", description: "White on black, like most brushes." },
    { value: "paint", label: "Paint", description: "Colour bands on a dark ground, for a brush that moves paint rather than laying it." },
    { value: "dusk", label: "Dusk", description: "A dark ground, for a brush that adds light." },
]

const css = (c: { r: number; g: number; b: number }) =>
    `rgb(${Math.round(c.r * 255)}, ${Math.round(c.g * 255)}, ${Math.round(c.b * 255)})`

/** A small stroke on the backdrop, as its thumbnail shows it. */
function SwatchFace({ value }: { value: BrushPreviewBackdrop }) {
    const stroke = (color: string) => (
        <View style={{ position: "absolute", left: 2, right: 2, top: FACE / 2 - 2, height: 4, borderRadius: 2, backgroundColor: color }} />
    )
    if (value === "paint") {
        return (
            // eslint-disable-next-line magerie/no-raw-hex-colors -- the Paint backdrop's black ground, as the renderer draws it
            <View style={{ flex: 1, flexDirection: "row", backgroundColor: "#000000", paddingHorizontal: 2, gap: 1 }}>
                {BLEND_SCENE_BANDS.map((b, i) => <View key={i} style={{ flex: 1, backgroundColor: css(b) }} />)}
            </View>
        )
    }
    if (value === "dusk") {
        return <View style={{ flex: 1, backgroundColor: css(LIGHT_SCENE_BASE) }}>{stroke(css(LIGHT_SCENE_COLOR))}</View>
    }
    // eslint-disable-next-line magerie/no-raw-hex-colors -- the picker's white-on-black brush mask, by design
    return <View style={{ flex: 1, backgroundColor: "#000000" }}>{stroke("#ffffff")}</View>
}

export function BrushBackdropControl({ value, onChange, testID }: BrushBackdropControlProps) {
    const colors = useColors()
    return (
        <NodeParamRow
            label="Backdrop"
            tooltip={{ title: "Backdrop", description: "What the brush's thumbnail and preview show its stroke on." }}
            testID={testID}
        >
            <View style={{ flexDirection: "row", gap: 8 }}>
                {OPTIONS.map(o => {
                    const selected = o.value === value
                    return (
                        <Tooltip key={o.value} title={o.label} description={o.description} testID={`${testID}-${o.value}-tip`}>
                            <Pressable
                                testID={`${testID}-${o.value}`}
                                onPress={() => { if (!selected) onChange(o.value) }}
                                // Else the node's drag takes the press.
                                onPointerDown={(e: PointerEvent) => e.stopPropagation()}
                                style={({ hovered }) => ({
                                    hitSlop: 4,
                                    width: SWATCH,
                                    height: SWATCH,
                                    borderRadius: 4,
                                    borderWidth: 2,
                                    borderColor: selected ? colors.accent : hovered ? colors.textSecondary : colors.border,
                                    padding: 2,
                                    overflow: "hidden",
                                })}
                            >
                                <View style={{ flex: 1, borderRadius: 2, overflow: "hidden" }}>
                                    <SwatchFace value={o.value} />
                                </View>
                                {selected && <View testID={`${testID}-${o.value}-selected`} style={{ position: "absolute", left: 0, top: 0, right: 0, bottom: 0, pointerEvents: "none" }} />}
                            </Pressable>
                        </Tooltip>
                    )
                })}
            </View>
        </NodeParamRow>
    )
}
