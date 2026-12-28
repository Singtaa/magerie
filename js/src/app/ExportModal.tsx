// For "Export Image..." on image-output nodes; the Export node keeps its
// settings on the node instead.

import React, { useCallback, useState } from "react"
import { View } from "../primitives"
import { Text } from "../primitives"
import { Pressable, Slider, useOverlayFocus } from "../components"
import { useModalKeys } from "../keybindings"
import { useColors, useButtonColors, useOverlay, useTypography } from "../theme"
import type { KeyboardEvent } from "../styles"
import { exportFormatOptionsFor, isLossyExportFormat } from "../nodes"
import { isWindowsPlatform } from "../utils"
import type { ExportFormat } from "../nodes"

export type { ExportFormat }

export interface ExportModalProps {
    /** Under the title, e.g. the source node name. */
    sourceLabel?: string
    defaultFormat?: ExportFormat
    /** 1-100 */
    defaultQuality?: number
    onExport: (format: ExportFormat, quality: number) => void
    /** Esc, backdrop or Cancel. */
    onCancel: () => void
}

export function ExportModal({
    sourceLabel,
    defaultFormat = "png",
    defaultQuality = 90,
    onExport,
    onCancel,
}: ExportModalProps) {
    const colors = useColors()
    const buttonColors = useButtonColors()
    const overlay = useOverlay()
    const typo = useTypography()

    const [format, setFormat] = useState<ExportFormat>(defaultFormat)
    const [quality, setQuality] = useState<number>(defaultQuality)

    const showQuality = isLossyExportFormat(format)

    const handleConfirm = useCallback(() => {
        onExport(format, quality)
    }, [onExport, format, quality])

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

    useOverlayFocus("export-modal", { refreshHover: true })
    useModalKeys()

    return (
        <View
            testID="export-modal-backdrop"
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
            onPointerDown={(e) => {
                e.stopPropagation()
                onCancel()
            }}
        >
            <View
                testID="export-modal"
                style={{
                    backgroundColor: colors.surface,
                    borderRadius: 12,
                    borderWidth: 1,
                    borderColor: colors.border,
                    padding: 20,
                    minWidth: 360,
                    maxWidth: 480,
                }}
                onPointerDown={(e) => e.stopPropagation()}
                onKeyDown={handleKeyDown}
                focusable={true}
            >
                <Text
                    style={{
                        fontSize: typo.fontSizeXl,
                        fontWeight: "semibold",
                        color: colors.text,
                        marginBottom: 4,
                    }}
                >
                    Export Image
                </Text>
                {sourceLabel && (
                    <Text
                        style={{
                            fontSize: typo.fontSizeBase,
                            color: colors.textSecondary,
                            marginBottom: 16,
                        }}
                    >
                        {sourceLabel}
                    </Text>
                )}

                <Text
                    style={{
                        fontSize: typo.fontSizeBase,
                        color: colors.textSecondary,
                        marginBottom: 8,
                    }}
                >
                    Format
                </Text>
                <View
                    testID="export-modal-format-row"
                    style={{
                        flexDirection: "row",
                        gap: 6,
                        marginBottom: 16,
                    }}
                >
                    {exportFormatOptionsFor({ windows: isWindowsPlatform() }).map((opt) => {
                        const selected = opt.value === format
                        return (
                            <Pressable
                                key={opt.value}
                                testID={`export-modal-format-${opt.value}`}
                                onPress={() => setFormat(opt.value)}
                                style={({ hovered, pressed }) => ({
                                    flex: 1,
                                    paddingVertical: 8,
                                    alignItems: "center",
                                    backgroundColor: selected
                                        ? colors.accent
                                        : pressed
                                            ? buttonColors.backgroundPressed
                                            : hovered
                                                ? buttonColors.backgroundHover
                                                : buttonColors.background,
                                    borderRadius: 6,
                                    borderWidth: 1,
                                    borderColor: selected ? colors.accent : colors.border,
                                })}
                            >
                                <Text
                                    style={{
                                        fontSize: typo.fontSizeBase,
                                        color: selected ? colors.textInverse : buttonColors.text,
                                        fontWeight: "medium",
                                    }}
                                >
                                    {opt.label}
                                </Text>
                            </Pressable>
                        )
                    })}
                </View>

                {showQuality && (
                    <View testID="export-modal-quality-row" style={{ marginBottom: 16 }}>
                        <View
                            style={{
                                flexDirection: "row",
                                justifyContent: "space-between",
                                alignItems: "center",
                                marginBottom: 6,
                            }}
                        >
                            <Text
                                style={{
                                    fontSize: typo.fontSizeBase,
                                    color: colors.textSecondary,
                                }}
                            >
                                Quality
                            </Text>
                            <Text
                                testID="export-modal-quality-value"
                                style={{
                                    fontSize: typo.fontSizeBase,
                                    color: colors.text,
                                    fontWeight: "medium",
                                }}
                            >
                                {quality}
                            </Text>
                        </View>
                        <Slider
                            value={quality}
                            min={1}
                            max={100}
                            step={1}
                            onChange={(v) => setQuality(typeof v === "number" ? v : v[0])}
                        />
                    </View>
                )}

                <View
                    style={{
                        flexDirection: "row",
                        justifyContent: "flex-end",
                        gap: 12,
                        marginTop: 4,
                    }}
                >
                    <Pressable
                        testID="export-modal-cancel"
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
                        <Text
                            style={{
                                fontSize: typo.fontSizeBase,
                                color: buttonColors.text,
                                fontWeight: "medium",
                            }}
                        >
                            Cancel
                        </Text>
                    </Pressable>
                    <Pressable
                        testID="export-modal-confirm"
                        onPress={handleConfirm}
                        style={({ hovered, pressed }) => ({
                            paddingVertical: 8,
                            paddingHorizontal: 20,
                            backgroundColor: pressed
                                ? colors.accentPressed
                                : hovered
                                    ? colors.accentHover
                                    : colors.accent,
                            borderRadius: 6,
                        })}
                    >
                        <Text
                            style={{
                                fontSize: typo.fontSizeBase,
                                color: colors.textInverse,
                                fontWeight: "medium",
                            }}
                        >
                            Export
                        </Text>
                    </Pressable>
                </View>
            </View>
        </View>
    )
}

export default ExportModal
