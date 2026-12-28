// The preview sits in the world container over the target's texture rect;
// the bubble and threshold chip float above it in container coords.

import React from "react"
import { View, Text, Image } from "../components"
import type { ColorDropDragState } from "./hooks/types"

const BUBBLE_SIZE = 28
const CHIP_HEIGHT = 22

interface PreviewProps {
    state: ColorDropDragState | null
}

/** INSIDE the world container, in world coords. */
export const ColorDropPreview = React.memo(function ColorDropPreview({ state }: PreviewProps) {
    const previewId = state?.target?.previewTextureId
    if (!previewId || !state.target) return null
    const t = state.target
    return (
        <Image
            testID="color-drop-preview"
            textureId={previewId}
            style={{
                position: "absolute",
                left: t.rectX,
                top: t.rectY,
                width: t.rectW,
                height: t.rectH,
                pointerEvents: "none",
            }}
        />
    )
})

interface ChromeProps {
    state: ColorDropDragState | null
}

/** OUTSIDE the world container. Ignores pointer events: the swatch keeps
 *  capture. */
export const ColorDropChrome = React.memo(function ColorDropChrome({ state }: ChromeProps) {
    if (!state) return null
    const { color, cursorX, cursorY, target, phase } = state
    const colorCss = `rgb(${Math.round(color.r * 255)}, ${Math.round(color.g * 255)}, ${Math.round(color.b * 255)})`
    const showChip = target !== null && phase === "drag-tuning"
    const percent = target ? Math.round(target.threshold * 100) : null
    const chipLabel = `ColorDrop · ${percent}%`

    return (
        <View
            testID="color-drop-chrome"
            style={{
                position: "absolute",
                left: 0,
                top: 0,
                right: 0,
                bottom: 0,
                pointerEvents: "none",
            }}
        >
            {/* Cursor bubble */}
            <View
                testID="color-drop-bubble"
                style={{
                    position: "absolute",
                    left: cursorX - BUBBLE_SIZE / 2,
                    top: cursorY - BUBBLE_SIZE / 2,
                    width: BUBBLE_SIZE,
                    height: BUBBLE_SIZE,
                    borderRadius: BUBBLE_SIZE / 2,
                    backgroundColor: colorCss,
                    borderWidth: 2,
                    // eslint-disable-next-line magerie/no-raw-hex-colors -- white ring around the dragged color bubble, reads over any board content
                    borderColor: "rgba(255, 255, 255, 0.85)",
                    boxShadow: "0 2px 8px rgba(0, 0, 0, 0.45)",
                }}
            />
            {/* Threshold chip */}
            {showChip && (
                // eslint-disable-next-line magerie/no-hand-built-pill -- cursor-following threshold readout, not a key pill
                <View
                    testID="color-drop-chip"
                    style={{
                        position: "absolute",
                        left: cursorX + BUBBLE_SIZE / 2 + 8,
                        top: cursorY - CHIP_HEIGHT / 2,
                        height: CHIP_HEIGHT,
                        paddingHorizontal: 8,
                        // eslint-disable-next-line magerie/no-raw-hex-colors -- transient color-drop HUD chip over canvas content, theme-independent
                        backgroundColor: "rgba(24, 24, 24, 0.85)",
                        borderRadius: CHIP_HEIGHT / 2,
                        borderWidth: 1,
                        // eslint-disable-next-line magerie/no-raw-hex-colors -- translucent-white border on the color-drop HUD chip
                        borderColor: "rgba(255, 255, 255, 0.18)",
                        justifyContent: "center",
                        backdropBlur: 12,
                    }}
                >
                    <Text
                        testID="color-drop-chip-text"
                        style={{
                            // eslint-disable-next-line magerie/no-raw-hex-colors -- white label on the dark color-drop HUD chip over canvas
                            color: "#ffffff",
                            fontSize: 11,
                            fontWeight: 600 as const,
                        }}
                    >
                        {chipLabel}
                    </Text>
                </View>
            )}
        </View>
    )
})
