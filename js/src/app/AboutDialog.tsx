import React, { useCallback } from "react"
import { View, Text } from "../primitives"
import { Button, useOverlayFocus } from "../components"
import { useModalKeys } from "../keybindings"
import { useColors, useOverlay, useFullScreenTypography, useSpacing } from "../theme"

export interface AboutDialogProps {
    onClose: () => void
    /** Checks for an update now. Leave it out where the build has no
     *  self-update (Steam owns updates there): the button goes with it. */
    onCheckForUpdates?: () => void
}

export function AboutDialog({ onClose, onCheckForUpdates }: AboutDialogProps) {
    const colors = useColors()
    const overlay = useOverlay()
    const typo = useFullScreenTypography()
    const sp = useSpacing()

    const version = (magerie as any).version ?? "dev"

    const handleKeyDown = useCallback((e: { key: string; preventDefault: () => void; stopPropagation: () => void }) => {
        if (e.key === "Escape") {
            e.preventDefault()
            e.stopPropagation()
            onClose()
        }
    }, [onClose])

    useOverlayFocus("about-dialog")
    useModalKeys()

    return (
        <View
            testID="about-dialog-backdrop"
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
                onClose()
            }}
        >
            <View
                testID="about-dialog"
                style={{
                    backgroundColor: colors.surface,
                    borderRadius: 12,
                    borderWidth: 1,
                    borderColor: colors.border,
                    padding: 32,
                    // As wide as its content: a cap clipped the version row
                    // at a large OS text size (#889).
                    minWidth: 280,
                    alignItems: "center",
                }}
                onPointerDown={(e) => e.stopPropagation()}
                onKeyDown={handleKeyDown}
                focusable={true}
            >
                <Text testID="about-dialog-title" style={{
                    color: colors.text,
                    fontSize: typo.fontSize3xl,
                    fontWeight: typo.fontWeightBold,
                    // Untrimmed, so the "g" descender counts in the box and
                    // clears the version row at any Text size (#889).
                    textBoxTrim: "none",
                    marginBottom: sp.xs,
                }}>
                    Magerie
                </Text>
                <View testID="about-dialog-version-row" style={{ flexDirection: "row", alignItems: "center", gap: sp.sm, marginBottom: 16 }}>
                    <Text
                        testID="about-dialog-version"
                        style={{
                            color: colors.textSecondary,
                            fontSize: typo.fontSizeBase,
                        }}
                    >
                        Version {version}
                    </Text>
                    {onCheckForUpdates && (
                        <Button
                            testID="about-dialog-check-updates"
                            label="Check for Updates"
                            variant="outline"
                            onPress={onCheckForUpdates}
                        />
                    )}
                </View>
                <Text style={{
                    color: colors.textSecondary,
                    fontSize: typo.fontSizeSm,
                }}>
                    {"\u00A9"} 2024{"\u2013"}2026 Magerie
                </Text>
            </View>
        </View>
    )
}
