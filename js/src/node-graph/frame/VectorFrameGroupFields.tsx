// A selected Frame group's fields under Contents (#993): X / Y, W / H, Scale,
// Rotation, Opacity, Pivot X / Y. The numbers and the write routing are
// frameGroupFields' (pure); this renders them as the member fields do:
// relative bars, click to type, drag to scrub. A scrub moves the group as it
// goes, and its release is the one entry.

import React, { memo } from "react"
import { View, Text } from "../../components"
import { useColors } from "../../theme"
import { NumberControl } from "../controls"
import type { GroupFieldsSnapshot, GroupFieldsPatch } from "./frameGroupFields"
import type { ChangePhase } from "../../utils"

export interface VectorFrameGroupFieldsProps {
    nodeId: string
    snapshot: GroupFieldsSnapshot
    onSet: (patch: GroupFieldsPatch, phase: ChangePhase) => void
    /** "Group", or "Group in state 2" past the design in States mode. */
    header: string
}

const round1 = (v: number) => Math.round(v * 10) / 10

export const VectorFrameGroupFields = memo(function VectorFrameGroupFields({ nodeId, snapshot: s, onSet, header }: VectorFrameGroupFieldsProps) {
    const colors = useColors()
    const uniform = Math.abs(s.scale.x - s.scale.y) < 1e-6
    const write = (patch: GroupFieldsPatch) => (_v: number, phase?: ChangePhase) => onSet(patch, phase ?? "commit")
    return (
        <View testID={`frame-group-fields-${nodeId}`} style={{ gap: 4 }}>
            <Text testID={`frame-group-header-${nodeId}`} style={{ color: colors.textSecondary, fontSize: 11, fontWeight: "medium", paddingHorizontal: 2 }}>{header}</Text>
            <View style={{ flexDirection: "row", gap: 8 }}>
                <NumberControl
                    label="X" value={round1(s.x)} step={1} inRow valueTestID={`frame-group-x-${nodeId}`}
                    onChange={(v, phase) => write({ x: v })(v, phase)}
                />
                <NumberControl
                    label="Y" value={round1(s.y)} step={1} inRow valueTestID={`frame-group-y-${nodeId}`}
                    onChange={(v, phase) => write({ y: v })(v, phase)}
                />
            </View>
            {s.size && (
                <View style={{ flexDirection: "row", gap: 8 }}>
                    <NumberControl
                        label="W" value={round1(s.size.width)} step={1} inRow valueTestID={`frame-group-w-${nodeId}`}
                        onChange={(v, phase) => write({ width: Math.max(1, v) })(v, phase)}
                    />
                    <NumberControl
                        label="H" value={round1(s.size.height)} step={1} inRow valueTestID={`frame-group-h-${nodeId}`}
                        onChange={(v, phase) => write({ height: Math.max(1, v) })(v, phase)}
                    />
                </View>
            )}
            <View style={{ flexDirection: "row", gap: 8 }}>
                <NumberControl
                    label="Scale" value={round1(s.scale.x * 100)} step={1} inRow valueTestID={`frame-group-scale-${nodeId}`}
                    formatValue={(v) => uniform ? `${round1(v)}%` : `${round1(v)}/${round1(s.scale.y * 100)}%`}
                    onChange={(v, phase) => write({ scale: v / 100 })(v, phase)}
                />
                <NumberControl
                    label="Rotation" value={round1(s.rotation)} step={1} inRow valueTestID={`frame-group-rotation-${nodeId}`}
                    formatValue={(v) => `${round1(v)}°`}
                    onChange={(v, phase) => write({ rotation: v })(v, phase)}
                />
            </View>
            <View style={{ flexDirection: "row", gap: 8 }}>
                <NumberControl
                    label="Opacity" value={round1(s.opacity * 100)} step={1} inRow valueTestID={`frame-group-opacity-${nodeId}`}
                    formatValue={(v) => `${round1(v)}%`}
                    onChange={(v, phase) => write({ opacity: Math.max(0, Math.min(100, v)) / 100 })(v, phase)}
                />
            </View>
            <View style={{ flexDirection: "row", gap: 8 }}>
                <NumberControl
                    label="Pivot X" value={round1(s.pivotX)} step={1} inRow valueTestID={`frame-group-pivot-x-${nodeId}`}
                    onChange={(v, phase) => write({ pivotX: v })(v, phase)}
                />
                <NumberControl
                    label="Pivot Y" value={round1(s.pivotY)} step={1} inRow valueTestID={`frame-group-pivot-y-${nodeId}`}
                    onChange={(v, phase) => write({ pivotY: v })(v, phase)}
                />
            </View>
        </View>
    )
})
