// Crops an image node's canvas to new dimensions about an anchor.

import React, { useState, useCallback } from "react"
import { View, Text, TextInput, Pressable, useOverlayFocus } from "../components"
import { useModalKeys } from "../keybindings"
import { useColors, useButtonColors, useOverlay, useTypography } from "../theme"
import type { KeyboardEvent, PointerEvent } from "../styles"

export interface CropDialogProps {
    currentWidth: number
    currentHeight: number
    onConfirm: (result: CropResult) => void
    onCancel: () => void
}

export interface CropResult {
    width: number
    height: number
    anchor: { x: -1 | 0 | 1; y: -1 | 0 | 1 }
}

const PRESET_SIZES = [256, 512, 1024, 2048, 4096] as const
const ANCHOR_LABELS: Record<string, string> = {
    "-1,-1": "\u2196", // ↖
    "0,-1": "\u2191",  // ↑
    "1,-1": "\u2197",  // ↗
    "-1,0": "\u2190",  // ←
    "0,0": "\u25cf",   // ●
    "1,0": "\u2192",   // →
    "-1,1": "\u2199",  // ↙
    "0,1": "\u2193",   // ↓
    "1,1": "\u2198",   // ↘
}

function DimensionInput({ testID, label, value, onChange }: {
    testID: string
    label: string
    value: string
    onChange: (text: string) => void
}) {
    const colors = useColors()
    const typo = useTypography()
    return (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <Text style={{ fontSize: typo.fontSizeMd, color: colors.textSecondary, width: 16 }}>{label}</Text>
            <TextInput
                testID={testID}
                value={value}
                onChangeText={onChange}
                style={{
                    width: 80,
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
    )
}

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
                // Fixed height + flex-centre, not paddingVertical: padding
                // around cap-trimmed Text reads low at non-default font scales
                // (text-cap-mass-centering).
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

function AnchorPicker({ testID, anchorX, anchorY, onChange }: {
    testID: string
    anchorX: -1 | 0 | 1
    anchorY: -1 | 0 | 1
    onChange: (x: -1 | 0 | 1, y: -1 | 0 | 1) => void
}) {
    const colors = useColors()
    const typo = useTypography()
    const cellSize = 24

    return (
        <View testID={testID} style={{ gap: 2 }}>
            {([-1, 0, 1] as const).map(y => (
                <View key={y} style={{ flexDirection: "row", gap: 2 }}>
                    {([-1, 0, 1] as const).map(x => {
                        const isSelected = x === anchorX && y === anchorY
                        return (
                            <Pressable
                                key={`${x},${y}`}
                                testID={`anchor-${x}-${y}`}
                                onPress={() => onChange(x, y)}
                                style={({ hovered }) => ({
                                    width: cellSize,
                                    height: cellSize,
                                    borderRadius: 3,
                                    alignItems: "center" as const,
                                    justifyContent: "center" as const,
                                    backgroundColor: isSelected
                                        ? colors.accent
                                        : hovered
                                            ? colors.surfaceHover
                                            : colors.backgroundSecondary,
                                    borderWidth: 1,
                                    borderColor: isSelected ? colors.accent : colors.border,
                                })}
                            >
                                <Text style={{
                                    fontSize: typo.fontSizeXs,
                                    color: isSelected ? colors.textInverse : colors.textSecondary,
                                }}>
                                    {ANCHOR_LABELS[`${x},${y}`]}
                                </Text>
                            </Pressable>
                        )
                    })}
                </View>
            ))}
        </View>
    )
}

export function CropDialog({
    currentWidth,
    currentHeight,
    onConfirm,
    onCancel,
}: CropDialogProps) {
    const colors = useColors()
    const buttonColors = useButtonColors()
    const overlay = useOverlay()
    const typo = useTypography()

    const [widthText, setWidthText] = useState(String(currentWidth))
    const [heightText, setHeightText] = useState(String(currentHeight))
    const [anchorX, setAnchorX] = useState<-1 | 0 | 1>(0)
    const [anchorY, setAnchorY] = useState<-1 | 0 | 1>(0)

    const parsedWidth = Math.max(1, Math.min(8192, Math.round(Number(widthText) || currentWidth)))
    const parsedHeight = Math.max(1, Math.min(8192, Math.round(Number(heightText) || currentHeight)))
    const dimensionsChanged = parsedWidth !== currentWidth || parsedHeight !== currentHeight

    const handleConfirm = useCallback(() => {
        onConfirm({
            width: parsedWidth,
            height: parsedHeight,
            anchor: { x: anchorX, y: anchorY },
        })
    }, [parsedWidth, parsedHeight, anchorX, anchorY, onConfirm])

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

    const handlePresetWidth = useCallback((size: number) => {
        setWidthText(String(size))
    }, [])

    const handlePresetHeight = useCallback((size: number) => {
        setHeightText(String(size))
    }, [])

    const handleAnchorChange = useCallback((x: -1 | 0 | 1, y: -1 | 0 | 1) => {
        setAnchorX(x)
        setAnchorY(y)
    }, [])

    // Auto-focus; restore prior focus to the board on close.
    useOverlayFocus("resize-crop-dialog", { refreshHover: true })
    useModalKeys()

    return (
        <>
            {/* Backdrop */}
            <View
                testID="resize-crop-backdrop"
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
                {/* Dialog */}
                <View
                    testID="resize-crop-dialog"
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
                    {/* Title */}
                    <Text style={{
                        fontSize: typo.fontSizeXl,
                        fontWeight: "semibold",
                        color: colors.text,
                        marginBottom: 16,
                    }}>
                        Crop
                    </Text>

                    {/* Current size info */}
                    <Text testID="resize-crop-current" style={{
                        fontSize: typo.fontSizeSm,
                        color: colors.text,
                        marginBottom: 12,
                    }}>
                        Current: {currentWidth} × {currentHeight} px
                    </Text>

                    {/* Dimension inputs */}
                    <View style={{ gap: 8, marginBottom: 12 }}>
                        <DimensionInput
                            testID="resize-width"
                            label="W"
                            value={widthText}
                            onChange={setWidthText}
                        />
                        <DimensionInput
                            testID="resize-height"
                            label="H"
                            value={heightText}
                            onChange={setHeightText}
                        />
                    </View>

                    {/* Preset sizes */}
                    <View style={{ marginBottom: 16 }}>
                        <Text style={{ fontSize: typo.fontSizeSm, color: colors.textSecondary, marginBottom: 6 }}>
                            Width presets
                        </Text>
                        <View style={{ flexDirection: "row", gap: 4, marginBottom: 8 }}>
                            {PRESET_SIZES.map(size => (
                                <PresetButton
                                    key={`w-${size}`}
                                    testID={`preset-w-${size}`}
                                    size={size}
                                    isActive={parsedWidth === size}
                                    onPress={() => handlePresetWidth(size)}
                                />
                            ))}
                        </View>
                        <Text style={{ fontSize: typo.fontSizeSm, color: colors.textSecondary, marginBottom: 6 }}>
                            Height presets
                        </Text>
                        <View style={{ flexDirection: "row", gap: 4 }}>
                            {PRESET_SIZES.map(size => (
                                <PresetButton
                                    key={`h-${size}`}
                                    testID={`preset-h-${size}`}
                                    size={size}
                                    isActive={parsedHeight === size}
                                    onPress={() => handlePresetHeight(size)}
                                />
                            ))}
                        </View>
                    </View>

                    {/* Anchor picker */}
                    {/* Separator */}
                    <View style={{ height: 1, backgroundColor: colors.border, marginBottom: 12 }} />

                    <View style={{
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 16,
                        marginBottom: 20,
                    }}>
                        <View style={{ flex: 1 }}>
                            <Text style={{ fontSize: typo.fontSizeMd, color: colors.text }}>
                                Anchor
                            </Text>
                            <Text style={{
                                fontSize: typo.fontSizeSm,
                                color: colors.textSecondary,
                                marginTop: 4,
                            }}>
                                Content stays at anchor position
                            </Text>
                        </View>

                        <AnchorPicker
                            testID="anchor-picker"
                            anchorX={anchorX}
                            anchorY={anchorY}
                            onChange={handleAnchorChange}
                        />
                    </View>

                    {/* Buttons */}
                    <View style={{
                        flexDirection: "row",
                        justifyContent: "center",
                        gap: 12,
                    }}>
                        <Pressable
                            testID="resize-crop-cancel"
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
                            testID="resize-crop-confirm"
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
                                Crop
                            </Text>
                        </Pressable>
                    </View>
                </View>
            </View>
        </>
    )
}
