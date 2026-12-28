// The inspector's sections for the selected paths' style (see
// frameInspectorSlot.ts): the floating bar's Fill, Stroke, Align, Point and
// Stamp panels stacked, drawn flat, then Bake and Use as mask. Fill and
// Stroke carry their own labels; the others get a header as Transform does.
// VectorEditOverlay builds the sections with its own handlers; the inspector
// right of the Frame shows them under the member's fields.

import React, { useEffect, useState } from "react"
import { View, Text, Button } from "../../components"
import { useColors, useSpacing } from "../../theme"
import type { HandleMirroring } from "../../vector"
import {
    VectorFillPanel, VectorStrokePanel, VectorAlignPanel, VectorPointPanel, VectorStampPanel,
    type VectorSelectionStyle, type VectorStyleChange, type VectorAlignPanelProps, type VectorStampPanelProps,
} from "./VectorStyleToolbar"
import { InlineStylePanelContext, frameInspectorSlot, type FrameInspectorContent } from "./frameInspectorSlot"
import type { MemberFieldsChannel } from "./types"

export interface FrameStyleSectionsProps {
    selection: VectorSelectionStyle
    onChange: VectorStyleChange
    selectedCount: number
    anchorCount: number
    closed: boolean
    /** Frame members only: loose paths have no Frame to align in. */
    align?: VectorAlignPanelProps
    pointMirroring?: HandleMirroring
    onMirroring: (mode: HandleMirroring) => void
    stamp: VectorStampPanelProps
    onBake: () => void
    canBake: boolean
    canUseAsMask: boolean
    onUseAsMask?: () => void
}

/** `label` absent: the panel labels itself. The header is the member
 *  fields' own (VectorFrameMemberFields' Transform). `apart`: the panel
 *  starts with a line of text, which needs more air under the header. */
function Section({ label, testID, apart, children }: { label?: string; testID: string; apart?: boolean; children: React.ReactNode }) {
    const colors = useColors()
    const sp = useSpacing()
    return (
        <View testID={testID} style={{ gap: apart ? sp.sm : sp.xs }}>
            {label && (
                <Text testID={`${testID}-label`} style={{ color: colors.textSecondary, fontSize: 11, fontWeight: "medium", paddingHorizontal: 2 }}>
                    {label}
                </Text>
            )}
            {children}
        </View>
    )
}

/** The style half of the inspector, in the order Figma's right panel keeps. */
export function FrameStyleSections(p: FrameStyleSectionsProps) {
    const colors = useColors()
    const sp = useSpacing()
    const multi = p.selectedCount > 1
    return (
        <InlineStylePanelContext.Provider value={true}>
            <View testID="frame-inspector-style" style={{ gap: sp.md }}>
                {p.align && (
                    <Section label="Align" testID="frame-inspector-align">
                        <VectorAlignPanel {...p.align} />
                    </Section>
                )}
                <Section testID="frame-inspector-fill">
                    <VectorFillPanel selection={p.selection} onChange={p.onChange} />
                </Section>
                <Section testID="frame-inspector-stroke">
                    <VectorStrokePanel selection={p.selection} onChange={p.onChange} />
                </Section>
                {p.pointMirroring && (
                    <Section label="Point" testID="frame-inspector-point">
                        <VectorPointPanel mirroring={p.pointMirroring} onMirroring={p.onMirroring} />
                    </Section>
                )}
                {!multi && (
                    <Section label="Stamp" testID="frame-inspector-stamp" apart>
                        <VectorStampPanel {...p.stamp} />
                    </Section>
                )}
                <View style={{ flexDirection: "row", gap: sp.sm }}>
                    <Button testID="frame-inspector-bake" label="Bake" size="sm" disabled={multi || !p.canBake} onPress={p.onBake} />
                    <Button testID="frame-inspector-mask" label="Use as mask" size="sm" disabled={multi || !p.canUseAsMask || !p.onUseAsMask} onPress={p.onUseAsMask ?? (() => {})} />
                </View>
                <Text testID="frame-inspector-info" style={{ color: colors.textSecondary, fontSize: 11 }}>
                    {multi ? `${p.selectedCount} shapes` : `${p.anchorCount} pts · ${p.closed ? "closed" : "open"}`}
                </Text>
            </View>
        </InlineStylePanelContext.Provider>
    )
}

/** What the slot holds for this Frame, kept current. */
function useFrameInspectorContent(nodeId: string, channel: MemberFieldsChannel | undefined): FrameInspectorContent | null {
    const [, setTick] = useState(0)
    useEffect(() => (channel ? frameInspectorSlot(channel).subscribe(() => setTick(t => t + 1)) : undefined), [channel])
    const content = channel ? frameInspectorSlot(channel).get() : null
    return content && content.frameId === nodeId ? content : null
}

/** The Frame popover's style sections, when its members are the selection. */
export function FrameInspectorStyle({ nodeId, channel }: { nodeId: string; channel: MemberFieldsChannel | undefined }) {
    const content = useFrameInspectorContent(nodeId, channel)
    return content ? content.sections : null
}

/** True while this Frame's members are the selection (the style sections or
 *  the member fields name it). It changes only when the answer does, so a
 *  Frame node does not re-render as its member's fields update. */
export function useFrameMembersSelected(nodeId: string, channel: MemberFieldsChannel | undefined): boolean {
    const read = () => !!channel && (frameInspectorSlot(channel).get()?.frameId === nodeId || channel.get()?.frameId === nodeId)
    const [mine, setMine] = useState(read)
    useEffect(() => {
        if (!channel) return
        const update = () => setMine(read())
        update()
        const a = frameInspectorSlot(channel).subscribe(update)
        const b = channel.subscribe(update)
        return () => { a(); b() }
        // read closes over nodeId and channel, both deps.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [channel, nodeId])
    return mine
}
