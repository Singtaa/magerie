// The weight brush's card (docs/design/3d-weight-brush.md section 1): low
// left while the Weights tool is on, in the joint card's place. It names the
// joint a stroke paints (or says how to pick one, or that the mesh has no
// joints) and holds the brush: Add, Subtract, Replace or Smooth; Size in
// points on screen; Strength; and Replace's Value. [ and ] size it: the
// brush size commands ask the controller first (nudgeWeightBrush).

import React from "react"
import { BodyText, GlassPill, PropertyNumber, PropertyPercent, PropertyRow, Select, View } from "../components"
import { useColors, useOverlay, useSizing, useSpacing, useTypography } from "../theme"
import type { MeshWeightBrush } from "../magerie"
import { WEIGHT_BRUSH_MAX, WEIGHT_BRUSH_MIN } from "./useMeshEditor"

const CARD_WIDTH = 280
const MODES: Array<{ value: MeshWeightBrush["mode"]; label: string }> = [
    { value: "add", label: "Add" },
    { value: "subtract", label: "Subtract" },
    { value: "replace", label: "Replace" },
    { value: "smooth", label: "Smooth" },
]

export function WeightBrushCard({ meshId, jointId, brush, onChange, floor }: {
    meshId: string
    /** The joint selected (the last clicked), or null. */
    jointId: number | null
    brush: MeshWeightBrush
    onChange: (brush: Partial<MeshWeightBrush>) => void
    /** Up from the viewport's bottom: above the view chip or the Action Bar. */
    floor?: number
}) {
    const colors = useColors()
    const overlay = useOverlay()
    const sizing = useSizing()
    const spacing = useSpacing()
    const typography = useTypography()
    const skeleton = magerie.mesh?.info(meshId)?.skeleton ?? []
    const joint = jointId === null ? undefined : skeleton.find(j => j.id === jointId)
    const heading = skeleton.length === 0 ? "This mesh has no joints. Wear a Skeleton, or Bind, to paint weights."
        : !joint ? "Click a joint to paint its weights."
        : `Painting ${joint.name}${joint.parent ? `, under ${joint.parent}` : ""}`
    return (
        <View style={{ position: "absolute", left: spacing.xl, bottom: Math.max(spacing.xl, floor ?? 0), width: CARD_WIDTH, pointerEvents: "box-none" }}>
            <GlassPill testID="mesh-editor-weights-card" borderRadius={sizing.radiusLg} boxShadow={overlay.omniShadow}
                       style={{ paddingHorizontal: spacing.md, paddingVertical: spacing.sm, gap: spacing.xs }}>
                <BodyText testID="mesh-editor-weights-joint" style={{ fontSize: typography.fontSizeMd, color: colors.text }}>{heading}</BodyText>
                <PropertyRow keySlot={false} label="Mode">
                    <View style={{ flex: 1 }}>
                        <Select testID="mesh-editor-weights-mode" value={brush.mode} options={MODES} height={sizing.controlHeight}
                                onChange={v => onChange({ mode: v as MeshWeightBrush["mode"] })} />
                    </View>
                </PropertyRow>
                <PropertyRow keySlot={false} label="Size">
                    <PropertyNumber testID="mesh-editor-weights-size" value={brush.radius} step={1} min={WEIGHT_BRUSH_MIN} max={WEIGHT_BRUSH_MAX}
                                    format={v => `${Math.round(v)} pt`} parse={t => parseFloat(t)} onChange={v => onChange({ radius: v })} />
                </PropertyRow>
                <PropertyRow keySlot={false} label="Strength">
                    <PropertyPercent testID="mesh-editor-weights-strength" value={brush.strength} onChange={v => onChange({ strength: v })} />
                </PropertyRow>
                {brush.mode === "replace" && (
                    <PropertyRow keySlot={false} label="Value">
                        <PropertyPercent testID="mesh-editor-weights-value" value={brush.value} onChange={v => onChange({ value: v })} />
                    </PropertyRow>
                )}
                <BodyText testID="mesh-editor-weights-hint" style={{ fontSize: typography.fontSizeSm, color: colors.textSecondary }}>
                    Drag on the model; a stroke is one undo step. [ and ] size the brush. With Symmetry on, the twin joint is painted too.
                </BodyText>
            </GlassPill>
        </View>
    )
}
