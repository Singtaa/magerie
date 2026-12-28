// The Hierarchy panel's inspector: exact, accurate tweaking of a selected
// mesh object's values, and Apply Transforms. With one submesh selected:
// its name and counts, then its Position, Rotation and Scale
// (src/core/mesh/MeshPartFrame.h), each axis a number to drag or type. A
// drag moves the part as it goes (live, like Blender and Unity) and is one
// undo step at its end; a typed value is one at Enter. Apply Transforms is
// a button, not a dropdown menu: the points stay, the frame resets. A row's
// own apply mark, shown on hover as the Hierarchy rows show their extras,
// applies that row alone.

import React, { useEffect, useRef, useState } from "react"
import { Button, Icon, Keycap, Pressable, PropertyNumber, PropertyRow, Text, View } from "../components"
import type { MenuItem } from "../components"
import { Tooltip } from "../tooltip"
import { useColors, useSizing, useSpacing, useTypography } from "../theme"
import type { MeshOp, MeshPartFrame, MeshPartInfo } from "../magerie"

type Key = "origin" | "turn" | "size"
type Vec = [number, number, number]

/** Room for the longest label ("Position") beside three numbers in a 300 px panel. */
const LABEL_WIDTH = 72
const AXES = ["x", "y", "z"] as const
type Applies = { location?: boolean; rotation?: boolean; scale?: boolean }
const ROWS: Array<{ key: Key; label: string; id: string; step: number; rest: number; applies: Applies; format: (v: number) => string; parse: (s: string) => number }> = [
    { key: "origin", label: "Position", id: "position", step: 0.01, rest: 0, applies: { location: true }, format: v => short(v, 3), parse: parseFloat },
    { key: "turn", label: "Rotation", id: "rotation", step: 1, rest: 0, applies: { rotation: true }, format: v => `${short(v, 1)}°`, parse: s => parseFloat(s.replace("°", "")) },
    { key: "size", label: "Scale", id: "scale", step: 0.01, rest: 1, applies: { scale: true }, format: v => short(v, 3), parse: parseFloat },
]

/** Up to `places` decimals, no trailing zeros, no -0: 0.125, 2, -1.5. */
function short(v: number, places: number): string {
    const s = v.toFixed(places).replace(/\.?0+$/, "")
    return s === "-0" ? "0" : s
}

const NO_FRAME: MeshPartFrame = { origin: [0, 0, 0], turn: [0, 0, 0], size: [1, 1, 1], placed: false }

export interface MeshPartInspectorProps {
    part: MeshPartInfo
    /** Runs the op as one undo step; false (its reason shown) when refused. */
    apply: (op: MeshOp) => boolean
    /** Shows a drag's op, no undo step yet (MeshPartsActions). */
    applyLive: (op: MeshOp) => boolean
    endLive: () => void
}

/** Apply Transforms' choices, Blender's Ctrl+A menu: one op each. */
export function applyTransformsMenu(part: number, apply: (op: MeshOp) => boolean): MenuItem[] {
    const run = (what: Applies) => { apply({ op: "applyFrame", parts: [part], ...what }) }
    return [
        { label: "Location", onSelect: () => run({ location: true }) },
        { label: "Rotation", onSelect: () => run({ rotation: true }) },
        { label: "Scale", onSelect: () => run({ scale: true }) },
        { label: "All Transforms", onSelect: () => run({}) },
        { label: "Rotation & Scale", onSelect: () => run({ rotation: true, scale: true }) },
    ]
}

export function MeshPartInspector({ part, apply, applyLive, endLive }: MeshPartInspectorProps) {
    const colors = useColors()
    const sizing = useSizing()
    const spacing = useSpacing()
    const [hover, setHover] = useState<Key | null>(null)
    const t = useTypography()
    const frame = part.frame ?? NO_FRAME
    // A drag's value before its end, and the frame it began from: the part
    // moves as it goes, so its own frame is the drag's by then.
    const [draft, setDraft] = useState<{ key: Key; axis: number; value: number } | null>(null)
    const began = useRef<MeshPartFrame | null>(null)
    useEffect(() => { if (!began.current) setDraft(null) }, [part.part, frame.origin, frame.turn, frame.size])
    const valueOf = (key: Key, axis: number) => (draft && draft.key === key && draft.axis === axis ? draft.value : frame[key][axis])
    const opFor = (from: MeshPartFrame, key: Key, axis: number, value: number): MeshOp => {
        const next = [...from[key]] as Vec
        next[axis] = value
        return { op: "partFrame", part: part.part, [key]: next }
    }
    const change = (key: Key, axis: number, value: number, phase: "live" | "commit") => {
        if (phase === "live") {
            if (!began.current) began.current = frame
            setDraft({ key, axis, value })
            if (Number.isFinite(value)) applyLive(opFor(began.current, key, axis, value))
            return
        }
        const from = began.current ?? frame
        began.current = null
        setDraft(null)
        if (!Number.isFinite(value) || value === from[key][axis]) endLive()
        else apply(opFor(from, key, axis, value))
    }
    const name = part.name || `Submesh ${part.part}`
    return (
        <View testID="mesh-editor-inspector" style={{ paddingHorizontal: spacing.md, paddingTop: spacing.sm, paddingBottom: spacing.xs }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: spacing.sm }}>
                <Text testID="mesh-editor-inspector-title" numberOfLines={1}
                      style={{ flexShrink: 1, fontSize: t.fontSizeLg, fontWeight: t.fontWeightSemibold, color: colors.text }}>{name}</Text>
                <Keycap label="Submesh" size="md" />
            </View>
            <Text testID="mesh-editor-inspector-counts" style={{ fontSize: t.fontSizeSm, color: colors.textSecondary, marginTop: spacing.xs, marginBottom: spacing.sm }}>
                {`${part.faces} ${part.faces === 1 ? "face" : "faces"}, ${part.triangles} ${part.triangles === 1 ? "triangle" : "triangles"}`}
            </Text>
            {ROWS.map(row => {
                // Nothing to apply on a row at rest: no mark.
                const applies = frame[row.key].some(v => v !== row.rest)
                const id = `mesh-editor-inspector-${row.id}`
                return (
                    <View key={row.key} onPointerEnter={() => setHover(row.key)} onPointerLeave={() => setHover(h => (h === row.key ? null : h))}>
                        <PropertyRow label={row.label} keySlot={false} labelWidth={LABEL_WIDTH} testID={id}>
                            <View style={{ flex: 1, flexDirection: "row", alignItems: "center", gap: spacing.xs }}>
                                {AXES.map((a, k) => (
                                    <PropertyNumber key={a} testID={`${id}-${a}`} value={valueOf(row.key, k)} step={row.step}
                                                    format={row.format} parse={row.parse} onChange={(v, phase) => change(row.key, k, v, phase)} />
                                ))}
                            </View>
                            <View style={{ width: sizing.iconSizeSm + spacing.sm, alignItems: "flex-end" }}>
                                {applies && (
                                    <Tooltip title={`Apply ${row.label}`}>
                                        <Pressable testID={`${id}-apply`} onPress={() => apply({ op: "applyFrame", parts: [part.part], ...row.applies })}
                                                   style={{ hitSlop: spacing.xs, opacity: hover === row.key ? 1 : 0 }}>
                                            <Icon name="ui-check" size={sizing.iconSizeSm} color={colors.textSecondary} />
                                        </Pressable>
                                    </Tooltip>
                                )}
                            </View>
                        </PropertyRow>
                    </View>
                )
            })}
            <View style={{ flexDirection: "row", marginTop: spacing.xs }}>
                <Button testID="mesh-editor-inspector-apply" label="Apply Transforms" size="sm" height={sizing.controlHeight} fullWidth
                        disabled={ROWS.every(row => frame[row.key].every(v => v === row.rest))}
                        onPress={() => apply({ op: "applyFrame", parts: [part.part] })} />
            </View>
        </View>
    )
}
