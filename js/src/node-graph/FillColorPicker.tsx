// For the layer row's "Fill Layer…" action. The panel (HSV wheel, hex input)
// is shared via `components/ColorPickerPanel`.

import React, { useCallback, useRef, useState } from "react"
import { View, ColorPickerPanel, Pressable, Icon, Button } from "../components"
import { Text } from "../components"
import { useColors, useOverlay, useTypography } from "../theme"
import type { PointerEvent } from "../styles"

export interface FillColorPickerProps {
    initialColor: string
    onConfirm: (hex: string) => void
    onCancel: () => void
}

export function FillColorPicker({
    initialColor,
    onConfirm,
    onCancel,
}: FillColorPickerProps) {
    const colors = useColors()
    const overlay = useOverlay()
    const typo = useTypography()
    const [localColor, setLocalColor] = useState(initialColor)
    const localColorRef = useRef(localColor)
    localColorRef.current = localColor

    const handleEyedropper = useCallback(() => {
        const dialogApi = (typeof magerie !== "undefined") ? magerie?.dialog : undefined
        if (dialogApi?.showEyedropper) {
            dialogApi.showEyedropper((result: { color: string }) => {
                if (result.color) {
                    setLocalColor(result.color)
                }
            })
        }
    }, [])

    const handleConfirm = useCallback(() => {
        onConfirm(localColorRef.current)
    }, [onConfirm])

    return (
        <View
            testID="fill-color-backdrop"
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
                testID="fill-color-dialog"
                style={{
                    backgroundColor: colors.surface,
                    borderRadius: 12,
                    borderWidth: 1,
                    borderColor: colors.border,
                    padding: 16,
                    gap: 12,
                    alignItems: "stretch",
                }}
                onPointerDown={(e: PointerEvent) => e.stopPropagation()}
            >
                <Text style={{ fontSize: typo.fontSizeXl, color: colors.text, fontWeight: "semibold", alignSelf: "center" }}>
                    Fill Layer
                </Text>

                <ColorPickerPanel
                    testID="fill-color"
                    color={localColor}
                    onChange={setLocalColor}
                    onChangeEnd={setLocalColor}
                    onClose={onCancel}
                    size={200}
                />

                {/* Swatch preview + eyedropper */}
                <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                    <View
                        testID="fill-color-swatch"
                        style={{
                            flex: 1,
                            height: 28,
                            borderRadius: 6,
                            backgroundColor: localColor,
                            borderWidth: 1,
                            borderColor: colors.border,
                        }}
                    />
                    <Pressable
                        testID="fill-color-eyedropper"
                        onPress={handleEyedropper}
                        style={({ hovered }) => ({
                            width: 28,
                            height: 28,
                            alignItems: "center",
                            justifyContent: "center",
                            borderRadius: 6,
                            backgroundColor: hovered ? colors.surfaceHover : colors.surface,
                            borderWidth: 1,
                            borderColor: colors.border,
                        })}
                    >
                        <Icon name="ui-eyedropper" size={14} color={colors.text} />
                    </Pressable>
                </View>

                {/* Buttons */}
                <View style={{ flexDirection: "row", gap: 8 }}>
                    <Button label="Cancel" fullWidth onPress={onCancel} testID="fill-color-cancel" />
                    <Button label="Fill" intent="primary" fullWidth onPress={handleConfirm} testID="fill-color-confirm" />
                </View>
            </View>
        </View>
    )
}
