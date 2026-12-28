// The caller renders only the active section's content. Tests depend on
// these testIDs, so don't rename: settings-backdrop, settings-page,
// settings-close-button, settings-content, settings-nav-<id>.

import React from "react"
import { View } from "../../primitives"
import { Text } from "../../primitives"
import { Pressable } from "../Pressable"
import { ScrollView } from "../ScrollView"
import { useOverlayFocus } from "../useOverlayFocus"
import { useModalKeys } from "../../keybindings"
import { useColors, useFullScreenTypography, useSpacing, useSizing, useOverlay } from "../../theme"
import type { SettingsModalProps } from "./types"

const MODAL_WIDTH = 760
const MODAL_HEIGHT = 560
const MODAL_HEADER_HEIGHT = 48
const SIDEBAR_WIDTH = 220
const NAV_ROW_HEIGHT = 28
const CLOSE_BUTTON_HEIGHT = 28
const CLOSE_BUTTON_HORIZONTAL_PADDING = 14

/** SIDEBAR_WIDTH, or wider when a section or group name needs it at the OS
 *  text size (#889): a name wrapped mid-word at 225%. Measured, because a
 *  ScrollView's content does not size the ScrollView. */
function sidebarFitWidth(
    navGroups: SettingsModalProps["navGroups"],
    fontSize: number,
    groupFontSize: number,
    inset: number,
): number {
    let widest = 0
    for (const group of navGroups) {
        if (group.label !== undefined) {
            const m = magerie.measureText(group.label.toUpperCase(), { fontSize: groupFontSize, fontWeight: magerie.FontWeight.SemiBold })
            if (m) widest = Math.max(widest, m.width)
        }
        for (const section of group.sections) {
            const m = magerie.measureText(section.label, { fontSize, fontWeight: magerie.FontWeight.Medium })
            if (m) widest = Math.max(widest, m.width)
        }
    }
    return Math.max(SIDEBAR_WIDTH, Math.ceil(widest) + inset)
}

export function SettingsModal({
    title = "Settings",
    navGroups,
    activeSection,
    onSectionChange,
    onClose,
    children,
}: SettingsModalProps) {
    const colors = useColors()
    const typo = useFullScreenTypography()
    const sp = useSpacing()
    const sz = useSizing()
    const overlay = useOverlay()

    useOverlayFocus("settings-page")
    useModalKeys()

    // The modal grows with the OS Text size, as its text does, and never past
    // the window (#889): at a fixed 760 a Cache capacity segment had about
    // 74 px for a 110 px label at 225%. 760x560 at the default size.
    const textScale = magerie.getFontScale()

    return (
        <View
            testID="settings-backdrop"
            style={{
                position: "absolute",
                left: 0,
                top: 0,
                right: 0,
                bottom: 0,
                backgroundColor: overlay.backdropColor,
                justifyContent: "center",
                alignItems: "center",
                padding: sp.xl,
            }}
            onPointerDown={(e: any) => {
                e.stopPropagation()
                onClose?.()
            }}
        >
            <View
                testID="settings-page"
                style={{
                    width: "100%",
                    height: "100%",
                    maxWidth: Math.round(MODAL_WIDTH * textScale),
                    maxHeight: Math.round(MODAL_HEIGHT * textScale),
                    backgroundColor: colors.background,
                    borderRadius: sz.radiusMd,
                    borderWidth: 1,
                    borderColor: colors.border,
                    overflow: "hidden",
                }}
                onPointerDown={(e: any) => e.stopPropagation()}
                onKeyDown={(e: any) => {
                    if (e.key === "Escape") {
                        e.preventDefault()
                        e.stopPropagation()
                        onClose?.()
                    }
                }}
                focusable={true}
            >
                {/* Header */}
                <View style={{
                    height: MODAL_HEADER_HEIGHT,
                    flexDirection: "row",
                    alignItems: "center",
                    paddingHorizontal: sp.xl,
                }}>
                    <Text style={{
                        flex: 1,
                        color: colors.text,
                        fontSize: typo.fontSizeLg,
                        fontWeight: typo.fontWeightSemibold,
                    }}>
                        {title}
                    </Text>
                    {onClose && (
                        <Pressable
                            testID="settings-close-button"
                            onPress={onClose}
                            style={({ hovered, pressed }: any) => ({
                                height: CLOSE_BUTTON_HEIGHT,
                                paddingHorizontal: CLOSE_BUTTON_HORIZONTAL_PADDING,
                                borderRadius: sz.radiusSm,
                                justifyContent: "center" as const,
                                alignItems: "center" as const,
                                backgroundColor: pressed
                                    ? colors.surfacePressed
                                    : hovered
                                        ? colors.surfaceHover
                                        : "transparent",
                            })}
                        >
                            <Text style={{
                                color: colors.accent,
                                fontSize: typo.fontSizeMd,
                                fontWeight: typo.fontWeightMedium,
                            }}>
                                Done
                            </Text>
                        </Pressable>
                    )}
                </View>
                <View style={{ height: 1, backgroundColor: colors.border }} />

                {/* Body */}
                <View style={{ flex: 1, flexDirection: "row" }}>
                    {/* Sidebar */}
                    <ScrollView
                        style={{ width: sidebarFitWidth(navGroups, typo.fontSizeMd, typo.fontSizeSm, 2 * (sp.lg + sp.sm)) }}
                        contentContainerStyle={{
                            paddingTop: sp.xl,
                            paddingBottom: sp.xl,
                            paddingLeft: sp.lg,
                            paddingRight: sp.lg,
                        }}
                    >
                        {navGroups.map((group, groupIndex) => (
                            <View
                                key={group.label ?? `group-${groupIndex}`}
                                style={{ marginBottom: group.label ? sp.lg : 0 }}
                            >
                                {group.label !== undefined && (
                                    <Text style={{
                                        color: colors.textSecondary,
                                        fontSize: typo.fontSizeSm,
                                        fontWeight: typo.fontWeightSemibold,
                                        textTransform: "uppercase",
                                        marginBottom: sp.sm,
                                        paddingLeft: sp.sm,
                                    }}>
                                        {group.label}
                                    </Text>
                                )}
                                {group.sections.map((section) => {
                                    const isActive = activeSection === section.id
                                    return (
                                        <Pressable
                                            key={section.id}
                                            testID={`settings-nav-${section.id}`}
                                            onPress={() => onSectionChange(section.id)}
                                            style={{
                                                minHeight: NAV_ROW_HEIGHT,
                                                borderRadius: sz.radiusSm,
                                                paddingLeft: sp.sm,
                                                paddingRight: sp.sm,
                                                justifyContent: "center",
                                                backgroundColor: isActive ? colors.surfaceActive : undefined,
                                                marginBottom: 1,
                                            }}
                                        >
                                            <Text testID={`settings-nav-${section.id}-label`} style={{
                                                color: isActive ? colors.text : colors.textSecondary,
                                                fontSize: typo.fontSizeMd,
                                                fontWeight: isActive ? typo.fontWeightMedium : typo.fontWeightNormal,
                                            }}>
                                                {section.label}
                                            </Text>
                                        </Pressable>
                                    )
                                })}
                            </View>
                        ))}
                    </ScrollView>

                    {/* Divider */}
                    <View style={{ width: 1, backgroundColor: colors.border }} />

                    {/* Content. Keyed: each section opens at its top. */}
                    <ScrollView
                        key={activeSection}
                        testID="settings-content"
                        style={{ flex: 1 }}
                        contentContainerStyle={{
                            paddingTop: sp["2xl"],
                            paddingBottom: sp["3xl"],
                            paddingLeft: sp["3xl"],
                            paddingRight: sp["3xl"],
                        }}
                    >
                        <View>{children}</View>
                    </ScrollView>
                </View>
            </View>
        </View>
    )
}
