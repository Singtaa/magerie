// The code node's body is the editor alone; its settings (the declared inputs'
// controls and the Output group) open from a gear on the pill, as Material
// Preview's light does, beside an error chip while the source does not compile.

import React, { memo } from "react"
import { View, Text, Pressable, Icon, stopUnlessContextClick } from "../components"
import { useColors, useTypography, shadows, MONOSPACE_FONT_FAMILY } from "../theme"
import { Tooltip } from "../tooltip"
import { ERROR_TINT } from "./NodeBadges"
import type { PointerEvent } from "../styles"

export const CodeSettingsBadge = memo(function CodeSettingsBadge({
    nodeId, nodeType, open, onToggle, description = "Inputs and output size",
}: { nodeId: string; nodeType: string; open: boolean; onToggle: () => void; description?: string }) {
    const colors = useColors()
    return (
        <Tooltip title="Settings" description={description} testID={`${nodeType}-settings-badge-tip-${nodeId}`}>
            <Pressable
                testID={`${nodeType}-settings-badge-${nodeId}`}
                onPress={onToggle}
                onPointerDown={stopUnlessContextClick}
                style={{
                    width: 22, height: 22, borderRadius: 4,
                    alignItems: "center", justifyContent: "center",
                    backgroundColor: open ? colors.surfaceHover : "transparent",
                }}
            >
                <Icon name="ui-gear" size={14} color={open ? colors.accent : colors.textSecondary} />
            </Pressable>
        </Tooltip>
    )
})

/** "Line 11: message" -> "Line 11"; a message with no line -> "Error". */
export function errorChipLabel(message: string): string {
    const m = /^Line (\d+):/.exec(message)
    return m ? `Line ${m[1]}` : "Error"
}

/** "Line 3", or "Line 3 +2" when two more errors are underlined below it. */
export function errorChipText(message: string, more: number): string {
    const label = errorChipLabel(message)
    return more > 0 ? `${label} +${more}` : label
}

/** Click puts the caret on the first error. A certain fix (a GLSL rename, a
 *  "did you mean") gets a one-click "Fix" segment. */
export const CodeErrorChip = memo(function CodeErrorChip({
    nodeId, nodeType, message, more = 0, fixTitle, onPress, onFix,
}: {
    nodeId: string
    nodeType: string
    message: string
    /** Errors after the first, underlined in the editor. */
    more?: number
    /** "Replace mix with lerp"; no Fix segment without one. */
    fixTitle?: string
    onPress: () => void
    onFix?: () => void
}) {
    const colors = useColors()
    const typo = useTypography()
    const label = errorChipLabel(message)
    const textStyle = { color: colors.errorText, fontSize: typo.fontSizeSm, fontFamily: MONOSPACE_FONT_FAMILY }
    const description = more > 0 ? `${message} Plus ${more} more, underlined in the code.` : message
    return (
        <View
            style={{
                height: 20, borderRadius: 4, flexDirection: "row", alignItems: "center",
                backgroundColor: ERROR_TINT,
            }}
        >
            <Tooltip title={label} description={description} testID={`${nodeType}-error-tip-${nodeId}`}>
                <Pressable
                    testID={`${nodeType}-error-${nodeId}`}
                    onPress={onPress}
                    onPointerDown={stopUnlessContextClick}
                    style={{ height: 20, paddingLeft: 6, paddingRight: 6, flexDirection: "row", alignItems: "center" }}
                >
                    <Text testID={`${nodeType}-error-label-${nodeId}`} style={textStyle}>
                        {errorChipText(message, more)}
                    </Text>
                </Pressable>
            </Tooltip>
            {fixTitle && onFix ? (
                <>
                    {/* eslint-disable-next-line magerie/no-raw-hex-colors -- divider in the chip's own red */}
                    <View style={{ width: 1, height: 12, backgroundColor: "rgba(255, 107, 107, 0.4)" }} />
                    <Tooltip title={fixTitle} testID={`${nodeType}-error-fix-tip-${nodeId}`}>
                        <Pressable
                            testID={`${nodeType}-error-fix-${nodeId}`}
                            onPress={onFix}
                            onPointerDown={stopUnlessContextClick}
                            style={{ height: 20, paddingLeft: 6, paddingRight: 6, flexDirection: "row", alignItems: "center" }}
                        >
                            <Text testID={`${nodeType}-error-fix-label-${nodeId}`} style={textStyle}>Fix</Text>
                        </Pressable>
                    </Tooltip>
                </>
            ) : null}
        </View>
    )
})

/** Children are the rows (NodeParameters). */
export const CodeSettingsPanel = memo(function CodeSettingsPanel({
    nodeId, nodeType, top, width, children,
}: {
    nodeId: string
    nodeType: string
    top: number
    width: number
    children?: React.ReactNode
}) {
    const colors = useColors()
    return (
        <View
            testID={`${nodeType}-settings-${nodeId}`}
            style={{
                position: "absolute", left: 0, top, width,
                backgroundColor: colors.backgroundSecondary,
                borderRadius: 6,
                borderWidth: 1,
                borderColor: colors.border,
                boxShadow: shadows.md,
                paddingTop: 2, paddingBottom: 2,
                overflow: "hidden",
            }}
            onPointerDown={(e: PointerEvent) => e.stopPropagation()}
        >
            {children}
        </View>
    )
})
