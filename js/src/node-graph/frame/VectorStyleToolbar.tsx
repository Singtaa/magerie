// The floating style bar for selected vector paths: chips above the selection,
// each toggling a popover (TextFormatToolbar's structure).
//
// LOAD-BEARING: the bar's anchor is a world position pre-scaled by
// `worldScale` (useWorldScale in VectorEditOverlay) while its sharedTransform
// translate follows the pan natively. They agree only because NodeGraph's view
// tick calls notifyScale() while a vector path is selected; without that arm a
// pinch slides the bar off the path. Pinned by the "stays pinned to the path"
// suite in vector-toolbar.test.tsx.

import { paintToSolid, paintKind, paintOfKind, isGradientPaint, paintsEqual } from "../../graph-model"
import React, { useCallback, useEffect, useRef, useState } from "react"
import {
    View, Text, Pressable, Icon, Slider, Button, Path,
    ColorPickerPanel, ColorPickerPopover, computeColorPickerPosition, useAppOverlay,
} from "../../components"
import { Tooltip } from "../../tooltip"
import { useColors, useOverlay, useComponents } from "../../theme"
import type { LayoutEvent, PointerEvent, ScrollEvent } from "../../styles"
import type { VectorPathStyle, VectorPaint, VectorMarker } from "../../graph-model"
import { FieldLabel, Segmented } from "./vectorPanelAtoms"
import { InlineStylePanelContext } from "./frameInspectorSlot"
import { VectorPaintKindRow, VectorGradientFields, GradientChip } from "./VectorGradientEditor"
import {
    VECTOR_FILL_COLORS,
    VECTOR_STROKE_COLORS,
    VECTOR_STROKE_WIDTHS,
    VECTOR_CAP_OPTIONS,
    VECTOR_JOIN_OPTIONS,
    VECTOR_FILL_RULE_OPTIONS,
    VECTOR_DASH_PRESETS,
    VECTOR_MARKER_OPTIONS,
    dashKeyForPattern,
    dashPatternForKey,
    type HandleMirroring,
} from "../../vector"
import type { ChangePhase } from "../../utils"
import type { AlignMode, DistributeAxis } from "../../frame-snap"
import type { VectorToolbarPanel } from "./types"

/** Screen px at any zoom. */
export const VECTOR_TOOLBAR_BAR_HEIGHT = 34
/** Path top edge to bar top edge, screen px. */
export const VECTOR_TOOLBAR_OFFSET_PX = 46

/**
 * Extra lift when the item also carries the transform box (a Frame member in
 * a non-base state): the rotate handle sits ROTATE_HANDLE_OFFSET_PX (28) out
 * from the box's top edge and, rotated upward, covers the bar. Fixed, not
 * measured: 28 + half-handle + stroke bounds the reach at every angle, and a
 * measured lift would bob during a rotate drag.
 */
export const VECTOR_TOOLBAR_TRANSFORM_CLEARANCE_PX = 38
export const VECTOR_TOOLBAR_POPOVER_GAP = 6
const POPOVER_EDGE_MARGIN = 8

/** Every panel is this wide, so the popover places itself by arithmetic. A
 *  swatch row holds on one line: none, six colours and custom are 8 cells of
 *  30 px with 1 px gaps, 247 px, inside 268 less the padding (#990). */
export const PANEL_WIDTH = 268
const PANEL_PADDING = 10
/** A panel's content width, and its whole width inline in the Frame inspector. */
export const PANEL_CONTENT_WIDTH = PANEL_WIDTH - 2 * PANEL_PADDING
const CHIP_SIZE = 26

/**
 * The box the bar and popovers centre in. `alignItems` centring needs a parent
 * wider than any bar or panel, and a REAL size: a zero-size anchor centres but
 * its children lose pointer events and fail auditLayout. `box-none` keeps the
 * slack click-through.
 */
export const VECTOR_TOOLBAR_ANCHOR_WIDTH = 420

/**
 * A PATCH: a multi-selection has no single style, so a stroke edit on three
 * paths leaves each one's fill, width and dash alone. "live" previews a
 * drag; "commit" records one undo entry.
 */
export type VectorStyleChange = (patch: Partial<VectorPathStyle>, phase: ChangePhase) => void

/** Style fields the bar and its panels can show a MIXED state for. */
export type VectorStyleField = "fill" | "fillRule" | "stroke" | "strokeWidth" | "strokeCap" | "strokeJoin" | "dash" | "startMarker" | "endMarker"

/**
 * Figma's model: a field that differs shows as mixed, nothing preselected, and
 * the first edit applies that value to all. The representative value is the
 * first path's, only for a control that must render SOME number (the width
 * slider).
 */
export interface VectorSelectionStyle {
    style: VectorPathStyle
    mixed: ReadonlySet<VectorStyleField>
}

export function resolveSelectionStyle(styles: readonly VectorPathStyle[]): VectorSelectionStyle {
    const first = styles[0] ?? { fill: "none", stroke: "none", strokeWidth: 1 }
    const mixed = new Set<VectorStyleField>()
    for (const s of styles) {
        if (!paintsEqual(s.fill, first.fill)) mixed.add("fill")
        if ((s.fillRule ?? "nonzero") !== (first.fillRule ?? "nonzero")) mixed.add("fillRule")
        if (!paintsEqual(s.stroke, first.stroke)) mixed.add("stroke")
        if (s.strokeWidth !== first.strokeWidth) mixed.add("strokeWidth")
        if ((s.strokeCap ?? "round") !== (first.strokeCap ?? "round")) mixed.add("strokeCap")
        if ((s.strokeJoin ?? "round") !== (first.strokeJoin ?? "round")) mixed.add("strokeJoin")
        if (dashKeyForPattern(s.strokeDasharray) !== dashKeyForPattern(first.strokeDasharray)) mixed.add("dash")
        if (s.startMarker !== first.startMarker) mixed.add("startMarker")
        if (s.endMarker !== first.endMarker) mixed.add("endMarker")
    }
    return { style: first, mixed }
}

const formatWidth = (v: number): string => (Number.isInteger(v) ? String(v) : v.toFixed(1))

/** Strip alpha / coerce "none" to a 6-digit hex the color picker can open on. */
function toSixHex(c: string): string {
    if (!c || c === "none") return "#ffffff"
    return c.length >= 7 ? c.slice(0, 7) : c
}

function sameHex(a: string, b: string): boolean {
    return a.toLowerCase() === b.toLowerCase()
}

function BarDivider() {
    const overlay = useOverlay()
    return <View style={{ width: 1, height: 20, backgroundColor: overlay.omniBorder }} />
}

/** 26px. `active` paints the accent, the app's selected-control look. */
function Chip({
    testID, active, disabled, onPress, children,
}: {
    testID: string
    active?: boolean
    disabled?: boolean
    onPress: () => void
    children: React.ReactNode
}) {
    const colors = useColors()
    const overlay = useOverlay()
    return (
        <Pressable
            testID={testID}
            onPress={() => { if (!disabled) onPress() }}
            style={({ hovered }) => ({
                width: CHIP_SIZE,
                height: CHIP_SIZE,
                borderRadius: 6,
                justifyContent: "center" as const,
                alignItems: "center" as const,
                opacity: disabled ? 0.35 : 1,
                backgroundColor: disabled
                    ? "transparent"
                    : active
                        ? colors.accentFill
                        : hovered
                            ? overlay.omniItemHover
                            : "transparent",
            })}
        >
            {children}
        </Pressable>
    )
}

/** Diagonal red strike used wherever a paint slot is "none". */
function NoneStrike({ size }: { size: number }) {
    return (
        // eslint-disable-next-line magerie/no-raw-hex-colors -- red "no color" strike is a fixed convention, not an error-state token
        <View style={{ position: "absolute", width: size * 1.4, height: 2, backgroundColor: "#ef4444", transform: [{ rotate: "-45deg" }] }} />
    )
}

/** Dash on a muted tile: the selection disagrees, so claim no colour. */
function MixedSwatch({ size, round }: { size: number; round: boolean }) {
    const overlay = useOverlay()
    return (
        <View style={{
            width: size,
            height: size,
            borderRadius: round ? size / 2 : 4,
            borderWidth: 1,
            borderColor: overlay.omniBorder,
            justifyContent: "center",
            alignItems: "center",
        }}>
            <View style={{ width: size * 0.5, height: 2, borderRadius: 1, backgroundColor: overlay.omniItemText }} />
        </View>
    )
}

/** Solid square = the fill slot. */
function FillSwatch({ paint, mixed, size = 18 }: { paint: VectorPaint; mixed?: boolean; size?: number }) {
    if (mixed) return <MixedSwatch size={size} round={false} />
    if (isGradientPaint(paint)) return <GradientChip paint={paint} size={size} round={false} />
    const color = paint
    const isNone = color === "none"
    return (
        <View style={{
            width: size,
            height: size,
            borderRadius: 4,
            backgroundColor: isNone ? "transparent" : toSixHex(color),
            borderWidth: 1,
            // eslint-disable-next-line magerie/no-raw-hex-colors -- neutral translucent-white outline around an arbitrary user color
            borderColor: "rgba(255,255,255,0.35)",
            justifyContent: "center",
            alignItems: "center",
        }}>
            {isNone && <NoneStrike size={size} />}
        </View>
    )
}

/** Ring = the stroke slot. Reads as "outline" next to the solid fill square. */
function StrokeSwatch({ paint, mixed, size = 18 }: { paint: VectorPaint; mixed?: boolean; size?: number }) {
    if (mixed) return <MixedSwatch size={size} round />
    // A ring has no room for a ramp: a gradient stroke shows the square chip
    // and the panel names the slot.
    if (isGradientPaint(paint)) return <GradientChip paint={paint} size={size} round />
    const color = paint
    const isNone = color === "none"
    return (
        <View style={{
            width: size,
            height: size,
            borderRadius: size / 2,
            borderWidth: isNone ? 1 : 4,
            // eslint-disable-next-line magerie/no-raw-hex-colors -- neutral translucent-white outline stands in for an absent stroke color
            borderColor: isNone ? "rgba(255,255,255,0.35)" : toSixHex(color),
            justifyContent: "center",
            alignItems: "center",
        }}>
            {isNone && <NoneStrike size={size} />}
        </View>
    )
}

export interface VectorStyleToolbarProps {
    selection: VectorSelectionStyle
    /** Drives the read-out and gates the single-path raster actions. */
    selectedCount: number
    /** Read-only facts for a SINGLE selected path; ignored when several are. */
    anchorCount: number
    closed: boolean
    /** Owned by the host overlay. */
    openPanel: VectorToolbarPanel
    onTogglePanel: (panel: Exclude<VectorToolbarPanel, null>) => void
    /** Rasterize the path's fill into the image node under it (same as Enter). */
    onBake: () => void
    /** "Use as mask" makes the member a mask on its parent group, so a
     *  top-level member (no group) can't. */
    canUseAsMask?: boolean
    onUseAsMask?: () => void
    /** False when Bake would no-op (no fill, or no image node under the path). */
    canBake: boolean
    /** A Frame member is selected: the Align chip shows (loose paths have no
     *  Frame to align in). */
    canAlign?: boolean
    /** The selected point's mirroring; the Point chip shows while one is. */
    pointMirroring?: HandleMirroring
    /** The bar's laid-out size, for the host's edge clamp (clampBarCenterX). */
    onLayout?: (e: LayoutEvent) => void
}

/** Inert default: `canUseAsMask` already gates the chip. */
const NOOP_USE_AS_MASK = () => {}

export const VectorStyleToolbar = React.memo(function VectorStyleToolbar({
    selection,
    selectedCount,
    anchorCount,
    closed,
    openPanel,
    onTogglePanel,
    onBake,
    canBake,
    canUseAsMask = false,
    onUseAsMask,
    canAlign = false,
    pointMirroring,
    onLayout,
}: VectorStyleToolbarProps) {
    const colors = useColors()
    const overlay = useOverlay()

    const { style, mixed } = selection
    const multi = selectedCount > 1
    // A mixed stroke means at least one path HAS a stroke, so keep the width
    // read-out slot; it renders as a dash rather than claiming a number.
    const hasStroke = mixed.has("stroke") || style.stroke !== "none"

    // The host centres this in a fixed-width `alignItems: "center"` box from
    // its own laid-out width; deriving `left` from a measured width would
    // render one frame off-centre. The width reported through onLayout feeds
    // only the edge clamp (clampBarCenterX), seeded by the last bar measured.
    return (
        <View
            testID="vector-style-toolbar"
            onLayout={onLayout}
            style={{
                flexDirection: "row",
                alignItems: "center",
                height: VECTOR_TOOLBAR_BAR_HEIGHT,
                paddingHorizontal: 6,
                gap: 4,
                backgroundColor: overlay.omniBackground,
                borderWidth: 1,
                borderColor: overlay.omniBorder,
                borderRadius: 10,
                boxShadow: overlay.omniShadow,
                pointerEvents: "auto",
            }}
            onPointerDown={(e: PointerEvent) => e.stopPropagation()}
        >
            {/* Fill + stroke paint slots. */}
            <Tooltip id="vector.fill">
                <Chip testID="vector-fmt-fill" active={openPanel === "fill"} onPress={() => onTogglePanel("fill")}>
                    <FillSwatch paint={style.fill} mixed={mixed.has("fill")} />
                </Chip>
            </Tooltip>
            <Tooltip id="vector.stroke">
                <Chip testID="vector-fmt-stroke" active={openPanel === "stroke"} onPress={() => onTogglePanel("stroke")}>
                    <StrokeSwatch paint={style.stroke} mixed={mixed.has("stroke")} />
                </Chip>
            </Tooltip>
            {/* Width read-out: an info, not a control. Editing lives in the
                stroke popover, which the swatch beside it already opens. */}
            {hasStroke && (
                <Text testID="vector-fmt-width-value" style={{ color: colors.text, fontSize: 12, minWidth: 16, marginHorizontal: 2 }}>
                    {mixed.has("strokeWidth") ? "–" : formatWidth(style.strokeWidth)}
                </Text>
            )}

            <BarDivider />

            {/* Align and distribute: Frame members only. */}
            {canAlign && (
                <>
                    <Tooltip id="vector.align">
                        <Chip testID="vector-fmt-align" active={openPanel === "align"} onPress={() => onTogglePanel("align")}>
                            <AlignGlyph kind="hcenter" color={openPanel === "align" ? "#ffffff" : overlay.omniItemText} />
                        </Chip>
                    </Tooltip>
                    <BarDivider />
                </>
            )}

            {pointMirroring && (
                <>
                    <Tooltip id="vector.point">
                        <Chip testID="vector-fmt-point" active={openPanel === "point"} onPress={() => onTogglePanel("point")}>
                            <PointGlyph color={openPanel === "point" ? "#ffffff" : overlay.omniItemText} />
                        </Chip>
                    </Tooltip>
                    <BarDivider />
                </>
            )}

            {/* Raster actions on the path. */}
            {/* Stamp and Bake rasterize ONE contour into ONE node; there is no
                sensible multi-selection meaning, so they go inert rather than
                picking a path for the user. */}
            <Tooltip id={multi ? "vector.stamp.multi" : "vector.stamp"}>
                <Chip
                    testID="vector-fmt-stamp"
                    disabled={multi}
                    active={openPanel === "stamp"}
                    onPress={() => onTogglePanel("stamp")}
                >
                    <Icon name="ui-brush" size={15} color={openPanel === "stamp" ? "#ffffff" : overlay.omniItemText} />
                </Chip>
            </Tooltip>
            <Tooltip id={multi ? "vector.bake.multi" : canBake ? "vector.bake" : "vector.bake.disabled"}>
                <Chip testID="vector-fmt-bake" disabled={multi || !canBake} onPress={onBake}>
                    <Icon name="ui-image" size={15} color={overlay.omniItemText} />
                </Chip>
            </Tooltip>
            <Tooltip id={multi ? "vector.mask.multi" : canUseAsMask ? "vector.mask" : "vector.mask.disabled"}>
                <Chip testID="vector-fmt-mask" disabled={multi || !canUseAsMask} onPress={onUseAsMask ?? NOOP_USE_AS_MASK}>
                    <Icon name="ui-contrast" size={15} color={overlay.omniItemText} />
                </Chip>
            </Tooltip>

            <BarDivider />

            <Text
                testID="vector-fmt-info"
                style={{ color: colors.textSecondary, fontSize: 12, paddingHorizontal: 2 }}
            >
                {multi ? `${selectedCount} shapes` : `${anchorCount} pts · ${closed ? "closed" : "open"}`}
            </Text>
        </View>
    )
})

export interface VectorStylePopoverProps {
    /** Bar center x, PRE-SCALED world space (the bar anchor's own space). */
    anchorCenterX: number
    /** Bar TOP edge y, PRE-SCALED world space. */
    anchorTop: number
    /** Live pan offset. Used ONLY to reason about screen position for the edge
     *  clamp - the panel follows pan through `sharedTransform`, not through
     *  these, so a pan that skips React does not strand it. */
    panX: number
    panY: number
    /** Translate-only shared transform (the same one the bar rides). */
    sharedTransform: { translateX: number; translateY: number }
    /**
     * Selects the starting height before the panel lays out (it grows upward,
     * and measure-then-place showed as a snap) and keys the measured-height
     * cache. MUST also be the React `key` at the call site: height state is per
     * variant, so switching variants is a remount.
     */
    variant: VectorPanelVariant
    testID?: string
    children: React.ReactNode
}

/** The board's on-screen size, which the bar and its panels stay inside;
 *  zero before it lays out. */
function boardScreenSize(): { width: number; height: number } {
    const el = magerie.findElementByTestId?.("node-graph") as
        { getScreenRect?: () => { width: number; height: number } } | undefined
    return el?.getScreenRect?.() ?? { width: 0, height: 0 }
}

/**
 * Where the style bar centres so it stays on the board: `anchorCenterX` (the
 * selection's centre, in the bar transform's space) moved in as little as
 * keeps a `barWidth`-wide bar inside the board's edge margins. As the panel
 * does, it reasons in screen space and converts back; 0 width leaves it be.
 */
export function clampBarCenterX(anchorCenterX: number, panX: number, barWidth: number): number {
    const board = boardScreenSize()
    if (board.width <= 0 || barWidth <= 0) return anchorCenterX
    const half = barWidth / 2
    const min = POPOVER_EDGE_MARGIN + half
    const max = board.width - POPOVER_EDGE_MARGIN - half
    const screen = anchorCenterX + panX
    const placed = max >= min ? Math.max(min, Math.min(screen, max)) : min
    return placed - panX
}

/**
 * Horizontal is arithmetic (every panel is PANEL_WIDTH). Vertical: always
 * above the bar, never flipped below it, at most VECTOR_PANEL_MAX_HEIGHT tall
 * and scrolled past it, whatever room the window leaves (upward, no flip). It
 * is placed by `top` from the shown height, never `bottom`: switching an
 * absolute box between the two re-lays out the subtree with a collapsed
 * content height (281px came back as 20px, controls outside the hit region).
 *
 * The panel rides the bar's translate-only sharedTransform: pan does not
 * re-render NodeGraph, so a position read from the pan at render would stay
 * put. The clamp reasons in screen space and converts back.
 */
export function VectorStylePopover({ anchorCenterX, anchorTop, panX, panY, sharedTransform, variant, testID, children }: VectorStylePopoverProps) {
    const [height, setHeight] = useState(
        () => measuredPanelHeights.get(variant) ?? VECTOR_PANEL_HEIGHTS[variant],
    )

    const handleLayout = useCallback((e: LayoutEvent) => {
        if (e.height <= 0) return
        measuredPanelHeights.set(variant, e.height)
        setHeight(prev => (Math.abs(prev - e.height) < 0.5 ? prev : e.height))
    }, [variant])

    const capped = height > VECTOR_PANEL_MAX_HEIGHT
    const shown = capped ? VECTOR_PANEL_MAX_HEIGHT : height
    const [scrollY, setScrollY] = useState(0)
    const maxScroll = Math.max(0, height - VECTOR_PANEL_MAX_HEIGHT)
    const handleScroll = useCallback((e: ScrollEvent) => {
        // Natural direction, as ScrollView.
        setScrollY(y => Math.max(0, Math.min(y - e.deltaY, maxScroll)))
        return true
    }, [maxScroll])

    const container = boardScreenSize()

    // Reason in SCREEN space (that is where the edges are), then convert back
    // to the transform's space by removing the pan the transform re-adds.
    const screenCenterX = anchorCenterX + panX
    const screenBarTop = anchorTop + panY

    let screenLeft = screenCenterX - PANEL_WIDTH / 2
    if (container.width > 0) {
        const max = container.width - POPOVER_EDGE_MARGIN - PANEL_WIDTH
        screenLeft = max >= POPOVER_EDGE_MARGIN
            ? Math.max(POPOVER_EDGE_MARGIN, Math.min(screenLeft, max))
            : POPOVER_EDGE_MARGIN
    }

    const screenTop = screenBarTop - VECTOR_TOOLBAR_POPOVER_GAP - shown

    return (
        <View
            testID={testID}
            style={{
                position: "absolute",
                left: screenLeft - panX,
                top: screenTop - panY,
                pointerEvents: "box-none",
            }}
            sharedTransform={sharedTransform}
        >
            <View
                testID={testID ? `${testID}-viewport` : undefined}
                onScroll={capped ? handleScroll : undefined}
                style={{ height: capped ? shown : undefined, overflow: capped ? "hidden" : "visible", pointerEvents: "box-none" }}
            >
                <View
                    onLayout={handleLayout}
                    style={{ pointerEvents: "box-none", transform: capped && scrollY ? [{ translateY: -Math.min(scrollY, maxScroll) }] : undefined }}
                >
                    {children}
                </View>
            </View>
        </View>
    )
}

type AlignGlyphKind = AlignMode | "distribute-h" | "distribute-v" | "tidy"

const ALIGN_GLYPH_SIZE = 14

// Figma's glyphs on a 14 px grid: a 1 px edge line and two bars, all filled
// rects on whole pixels (the centre lines sit on the half pixel, whole on a
// 2x display) so nothing antialiases soft.
const ALIGN_GLYPH_RECTS: Record<AlignGlyphKind, Array<[number, number, number, number]>> = {
    left: [[1, 1, 1, 12], [3, 3, 8, 3], [3, 8, 5, 3]],
    hcenter: [[6.5, 1, 1, 12], [2, 3, 10, 3], [4, 8, 6, 3]],
    right: [[12, 1, 1, 12], [3, 3, 8, 3], [6, 8, 5, 3]],
    top: [[1, 1, 12, 1], [3, 3, 3, 8], [8, 3, 3, 5]],
    vcenter: [[1, 6.5, 12, 1], [3, 2, 3, 10], [8, 4, 3, 6]],
    bottom: [[1, 12, 12, 1], [3, 3, 3, 8], [8, 6, 3, 5]],
    "distribute-h": [[1, 1, 1, 12], [12, 1, 1, 12], [5, 3, 4, 8]],
    "distribute-v": [[1, 1, 12, 1], [1, 12, 12, 1], [3, 5, 8, 4]],
    tidy: [[2, 2, 4, 4], [8, 2, 4, 4], [2, 8, 4, 4], [8, 8, 4, 4]],
}

function AlignGlyph({ kind, color }: { kind: AlignGlyphKind; color: string }) {
    const d = ALIGN_GLYPH_RECTS[kind].map(([x, y, w, h]) => `M ${x} ${y} H ${x + w} V ${y + h} H ${x} Z`).join(" ")
    return (
        <View style={{ width: ALIGN_GLYPH_SIZE, height: ALIGN_GLYPH_SIZE }}>
            <Path d={d} style={{ position: "absolute", left: 0, top: 0, right: 0, bottom: 0, fill: color, stroke: "none", strokeWidth: 0 }} />
        </View>
    )
}

const ALIGN_BUTTONS: AlignMode[] = ["left", "hcenter", "right", "top", "vcenter", "bottom"]
const DISTRIBUTE_BUTTONS: Array<{ id: "distribute-h" | "distribute-v"; axis: DistributeAxis }> = [
    { id: "distribute-h", axis: "horizontal" },
    { id: "distribute-v", axis: "vertical" },
]

export interface VectorAlignPanelProps {
    onAlign: (mode: AlignMode) => void
    onDistribute: (axis: DistributeAxis) => void
    onTidy?: () => void
}

/** Figma's order: the six aligns, then a row of the two distributes and
 *  Tidy up under the first three. Stays open across presses, so several
 *  aligns run without reopening it. */
export function VectorAlignPanel({ onAlign, onDistribute, onTidy }: VectorAlignPanelProps) {
    const overlay = useOverlay()
    return (
        <PanelBox testID="vector-align-panel">
            <View style={{ flexDirection: "row" }}>
                {ALIGN_BUTTONS.map(mode => (
                    <Tooltip key={mode} id={`vector.align.${mode}`}>
                        <Chip testID={`vector-align-${mode}`} onPress={() => onAlign(mode)}>
                            <AlignGlyph kind={mode} color={overlay.omniItemText} />
                        </Chip>
                    </Tooltip>
                ))}
            </View>
            <View style={{ flexDirection: "row" }}>
                {DISTRIBUTE_BUTTONS.map(({ id, axis }) => (
                    <Tooltip key={id} id={`vector.align.${id}`}>
                        <Chip testID={`vector-align-${id}`} onPress={() => onDistribute(axis)}>
                            <AlignGlyph kind={id} color={overlay.omniItemText} />
                        </Chip>
                    </Tooltip>
                ))}
                {onTidy && (
                    <Tooltip id="vector.align.tidy">
                        <Chip testID="vector-align-tidy" onPress={onTidy}>
                            <AlignGlyph kind="tidy" color={overlay.omniItemText} />
                        </Chip>
                    </Tooltip>
                )}
            </View>
        </PanelBox>
    )
}

/** A point and its two handles. */
function PointGlyph({ color }: { color: string }) {
    const dot = { position: "absolute" as const, top: 6.5, width: 3, height: 3, borderRadius: 1.5, backgroundColor: color }
    const arm = { position: "absolute" as const, top: 7.5, width: 3, height: 1, backgroundColor: color }
    return (
        <View style={{ width: 16, height: 16 }}>
            <View style={{ ...dot, left: 0 }} />
            <View style={{ ...arm, left: 2 }} />
            <View style={{ position: "absolute", left: 5, top: 5, width: 6, height: 6, borderWidth: 1, borderColor: color }} />
            <View style={{ ...arm, left: 11 }} />
            <View style={{ ...dot, left: 13 }} />
        </View>
    )
}

const MIRRORING_OPTIONS = [
    { value: "none", label: "None" },
    { value: "angle", label: "Angle" },
    { value: "angleLength", label: "Angle + length", flex: 2 },
] as const

/** Figma's handle mirroring for the selected point. */
export function VectorPointPanel({ mirroring, onMirroring }: { mirroring: HandleMirroring; onMirroring: (mode: HandleMirroring) => void }) {
    return (
        <PanelBox testID="vector-point-panel">
            <Segmented field="mirror" label="Mirroring" value={mirroring} options={MIRRORING_OPTIONS} onChange={v => onMirroring(v as HandleMirroring)} />
        </PanelBox>
    )
}

function PanelBox({ testID, children }: { testID: string; children: React.ReactNode }) {
    const overlay = useOverlay()
    // In the inspector right of the Frame: flat, on that panel's ground.
    const inline = React.useContext(InlineStylePanelContext)
    return (
        <View
            testID={testID}
            onPointerDown={(e: PointerEvent) => e.stopPropagation()}
            style={inline ? { width: PANEL_CONTENT_WIDTH, gap: 10, pointerEvents: "auto" } : {
                width: PANEL_WIDTH,
                padding: PANEL_PADDING,
                gap: 10,
                backgroundColor: overlay.omniBackground,
                borderWidth: 1,
                borderColor: overlay.omniBorder,
                borderRadius: 10,
                backdropBlur: overlay.omniBackdropBlur,
                boxShadow: overlay.omniShadow,
                pointerEvents: "auto",
            }}
        >
            {children}
        </View>
    )
}

function SwatchCell({
    testID, selected, onPress, children,
}: {
    testID: string
    selected: boolean
    onPress: () => void
    children: React.ReactNode
}) {
    const overlay = useOverlay()
    const colors = useColors()
    return (
        <Pressable
            testID={testID}
            onPress={onPress}
            style={({ hovered }) => ({
                width: 30,
                height: 30,
                borderRadius: 8,
                justifyContent: "center" as const,
                alignItems: "center" as const,
                backgroundColor: hovered && !selected ? overlay.omniItemHover : "transparent",
            })}
        >
            <View style={{
                width: 27, height: 27, borderRadius: 7,
                justifyContent: "center", alignItems: "center",
                backgroundColor: selected ? colors.accent : "transparent",
            }}>
                {children}
            </View>
        </Pressable>
    )
}

/** none + quick-pick swatches + a custom picker, for one paint slot. */
function ColorRow({
    slot, value, mixed, swatches, onChange,
}: {
    slot: "fill" | "stroke"
    value: string
    /** Selection disagrees on this slot: nothing is preselected, and the first
     *  pick applies to everything. */
    mixed?: boolean
    swatches: readonly string[]
    onChange: (value: string, phase: ChangePhase) => void
}) {
    const overlay = useOverlay()
    const appOverlay = useAppOverlay()
    const appOverlayRef = useRef(appOverlay)
    appOverlayRef.current = appOverlay
    const ownsOverlayRef = useRef(false)
    const valueRef = useRef(value)
    valueRef.current = value
    const onChangeRef = useRef(onChange)
    onChangeRef.current = onChange

    const isNone = value === "none" && !mixed
    const customTestId = `vector-${slot}-custom`

    const closeOverlay = useCallback(() => {
        if (!ownsOverlayRef.current) return
        ownsOverlayRef.current = false
        appOverlayRef.current?.setOverlay(null)
    }, [])

    // Clear the picker if this row unmounts while it's open (panel closed,
    // selection cleared) - otherwise it strands on top of the board.
    useEffect(() => closeOverlay, [closeOverlay])

    const openPicker = useCallback(() => {
        if (!appOverlayRef.current) return
        const el = magerie.findElementByTestId(customTestId) as
            { getScreenRect?: () => { x: number; y: number; width: number; height: number } } | undefined
        const rect = el?.getScreenRect?.() ?? { x: 0, y: 0, width: 0, height: 0 }
        const { left, top } = computeColorPickerPosition(rect, "app-root")
        ownsOverlayRef.current = true
        appOverlayRef.current.setOverlay(
            <React.Fragment>
                <View
                    testID={`vector-${slot}-picker-backdrop`}
                    style={{ position: "absolute", left: -9999, top: -9999, width: 99999, height: 99999 }}
                    onPointerDown={(e: PointerEvent) => { e.stopPropagation(); closeOverlay() }}
                />
                <ColorPickerPopover left={left} top={top}>
                    <ColorPickerPanel
                        testID={`vector-${slot}-picker`}
                        color={toSixHex(valueRef.current)}
                        onChange={(hex) => onChangeRef.current(hex, "live")}
                        onChangeEnd={(hex) => onChangeRef.current(hex, "commit")}
                        onClose={closeOverlay}
                    />
                </ColorPickerPopover>
            </React.Fragment>,
        )
    }, [closeOverlay, customTestId, slot])

    return (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 1, flexWrap: "wrap" }}>
            <SwatchCell testID={`vector-${slot}-none`} selected={isNone} onPress={() => onChangeRef.current("none", "commit")}>
                <View style={{
                    width: 21, height: 21, borderRadius: 5,
                    // eslint-disable-next-line magerie/no-raw-hex-colors -- neutral translucent-white outline around a color swatch, theme-independent
                    borderWidth: 1, borderColor: "rgba(255,255,255,0.4)",
                    justifyContent: "center", alignItems: "center",
                }}>
                    <NoneStrike size={21} />
                </View>
            </SwatchCell>
            {swatches.map(c => (
                <SwatchCell
                    key={c}
                    testID={`vector-${slot}-swatch-${c}`}
                    selected={!mixed && !isNone && sameHex(value, c)}
                    onPress={() => onChangeRef.current(c, "commit")}
                >
                    {/* eslint-disable-next-line magerie/no-raw-hex-colors -- neutral translucent-white outline around an arbitrary user swatch color */}
                    <View style={{ width: 21, height: 21, borderRadius: 5, backgroundColor: c, borderWidth: 1, borderColor: "rgba(255,255,255,0.25)" }} />
                </SwatchCell>
            ))}
            <SwatchCell testID={customTestId} selected={false} onPress={openPicker}>
                <View style={{
                    width: 21, height: 21, borderRadius: 5,
                    backgroundColor: overlay.omniItemHover,
                    borderWidth: 1, borderColor: overlay.omniBorder,
                    justifyContent: "center", alignItems: "center",
                }}>
                    {/* `ui-color-picker` is NOT a registered glyph (the old
                        Inspector asked for it and silently drew nothing).
                        `ui-palette` is the real "open the full picker" icon. */}
                    <Icon name="ui-palette" size={13} color={overlay.omniItemText} />
                </View>
            </SwatchCell>
        </View>
    )
}

/**
 * Last MEASURED height per variant, seeded from VECTOR_PANEL_HEIGHTS. Those
 * are CoreText numbers and DirectWrite renders taller,
 * so the first open per session uses the seed and
 * every later one is exact, with no per-platform constants.
 */
const measuredPanelHeights = new Map<string, number>()

export function _resetPanelHeightCacheForTests(): void {
    measuredPanelHeights.clear()
}

export type VectorPanelVariant = keyof typeof VECTOR_PANEL_HEIGHTS

/** The seed, not the source of truth. Fill/stroke grow when a paint slot is
 *  set, so both states are declared; vector-toolbar.test.tsx checks them on
 *  the reference platform. */
/** The most a style panel shows before it scrolls: Stroke with a gradient
 *  paint, its tallest (499). */
export const VECTOR_PANEL_MAX_HEIGHT = 500

export const VECTOR_PANEL_HEIGHTS = {
    fill: 62,
    fillWithRule: 146,
    fillGradient: 280,
    stroke: 62,
    strokeWithPaint: 365,
    strokeGradient: 499,
    stamp: 230,
    align: 82,
    point: 58,
} as const

/**
 * Kind conversion goes through `paintOfKind` PER PATH: two differently
 * coloured paths turned Linear become two different gradients. A MIXED slot
 * has no gradient to edit, so the stop editor waits for a kind pick.
 */
function PaintSlot({ slot, style, mixed, swatches, onChange }: {
    slot: "fill" | "stroke"
    style: VectorPathStyle
    mixed: boolean
    swatches: readonly string[]
    onChange: (paint: VectorPaint, phase: ChangePhase) => void
}) {
    const paint = slot === "fill" ? style.fill : style.stroke
    const label = slot === "fill" ? "Fill" : "Stroke"
    // When set, the kind row is the slot's header and carries the label. An
    // unset slot keeps the plain label and swatches.
    const showKind = paint !== "none" || mixed
    const gradient = isGradientPaint(paint) && !mixed
    return (
        <>
            {showKind && (
                <VectorPaintKindRow
                    slot={slot}
                    label={label}
                    value={paint}
                    mixed={mixed}
                    onChange={k => onChange(paintOfKind(paint, k), "commit")}
                />
            )}
            {gradient ? (
                <VectorGradientFields slot={slot} paint={paint} onChange={onChange} />
            ) : showKind ? (
                <ColorRow slot={slot} value={paintToSolid(paint)} mixed={mixed} swatches={swatches} onChange={onChange} />
            ) : (
                <View>
                    <FieldLabel>{label}</FieldLabel>
                    <ColorRow slot={slot} value={paintToSolid(paint)} mixed={mixed} swatches={swatches} onChange={onChange} />
                </View>
            )}
        </>
    )
}

export function VectorFillPanel({ selection, onChange }: { selection: VectorSelectionStyle; onChange: VectorStyleChange }) {
    const { style, mixed } = selection
    // Show the fill-rule row when ANY selected path has a fill; a mixed fill
    // means at least one does.
    const hasFill = mixed.has("fill") || style.fill !== "none"
    return (
        <PanelBox testID="vector-fill-panel">
            <PaintSlot
                slot="fill"
                style={style}
                mixed={mixed.has("fill")}
                swatches={VECTOR_FILL_COLORS}
                onChange={(v, phase) => onChange({ fill: v }, phase)}
            />
            {hasFill && (
                <Segmented
                    field="fillRule"
                    label="Fill rule"
                    value={style.fillRule ?? "nonzero"}
                    mixed={mixed.has("fillRule")}
                    options={VECTOR_FILL_RULE_OPTIONS}
                    onChange={v => onChange({ fillRule: v as VectorPathStyle["fillRule"] }, "commit")}
                />
            )}
        </PanelBox>
    )
}

export function VectorStrokePanel({ selection, onChange }: { selection: VectorSelectionStyle; onChange: VectorStyleChange }) {
    const colors = useColors()
    const overlay = useOverlay()
    const components = useComponents()
    const { style, mixed } = selection
    const hasStroke = mixed.has("stroke") || style.stroke !== "none"
    return (
        <PanelBox testID="vector-stroke-panel">
            <PaintSlot
                slot="stroke"
                style={style}
                mixed={mixed.has("stroke")}
                swatches={VECTOR_STROKE_COLORS}
                onChange={(v, phase) => onChange({ stroke: v }, phase)}
            />
            {hasStroke && (
                <>
                    <View>
                        <FieldLabel>{mixed.has("strokeWidth") ? "Width (mixed)" : "Width"}</FieldLabel>
                        <Slider
                            testID="vector-strokeWidth-slider"
                            value={style.strokeWidth}
                            min={0.5}
                            max={64}
                            step={0.5}
                            height={25}
                            formatValue={(v) => formatWidth(typeof v === "number" ? v : v[0])}
                            onChange={(v) => onChange({ strokeWidth: typeof v === "number" ? v : v[0] }, "live")}
                            onChangeEnd={(v) => onChange({ strokeWidth: typeof v === "number" ? v : v[0] }, "commit")}
                            trackColor={components.slider.track}
                            fillColor={components.slider.fill}
                            textColor={components.slider.text}
                        />
                        <View style={{ flexDirection: "row", gap: 4, marginTop: 4 }}>
                            {VECTOR_STROKE_WIDTHS.map(p => {
                                const active = !mixed.has("strokeWidth") && style.strokeWidth === p
                                return (
                                    <Pressable
                                        key={p}
                                        testID={`vector-strokeWidth-preset-${p}`}
                                        onPress={() => onChange({ strokeWidth: p }, "commit")}
                                        style={({ hovered }) => ({
                                            flex: 1,
                                            height: 24,
                                            borderRadius: 6,
                                            justifyContent: "center" as const,
                                            alignItems: "center" as const,
                                            borderWidth: 1,
                                            // Border matches the fill: a light
                                            // accent outline around the darker
                                            // fill reads as a stray halo.
                                            borderColor: active ? colors.accentFill : overlay.omniBorder,
                                            backgroundColor: active ? colors.accentFill : hovered ? overlay.omniItemHover : "transparent",
                                        })}
                                    >
                                        <Text style={{
                                            // White (not textInverse) on the blue accent - matches Segmented.
                                            color: active ? "#ffffff" : overlay.omniItemText,
                                            fontSize: 11,
                                            fontWeight: active ? 600 : 400,
                                        }}>{formatWidth(p)}</Text>
                                    </Pressable>
                                )
                            })}
                        </View>
                    </View>
                    <Segmented
                        field="strokeCap"
                        label="Cap"
                        value={style.strokeCap ?? "round"}
                        mixed={mixed.has("strokeCap")}
                        options={VECTOR_CAP_OPTIONS}
                        onChange={v => onChange({ strokeCap: v as VectorPathStyle["strokeCap"] }, "commit")}
                    />
                    <Segmented
                        field="strokeJoin"
                        label="Join"
                        value={style.strokeJoin ?? "round"}
                        mixed={mixed.has("strokeJoin")}
                        options={VECTOR_JOIN_OPTIONS}
                        onChange={v => onChange({ strokeJoin: v as VectorPathStyle["strokeJoin"] }, "commit")}
                    />
                    <Segmented
                        field="dash"
                        label="Dash"
                        value={dashKeyForPattern(style.strokeDasharray)}
                        mixed={mixed.has("dash")}
                        options={VECTOR_DASH_PRESETS.map(p => ({ value: p.value, label: p.label }))}
                        onChange={v => {
                            const pattern = dashPatternForKey(v)
                            // Explicit undefined: spreading the patch must CLEAR
                            // a dash, not leave the previous pattern in place.
                            onChange({ strokeDasharray: pattern.length ? pattern : undefined }, "commit")
                        }}
                    />
                    <View>
                        <FieldLabel>{mixed.has("startMarker") || mixed.has("endMarker") ? "Line ends (mixed)" : "Line ends"}</FieldLabel>
                        <View style={{ flexDirection: "row", gap: 8 }}>
                            {/* Explicit undefined clears a head, as for the dash. */}
                            <LineEndGroup end="start" value={style.startMarker} mixed={mixed.has("startMarker")} onChange={v => onChange({ startMarker: v }, "commit")} />
                            <LineEndGroup end="end" value={style.endMarker} mixed={mixed.has("endMarker")} onChange={v => onChange({ endMarker: v }, "commit")} />
                        </View>
                    </View>
                </>
            )}
        </PanelBox>
    )
}

/** A line-end option drawn as itself: a short line and its head, pointing at
 *  the end it decorates. Laid out pointing right in a 22x12 box, mirrored for
 *  the start. */
function LineEndGlyph({ kind, atStart, color }: { kind: VectorMarker | "none"; atStart: boolean; color: string }) {
    const x = (v: number) => (atStart ? 22 - v : v)
    const d = (pts: Array<[string, ...number[]]>) => pts.map(([cmd, ...n]) => cmd + " " + n.map((v, i) => (i % 2 === 0 ? x(v) : v)).join(" ")).join(" ")
    const lineEnd = kind === "none" ? 19 : kind === "arrow" ? 18 : kind === "triangle" ? 13 : 14
    const r = 2.75, k = 1.519
    const head = kind === "arrow" ? d([["M", 14, 2.5], ["L", 18.5, 6], ["L", 14, 9.5]])
        : kind === "triangle" ? d([["M", 19, 6], ["L", 12, 2], ["L", 12, 10], ["Z"]])
            : kind === "dot" ? d([
                ["M", 16.5 + r, 6], ["C", 16.5 + r, 6 + k, 16.5 + k, 6 + r, 16.5, 6 + r], ["C", 16.5 - k, 6 + r, 16.5 - r, 6 + k, 16.5 - r, 6],
                ["C", 16.5 - r, 6 - k, 16.5 - k, 6 - r, 16.5, 6 - r], ["C", 16.5 + k, 6 - r, 16.5 + r, 6 - k, 16.5 + r, 6], ["Z"],
            ])
                : undefined
    const box = { position: "absolute" as const, left: 0, top: 0, right: 0, bottom: 0 }
    return (
        <View style={{ width: 22, height: 12 }}>
            <Path d={d([["M", 3, 6], ["L", lineEnd, 6]])} style={{ ...box, fill: "none", stroke: color, strokeWidth: 1.5, strokeCap: "round" }} />
            {head && (
                <Path d={head} style={kind === "arrow"
                    ? { ...box, fill: "none", stroke: color, strokeWidth: 1.5, strokeCap: "round", strokeJoin: "round" }
                    : { ...box, fill: color, stroke: "none", strokeWidth: 0 }} />
            )}
        </View>
    )
}

/** One end's head picker: the Segmented look, with each option drawn. */
function LineEndGroup({ end, value, mixed, onChange }: {
    end: "start" | "end"
    value: VectorMarker | undefined
    mixed: boolean
    onChange: (value: VectorMarker | undefined) => void
}) {
    const colors = useColors()
    const overlay = useOverlay()
    const field = end === "start" ? "startMarker" : "endMarker"
    return (
        <View style={{ flex: 1, flexDirection: "row", borderRadius: 6, backgroundColor: colors.surface, overflow: "hidden" }}>
            {VECTOR_MARKER_OPTIONS.map(opt => {
                const active = !mixed && opt.value === (value ?? "none")
                return (
                    <Tooltip key={opt.value} id={`vector.${field}.${opt.value}`} style={{ flex: 1 }}>
                        <Pressable
                            testID={`vector-${field}-${opt.value}`}
                            onPress={() => onChange(opt.value === "none" ? undefined : opt.value)}
                            style={({ hovered }) => ({
                                height: 26,
                                justifyContent: "center" as const,
                                alignItems: "center" as const,
                                backgroundColor: active ? colors.accentFill : hovered ? overlay.omniItemHover : "transparent",
                            })}
                        >
                            {/* White, not textInverse, on the accent, as Segmented. */}
                            <LineEndGlyph kind={opt.value} atStart={end === "start"} color={active ? "#ffffff" : colors.textSecondary} />
                        </Pressable>
                    </Tooltip>
                )
            })}
        </View>
    )
}

export interface VectorStampPanelProps {
    /** The host owns the curve editor and the brush machinery behind it, so the
     *  toolbar needs no paint-stack dependency. */
    renderPressureCurve: () => React.ReactNode
    /** Label of the resolved target image node, or null when none is under the
     *  path (the button is disabled and says why). */
    targetLabel: string | null
    onStamp: () => void
}

export function VectorStampPanel({ renderPressureCurve, targetLabel, onStamp }: VectorStampPanelProps) {
    const colors = useColors()
    const overlay = useOverlay()
    const canStamp = targetLabel !== null
    return (
        <PanelBox testID="vector-stamp-panel">
            {renderPressureCurve()}
            <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                <FieldLabel>Target</FieldLabel>
                <Text testID="vector-stamp-target" style={{ color: overlay.omniItemText, fontSize: 12 }}>
                    {targetLabel ?? "None"}
                </Text>
            </View>
            <View style={{ flexDirection: "row" }}>
                <Button
                    testID="vector-stamp-button"
                    label="Stamp Stroke"
                    intent="primary"
                    fullWidth
                    disabled={!canStamp}
                    onPress={onStamp}
                />
            </View>
            {!canStamp && (
                <Text testID="vector-stamp-hint" style={{ color: colors.textSecondary, fontSize: 11 }}>
                    No image node under path
                </Text>
            )}
        </PanelBox>
    )
}
