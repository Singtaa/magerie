// ShapeToolbar — left-rail sides / points / depth for the Polygon and Star tools.
//
// Mounted by App in the same slot as PenLaserToolbar (top-left, below the
// title bar) while polygon or star is the active tool. Each cell draws the
// shape it picks, so the column reads without labels.
//
// Polygon shows a column of side counts; Star shows point counts, then a
// divider, then depths (inner radius over outer) drawn at the current count.
// Under the counts, one number field takes any count from 3 to 60 (a 7, a
// 12): the shared NumberControl, so typed math works there as in every
// number field.

import React from "react"
import { View, Pressable, GlassPill, Path } from "../components"
import { useColors, useOverlay, useSizing } from "../theme"
import { NumberControl } from "../node-graph"
import { polygonAnchors, starAnchors, vectorPathToSvgPath, SHAPE_COUNT_MIN, SHAPE_COUNT_MAX, type ShapeOptions } from "../vector"
import type { VectorAnchor } from "../graph-model"

/** Polygon sides on offer. */
const POLYGON_SIDES: readonly number[] = [3, 4, 5, 6, 8]
/** Star points on offer. */
const STAR_POINTS: readonly number[] = [4, 5, 6, 8]
/** Star depths on offer: inner radius over outer. 0.382 is the regular
 *  five-point star. */
const STAR_DEPTHS: readonly number[] = [0.25, 0.382, 0.55, 0.75]

const TOOLBAR_WIDTH = 58
const CELL = 44
const GLYPH = 24

/** Whole, and 3 to 60; NaN keeps nothing. */
const countOf = (v: number): number | null =>
    Number.isFinite(v) ? Math.max(SHAPE_COUNT_MIN, Math.min(SHAPE_COUNT_MAX, Math.round(v))) : null

const glyphD = (anchors: VectorAnchor[]): string =>
    vectorPathToSvgPath({ id: "glyph", anchors, closed: true, style: { fill: "none", stroke: "none", strokeWidth: 0 } })

export interface ShapeToolbarProps {
    variant: "polygon" | "star"
    options: Required<ShapeOptions>
    onChange: (patch: Partial<ShapeOptions>) => void
    /** Overrides the title bar height that offsets the rail's top. */
    titlebarHeight?: number
}

export function ShapeToolbar({ variant, options, onChange, titlebarHeight: titlebarHeightProp }: ShapeToolbarProps) {
    const colors = useColors()
    const overlay = useOverlay()
    const sizing = useSizing()
    const titlebarHeight = titlebarHeightProp ?? sizing.titlebarHeight

    const cell = (testID: string, selected: boolean, d: string, onPress: () => void) => (
        <Pressable
            key={testID}
            testID={testID}
            onPress={onPress}
            style={({ hovered }) => ({
                width: CELL,
                height: CELL,
                borderRadius: 10,
                justifyContent: "center" as const,
                alignItems: "center" as const,
                backgroundColor: selected ? colors.accent : hovered ? overlay.omniItemHover : "transparent",
            })}
        >
            <Path
                d={d}
                style={{
                    width: GLYPH,
                    height: GLYPH,
                    fill: "none",
                    stroke: colors.text,
                    strokeWidth: 1.5,
                    strokeJoin: "round",
                }}
            />
        </Pressable>
    )

    // Any count: drag the bar or type (math too). No min/max on the control,
    // which would make it a slider row too wide for the rail; clamped here.
    const countField = (key: "sides" | "points") => (
        <View key={`count-${key}`} style={{ width: CELL }}>
            <NumberControl
                label="#"
                value={options[key]}
                step={1}
                inRow
                formatValue={v => String(Math.round(v))}
                valueTestID={`shape-toolbar-${key}-value`}
                tooltip={{
                    title: key === "sides" ? "Sides" : "Points",
                    description: `Any count from ${SHAPE_COUNT_MIN} to ${SHAPE_COUNT_MAX}. Drag, or type it; math works ("4+3").`,
                }}
                onChange={v => {
                    const n = countOf(v)
                    if (n !== null && n !== options[key]) onChange(key === "sides" ? { sides: n } : { points: n })
                }}
            />
        </View>
    )

    return (
        <View
            testID="shape-toolbar-container"
            style={{
                position: "absolute",
                top: titlebarHeight + 8,
                left: 8,
                pointerEvents: "box-none",
            }}
        >
            <GlassPill
                testID="shape-toolbar"
                boxShadow={overlay.omniShadow}
                style={{
                    width: TOOLBAR_WIDTH,
                    padding: 7,
                    gap: 5,
                    alignItems: "center",
                }}
            >
                {variant === "polygon"
                    ? POLYGON_SIDES.map(n => cell(
                        `shape-toolbar-sides-${n}`,
                        options.sides === n,
                        glyphD(polygonAnchors(2, 2, GLYPH - 4, GLYPH - 4, n)),
                        () => onChange({ sides: n }),
                    )).concat(countField("sides"))
                    : (
                        <>
                            {STAR_POINTS.map(n => cell(
                                `shape-toolbar-points-${n}`,
                                options.points === n,
                                glyphD(starAnchors(2, 2, GLYPH - 4, GLYPH - 4, n, options.innerRatio)),
                                () => onChange({ points: n }),
                            ))}
                            {countField("points")}
                            <View
                                testID="shape-toolbar-divider"
                                style={{
                                    width: CELL - 8,
                                    height: 1,
                                    backgroundColor: overlay.omniBorder,
                                    marginVertical: 2,
                                }}
                            />
                            {STAR_DEPTHS.map(r => cell(
                                `shape-toolbar-depth-${r}`,
                                options.innerRatio === r,
                                glyphD(starAnchors(2, 2, GLYPH - 4, GLYPH - 4, options.points, r)),
                                () => onChange({ innerRatio: r }),
                            ))}
                        </>
                    )}
            </GlassPill>
        </View>
    )
}
