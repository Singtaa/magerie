// Collapsible section title row, shared by schema nodes and BrushNode.
//
// It sits inside the params container (paddingHorizontal = insetX) but paints
// edge to edge with a negative marginHorizontal.
//
// nodeSectionHeaderHeight must stay in sync with these styles:
// calculateNodeMinSize predicts collapsed spawn heights with it.

import React, { memo } from "react"
import { View } from "../../primitives"
import { Text } from "../../primitives"
import { Icon } from "../Icon"
import { Pressable } from "../Pressable"
import { useColors, useTypography } from "../../theme"
import type { PointerEvent } from "../../styles"
import type { NodeSectionHeaderProps } from "./types"

/** Drives the row height on Mac, where CoreText caps are shorter. */
export const NODE_SECTION_HEADER_ICON_SIZE = 14
const NODE_SECTION_HEADER_PADDING_V = 8
/** Optical shift of the caps-only label (see the label style). */
export const NODE_SECTION_HEADER_TEXT_MARGIN_TOP = 2
/** Collapsed headers stack flush. */
export const NODE_SECTION_HEADER_EXPANDED_MARGIN_BOTTOM = 8
/** Height math outside React (nodeFactory) passes its capHeight to
 *  nodeSectionHeaderHeight; the component uses typo.fontSizeBase, also 13. */
export const NODE_SECTION_HEADER_FONT_SIZE = 13

/** Takes capHeight because the label, not the 14px chevron, drives the height
 *  on Windows. */
export function nodeSectionHeaderHeight(capHeight: number): number {
    const textRowHeight = Math.round(capHeight) + NODE_SECTION_HEADER_TEXT_MARGIN_TOP
    return Math.max(textRowHeight, NODE_SECTION_HEADER_ICON_SIZE) + NODE_SECTION_HEADER_PADDING_V * 2
}

export const NodeSectionHeader = memo(function NodeSectionHeader({
    label,
    collapsed,
    icon,
    modified,
    summary,
    onToggle,
    minHeight,
    onLayout,
    insetX = 14,
    groove = true,
    testID,
}: NodeSectionHeaderProps) {
    const colors = useColors()
    const typo = useTypography()

    return (
        <Pressable
            testID={testID}
            onLayout={onLayout}
            // On pointer-down, not press: the node body captures the pointer in its
            // onPointerDown, so the up never reaches this Pressable. The down still
            // bubbles, so the body can claim selection and drag.
            onPressIn={(e: PointerEvent) => onToggle(e.altKey, e.shiftKey)}
            style={({ hovered }) => ({
                flexDirection: "row" as const,
                alignItems: "center" as const,
                justifyContent: "space-between" as const,
                minHeight,
                paddingVertical: NODE_SECTION_HEADER_PADDING_V,
                paddingHorizontal: insetX,
                marginHorizontal: -insetX,
                // No marginTop: collapsed sections stack flush.
                marginBottom: collapsed ? 0 : NODE_SECTION_HEADER_EXPANDED_MARGIN_BOTTOM,
                backgroundColor: hovered ? "rgba(255,255,255,0.04)" : "transparent",
            })}
        >
            {/* Bevel groove: dark line over a light one, absolute so it adds no
                flow height (no per-side borders). Raw rgba: nodeBorder and
                nodeTopHighlight are tuned for the outer edge, too strong here. */}
            {groove ? (
                <>
                    <View testID={testID ? `${testID}-groove` : undefined} style={{
                        position: "absolute",
                        top: 0,
                        left: 0,
                        right: 0,
                        height: 1,
                        // eslint-disable-next-line magerie/no-raw-hex-colors -- softer emboss bevel pair (dark line + light line), decorative, theme-independent
                        backgroundColor: "rgba(0,0,0,0.25)",
                    }} />
                    <View style={{
                        position: "absolute",
                        top: 1,
                        left: 0,
                        right: 0,
                        height: 1,
                        // eslint-disable-next-line magerie/no-raw-hex-colors -- softer emboss bevel pair (dark line + light line), decorative, theme-independent
                        backgroundColor: "rgba(255,255,255,0.12)",
                    }} />
                </>
            ) : null}
            <View style={{ flexDirection: "row", alignItems: "center" }}>
                {icon && (
                    <Icon
                        testID={testID ? `${testID}-lead-icon` : undefined}
                        name={icon}
                        size={NODE_SECTION_HEADER_ICON_SIZE}
                        color={colors.textSecondary}
                        // Follows the label's optical shift. translateY, not marginTop: a margin
                        // can grow the header past nodeSectionHeaderHeight.
                        style={{ marginRight: 6, transform: [{ translateY: NODE_SECTION_HEADER_TEXT_MARGIN_TOP / 2 }] }}
                    />
                )}
                <Text
                    testID={testID ? `${testID}-text` : undefined}
                    style={{
                        // textMuted is 2.79:1 here; 13px needs 4.5:1 (AA).
                        color: colors.textPrimary,
                        fontSize: typo.fontSizeBase,
                        fontWeight: 600 as const,
                        textTransform: "uppercase",
                        // Caps-only glyphs read ~1px high when centred (no descenders), and
                        // marginTop shifts the centred box down by half. textBoxTrim "cap" moves
                        // the origin up, so it makes this worse.
                        marginTop: NODE_SECTION_HEADER_TEXT_MARGIN_TOP,
                    }}
                >
                    {label}
                </Text>
                {/* Values differ from schema defaults, so a folded section
                    doesn't read as inert. */}
                {modified && (
                    <View
                        testID={testID ? `${testID}-modified` : undefined}
                        style={{
                            width: 5,
                            height: 5,
                            borderRadius: 2.5,
                            marginLeft: 6,
                            marginTop: NODE_SECTION_HEADER_TEXT_MARGIN_TOP,
                            backgroundColor: colors.accent,
                        }}
                    />
                )}
            </View>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                {/* A spec line ("off", "spacing 5% · jitter"); textMuted as a
                    glanceable hint. */}
                {collapsed && summary && (
                    <Text
                        testID={testID ? `${testID}-summary` : undefined}
                        style={{
                            color: colors.textMuted,
                            fontSize: typo.fontSizeXs,
                            marginTop: NODE_SECTION_HEADER_TEXT_MARGIN_TOP,
                        }}
                    >
                        {summary}
                    </Text>
                )}
                <Icon
                    testID={testID ? `${testID}-icon` : undefined}
                    name={collapsed ? "ui-chevron-right" : "ui-chevron-down"}
                    size={NODE_SECTION_HEADER_ICON_SIZE}
                    color={colors.textSecondary}
                />
            </View>
        </Pressable>
    )
})
