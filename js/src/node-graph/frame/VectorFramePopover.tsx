// The panel below a Frame's title pill (Color opens its picker directly).
// The hierarchy tab carries the selected member's visibility AND opacity: two
// halves of ONE override record. States live here so chrome never covers the
// art.

import React, { memo, useCallback, useRef, useState } from "react"
import { View, Text, Popover, Pressable, Icon } from "../../components"
import { useColors } from "../../theme"
import { NumberControl, ToggleControl, SelectControl } from "../controls"

/** The sixteen VECTOR_BLEND_COMPOSITE can draw, not the layer stack's 22: a
 *  mode the raster quietly draws as Normal is worse than one not offered. */
const VECTOR_BLEND_OPTIONS = [
    { label: "Normal", value: "normal" },
    { label: "Multiply", value: "multiply" },
    { label: "Screen", value: "screen" },
    { label: "Overlay", value: "overlay" },
    { label: "Darken", value: "darken" },
    { label: "Lighten", value: "lighten" },
    { label: "Color Dodge", value: "colorDodge" },
    { label: "Color Burn", value: "colorBurn" },
    { label: "Hard Light", value: "hardLight" },
    { label: "Soft Light", value: "softLight" },
    { label: "Difference", value: "difference" },
    { label: "Exclusion", value: "exclusion" },
    { label: "Hue", value: "hue" },
    { label: "Saturation", value: "saturation" },
    { label: "Color", value: "color" },
    { label: "Luminosity", value: "luminosity" },
]

/** Six: a Select, not a segmented control (the guidelines cut at four).
 *  Labels match the Hierarchy row. */
const MASK_MODE_OPTIONS = [
    { label: "Add", value: "add" },
    { label: "Subtract", value: "subtract" },
    { label: "Intersect", value: "intersect" },
    { label: "Lighten", value: "lighten" },
    { label: "Darken", value: "darken" },
    { label: "Difference", value: "difference" },
]
import { VectorFrameTree } from "./VectorFrameHierarchy"
import type { VectorFrameTreeProps } from "./VectorFrameHierarchy"
import { VectorFrameAnimatePanel } from "./VectorFrameAnimatePanel"
import { VectorFrameMemberFields } from "./VectorFrameMemberFields"
import { VectorFrameGroupFields } from "./VectorFrameGroupFields"
import { usePanelReveal } from "../NodePanelLayer"
import type { GroupFieldsSnapshot, GroupFieldsPatch } from "./frameGroupFields"
import type { FrameAnimatePanelProps } from "./VectorFrameAnimatePanel"
import type { VectorPath, VectorGroup } from "../../graph-model"
import type { PointerEvent } from "../../styles"
import type { VectorMemberAction } from "../types"
import type { ChangePhase } from "../../utils"
import { FrameInspectorStyle } from "./VectorFrameInspector"
import { PANEL_CONTENT_WIDTH } from "./VectorStyleToolbar"
import type { MemberFieldsChannel } from "./types"

export type VectorFramePanel = "hierarchy" | "options" | "states"

export interface VectorFramePopoverProps {
    nodeId: string
    panel: VectorFramePanel
    width: number
    height: number
    clipContents: boolean
    /** The tree reconstructs nesting. */
    members: VectorPath[]
    groups: VectorGroup[]
    onSize: (width: number, height: number, phase?: ChangePhase) => void
    /** Pixels: the frame's intrinsic size. */
    outputWidth?: number
    outputHeight?: number
    onOutputSize?: (outputWidth: number, outputHeight: number) => void
    onToggleClip: (clip: boolean) => void
    /** Smart alignment; absent = no Snapping section. */
    snap?: import("../../frame-snap").FrameSnapPrefs
    onSnapChange?: (prefs: import("../../frame-snap").FrameSnapPrefs) => void
    onSelectMember: (pathId: string, additive?: boolean) => void
    onDeleteMember: (pathId: string) => void
    /** Absent: tree edits do nothing, mask rows read-only. */
    onVectorMemberAction?: (action: VectorMemberAction) => void
    onSelectMask?: (groupId: string, maskId: string) => void
    /** Escape; the parent owns the open state. */
    onClose?: () => void
    /** Absent = the Animate tab renders nothing. */
    animate?: FrameAnimatePanelProps
    /** The Keyframes sheet asks for more than the default. */
    popoverWidth?: number
    /** Listed below the tree. */
    images?: import("../../graph-model").FrameImageElement[]
    /** Ordinary rows in the tree. */
    texts?: import("../../graph-model").TextObject[]
    onSelectImage?: (elementId: string, additive?: boolean) => void
    onDeleteImage?: (elementId: string) => void
    onSelectText?: (textId: string, additive?: boolean) => void
    onDeleteText?: (textId: string) => void
    memberVisibility?: VectorFrameTreeProps["memberVisibility"]
    /** Mirrored into the tree's highlight (`frameElementSelectionKey`). */
    selectedElementKey?: string
    onSelectGroup?: VectorFrameTreeProps["onSelectGroup"]
    /** The rows picked in the list, as they change: a group picked there
     *  shows its fields in the inspector beside the Frame. */
    onListSelectionChange?: (ids: ReadonlySet<string>) => void
}

/** What the inspector beside a Frame shows for the picked member, group
 *  or mask, under the style sections. */
export interface FrameInspectorFieldsProps {
    nodeId: string
    /** Absent when no mask row is selected. */
    maskState?: {
        label: string
        mode: import("../../graph-model").VectorMaskMode
        inverted: boolean
        opacity: number
        /** "in state 2" in States mode; empty in Keyframes, absent when not
         *  animated. */
        stateLabel?: string
        onSetMode: (mode: import("../../graph-model").VectorMaskMode) => void
        onToggleInverted: () => void
        onOpacityChange: (opacity: number, phase?: ChangePhase) => void
    }
    /** Not gated on animation, unlike `memberState`: a plain member
     *  property, not a per-state value. */
    memberBlend?: {
        label: string
        mode: import("../../graph-model").VectorBlendMode
        onSetMode: (mode: import("../../graph-model").VectorBlendMode) => void
    }
    /** The inspector is world-space chrome: an inline menu is mispositioned. */
    onOpenDropdown?: (
        nodeId: string, paramKey: string, screenPosition: { x: number; y: number },
        width: number, options: Array<{ label: string; value: string }>, currentValue: string,
        parseValue?: (value: string) => unknown, onSelect?: (value: string) => void,
    ) => void
    /** Render only when the selected member belongs to THIS frame. */
    memberFields?: MemberFieldsChannel
    /** A group picked alone shows these instead of the member's (#993). */
    groupFields?: {
        snapshot: (groupId: string) => GroupFieldsSnapshot | null
        set: (groupId: string, patch: GroupFieldsPatch, phase?: ChangePhase) => void
        /** "Group", or "Group in state 2" in States mode. */
        header: string
    }
    /** Absent when the selection is empty, multiple, or in another frame. */
    memberState?: {
        label: string
        stateLabel: string
        isVisible: boolean
        opacity: number
        onToggleVisible: () => void
        onOpacityChange: (opacity: number, phase?: ChangePhase) => void
    }
}

const PANEL_PADDING = 8
/** The Frame's panels hold a style panel inline (the inspector) at its
 *  content width, plus their own padding (#990: 256 before the grey swatch). */
const POPOVER_WIDTH = PANEL_CONTENT_WIDTH + 2 * PANEL_PADDING
/** The inspector beside a Frame (frameInspectorSlot.ts): as wide as the
 *  Contents panel, at most this tall (world px), then it scrolls. */
export const FRAME_INSPECTOR_WIDTH = POPOVER_WIDTH
export const FRAME_INSPECTOR_MAX_HEIGHT = 600

const SNAP_TOGGLES: ReadonlyArray<[keyof import("../../frame-snap").FrameSnapPrefs, string]> = [
    ["shapes", "Snap to shapes"],
    ["frame", "Snap to Frame"],
    ["pixels", "Snap to pixels"],
    ["distances", "Show distances"],
]

/** Folded by default: four rows open outgrow the room under a low Frame.
 *  Opening scrolls a capped panel so they are in reach. */
function SnapSettings({ nodeId, snap, onSnapChange }: {
    nodeId: string
    snap: import("../../frame-snap").FrameSnapPrefs
    onSnapChange: (prefs: import("../../frame-snap").FrameSnapPrefs) => void
}) {
    const colors = useColors()
    const [open, setOpen] = useState(false)
    const reveal = usePanelReveal()
    return (
        <View testID={`frame-snap-settings-${nodeId}`} style={{ gap: 4 }}>
            <Pressable
                testID={`frame-snap-settings-toggle-${nodeId}`}
                onPress={() => {
                    if (!open) reveal(`frame-snap-settings-${nodeId}`)
                    setOpen(!open)
                }}
                onPointerDown={(e: PointerEvent) => e.stopPropagation()}
                style={{ flexDirection: "row", alignItems: "center", gap: 6, height: 24, paddingHorizontal: 2 }}
            >
                <Icon name={open ? "ui-chevron-down" : "ui-chevron-right"} size={12} color={colors.textSecondary} />
                <Text style={{ color: colors.textSecondary, fontSize: 11, fontWeight: "medium" }}>Snapping</Text>
            </Pressable>
            {open && SNAP_TOGGLES.map(([key, label]) => (
                <ToggleControl key={key} label={label} value={snap[key]} testID={`frame-snap-${key}-${nodeId}`} onChange={v => onSnapChange({ ...snap, [key]: v })} />
            ))}
        </View>
    )
}

export const VectorFramePopover = memo(function VectorFramePopover({
    nodeId,
    panel,
    width,
    height,
    clipContents,
    members,
    groups,
    onSize,
    onToggleClip,
    snap,
    onSnapChange,
    onSelectMember,
    onDeleteMember,
    onVectorMemberAction,
    onSelectMask,
    onClose,
    animate,
    popoverWidth,
    images,
    texts,
    onSelectImage,
    onDeleteImage,
    onSelectText,
    onDeleteText,
    memberVisibility,
    selectedElementKey,
    onSelectGroup,
    onListSelectionChange,
    outputWidth,
    outputHeight,
    onOutputSize,
}: VectorFramePopoverProps) {
    const colors = useColors()
    // A drag sizes the Frame as it goes; the release is the one entry.
    const handleWidth = useCallback((v: number, phase?: ChangePhase) => {
        onSize(Math.round(v), height, phase)
    }, [onSize, height])
    const handleHeight = useCallback((v: number, phase?: ChangePhase) => {
        onSize(width, Math.round(v), phase)
    }, [onSize, width])
    // Aspect-locked: the raster derives its scale from the width alone.
    const handleOutputWidth = useCallback((v: number, phase?: ChangePhase) => {
        if (phase === "live" || !onOutputSize) return
        const ow = Math.max(1, Math.round(v))
        onOutputSize(ow, Math.max(1, Math.round(ow * (height / Math.max(1, width)))))
    }, [onOutputSize, width, height])
    const handleOutputHeight = useCallback((v: number, phase?: ChangePhase) => {
        if (phase === "live" || !onOutputSize) return
        const oh = Math.max(1, Math.round(v))
        onOutputSize(Math.max(1, Math.round(oh * (width / Math.max(1, height)))), oh)
    }, [onOutputSize, width, height])

    const panelWidth = popoverWidth ?? POPOVER_WIDTH
    return (
        <Popover
            testID={`vector-frame-popover-${nodeId}`}
            onClose={onClose ?? (() => {})}
            minWidth={panelWidth}
            maxWidth={panelWidth}
            paddingVertical={PANEL_PADDING}
            paddingHorizontal={PANEL_PADDING}
        >
            <View style={{ gap: 4 }}>
                {panel === "options" && (
                    <>
                        <NumberControl label="Width" value={width} min={1} max={8192} step={1} valueTestID={`vector-frame-width-value-${nodeId}`} trackTestID={`vector-frame-width-${nodeId}`} onChange={handleWidth} />
                        <NumberControl label="Height" value={height} min={1} max={8192} step={1} valueTestID={`vector-frame-height-value-${nodeId}`} trackTestID={`vector-frame-height-${nodeId}`} onChange={handleHeight} />
                        {outputWidth !== undefined && outputHeight !== undefined && onOutputSize && (
                            <>
                                <NumberControl label="Output W" value={outputWidth} min={1} max={8192} step={1} valueTestID={`vector-frame-output-width-${nodeId}`} onChange={handleOutputWidth} />
                                <NumberControl label="Output H" value={outputHeight} min={1} max={8192} step={1} valueTestID={`vector-frame-output-height-${nodeId}`} onChange={handleOutputHeight} />
                            </>
                        )}
                        <ToggleControl label="Clip contents" value={clipContents} onChange={onToggleClip} />
                        {snap && onSnapChange && <SnapSettings nodeId={nodeId} snap={snap} onSnapChange={onSnapChange} />}
                    </>
                )}

                {panel === "states" && animate && <VectorFrameAnimatePanel {...animate} />}

                {panel === "hierarchy" && (
                    <>
                    <VectorFrameTree
                        nodeId={nodeId}
                        members={members}
                        groups={groups}
                        images={images}
                        texts={texts}
                        onVectorMemberAction={onVectorMemberAction}
                        onSelectMask={onSelectMask}
                        onSelectMember={onSelectMember}
                        onDeleteMember={onDeleteMember}
                        onSelectImage={onSelectImage}
                        onDeleteImage={onDeleteImage}
                        onSelectText={onSelectText}
                        onDeleteText={onDeleteText}
                        memberVisibility={memberVisibility}
                        selectedElementKey={selectedElementKey}
                        onSelectionChange={onListSelectionChange}
                        onSelectGroup={onSelectGroup}
                    />
                    </>
                )}
            </View>
        </Popover>
    )
})

type InspectorFieldsProps = FrameInspectorFieldsProps & {
    groupSnapshot: GroupFieldsSnapshot | null
}

/** The selected member's own sections: Blend, a mask's chrome, a group's
 *  fields or the member's, its state presentation. */
function FrameInspectorFields({ nodeId, memberBlend, maskState, groupSnapshot, groupFields, memberState, memberFields, onOpenDropdown }: InspectorFieldsProps) {
    const colors = useColors()
    return (
        <>
                {memberBlend && (
                    <View testID={`frame-member-blend-${nodeId}`} style={{ gap: 2, marginTop: 6 }}>
                        <SelectControl
                            label="Blend"
                            value={memberBlend.mode}
                            options={VECTOR_BLEND_OPTIONS}
                            testID={`frame-blend-mode-${nodeId}`}
                            onOpenDropdown={onOpenDropdown
                                ? (pos, width, options, current) => onOpenDropdown(nodeId, "blendMode", pos, width, options, current, undefined, (v) => memberBlend.onSetMode(v as import("../../graph-model").VectorBlendMode))
                                : undefined}
                            onChange={(v) => memberBlend.onSetMode(v as import("../../graph-model").VectorBlendMode)}
                        />
                    </View>
                )}
                {/* The selected mask's chrome */}
                {maskState && (
                    <View testID={`frame-mask-presentation-${nodeId}`} style={{ gap: 2, marginTop: 6 }}>
                        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 2 }}>
                            <Text style={{ color: colors.textSecondary, fontSize: 11, fontWeight: "medium" }}>
                                {maskState.stateLabel ? `Mask ${maskState.stateLabel}` : "Mask"}
                            </Text>
                            <View style={{ flex: 1 }} />
                            <Pressable
                                testID={`frame-mask-invert-${nodeId}`}
                                onPress={maskState.onToggleInverted}
                                onPointerDown={(e: PointerEvent) => e.stopPropagation()}
                                style={{ width: 20, height: 18, borderRadius: 4, alignItems: "center", justifyContent: "center" }}
                            >
                                <Icon name="ui-contrast" size={12} color={maskState.inverted ? colors.accent : colors.textSecondary} />
                            </Pressable>
                        </View>
                        <SelectControl
                            label="Mode"
                            value={maskState.mode}
                            options={MASK_MODE_OPTIONS}
                            testID={`frame-mask-mode-${nodeId}`}
                            onOpenDropdown={onOpenDropdown
                                ? (pos, width, options, current) => onOpenDropdown(nodeId, "maskMode", pos, width, options, current, undefined, (v) => maskState.onSetMode(v as import("../../graph-model").VectorMaskMode))
                                : undefined}
                            onChange={(v) => maskState.onSetMode(v as import("../../graph-model").VectorMaskMode)}
                        />
                        <NumberControl
                            label="Opacity"
                            value={maskState.opacity}
                            min={0}
                            max={1}
                            step={0.01}
                            formatValue={(v) => `${Math.round(v * 100)}%`}
                            parseValue={(t) => parseFloat(t) / 100}
                            valueTestID={`frame-mask-opacity-value-${nodeId}`}
                            trackTestID={`frame-mask-opacity-${nodeId}`}
                            onChange={maskState.onOpacityChange}
                        />
                    </View>
                )}
                {/* The partial half of the row eye's override record */}
                {groupSnapshot && groupFields && (
                    <View style={{ marginTop: 6 }}>
                        <VectorFrameGroupFields
                            nodeId={nodeId}
                            snapshot={groupSnapshot}
                            header={groupFields.header}
                            onSet={(patch, phase) => groupFields.set(groupSnapshot.groupId, patch, phase)}
                        />
                    </View>
                )}
                {!groupSnapshot && !memberState && memberFields && (
                    <View style={{ marginTop: 6 }}>
                        <VectorFrameMemberFields nodeId={nodeId} channel={memberFields} header="Transform" />
                    </View>
                )}
                {!groupSnapshot && memberState && (
                    <View testID={`frame-member-presentation-${nodeId}`} style={{ gap: 2, marginTop: 6 }}>
                        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 2 }}>
                            <Text testID={`frame-member-presentation-label-${nodeId}`} style={{ color: colors.textSecondary, fontSize: 11, fontWeight: "medium" }}>
                                {[memberState.label, memberState.stateLabel].filter(Boolean).join(" ")}
                            </Text>
                            <View style={{ flex: 1 }} />
                            <Pressable
                                testID={`frame-member-eye-${nodeId}`}
                                onPress={memberState.onToggleVisible}
                                onPointerDown={(e: PointerEvent) => e.stopPropagation()}
                                style={{ width: 20, height: 18, borderRadius: 4, alignItems: "center", justifyContent: "center" }}
                            >
                                <Icon
                                    name={memberState.isVisible ? "ui-eye" : "ui-eye-closed"}
                                    size={12}
                                    color={memberState.isVisible ? colors.textSecondary : colors.accent}
                                />
                            </Pressable>
                        </View>
                        {memberFields && <VectorFrameMemberFields nodeId={nodeId} channel={memberFields} />}
                        <NumberControl
                            label="Opacity"
                            value={memberState.opacity}
                            min={0}
                            max={1}
                            step={0.01}
                            formatValue={(v) => `${Math.round(v * 100)}%`}
                            parseValue={(t) => parseFloat(t) / 100}
                            valueTestID={`frame-member-opacity-value-${nodeId}`}
                            trackTestID={`frame-member-opacity-${nodeId}`}
                            onChange={memberState.onOpacityChange}
                        />
                    </View>
                )}
        </>
    )
}

/** The inspector beside a Frame: its member sections, then Fill, Stroke,
 *  Align, Point and Stamp (VectorFrameInspector). */
export const VectorFrameInspectorPanel = memo(function VectorFrameInspectorPanel(props: InspectorFieldsProps) {
    return (
        <Popover
            testID={`frame-inspector-panel-${props.nodeId}`}
            onClose={() => {}}
            minWidth={FRAME_INSPECTOR_WIDTH}
            maxWidth={FRAME_INSPECTOR_WIDTH}
            paddingVertical={PANEL_PADDING}
            paddingHorizontal={PANEL_PADDING}
        >
            <View style={{ gap: 4 }}>
                <FrameInspectorFields {...props} />
                <View style={{ marginTop: 6 }}>
                    <FrameInspectorStyle nodeId={props.nodeId} channel={props.memberFields} />
                </View>
            </View>
        </Popover>
    )
})
