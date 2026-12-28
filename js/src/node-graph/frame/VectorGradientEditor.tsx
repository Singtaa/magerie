// The gradient half of the style bar's Fill / Stroke panel: a paint-kind
// control (Solid | Linear | Radial) swaps the colour row for the stop editor
// plus the kind's one geometry field. The panel's mixed-selection convention
// extends to it: a disagreeing selection preselects nothing, and the first
// edit applies to all.
//
// `GradientStopsEditor` is reused with `alpha` on: Lottie gradients carry
// alpha on a SEPARATE ramp, imported into `GradientStop.alpha`.

import React, { useCallback } from "react"
import { View, Slider, Image } from "../../components"
import { useColors, useComponents, useOverlay } from "../../theme"
import { paintKind, isGradientPaint } from "../../graph-model"
import type { VectorPaint, VectorGradientPaint, VectorPaintKind, GradientStop } from "../../graph-model"
import { paintToImageGradient } from "../../vector"
import { GradientStopsEditor } from "../controls"
import { FieldLabel, Segmented } from "./vectorPanelAtoms"
import type { ChangePhase } from "../../utils"

/** Radial has no angle, linear no centre; the stops survive every switch. */
const PAINT_KINDS: readonly { value: VectorPaintKind; label: string }[] = [
    { value: "solid", label: "Solid" },
    { value: "linear", label: "Linear" },
    { value: "radial", label: "Radial" },
]

/**
 * A MIXED slot shows no active segment; picking one converts each path's OWN
 * paint (`paintOfKind` per path), so two colours become two gradients.
 */
export function VectorPaintKindRow({ slot, label, value, mixed, onChange }: {
    slot: "fill" | "stroke"
    /** The slot's name ("Fill" / "Stroke"): this row is the slot's header. */
    label: string
    value: VectorPaint
    mixed?: boolean
    onChange: (kind: VectorPaintKind) => void
}) {
    return (
        <Segmented
            field={`${slot}-kind`}
            label={label}
            value={paintKind(value)}
            mixed={mixed}
            options={PAINT_KINDS}
            onChange={v => onChange(v as VectorPaintKind)}
        />
    )
}

/**
 * Every edit is a whole `VectorGradientPaint`: the paint is one value in the
 * model, and field-wise patches would give undo a shape the document lacks.
 * `commit` tells a live drag from the history entry.
 */
export function VectorGradientFields({ slot, paint, onChange }: {
    slot: "fill" | "stroke"
    paint: VectorGradientPaint
    onChange: (paint: VectorGradientPaint, phase: ChangePhase) => void
}) {
    const components = useComponents()

    const handleStops = useCallback((stops: GradientStop[], phase?: ChangePhase) => {
        onChange({ ...paint, stops }, phase ?? "commit")
    }, [onChange, paint])

    const angleDeg = Math.round(((paint.angle ?? 0) * 180) / Math.PI)
    const center = paint.center ?? { x: 0.5, y: 0.5 }
    const num = (v: number | number[]) => (typeof v === "number" ? v : v[0])

    return (
        <>
            <GradientPreview slot={slot} paint={paint} />
            <GradientStopsEditor
                label={`${paint.stops.length} stops`}
                value={paint.stops}
                alpha
                onChange={handleStops}
            />
            {paint.kind === "linear" ? (
                <View>
                    <FieldLabel>Angle</FieldLabel>
                    <Slider
                        testID={`vector-${slot}-gradient-angle`}
                        value={angleDeg}
                        min={0}
                        max={360}
                        step={1}
                        height={25}
                        formatValue={(v) => `${Math.round(num(v))}°`}
                        onChange={(v) => onChange({ ...paint, angle: (num(v) * Math.PI) / 180 }, "live")}
                        onChangeEnd={(v) => onChange({ ...paint, angle: (num(v) * Math.PI) / 180 }, "commit")}
                        trackColor={components.slider.track}
                        fillColor={components.slider.fill}
                        textColor={components.slider.text}
                    />
                </View>
            ) : (
                <View style={{ flexDirection: "row", gap: 8 }}>
                    <View style={{ flex: 1 }}>
                        <FieldLabel>Centre X</FieldLabel>
                        <Slider
                            testID={`vector-${slot}-gradient-centerX`}
                            value={center.x}
                            min={0} max={1} step={0.01} height={25}
                            formatValue={(v) => num(v).toFixed(2)}
                            onChange={(v) => onChange({ ...paint, center: { ...center, x: num(v) } }, "live")}
                            onChangeEnd={(v) => onChange({ ...paint, center: { ...center, x: num(v) } }, "commit")}
                            trackColor={components.slider.track}
                            fillColor={components.slider.fill}
                            textColor={components.slider.text}
                        />
                    </View>
                    <View style={{ flex: 1 }}>
                        <FieldLabel>Centre Y</FieldLabel>
                        <Slider
                            testID={`vector-${slot}-gradient-centerY`}
                            value={center.y}
                            min={0} max={1} step={0.01} height={25}
                            formatValue={(v) => num(v).toFixed(2)}
                            onChange={(v) => onChange({ ...paint, center: { ...center, y: num(v) } }, "live")}
                            onChangeEnd={(v) => onChange({ ...paint, center: { ...center, y: num(v) } }, "commit")}
                            trackColor={components.slider.track}
                            fillColor={components.slider.fill}
                            textColor={components.slider.text}
                        />
                    </View>
                </View>
            )}
        </>
    )
}

/**
 * The real `GenerateGradientTexture` output through the board's
 * `paintToImageGradient`, not the stop editor's segment strip, so angle and
 * radial centre are visible before commit.
 */
function GradientPreview({ slot, paint }: { slot: "fill" | "stroke"; paint: VectorGradientPaint }) {
    const overlay = useOverlay()
    const gradient = paintToImageGradient(paint, PREVIEW_PX, PREVIEW_PX)
    if (!gradient) return null
    return (
        <View
            testID={`vector-${slot}-gradient-preview`}
            style={{
                height: PREVIEW_HEIGHT,
                borderRadius: 6,
                borderWidth: 1,
                borderColor: overlay.omniBorder,
                overflow: "hidden",
            }}
        >
            <Image gradient={gradient} style={{ position: "absolute", left: 0, top: 0, right: 0, bottom: 0 }} />
        </View>
    )
}

/** Square so a radial reads as a circle; the wider box stretches it as the
 *  board does. */
const PREVIEW_PX = 96
const PREVIEW_HEIGHT = 44

/** The board's texture, so a glance says which gradient. */
export function GradientChip({ paint, size, round }: { paint: VectorPaint; size: number; round: boolean }) {
    const colors = useColors()
    const gradient = isGradientPaint(paint) ? paintToImageGradient(paint, size * 2, size * 2) : undefined
    if (!gradient) return null
    return (
        <View style={{
            width: size,
            height: size,
            borderRadius: round ? size / 2 : 4,
            borderWidth: 1,
            borderColor: colors.border,
            overflow: "hidden",
        }}>
            <Image gradient={gradient} style={{ position: "absolute", left: 0, top: 0, right: 0, bottom: 0 }} />
        </View>
    )
}
