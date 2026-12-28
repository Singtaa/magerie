// Content is GPU-resampled; anchoring is CropDialog's job.

import React, { useState, useCallback } from "react"
import { View, Text, TextInput, Pressable, useOverlayFocus } from "../components"
import { useModalKeys } from "../keybindings"
import { useColors, useButtonColors, useOverlay, useTypography } from "../theme"
import type { KeyboardEvent, PointerEvent } from "../styles"
import { parseDimensions } from "./parseDimensions"

export interface ResizeDialogProps {
    currentWidth: number
    currentHeight: number
    onConfirm: (result: { width: number; height: number }) => void
    onCancel: () => void
}

const PRESET_SIZES = [256, 512, 1024, 2048, 4096] as const

function PresetButton({ testID, size, isActive, onPress }: {
    testID: string
    size: number
    isActive: boolean
    onPress: () => void
}) {
    const colors = useColors()
    const typo = useTypography()
    return (
        <Pressable
            testID={testID}
            onPress={onPress}
            style={({ hovered, pressed }) => ({
                // Not paddingVertical: around cap-trimmed Text it reads low at
                // non-default font scales (see text-cap-mass-centering).
                height: typo.fontSizeSm + 6,
                paddingHorizontal: 8,
                borderRadius: 4,
                alignItems: "center",
                justifyContent: "center",
                backgroundColor: isActive
                    ? colors.accent
                    : pressed
                        ? colors.surfacePressed
                        : hovered
                            ? colors.surfaceHover
                            : colors.backgroundSecondary,
                borderWidth: 1,
                borderColor: isActive ? colors.accent : colors.border,
            })}
        >
            <Text style={{
                fontSize: typo.fontSizeSm,
                color: isActive ? colors.textInverse : colors.text,
                fontWeight: isActive ? "semibold" : "normal",
            }}>
                {size}
            </Text>
        </Pressable>
    )
}

export function ResizeDialog({ currentWidth, currentHeight, onConfirm, onCancel }: ResizeDialogProps) {
    const colors = useColors()
    const buttonColors = useButtonColors()
    const overlay = useOverlay()
    const typo = useTypography()

    const [widthText, setWidthText] = useState(String(currentWidth))
    const [heightText, setHeightText] = useState(String(currentHeight))

    const parsedWidth = Math.max(1, Math.min(8192, Math.round(Number(widthText) || currentWidth)))
    const parsedHeight = Math.max(1, Math.min(8192, Math.round(Number(heightText) || currentHeight)))
    const dimensionsChanged = parsedWidth !== currentWidth || parsedHeight !== currentHeight

    const handleConfirm = useCallback(() => {
        // "1k", "2k x 1k", else clamped numeric.
        const combined = parseDimensions(`${widthText}x${heightText}`)
        const w = combined?.width ?? parsedWidth
        const h = combined?.height ?? parsedHeight
        if (w !== currentWidth || h !== currentHeight) {
            onConfirm({ width: w, height: h })
        } else {
            onCancel()
        }
    }, [widthText, heightText, parsedWidth, parsedHeight, currentWidth, currentHeight, onConfirm, onCancel])

    const handleKeyDown = useCallback((e: KeyboardEvent) => {
        if (e.key === "Escape") {
            e.preventDefault()
            e.stopPropagation()
            onCancel()
        } else if (e.key === "Enter") {
            e.preventDefault()
            e.stopPropagation()
            handleConfirm()
        }
    }, [onCancel, handleConfirm])

    useOverlayFocus("resize-dialog-width", { refreshHover: true })
    useModalKeys()

    return (
        <>
            <View
                testID="resize-dialog-backdrop"
                style={{
                    position: "absolute",
                    left: 0,
                    top: 0,
                    right: 0,
                    bottom: 0,
                    backgroundColor: overlay.backdropColor,
                    justifyContent: "center",
                    alignItems: "center",
                }}
                onPointerDown={(e: PointerEvent) => {
                    e.stopPropagation()
                    onCancel()
                }}
            >
                <View
                    testID="resize-dialog"
                    style={{
                        backgroundColor: colors.surface,
                        borderRadius: 12,
                        borderWidth: 1,
                        borderColor: colors.border,
                        padding: 20,
                        minWidth: 300,
                    }}
                    onPointerDown={(e: PointerEvent) => e.stopPropagation()}
                    onKeyDown={handleKeyDown}
                    focusable={true}
                >
                    <Text style={{
                        fontSize: typo.fontSizeXl,
                        fontWeight: "semibold",
                        color: colors.text,
                        marginBottom: 16,
                    }}>
                        Resize
                    </Text>

                    <Text testID="resize-dialog-current" style={{
                        fontSize: typo.fontSizeMd,
                        color: colors.text,
                        marginBottom: 12,
                    }}>
                        Current: {currentWidth} × {currentHeight} px
                    </Text>

                    <View style={{ flexDirection: "row", alignItems: "center", gap: 8, marginBottom: 12 }}>
                        <Text style={{ fontSize: typo.fontSizeMd, color: colors.textSecondary, width: 16 }}>W</Text>
                        <TextInput
                            testID="resize-dialog-width"
                            value={widthText}
                            onChangeText={setWidthText}
                            style={{
                                width: 90,
                                height: 28,
                                fontSize: 13,
                                color: colors.text,
                                backgroundColor: colors.backgroundSecondary,
                                borderRadius: 4,
                                paddingHorizontal: 8,
                                focusedBorderColor: colors.accent,
                            }}
                        />
                        <Text style={{ fontSize: typo.fontSizeSm, color: colors.textSecondary, marginRight: 8 }}>px</Text>
                        <Text style={{ fontSize: typo.fontSizeMd, color: colors.textSecondary, width: 16 }}>H</Text>
                        <TextInput
                            testID="resize-dialog-height"
                            value={heightText}
                            onChangeText={setHeightText}
                            style={{
                                width: 90,
                                height: 28,
                                fontSize: 13,
                                color: colors.text,
                                backgroundColor: colors.backgroundSecondary,
                                borderRadius: 4,
                                paddingHorizontal: 8,
                                focusedBorderColor: colors.accent,
                            }}
                        />
                        <Text style={{ fontSize: typo.fontSizeSm, color: colors.textSecondary }}>px</Text>
                    </View>

                    <Text style={{ fontSize: typo.fontSizeSm, color: colors.textSecondary, marginBottom: 6 }}>
                        Square presets
                    </Text>
                    <View style={{ flexDirection: "row", gap: 4, marginBottom: 20 }}>
                        {PRESET_SIZES.map(size => (
                            <PresetButton
                                key={`p-${size}`}
                                testID={`resize-preset-${size}`}
                                size={size}
                                isActive={parsedWidth === size && parsedHeight === size}
                                onPress={() => {
                                    setWidthText(String(size))
                                    setHeightText(String(size))
                                }}
                            />
                        ))}
                    </View>

                    <View style={{ flexDirection: "row", justifyContent: "center", gap: 12 }}>
                        <Pressable
                            testID="resize-dialog-cancel"
                            onPress={onCancel}
                            style={({ hovered, pressed }) => ({
                                paddingVertical: 8,
                                paddingHorizontal: 20,
                                backgroundColor: pressed
                                    ? buttonColors.backgroundPressed
                                    : hovered
                                        ? buttonColors.backgroundHover
                                        : buttonColors.background,
                                borderRadius: 6,
                                borderWidth: 1,
                                borderColor: colors.border,
                            })}
                        >
                            <Text style={{ fontSize: typo.fontSizeMd, color: buttonColors.text, fontWeight: "medium" }}>
                                Cancel
                            </Text>
                        </Pressable>
                        <Pressable
                            testID="resize-dialog-confirm"
                            onPress={handleConfirm}
                            disabled={!dimensionsChanged}
                            style={({ hovered, pressed }) => ({
                                paddingVertical: 8,
                                paddingHorizontal: 20,
                                backgroundColor: !dimensionsChanged
                                    ? colors.surfaceHover
                                    : pressed
                                        ? colors.accentPressed
                                        : hovered
                                            ? colors.accentHover
                                            : colors.accent,
                                borderRadius: 6,
                                opacity: dimensionsChanged ? 1 : 0.5,
                            })}
                        >
                            <Text style={{
                                fontSize: typo.fontSizeMd,
                                color: dimensionsChanged ? colors.textInverse : colors.textSecondary,
                                fontWeight: "medium",
                            }}>
                                Resize
                            </Text>
                        </Pressable>
                    </View>
                </View>
            </View>
        </>
    )
}
