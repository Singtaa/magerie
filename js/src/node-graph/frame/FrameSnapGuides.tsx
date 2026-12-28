// Snap guides and distance pills, drawn in SCREEN space (crisp 1 px lines on
// the device grid, constant-size text at any zoom). Only this component
// re-renders per snapped move; it renders nothing between gestures. Beside
// it, FrameSizeLabel: the selection's W x H under its box.

import React from "react"
import { View, Keycap } from "../../components"
import { useColors } from "../../theme"
import type { SharedValue } from "../../animation"
import { applyTransformation, type Transformation } from "../../lasso"
import type { Box } from "../../frame-snap"
import { useWorldScale } from "../hooks"
import type { FrameGuides } from "./useFrameSnap"
import { PINK } from "./FrameSpacingHandles"
import type { FrameSnapApi, SizeLabel } from "./types"

// Figma's guide red, a step darker so white pill text passes AA (5.0:1);
// fixed in both themes like Figma's.
const GUIDE = "#d42b1f" // eslint-disable-line magerie/no-raw-hex-colors -- guide colour is theme-independent, as in Figma
const PILL_TEXT = "#ffffff" // eslint-disable-line magerie/no-raw-hex-colors -- on GUIDE in both themes
const LINE = 1
const MARK = 3.5
const TICK = 3
const ANCHOR_W = 120
const ANCHOR_H = 32
// Measure's dashed edge runs: screen px.
const DASH = 4
const DASH_GAP = 3
// The size label: sp.sm under the box, clear of its bottom handles.
const LABEL_GAP = 8
const LABEL_W = 160

const LAYER = { position: "absolute" as const, left: 0, top: 0, right: 0, bottom: 0, pointerEvents: "none" as const }

export interface FrameSnapGuidesProps {
    api: FrameSnapApi
    viewportX: SharedValue<number>
    viewportY: SharedValue<number>
    viewportScale: SharedValue<number>
    subscribeScale: (listener: () => void) => () => void
}

function Rule({ x, y, w, h, color = GUIDE }: { x: number; y: number; w: number; h: number; color?: string }) {
    return <View style={{ position: "absolute", left: x, top: y, width: w, height: h, backgroundColor: color }} />
}

/** A length as the pills show it: tenths, no trailing zero. */
const fmt = (v: number) => String(Math.round(v * 10) / 10)

/** Figma's small x at a guide's end. */
function Cross({ x, y }: { x: number; y: number }) {
    const len = MARK * 2 * Math.SQRT2
    const arm = { position: "absolute" as const, left: x - len / 2, top: y - LINE / 2, width: len, height: LINE, backgroundColor: GUIDE }
    return (
        <>
            <View style={{ ...arm, transform: [{ rotate: "45deg" }] }} />
            <View style={{ ...arm, transform: [{ rotate: "-45deg" }] }} />
        </>
    )
}

/** A dashed hairline from (x, y), `len` long, across or down. */
function Dashes({ x, y, len, down }: { x: number; y: number; len: number; down: boolean }) {
    const out: React.ReactElement[] = []
    for (let t = 0; t < len; t += DASH + DASH_GAP) {
        const d = Math.min(DASH, len - t)
        out.push(down
            ? <Rule key={t} x={x} y={y + t} w={LINE} h={d} />
            : <Rule key={t} x={x + t} y={y} w={d} h={LINE} />)
    }
    return <>{out}</>
}

/** A hairline box of four 1 px rules from (x0, y0) to (x1, y1). */
function Outline({ x0, y0, x1, y1, color, testID }: { x0: number; y0: number; x1: number; y1: number; color: string; testID: string }) {
    return (
        <View testID={testID} style={{ position: "absolute", left: x0, top: y0, width: x1 - x0 + LINE, height: y1 - y0 + LINE, pointerEvents: "none" }}>
            <View style={{ position: "absolute", left: 0, top: 0, right: 0, height: LINE, backgroundColor: color }} />
            <View style={{ position: "absolute", left: 0, bottom: 0, right: 0, height: LINE, backgroundColor: color }} />
            <View style={{ position: "absolute", left: 0, top: 0, bottom: 0, width: LINE, backgroundColor: color }} />
            <View style={{ position: "absolute", right: 0, top: 0, bottom: 0, width: LINE, backgroundColor: color }} />
        </View>
    )
}

export function FrameSnapGuides({ api, viewportX, viewportY, viewportScale, subscribeScale }: FrameSnapGuidesProps) {
    const [g, setG] = React.useState<FrameGuides | null>(api.guides())
    React.useEffect(() => api.subscribeGuides(() => setG(api.guides())), [api])
    useWorldScale(viewportScale, subscribeScale)
    const colors = useColors()
    if (!g) return null
    const s = (viewportScale.value as number) || 1
    const dpr = magerie.getDevicePixelRatio?.() || 1
    // Line start on the device grid.
    const crisp = (v: number) => Math.round((v - LINE / 2) * dpr) / dpr
    const sx = (fx: number) => (g.originX + fx) * s + (viewportX.value as number)
    const sy = (fy: number) => (g.originY + fy) * s + (viewportY.value as number)

    // Figma's thin solid box: four 1 px rules, so no border inset.
    const box = g.box && <Outline testID="frame-snap-moving-box" color={colors.accent}
        x0={crisp(sx(g.box.minX))} y0={crisp(sy(g.box.minY))} x1={crisp(sx(g.box.maxX))} y1={crisp(sy(g.box.maxY))} />
    // Alt+hover measure: the target in guide red, and dashed runs along its
    // edge to a mark that misses it.
    const measure = g.measure && (
        <View testID="frame-measure" style={LAYER}>
            <Outline testID="frame-measure-target" color={GUIDE}
                x0={crisp(sx(g.measure.target.minX))} y0={crisp(sy(g.measure.target.minY))} x1={crisp(sx(g.measure.target.maxX))} y1={crisp(sy(g.measure.target.maxY))} />
            {g.measure.extensions.map((ex, i) => {
                const id = `frame-measure-extension-${ex.axis}-${i}`
                return ex.axis === "x"
                    ? <View key={id} testID={id} style={LAYER}><Dashes x={crisp(sx(ex.value))} y={sy(ex.from)} len={sy(ex.to) - sy(ex.from)} down /></View>
                    : <View key={id} testID={id} style={LAYER}><Dashes x={sx(ex.from)} y={crisp(sy(ex.value))} len={sx(ex.to) - sx(ex.from)} down={false} /></View>
            })}
        </View>
    )
    if (!g.guides.length && !g.gaps.length) return <View style={LAYER}>{box}{measure}</View>
    return (
        <View style={LAYER}>
        {box}
        {measure}
        <View testID="frame-snap-guides" style={LAYER}>
            {g.guides.map((gd, i) => {
                const id = `frame-snap-guide-${gd.axis}-${Math.round(gd.value)}`
                if (gd.axis === "x") {
                    const x = crisp(sx(gd.value))
                    const y0 = sy(gd.from)
                    const y1 = sy(gd.to)
                    return (
                        <View key={`g${i}`} testID={id} style={LAYER}>
                            <Rule x={x} y={y0} w={LINE} h={Math.max(LINE, y1 - y0)} />
                            <Cross x={x + LINE / 2} y={y0} />
                            <Cross x={x + LINE / 2} y={y1} />
                        </View>
                    )
                }
                const y = crisp(sy(gd.value))
                const x0 = sx(gd.from)
                const x1 = sx(gd.to)
                return (
                    <View key={`g${i}`} testID={id} style={LAYER}>
                        <Rule x={x0} y={y} w={Math.max(LINE, x1 - x0)} h={LINE} />
                        <Cross x={x0} y={y + LINE / 2} />
                        <Cross x={x1} y={y + LINE / 2} />
                    </View>
                )
            })}
            {g.gaps.map((gp, i) => {
                const len = gp.to - gp.from
                const label = fmt(len)
                // Equal spacing in Figma's pink, the spacing handles' colour.
                const color = gp.equal ? PINK : GUIDE
                const horizontal = gp.axis === "x"
                const a = horizontal ? sx(gp.from) : sy(gp.from)
                const b = horizontal ? sx(gp.to) : sy(gp.to)
                const at = crisp(horizontal ? sy(gp.at) : sx(gp.at))
                const cx = horizontal ? (a + b) / 2 : at + LINE / 2
                const cy = horizontal ? at + LINE / 2 : (a + b) / 2
                return (
                    <React.Fragment key={`p${i}`}>
                        {horizontal
                            ? <Rule x={a} y={at} w={b - a} h={LINE} color={color} />
                            : <Rule x={at} y={a} w={LINE} h={b - a} color={color} />}
                        {gp.equal && (horizontal
                            ? <><Rule x={crisp(a)} y={at - TICK} w={LINE} h={TICK * 2 + LINE} color={color} /><Rule x={crisp(b)} y={at - TICK} w={LINE} h={TICK * 2 + LINE} color={color} /></>
                            : <><Rule x={at - TICK} y={crisp(a)} w={TICK * 2 + LINE} h={LINE} color={color} /><Rule x={at - TICK} y={crisp(b)} w={TICK * 2 + LINE} h={LINE} color={color} /></>)}
                        {/* A box centred on (cx, cy) centres the pill, any width. */}
                        <View style={{ position: "absolute", left: cx - ANCHOR_W / 2, top: cy - ANCHOR_H / 2, width: ANCHOR_W, height: ANCHOR_H, alignItems: "center", justifyContent: "center" }}>
                            <Keycap size="xs" label={label} backgroundColor={color} color={PILL_TEXT} fontWeight="medium" testID={`frame-snap-gap-${gp.axis}-${i}`} textTestID={`frame-snap-gap-label-${gp.axis}-${i}`} />
                        </View>
                    </React.Fragment>
                )
            })}
        </View>
        </View>
    )
}

/** The box chrome's label (an image, text or group transform box): where its
 *  rect is drawn, its own size along its sides, and its angle while it turns. */
export function memberBoxLabel(rect: Box, t: Transformation, rotating: boolean): SizeLabel {
    const c = [
        applyTransformation(t, { x: rect.minX, y: rect.minY }),
        applyTransformation(t, { x: rect.maxX, y: rect.minY }),
        applyTransformation(t, { x: rect.maxX, y: rect.maxY }),
        applyTransformation(t, { x: rect.minX, y: rect.maxY }),
    ]
    const xs = c.map(p => p.x)
    const ys = c.map(p => p.y)
    return {
        box: { minX: Math.min(...xs), minY: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys) },
        w: Math.hypot(c[1].x - c[0].x, c[1].y - c[0].y),
        h: Math.hypot(c[3].x - c[0].x, c[3].y - c[0].y),
        angle: rotating ? (t.rotation * 180) / Math.PI : undefined,
    }
}

export interface FrameSizeLabelProps {
    api: FrameSnapApi
    /** The selection's own label; a gesture's (`guides().label`) wins. */
    rest: SizeLabel | null
    viewportX: SharedValue<number>
    viewportY: SharedValue<number>
    viewportScale: SharedValue<number>
    subscribeScale: (listener: () => void) => () => void
}

/** Figma's W x H label, centred under the selection's box at a fixed screen
 *  size. A translate-only transform follows pan natively; zoom re-renders
 *  it. Hidden while Alt measure is up, like the style bar. */
export function FrameSizeLabel({ api, rest, viewportX, viewportY, viewportScale, subscribeScale }: FrameSizeLabelProps) {
    const [g, setG] = React.useState<FrameGuides | null>(api.guides())
    React.useEffect(() => api.subscribeGuides(() => setG(api.guides())), [api])
    const s = useWorldScale(viewportScale, subscribeScale) || 1
    const colors = useColors()
    const pan = React.useMemo(() => ({ translateX: viewportX.id, translateY: viewportY.id }), [viewportX.id, viewportY.id])
    const label = g?.measure ? null : g?.label ?? rest
    if (!label) return null
    const text = label.angle !== undefined ? `${fmt(label.angle)}°` : `${fmt(label.w)} × ${fmt(label.h)}`
    return (
        <View testID="frame-size-label-layer" style={LAYER} sharedTransform={pan}>
            <View style={{ position: "absolute", left: ((label.box.minX + label.box.maxX) / 2) * s - LABEL_W / 2, top: label.box.maxY * s + LABEL_GAP, width: LABEL_W, alignItems: "center", pointerEvents: "none" }}>
                <Keycap size="xs" label={text} backgroundColor={colors.accentFill} color={PILL_TEXT} fontWeight="medium" testID="frame-size-label" textTestID="frame-size-label-text" />
            </View>
        </View>
    )
}
