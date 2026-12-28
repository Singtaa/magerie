// A tools-pill slot that folds related tools behind one face, and its flyout:
// one component for every tools pill (the board's, the 3D editor's). The
// face shows the group's current member and a corner triangle; a click on
// a group not in use takes its face, a click on the one in use or a right
// click opens the flyout, a column of rows under the slot. The board's
// wrappers (ToolGroupButton, ToolGroupFlyout) feed it from toolSlots.ts;
// an editor feeds it its own rows through TitleBarEditorContent.flyout.

import React, { useRef } from "react"
import { View, Text, Pressable, Icon, Path } from "../components"
import { Tooltip } from "../tooltip"
import { useOverlay, useTheme, useTypography } from "../theme"
import { useKeybindingsLabelsStateOptional, formatShortcutForDisplay, resolveCommandShortcut } from "../keybindings"
import type { ActiveTool } from "../document"
import { TOOL_DEFS, TOOL_COMMANDS, GROUP_OF_TOOL } from "./toolSlots"
import type { ToolGroupDef } from "./toolSlots"
import type { TitleBarEditorFlyout, ToolFlyoutRow } from "./types"
import { flyoutLeftUnder } from "./pillSide"
import type { ViewStyle } from "../styles"

// eslint-disable-next-line magerie/no-raw-hex-colors -- black legibility shadow behind tool icons over the translucent titlebar
const ICON_SHADOW = { offsetX: 0, offsetY: 1, color: "rgba(0,0,0,0.5)" } as const
const CELL = { width: 34, height: 38, justifyContent: "center" as const, alignItems: "center" as const }
const TOOL_FLYOUT_WIDTH = 156
const FLYOUT_ROW_H = 36

// Active tool as pill-fill accent (mirrors TitleBar's toolBtnColor).
function toolBtnColor(theme: ReturnType<typeof useTheme>, overlay: ReturnType<typeof useOverlay>,
                      active: boolean, hovered: boolean, pressed: boolean): string {
    return active ? theme.colors.accent
        : pressed ? "#ffffff"
        : hovered ? theme.colors.text
        : overlay.titlebarText
}

export interface ToolGroupFaceProps {
    testID: string
    icon: string
    iconSize: number
    tooltipId: string
    /** One of the group's members is in use: the face and triangle light. */
    active: boolean
    disabled?: boolean
    /** A setting in the flyout is on though the face does not show it
     *  (the 3D editor's Soft Select under Transform): a dot top right. */
    marked?: boolean
    markTestID?: string
    /** A plain left click. */
    onPress: () => void
    /** A right click: the flyout, whatever is in use. */
    onOpen: () => void
}

export function ToolGroupFace({ testID, icon, iconSize, tooltipId, active, disabled, marked, markTestID, onPress, onOpen }: ToolGroupFaceProps) {
    const theme = useTheme()
    const overlay = useOverlay()
    // Pressable.onPress fires on pointer-up for ANY button, so right-clicks
    // would also run the left-click handler. Record the button on pointer-down
    // and let onPress bail when it was a right-click (handled in onPointerDown).
    const lastButton = useRef(0)
    const triColor = active ? theme.colors.accent : overlay.titlebarText
    return (
        <Tooltip id={tooltipId}>
            <Pressable
                testID={testID}
                style={[CELL, { opacity: disabled ? 0.35 : 1 }]}
                onPress={() => {
                    if (lastButton.current === 2 || disabled) return
                    onPress()
                }}
                onPointerDown={(e: { button?: number; stopPropagation?: () => void }) => {
                    lastButton.current = e.button ?? 0
                    if (e.button === 2 && !disabled) {
                        e.stopPropagation?.()
                        onOpen()
                    }
                }}
            >
                {({ hovered, pressed }) => (
                    <>
                        <Icon name={icon} size={iconSize} shadow={ICON_SHADOW}
                              color={toolBtnColor(theme, overlay, active, hovered && !disabled, pressed && !disabled)} />
                        {/* Corner triangle: signals the slot has a flyout. */}
                        <Path
                            d="M0 7 L7 7 L7 0 Z"
                            style={{
                                position: "absolute",
                                right: 4,
                                bottom: 5,
                                width: 7,
                                height: 7,
                                fill: triColor,
                                opacity: active ? 0.9 : 0.5,
                            }}
                        />
                        {marked && (
                            <View testID={markTestID} style={{
                                position: "absolute", right: 5, top: 7, width: 6, height: 6, borderRadius: 3,
                                backgroundColor: theme.colors.accent, pointerEvents: "none",
                            }} />
                        )}
                    </>
                )}
            </Pressable>
        </Tooltip>
    )
}

interface ToolFlyoutProps {
    testID: string
    rows: ToolFlyoutRow[]
    /** In the title bar: the flyout's top, and its left edge or its right
     *  edge's distance from the bar's right. */
    top: number
    left?: number
    right?: number
    width?: number
}

/** The flyout: a row each, its icon, its name and its key; the one in use
 *  filled with the accent, a checked one ticked. */
function ToolFlyout({ testID, rows, top, left, right, width = TOOL_FLYOUT_WIDTH }: ToolFlyoutProps) {
    const theme = useTheme()
    const overlay = useOverlay()
    const typo = useTypography()
    // Transparent accent tint for the active row (preserves the backdrop blur).
    const hex = theme.colors.accent
    const accentBg = `rgba(${parseInt(hex.slice(1, 3), 16)}, ${parseInt(hex.slice(3, 5), 16)}, ${parseInt(hex.slice(5, 7), 16)}, 0.55)`
    const anyIcon = rows.some(r => !("separator" in r) && (r.icon || r.checked !== undefined))
    return (
        <View
            testID={testID}
            style={{
                position: "absolute",
                top,
                ...(right !== undefined ? { right } : { left: left ?? 0 }),
                width,
                paddingVertical: 6,
                backgroundColor: overlay.titlebarBackground,
                backdropBlur: overlay.titlebarGlassBlur,
                borderRadius: overlay.titlebarGlassRadius,
                borderWidth: 1,
                borderColor: overlay.titlebarGlassBorder,
                boxShadow: overlay.titlebarGlassShadow,
                overflow: "hidden",
            }}
        >
            {rows.map((row, i) => {
                if ("separator" in row) {
                    return <View key={`sep-${i}`} style={{ height: 1, marginVertical: 5, marginHorizontal: 10, backgroundColor: theme.colors.border }} />
                }
                const lit = !!row.active
                const ink = lit ? "#ffffff" : overlay.titlebarText
                return (
                    <Pressable
                        key={row.testID}
                        testID={row.testID}
                        style={({ hovered }) => ({
                            flexDirection: "row" as const,
                            alignItems: "center" as const,
                            justifyContent: "space-between" as const,
                            height: FLYOUT_ROW_H,
                            paddingHorizontal: 12,
                            opacity: row.disabled ? 0.35 : 1,
                            backgroundColor: lit
                                ? accentBg
                                : hovered && !row.disabled
                                    ? overlay.titlebarButtonHover
                                    : "transparent",
                        })}
                        onPress={() => { if (!row.disabled) row.onSelect() }}
                    >
                        <View style={{ flexDirection: "row", alignItems: "center" }}>
                            {row.icon ? <Icon name={row.icon} size={20} shadow={ICON_SHADOW} color={ink} />
                                : row.checked ? <Icon testID={`${row.testID}-check`} name="ui-check" size={16} color={ink} style={{ marginHorizontal: 2 }} />
                                : anyIcon ? <View style={{ width: 20 }} /> : null}
                            <Text testID={`${row.testID}-label`} style={{
                                marginLeft: anyIcon ? 10 : 0,
                                fontSize: 14,
                                color: ink,
                                // eslint-disable-next-line magerie/no-raw-hex-colors -- black legibility shadow behind the flyout label over the translucent titlebar
                                textShadow: { offsetX: 0, offsetY: 1, color: "rgba(0,0,0,0.4)" },
                            }}>
                                {row.label}
                            </Text>
                        </View>
                        {row.icon && row.checked && <Icon testID={`${row.testID}-check`} name="ui-check" size={16} color={ink} />}
                        {row.shortcut && (
                            <Text
                                testID={`${row.testID}-key`}
                                style={{
                                    fontSize: typo.fontSizeSm,
                                    fontFamily: typo.fontFamilyMono,
                                    color: ink,
                                    opacity: lit ? 0.9 : 0.5,
                                }}
                            >
                                {formatShortcutForDisplay(row.shortcut)}
                            </Text>
                        )}
                    </Pressable>
                )
            })}
        </View>
    )
}


/** An editor's open flyout (TitleBarEditorContent.flyout) over its
 *  click-away backdrop: under its button, centred or by the pill's side,
 *  kept 8 from the bar's edges. */
export function EditorToolFlyout({ flyout, top, barWidth, backdropStyle }: {
    flyout: TitleBarEditorFlyout; top: number; barWidth: number; backdropStyle: ViewStyle
}) {
    const width = flyout.width ?? TOOL_FLYOUT_WIDTH
    return (
        <>
            <View testID="titlebar-tool-flyout-backdrop" style={backdropStyle} onPointerDown={flyout.onClose} />
            <ToolFlyout testID={flyout.testID} rows={flyout.rows} top={top} width={width}
                        left={flyoutLeftUnder(flyout.anchor, width, flyout.align ?? "centre", barWidth)} />
        </>
    )
}

export interface ToolGroupButtonProps {
    group: ToolGroupDef
    activeTool: ActiveTool
    /** The group's current member (shown as the face + selected on plain click). */
    faceTool: ActiveTool
    disabledTools?: ReadonlySet<ActiveTool>
    /** Plain click on a non-active group: select the face tool. */
    onSelectFace: (groupId: string, face: ActiveTool) => void
    /** Re-click / right-click: open the group's flyout. */
    onOpenFlyout: (groupId: string) => void
}

/** The board's group slot over ToolGroupFace. */
export function ToolGroupButton({
    group, activeTool, faceTool, disabledTools, onSelectFace, onOpenFlyout,
}: ToolGroupButtonProps) {
    const { groupId, members } = group
    const face = TOOL_DEFS[faceTool]
    const isActive = GROUP_OF_TOOL[activeTool] === groupId
    const allDisabled = members.every(m => !!disabledTools?.has(m))
    const faceDisabled = !!disabledTools?.has(face.id)
    return (
        <ToolGroupFace
            testID={`titlebar-tool-group-${groupId}`}
            icon={face.icon}
            iconSize={face.iconSize}
            tooltipId={allDisabled ? "titlebar.tool.disabled" : `titlebar.tool.${face.id}`}
            active={isActive}
            disabled={allDisabled}
            // If the face itself is disabled but siblings aren't, jump
            // straight to the flyout to pick an enabled member.
            onPress={() => faceDisabled && !isActive ? onOpenFlyout(groupId) : onSelectFace(groupId, face.id)}
            onOpen={() => onOpenFlyout(groupId)}
        />
    )
}

export interface ToolGroupFlyoutProps {
    group: ToolGroupDef
    activeTool: ActiveTool
    disabledTools?: ReadonlySet<ActiveTool>
    /** The group's button as laid out (window points): the flyout centres
     *  under it, kept 8 inside the bar. */
    anchor: { x: number; width: number }
    barWidth: number
    titlebarHeight: number
    onSelect: (tool: ActiveTool) => void
}

/** The board's flyout over ToolFlyout: the group's tools, each with its key. */
export function ToolGroupFlyout({
    group, activeTool, disabledTools, anchor, barWidth, titlebarHeight, onSelect,
}: ToolGroupFlyoutProps) {
    // Resolve each member's current shortcut for the trailing key hint. Optional
    // so the flyout still renders in harnesses without a KeybindingsProvider
    // (no labels -> no chips). Mirrors TooltipHUD's command -> shortcut lookup.
    const labels = useKeybindingsLabelsStateOptional()
    const rows: ToolFlyoutRow[] = group.members.map(memberId => ({
        testID: `titlebar-tool-${memberId}`,
        icon: TOOL_DEFS[memberId].icon,
        label: TOOL_DEFS[memberId].label,
        shortcut: labels ? resolveCommandShortcut(labels, TOOL_COMMANDS[memberId]) : undefined,
        active: activeTool === memberId,
        disabled: !!disabledTools?.has(memberId),
        onSelect: () => onSelect(memberId),
    }))
    return <ToolFlyout testID={`titlebar-tool-flyout-${group.groupId}`} rows={rows} top={titlebarHeight - 1}
                       left={flyoutLeftUnder(anchor, TOOL_FLYOUT_WIDTH, "centre", barWidth)} />
}
