// "Split into Flipbook" modal for an Image node: asks for columns x rows; the
// split slices row-major from the top-left. ResizeDialog's shell (backdrop,
// Escape/Enter, overlay focus restore).

import React, { useState, useCallback } from "react"
import { View, Text, TextInput, Pressable, BodyText, useOverlayFocus } from "../../components"
import { useModalKeys } from "../../keybindings"
import { useColors, useButtonColors, useOverlay, useTypography } from "../../theme"
import type { KeyboardEvent, PointerEvent } from "../../styles"
import { MAX_SPLIT_GRID_SIDE } from "./sheetImageToFlipbook"

export interface SplitSheetDialogProps {
    onConfirm: (result: { cols: number; rows: number }) => void
    onCancel: () => void
}

const clampSide = (text: string, fallback: number): number =>
    Math.max(1, Math.min(MAX_SPLIT_GRID_SIDE, Math.round(Number(text) || fallback)))

export function SplitSheetDialog({ onConfirm, onCancel }: SplitSheetDialogProps) {
    const colors = useColors()
    const buttonColors = useButtonColors()
    const overlay = useOverlay()
    const typo = useTypography()

    const [colsText, setColsText] = useState("3")
    const [rowsText, setRowsText] = useState("4")
    const cols = clampSide(colsText, 3)
    const rows = clampSide(rowsText, 4)
    const cells = cols * rows

    const handleConfirm = useCallback(() => {
        if (cells < 2) { onCancel(); return }
        onConfirm({ cols, rows })
    }, [cells, cols, rows, onConfirm, onCancel])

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

    useOverlayFocus("split-sheet-dialog-cols", { refreshHover: true })
    useModalKeys()

    const fieldStyle = {
        width: 64,
        height: 28,
        fontSize: 13,
        color: colors.text,
        backgroundColor: colors.backgroundSecondary,
        borderRadius: 4,
        paddingHorizontal: 8,
        focusedBorderColor: colors.accent,
    } as const

    return (
        <View
            testID="split-sheet-dialog-backdrop"
            style={{
                position: "absolute",
                left: 0, top: 0, right: 0, bottom: 0,
                backgroundColor: overlay.backdropColor,
                justifyContent: "center",
                alignItems: "center",
            }}
            onPointerDown={(e: PointerEvent) => { e.stopPropagation(); onCancel() }}
        >
            <View
                testID="split-sheet-dialog"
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
                <Text style={{ fontSize: typo.fontSizeXl, fontWeight: "semibold", color: colors.text, marginBottom: 12 }}>
                    Split into Flipbook
                </Text>
                <BodyText style={{ fontSize: typo.fontSizeSm, color: colors.textSecondary, marginBottom: 12 }}>
                    Slices the image into a grid of frames, left to right, top to bottom.
                </BodyText>

                <View style={{ flexDirection: "row", alignItems: "center", gap: 8, marginBottom: 16 }}>
                    <Text style={{ fontSize: typo.fontSizeMd, color: colors.textSecondary }}>Columns</Text>
                    <TextInput
                        testID="split-sheet-dialog-cols"
                        value={colsText}
                        onChangeText={setColsText}
                        style={fieldStyle}
                    />
                    <Text style={{ fontSize: typo.fontSizeMd, color: colors.textSecondary, marginLeft: 8 }}>Rows</Text>
                    <TextInput
                        testID="split-sheet-dialog-rows"
                        value={rowsText}
                        onChangeText={setRowsText}
                        style={fieldStyle}
                    />
                    <Text testID="split-sheet-dialog-count" style={{ fontSize: typo.fontSizeSm, color: colors.textSecondary, marginLeft: 8 }}>
                        {`${cells} frames`}
                    </Text>
                </View>

                <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8 }}>
                    <Pressable
                        testID="split-sheet-dialog-cancel"
                        onPress={onCancel}
                        style={({ hovered }) => ({
                            height: 28, paddingHorizontal: 14, borderRadius: 6,
                            alignItems: "center", justifyContent: "center",
                            backgroundColor: hovered ? colors.surfaceHover : colors.backgroundSecondary,
                            borderWidth: 1, borderColor: colors.border,
                        })}
                    >
                        <Text style={{ fontSize: typo.fontSizeSm, color: colors.text }}>Cancel</Text>
                    </Pressable>
                    <Pressable
                        testID="split-sheet-dialog-confirm"
                        onPress={handleConfirm}
                        style={({ hovered, pressed }) => ({
                            height: 28, paddingHorizontal: 14, borderRadius: 6,
                            alignItems: "center", justifyContent: "center",
                            backgroundColor: pressed ? buttonColors.backgroundPressed : hovered ? buttonColors.backgroundHover : buttonColors.background,
                        })}
                    >
                        <Text style={{ fontSize: typo.fontSizeSm, color: buttonColors.text, fontWeight: "semibold" }}>Split</Text>
                    </Pressable>
                </View>
            </View>
        </View>
    )
}
