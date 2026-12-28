// Vector style presets (#350 / #351).
//
// Shared quick-pick palettes, the stroke-width ramp, dash patterns, the
// cap / join / fill-rule / line-end option sets, and the draw-time default
// style. Consumed
// by the post-creation style bar (and App draw-time default). They live in the
// vector domain module (not in a panel) so style data has one source of truth.

import type {
    VectorPathStyle,
    VectorStrokeCap,
    VectorStrokeJoin,
    VectorFillRule,
    VectorMarker,
    VectorDashPreset,
} from "./types"

/** A sensible starting style for new paths/shapes (used as the draw-time default). */
export function defaultVectorStyle(): VectorPathStyle {
    // eslint-disable-next-line magerie/no-raw-hex-colors -- near-white default draw ink (matches the quick-pick palette); style data, not theme chrome
    return { fill: "none", stroke: "#f5f5f5", strokeWidth: 2 }
}

/** Stroke quick-pick palette: near-white, near-black, mid grey (#990), red, blue, green. */
export const VECTOR_STROKE_COLORS: readonly string[] = ["#f5f5f5", "#111111", "#808080", "#ef4444", "#3b82f6", "#22c55e"]
/** Fill quick-pick palette mirrors the stroke palette. */
export const VECTOR_FILL_COLORS: readonly string[] = ["#f5f5f5", "#111111", "#808080", "#ef4444", "#3b82f6", "#22c55e"]
/** Stroke-width quick-pick ramp in world units. */
export const VECTOR_STROKE_WIDTHS: readonly number[] = [1, 2, 4, 8]

/** Dash quick-pick presets. Keyed by `value`; the empty pattern is solid. */
export const VECTOR_DASH_PRESETS: readonly VectorDashPreset[] = [
    { value: "solid", label: "Solid", pattern: [] },
    { value: "dashed", label: "Dashed", pattern: [8, 6] },
    { value: "dotted", label: "Dotted", pattern: [1.5, 4] },
]

/** Resolve a strokeDasharray to its preset key (defaults to "solid"). */
export function dashKeyForPattern(dash: number[] | undefined): string {
    if (!dash || dash.length === 0) return "solid"
    const match = VECTOR_DASH_PRESETS.find(
        p => p.pattern.length === dash.length && p.pattern.every((v, i) => v === dash[i]),
    )
    return match ? match.value : "custom"
}

/** Resolve a preset key back to its dash pattern ([] when unknown / solid). */
export function dashPatternForKey(key: string): number[] {
    return VECTOR_DASH_PRESETS.find(p => p.value === key)?.pattern ?? []
}

export const VECTOR_CAP_OPTIONS: readonly { value: VectorStrokeCap; label: string }[] = [
    { value: "butt", label: "Butt" },
    { value: "round", label: "Round" },
    { value: "square", label: "Square" },
]

export const VECTOR_JOIN_OPTIONS: readonly { value: VectorStrokeJoin; label: string }[] = [
    { value: "miter", label: "Miter" },
    { value: "round", label: "Round" },
    { value: "bevel", label: "Bevel" },
]

/** "none" stands for an absent marker. */
export const VECTOR_MARKER_OPTIONS: readonly { value: VectorMarker | "none"; label: string }[] = [
    { value: "none", label: "None" },
    { value: "arrow", label: "Arrow" },
    { value: "triangle", label: "Triangle" },
    { value: "dot", label: "Dot" },
]

export const VECTOR_FILL_RULE_OPTIONS: readonly { value: VectorFillRule; label: string }[] = [
    { value: "nonzero", label: "Nonzero" },
    { value: "evenodd", label: "Even-odd" },
]
