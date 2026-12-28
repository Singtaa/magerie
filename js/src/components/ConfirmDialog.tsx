// Modal confirmation, in the native dialog style. The buttons go in the
// platform's own order: the Mac ends on the main button (cancel, secondary,
// confirm), Windows starts with it (confirm, secondary, cancel).

import React, { useCallback } from "react"
import { View } from "../primitives"
import { Text } from "../primitives"
import { Pressable } from "./Pressable"
import { useOverlayFocus } from "./useOverlayFocus"
import { useModalKeys } from "../keybindings"
import { isWindowsPlatform } from "../utils"
import { useColors, useButtonColors, useEffects, useOverlay, useSizing, useTypography } from "../theme"
import type { KeyboardEvent } from "../styles"

export interface ConfirmDialogProps {
    title: string
    message: string
    confirmLabel?: string
    /** Null: no cancel button (a notice); Escape still calls onCancel. */
    cancelLabel?: string | null
    /** A third button, between cancel and confirm. */
    secondaryConfirmLabel?: string
    onSecondaryConfirm?: () => void
    /** Red confirm button. */
    destructive?: boolean
    /** Enter confirms (default); false: Enter cancels, for a confirm that
     *  should never be the reflex. */
    enterConfirms?: boolean
    /** For a question whose way out loses work: a click beside the dialog and
     *  Escape do nothing. */
    buttonsOnly?: boolean
    /** Answered, and being carried out: no buttons, and nothing answers. */
    waiting?: boolean
    onConfirm: () => void
    onCancel: () => void
}

export function ConfirmDialog({
    title,
    message,
    confirmLabel = "OK",
    cancelLabel = "Cancel",
    secondaryConfirmLabel,
    onSecondaryConfirm,
    destructive = false,
    enterConfirms = true,
    buttonsOnly = false,
    waiting = false,
    onConfirm,
    onCancel,
}: ConfirmDialogProps) {
    const colors = useColors()
    const buttonColors = useButtonColors()
    const overlay = useOverlay()
    const sz = useSizing()
    const typo = useTypography()
    const fx = useEffects()

    const handleKeyDown = useCallback((e: KeyboardEvent) => {
        if (e.key === "Escape") {
            e.preventDefault()
            e.stopPropagation()
            if (!buttonsOnly && !waiting) onCancel()
        } else if (e.key === "Enter") {
            e.preventDefault()
            e.stopPropagation()
            if (waiting) return
            if (enterConfirms) onConfirm()
            else onCancel()
        }
    }, [onConfirm, onCancel, enterConfirms, buttonsOnly, waiting])

    useOverlayFocus("confirm-dialog", { refreshHover: true })
    useModalKeys()

    return (
        <>
            {/* Backdrop: centres the dialog, takes outside clicks. */}
            <View
                testID="confirm-dialog-backdrop"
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
                    if (!buttonsOnly && !waiting) onCancel()
                }}
            >
                {/* Stops propagation, so the backdrop doesn't fire. */}
                <View
                    testID="confirm-dialog"
                    style={{
                        backgroundColor: colors.surface,
                        borderRadius: sz.radiusLg,
                        borderWidth: 1,
                        borderColor: colors.border,
                        padding: 20,
                        minWidth: 280,
                        maxWidth: 400,
                    }}
                    onPointerDown={(e) => e.stopPropagation()}
                    onKeyDown={handleKeyDown}
                    focusable={true}
                >
                    {/* Title */}
                    <Text
                        testID="confirm-dialog-title"
                        style={{
                            fontSize: typo.fontSizeXl,
                            fontWeight: "semibold",
                            color: colors.text,
                            marginBottom: 8,
                        }}
                    >
                        {title}
                    </Text>

                    {/* Message */}
                    <Text
                        testID="confirm-dialog-message"
                        style={{
                            fontSize: typo.fontSizeBase,
                            color: colors.textSecondary,
                            // Wrapping prose: reserve the descender.
                            textBoxTrim: "none",
                            marginBottom: waiting ? 0 : 24,
                        }}
                    >
                        {message}
                    </Text>

                    {/* Buttons, written in the Mac's order; Windows reverses it. */}
                    {!waiting && <View
                        style={{
                            flexDirection: isWindowsPlatform() ? "row-reverse" : "row",
                            justifyContent: "center",
                            gap: 12,
                        }}
                    >
                        {/* Cancel button */}
                        {cancelLabel !== null && <Pressable
                            testID="confirm-dialog-cancel"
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
                                testID="confirm-dialog-cancel-label"
                                style={{
                                    fontSize: 13,
                                    color: buttonColors.text,
                                    fontWeight: "medium",
                                }}
                            >
                                {cancelLabel}
                            </Text>
                        </Pressable>}

                        {/* Secondary */}
                        {secondaryConfirmLabel && onSecondaryConfirm && (
                            <Pressable
                                testID="confirm-dialog-secondary"
                                onPress={onSecondaryConfirm}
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
                                        fontSize: 13,
                                        color: buttonColors.text,
                                        fontWeight: "medium",
                                    }}
                                >
                                    {secondaryConfirmLabel}
                                </Text>
                            </Pressable>
                        )}

                        {/* Confirm button */}
                        <Pressable
                            testID="confirm-dialog-confirm"
                            onPress={onConfirm}
                            // Button's solid fills: white clears AA on both (dark
                            // text on `error` was 4.33:1, ui-guidelines.md).
                            style={({ hovered, pressed }) => ({
                                paddingVertical: 8,
                                paddingHorizontal: 20,
                                backgroundColor: destructive
                                    ? (pressed ? buttonColors.destructiveBackgroundPressed : hovered ? buttonColors.destructiveBackgroundHover : buttonColors.destructiveBackground)
                                    : (pressed ? colors.accentFillPressed : hovered ? colors.accentFillHover : colors.accentFill),
                                borderRadius: 6,
                            })}
                        >
                            <Text
                                testID="confirm-dialog-confirm-label"
                                style={{
                                    fontSize: 13,
                                    color: buttonColors.destructiveText,
                                    fontWeight: "medium",
                                    ...(destructive ? null : fx.onAccentTextShadow),
                                }}
                            >
                                {confirmLabel}
                            </Text>
                        </Pressable>
                    </View>}
                </View>
            </View>
        </>
    )
}

export default ConfirmDialog
