// The selected Frame member's Position / Size / Scale / Rotation fields. It subscribes
// to NodeGraph's channel (hooks/useMemberFields), so a box drag re-renders the
// fields and no node slot.
//
// Fields are relative bars: click to type, drag to scrub. A scrub moves the
// member on the board as it goes and is one entry on release;
// a multi-selection's move and turn at the design wait for the
// release, being amounts, not values. Rotation is unbounded, so 360 and
// 720 are real values: keyed, two turns play as two turns. A multi-selection
// whose values differ reads "Mixed"; a typed value sets every member (#994),
// and a typed step ("+90", "*2", "Mixed+100") moves each from its own value.
// W and H (frameMemberSize): past the design they key a per-axis scale, as
// Scale keys a uniform one; text, and a member turned off the Frame's axes,
// keep them hidden there.
// One ellipse adds its arc: Start, Sweep and Ratio.

import React, { memo, useEffect, useState } from "react"
import { View, Text } from "../../components"
import { useColors } from "../../theme"
import { NumberControl } from "../controls"
import type { EllipseArc } from "../../graph-model"
import type { ChangePhase } from "../../utils"
import type { MemberFieldsChannel } from "./types"

export interface VectorFrameMemberFieldsProps {
    nodeId: string
    channel: MemberFieldsChannel
    /** Still frames only: an animated one titles with member and time. */
    header?: string
}

const round1 = (v: number) => Math.round(v * 10) / 10
const MIXED = "Mixed"
/** A size can't reach 0: a path flattened to 0 has no size left to grow. */
const MIN_SIZE = 1

export const VectorFrameMemberFields = memo(function VectorFrameMemberFields({ nodeId, channel, header }: VectorFrameMemberFieldsProps) {
    const colors = useColors()
    const [, setTick] = useState(0)
    useEffect(() => channel.subscribe(() => setTick(t => t + 1)), [channel])
    const s = channel.get()
    if (!s || s.frameId !== nodeId) return null
    const scale = s.scale
    const uniform = !scale || Math.abs(scale.x - scale.y) < 1e-6
    const rotation = s.rotation
    const size = s.size
    return (
        <View testID={`frame-member-fields-${nodeId}`} style={{ gap: 4 }}>
            {header && (
                <Text style={{ color: colors.textSecondary, fontSize: 11, fontWeight: "medium", paddingHorizontal: 2 }}>
                    {header}
                </Text>
            )}
            <View style={{ flexDirection: "row", gap: 8 }}>
                <NumberControl
                    label="X" value={round1(s.x)} step={1} inRow
                    valueTestID={`frame-member-x-${nodeId}`}
                    onChange={(v, phase) => channel.set({ x: v }, phase)}
                />
                <NumberControl
                    label="Y" value={round1(s.y)} step={1} inRow
                    valueTestID={`frame-member-y-${nodeId}`}
                    onChange={(v, phase) => channel.set({ y: v }, phase)}
                />
            </View>
            {size && (
                <View style={{ flexDirection: "row", gap: 8 }}>
                    <NumberControl
                        label="W" value={size.width === null ? 0 : round1(size.width)} step={1} inRow
                        formatValue={size.width === null ? () => MIXED : undefined}
                        valueTestID={`frame-member-w-${nodeId}`}
                        onChange={(v, phase) => channel.set({ width: Math.max(MIN_SIZE, v) }, phase)}
                        onMixedStep={size.width === null ? (step) => channel.set({ width: w => { const r = step(w); return r === null ? null : Math.max(MIN_SIZE, r) } }) : undefined}
                    />
                    <NumberControl
                        label="H" value={size.height === null ? 0 : round1(size.height)} step={1} inRow
                        formatValue={size.height === null ? () => MIXED : undefined}
                        valueTestID={`frame-member-h-${nodeId}`}
                        onChange={(v, phase) => channel.set({ height: Math.max(MIN_SIZE, v) }, phase)}
                        onMixedStep={size.height === null ? (step) => channel.set({ height: h => { const r = step(h); return r === null ? null : Math.max(MIN_SIZE, r) } }) : undefined}
                    />
                </View>
            )}
            {(scale !== undefined || rotation !== undefined) && (
                <View style={{ flexDirection: "row", gap: 8 }}>
                    {scale !== undefined && (
                        <NumberControl
                            label="Scale" value={scale ? round1(scale.x * 100) : 100} step={1} inRow
                            formatValue={(v) => !scale ? MIXED : uniform ? `${round1(v)}%` : `${round1(v)}/${round1(scale.y * 100)}%`}
                            valueTestID={`frame-member-scale-${nodeId}`}
                            onChange={(v, phase) => channel.set({ scale: v / 100 }, phase)}
                            onMixedStep={scale ? undefined : (step) => channel.set({ scale: f => { const r = step(f * 100); return r === null ? null : r / 100 } })}
                        />
                    )}
                    {rotation !== undefined && (
                        <NumberControl
                            label="Rotation" value={rotation === null ? 0 : round1(rotation)} step={1} inRow
                            formatValue={(v) => rotation === null ? MIXED : `${round1(v)}°`}
                            valueTestID={`frame-member-rotation-${nodeId}`}
                            onChange={(v, phase) => channel.set({ rotation: v }, phase)}
                            onMixedStep={rotation === null ? (step) => channel.set({ rotation: step }) : undefined}
                        />
                    )}
                </View>
            )}
            {s.opacity !== undefined && (
                <View style={{ flexDirection: "row", gap: 8 }}>
                    <NumberControl
                        label="Opacity" value={s.opacity === null ? 100 : round1(s.opacity * 100)} step={1} inRow
                        formatValue={(v) => s.opacity === null ? MIXED : `${round1(v)}%`}
                        valueTestID={`frame-member-opacity-${nodeId}`}
                        onChange={(v, phase) => channel.set({ opacity: Math.max(0, Math.min(100, v)) / 100 }, phase)}
                        onMixedStep={s.opacity === null ? (step) => channel.set({ opacity: a => { const r = step(a * 100); return r === null ? null : Math.max(0, Math.min(100, r)) / 100 } }) : undefined}
                    />
                </View>
            )}
            {s.arc && <ArcFields nodeId={nodeId} arc={s.arc} set={(arc, phase) => channel.set({ arc }, phase)} />}
        </View>
    )
})

/** Sweep typed as a share of the turn: "50%" is 180°. */
const parseSweep = (text: string): number => {
    const t = text.trim()
    return t.endsWith("%") ? parseFloat(t) * 3.6 : parseFloat(t.replace("°", ""))
}

/** An ellipse's arc, as Figma's: Start and Sweep in degrees, Ratio the inner
 *  radius in percent (100% is the open arc alone). Relative bars like X and
 *  Y, so a click types; vector/arc.ts holds Sweep to ±360°. Start and Sweep
 *  share a row as X and Y do, Ratio has its own as Opacity does: three
 *  across was too cramped. */
function ArcFields({ nodeId, arc, set }: { nodeId: string; arc: EllipseArc; set: (arc: Partial<EllipseArc>, phase?: ChangePhase) => void }) {
    const start = ((arc.start % 360) + 360) % 360
    return (
        <View testID={`frame-arc-fields-${nodeId}`} style={{ gap: 4 }}>
            <View style={{ flexDirection: "row", gap: 8 }}>
            <NumberControl
                label="Start" value={round1(start)} step={1} inRow
                formatValue={(v) => `${round1(v)}°`}
                valueTestID={`frame-arc-start-${nodeId}`}
                onChange={(v, phase) => set({ start: v }, phase)}
            />
            <NumberControl
                label="Sweep" value={round1(arc.sweep)} step={1} inRow
                formatValue={(v) => `${round1(v)}°`}
                parseValue={parseSweep}
                valueTestID={`frame-arc-sweep-${nodeId}`}
                onChange={(v, phase) => set({ sweep: v }, phase)}
            />
            </View>
            <View style={{ flexDirection: "row", gap: 8 }}>
            <NumberControl
                label="Ratio" value={round1(arc.ratio * 100)} step={1} inRow
                formatValue={(v) => `${round1(v)}%`}
                valueTestID={`frame-arc-ratio-${nodeId}`}
                onChange={(v, phase) => set({ ratio: Math.max(0, Math.min(100, v)) / 100 }, phase)}
            />
            </View>
        </View>
    )
}
