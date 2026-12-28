// Transport row, ruler with scrubbable playhead, dope sheet (member rows in
// tree order, expandable to property rows with a three-state diamond each),
// and the easing card for the selected keys (docs/frame-keyframes-design.md).
// The sheet natively scrolls, rows are absolutely positioned, and every
// gesture measures SCREEN deltas / board scale.
//
// The panel owns view state only (zoom, pan, key selection, gear); every
// write goes out through props (THE RULE lives in the ops).

import React, { memo, useCallback, useMemo, useRef, useState } from "react"
import { View, Text, Pressable, Icon, BodyText, TextInput, Path, isPrimaryPress } from "../../components"
import { Tooltip } from "../../tooltip"
import { useColors } from "../../theme"
import { NumberControl, ToggleControl } from "../controls"
import { snapToFrame } from "./frameKeyframes"
import { usePreviewClock } from "../PreviewClockContext"
import { useTimelineWheel, useTimelineMiddlePan } from "../hooks"
import type { KeyRef } from "./frameKeyframes"
import type { KeyChannel, KeyEase, Keyframe } from "../../node-types"
import type { TrimValue } from "../../vector"
import type { PointerEvent, ScrollEvent } from "../../styles"
import { localPointer } from "../../utils"
import type { ChangePhase } from "../../utils"

/** Fixed, not the Frame's on-board width: the sheet's usefulness scales with
 *  its rows and time range, not the art's size. Fits the transport row, a
 *  140 px label column and a few seconds of ruler. */
export const KEYFRAMES_PANEL_WIDTH = 560
const DEFAULT_LABEL_W = 140
const MIN_LABEL_W = 80
const ROW_H = 20
const RULER_H = 18
const MAX_VISIBLE_ROWS = 10
const MIN_PX_PER_SEC = 20
const MAX_PX_PER_SEC = 600
const MIN_LABEL_PX = 44
const LANE_PAD = 6
const KEY_HIT = 10

export const CHANNEL_LABELS: Record<KeyChannel, string> = {
    translate: "Position", scale: "Scale", rotation: "Rotation", opacity: "Opacity", visible: "Visible", trim: "Trim",
    fill: "Fill", stroke: "Stroke", strokeWidth: "Stroke Width", anchors: "Shape", arc: "Arc",
}

export const EASE_PRESETS: ReadonlyArray<{ key: string; label: string; ease: KeyEase }> = [
    { key: "linear", label: "Linear", ease: { kind: "linear" } },
    { key: "in", label: "Ease In", ease: { kind: "bezier", x1: 0.42, y1: 0, x2: 1, y2: 1 } },
    { key: "out", label: "Ease Out", ease: { kind: "bezier", x1: 0, y1: 0, x2: 0.58, y2: 1 } },
    { key: "inout", label: "Ease In-Out", ease: { kind: "bezier", x1: 0.42, y1: 0, x2: 0.58, y2: 1 } },
    { key: "hold", label: "Hold", ease: { kind: "hold" } },
]

export interface DopeChannel {
    channel: KeyChannel
    keys: readonly Keyframe<unknown>[]
    /** Filled diamond. */
    atPlayhead: boolean
}

export interface DopeRow {
    id: string
    kind: "member" | "group"
    label: string
    depth: number
    expanded: boolean
    /** A member's channels; a group's own transform and opacity (#993). */
    channels?: DopeChannel[]
    /** Member: its own; group: its subtree. */
    summaryTimes: number[]
}

export interface FrameKeyframesPanelProps {
    nodeId: string
    /** px, the popover's inner width. */
    width: number
    playhead: number
    duration: number
    /** Undefined = auto. */
    explicitDuration: number | undefined
    fps: number
    loop: boolean
    snap: boolean
    hasKeys: boolean
    isPreviewing: boolean
    rows: DopeRow[]
    /** The selected member's or group's row. */
    selectedMemberId: string | null
    bakeState: "unbaked" | "fresh" | "stale"
    getScale: () => number
    onTogglePreview: () => void
    /** "live": live scrub (board follows, no param write). */
    onSetPlayhead: (t: number, phase: ChangePhase) => void
    onToggleLoop: () => void
    onSetFps: (fps: number) => void
    onSetDuration: (seconds: number | undefined, phase?: ChangePhase) => void
    onToggleSnap: () => void
    onToggleExpand: (memberId: string) => void
    /** A member's or a group's row: selects it as its Contents row does. */
    onSelectMember: (memberId: string) => void
    onToggleKey: (memberId: string, channel: KeyChannel) => void
    onKeyAll: (memberId: string) => void
    onDeleteKeys: (keys: KeyRef[]) => void
    onMoveKeys: (keys: KeyRef[], dt: number, phase: ChangePhase) => void
    onSetEase: (keys: KeyRef[], ease: KeyEase | undefined) => void
    onRenderVideo: () => void
    /** The whole Frame as bodymovin JSON. */
    onExportLottie: () => void
    /** Undefined when no path member is selected. */
    selectedTrim?: TrimValue
    /** A first value at 0 is a key. */
    onSetTrim: (memberId: string, value: TrimValue, phase: ChangePhase) => void
}

const keyId = (k: KeyRef) => `${k.id}|${k.channel}|${k.t}`

/** The app's key glyph (never a stopwatch). */
function Diamond({ color, size = 7, outline }: { color: string; size?: number; outline?: boolean }) {
    return (
        <View style={{
            width: size, height: size, borderRadius: 1,
            backgroundColor: outline ? "transparent" : color,
            borderWidth: outline ? 1 : 0, borderColor: color,
            transform: [{ rotate: "45deg" }],
        }} />
    )
}

function TransportButton({ testID, icon, tip, active, onPress, disabled }: {
    testID: string; icon: string; tip: string; active?: boolean; onPress: () => void; disabled?: boolean
}) {
    const colors = useColors()
    return (
        <Tooltip id={tip} testID={`${testID}-tip`}>
            <Pressable
                testID={testID}
                onPress={disabled ? undefined : onPress}
                onPointerDown={(e: PointerEvent) => e.stopPropagation()}
                style={({ hovered, pressed }) => ({
                    width: 24, height: 24, borderRadius: 4, alignItems: "center", justifyContent: "center",
                    backgroundColor: pressed ? colors.surfacePressed : hovered ? colors.surfaceHover : "transparent",
                    opacity: disabled ? 0.4 : 1,
                })}
            >
                <Icon name={icon} size={13} color={active ? colors.accent : colors.text} />
            </Pressable>
        </Tooltip>
    )
}

function easeToText(e: KeyEase | undefined): string {
    if (!e) return "0.42, 0, 0.58, 1"
    if (e.kind === "linear") return "0, 0, 1, 1"
    if (e.kind === "hold") return "hold"
    return `${e.x1}, ${e.y1}, ${e.x2}, ${e.y2}`
}

function parseEaseText(s: string): KeyEase | null {
    const t = s.trim().toLowerCase()
    if (t === "hold") return { kind: "hold" }
    if (t === "linear") return { kind: "linear" }
    const nums = t.split(/[\s,]+/).filter(Boolean).map(Number)
    if (nums.length !== 4 || nums.some(n => !isFinite(n))) return null
    return { kind: "bezier", x1: nums[0], y1: nums[1], x2: nums[2], y2: nums[3] }
}

function EasePreview({ ease, color, grid }: { ease: KeyEase | undefined; color: string; grid: string }) {
    const W = 64, H = 40
    const d = useMemo(() => {
        const e = ease ?? EASE_PRESETS[3].ease
        if (e.kind === "hold") return `M0 ${H} L${W} ${H} L${W} 0`
        if (e.kind === "linear") return `M0 ${H} L${W} 0`
        // Unclamped: overshoot draws past the box top, which is the point.
        return `M0 ${H} C${e.x1 * W} ${H - e.y1 * H} ${e.x2 * W} ${H - e.y2 * H} ${W} 0`
    }, [ease])
    return (
        <View style={{ width: W, height: H, borderWidth: 1, borderColor: grid, borderRadius: 4, overflow: "visible" }}>
            <Path d={d} style={{ position: "absolute", left: 0, top: 0, width: W, height: H, stroke: color, strokeWidth: 1.5, fill: "none" }} />
        </View>
    )
}

// Memoized apart from the needle: a 100-member sheet costs ~250 ms to render,
// and the needle moves on every scrub move and playback tick. The needle is
// ONE overlay View in the parent.
interface SheetRowsProps {
    visibleRows: ReadonlyArray<{ key: string; row: DopeRow; channel?: DopeChannel }>
    /** Of the first rendered row (the JS scroll window). */
    top: number
    /** Resizable through the splitter. */
    labelW: number
    nodeId: string
    width: number
    rulerW: number
    ticks: ReadonlyArray<{ t: number; frame: number; major: boolean }>
    timeToX: (t: number) => number
    selectedMemberId: string | null
    selected: ReadonlySet<string>
    liveShift: { ids: Set<string>; dt: number } | null
    pRef: React.MutableRefObject<FrameKeyframesPanelProps>
    onKeyDown: (e: PointerEvent, ref: KeyRef) => void
    /** The wheel over the label column: the rows. */
    onLabelScroll: (e: ScrollEvent) => boolean | void
}

const SheetRows = memo(function SheetRows({ visibleRows, top, labelW, nodeId, width, rulerW, ticks, timeToX, selectedMemberId, selected, liveShift, pRef, onKeyDown, onLabelScroll }: SheetRowsProps) {
    const colors = useColors()
    const majorTicks = useMemo(() => ticks.filter(tk => tk.major), [ticks])
    // Render probe for the isolation test (off-screen).
    const renders = useRef(0); renders.current += 1
    return (
        <>
            <Text testID={`frame-kf-sheet-renders-${nodeId}`} style={{ position: "absolute", left: -9999, top: -9999 }}>{String(renders.current)}</Text>
            {visibleRows.map((vr, i) => {
                        const { row, channel } = vr
                        const isProp = !!channel
                        const selectedRowBg = row.id === selectedMemberId && !isProp
                        const diamondState: "none" | "animated" | "at" = channel
                            ? (channel.atPlayhead ? "at" : channel.keys.length > 0 ? "animated" : "none")
                            : "none"
                        const times = channel ? channel.keys.map(k => k.t) : row.summaryTimes
                        return (
                            <View key={vr.key} testID={`frame-kf-row-${vr.key.replace("|", "-")}-${nodeId}`} style={{ position: "absolute", left: 0, top: top + i * ROW_H, width, height: ROW_H, flexDirection: "row", alignItems: "center", backgroundColor: selectedRowBg ? colors.surfaceHover : "transparent", borderRadius: 3 }}>
                                {/* Label column */}
                                <View onScroll={onLabelScroll}>
                                    <Pressable
                                        testID={`frame-kf-label-${vr.key.replace("|", "-")}-${nodeId}`}
                                        onPress={() => { if (isProp) pRef.current.onToggleKey(row.id, channel!.channel); else pRef.current.onSelectMember(row.id) }}
                                        onPointerDown={(e: PointerEvent) => e.stopPropagation()}
                                        style={{ width: labelW, height: ROW_H, flexDirection: "row", alignItems: "center", gap: 4, paddingLeft: 4 + row.depth * 10 + (isProp ? 14 : 0) }}
                                    >
                                        {!isProp && (row.channels?.length ?? 0) > 0 && (
                                            <Tooltip id="frameAnimate.expand" testID={`frame-kf-expand-tip-${row.id}-${nodeId}`}>
                                                <Pressable testID={`frame-kf-expand-${row.id}-${nodeId}`} onPress={() => pRef.current.onToggleExpand(row.id)} onPointerDown={(e: PointerEvent) => e.stopPropagation()} style={{ width: 14, height: 14, alignItems: "center", justifyContent: "center" }}>
                                                    <Icon name={row.expanded ? "ui-chevron-down" : "ui-chevron-right"} size={10} color={colors.textSecondary} />
                                                </Pressable>
                                            </Tooltip>
                                        )}
                                        {isProp && (
                                            <Tooltip id="frameAnimate.keyDiamond" testID={`frame-kf-diamond-tip-${row.id}-${channel!.channel}-${nodeId}`}>
                                                <View testID={`frame-kf-diamond-${row.id}-${channel!.channel}-${nodeId}`} style={{ width: 14, height: 14, alignItems: "center", justifyContent: "center" }}>
                                                    <Diamond color={diamondState === "none" ? colors.textSecondary : colors.accent} outline={diamondState !== "at"} />
                                                </View>
                                            </Tooltip>
                                        )}
                                        <Text style={{ fontSize: isProp ? 10 : 11, color: isProp ? colors.textSecondary : colors.text }} numberOfLines={1}>
                                            {isProp ? CHANNEL_LABELS[channel!.channel] : row.label}
                                        </Text>
                                    </Pressable>
                                </View>
                                {/* Track lane */}
                                <View style={{ width: rulerW, height: ROW_H, overflow: "hidden" }}>
                                    <View style={{ position: "absolute", left: 0, top: ROW_H / 2, width: rulerW, height: 1, backgroundColor: colors.border, opacity: 0.5 }} />
                                    {majorTicks.map(tk => (
                                        <View key={tk.frame} style={{ position: "absolute", left: timeToX(tk.t), top: 0, width: 1, height: ROW_H, backgroundColor: colors.border, opacity: 0.35, pointerEvents: "none" }} />
                                    ))}
                                    {times.map(t => {
                                        const shifted = channel && liveShift && liveShift.ids.has(keyId({ id: row.id, channel: channel.channel, t }))
                                        const x = timeToX(shifted ? Math.max(0, t + liveShift!.dt) : t)
                                        if (x < -KEY_HIT || x > rulerW + KEY_HIT) return null
                                        const ref: KeyRef | null = channel ? { id: row.id, channel: channel.channel, t } : null
                                        const isSel = ref ? selected.has(keyId(ref)) : false
                                        return ref ? (
                                            <View
                                                key={t}
                                                testID={`frame-kf-key-${row.id}-${channel!.channel}-${Math.round(t * 1000)}-${nodeId}`}
                                                onPointerDown={(e: PointerEvent) => onKeyDown(e, ref)}
                                                style={{ position: "absolute", left: x - KEY_HIT / 2, top: (ROW_H - KEY_HIT) / 2, width: KEY_HIT, height: KEY_HIT, alignItems: "center", justifyContent: "center" }}
                                            >
                                                <Diamond color={isSel ? colors.accent : colors.text} size={isSel ? 9 : 7} />
                                            </View>
                                        ) : (
                                            <View key={t} style={{ position: "absolute", left: x - 3, top: (ROW_H - 6) / 2, pointerEvents: "none" }}>
                                                <Diamond color={colors.textSecondary} size={6} outline={row.kind === "group"} />
                                            </View>
                                        )
                                    })}
                                </View>
                            </View>
                        )
            })}
        </>
    )
})


export const VectorFrameKeyframesPanel = memo(function VectorFrameKeyframesPanel(p: FrameKeyframesPanelProps) {
    const colors = useColors()
    const { nodeId, width, playhead, duration, fps, rows } = p
    const [labelW, setLabelW] = useState(DEFAULT_LABEL_W)
    const labelWRef = useRef(labelW); labelWRef.current = labelW
    const splitRef = useRef<{ startX: number; startW: number } | null>(null)
    const maxLabelW = Math.max(MIN_LABEL_W, width - 120)
    const onSplitDown = useCallback((e: PointerEvent) => {
        e.stopPropagation()
        splitRef.current = { startX: e.x, startW: labelWRef.current }
        ;(e.currentTarget as { setPointerCapture?: () => void } | undefined)?.setPointerCapture?.()
    }, [])
    const onSplitMove = useCallback((e: PointerEvent) => {
        const g = splitRef.current
        if (!g) return
        const scale = pRef.current.getScale()
        setLabelW(Math.round(Math.max(MIN_LABEL_W, Math.min(Math.max(MIN_LABEL_W, pRef.current.width - 120), g.startW + (e.x - g.startX) / scale))))
    }, [])
    const onSplitUp = useCallback((e: PointerEvent) => {
        if (!splitRef.current) return
        splitRef.current = null
        ;(e.currentTarget as { releasePointerCapture?: () => void } | undefined)?.releasePointerCapture?.()
    }, [])
    const rulerW = Math.max(60, width - Math.min(labelW, maxLabelW))
    // Zoom fits one pass by default; pan is a seconds offset.
    const fitPx = Math.max(MIN_PX_PER_SEC, Math.min(MAX_PX_PER_SEC, (rulerW - 12) / Math.max(1, duration)))
    const [pxPerSecState, setPxPerSec] = useState<number | null>(null)
    const pxPerSec = pxPerSecState ?? fitPx
    const [offsetSec, setOffsetSec] = useState(0)
    const [selected, setSelected] = useState<Set<string>>(new Set())
    const [gearOpen, setGearOpen] = useState(false)
    const [easeText, setEaseText] = useState<string | null>(null)
    // The PARAM playhead lands only on release, so a scrub drags this local
    // time; the board follows through the scrub channel.
    const [liveT, setLiveT] = useState<number | null>(null)
    // An interim param write never reaches the UI, so dragged keys follow
    // through this local shift.
    const [liveShift, setLiveShift] = useState<{ ids: Set<string>; dt: number } | null>(null)
    const pRef = useRef(p); pRef.current = p
    const pxRef = useRef(pxPerSec); pxRef.current = pxPerSec
    const offRef = useRef(offsetSec); offRef.current = offsetSec

    // LANE_PAD keeps a key at t=0 whole instead of clipped to a chevron.
    const timeToX = useCallback((t: number) => LANE_PAD + (t - offsetSec) * pxPerSec, [offsetSec, pxPerSec])
    const xToTime = useCallback((x: number) => Math.max(0, offRef.current + (x - LANE_PAD) / pxRef.current), [])

    // A FRAME grid, the unit keyframe users think in: minor ticks every frame
    // while one is >= 3 px (else every 5 / 10); major labelled ticks every N
    // frames, labels >= 44 px apart, reading "12f" and "1s" on whole seconds.
    const pxPerFrame = pxPerSec / Math.max(1, fps)
    const labelStepFrames = useMemo(() => {
        const ladder = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1800]
        for (const n of ladder) if (n * pxPerFrame >= MIN_LABEL_PX) return n
        return ladder[ladder.length - 1]
    }, [pxPerFrame])
    const minorStepFrames = pxPerFrame >= 3 ? 1 : pxPerFrame >= 0.6 ? 5 : pxPerFrame >= 0.3 ? 10 : 0
    const ticks = useMemo(() => {
        const out: Array<{ t: number; frame: number; major: boolean }> = []
        if (fps <= 0) return out
        const step = minorStepFrames || labelStepFrames
        const firstFrame = Math.ceil((offsetSec * fps) / step) * step
        for (let f = firstFrame; timeToX(f / fps) <= rulerW; f += step) out.push({ t: f / fps, frame: f, major: f % labelStepFrames === 0 })
        return out
    }, [offsetSec, fps, minorStepFrames, labelStepFrames, timeToX, rulerW])
    const tickLabel = (frame: number) => (frame % fps === 0 ? `${frame / fps}s` : `${frame}f`)

    // A middle drag over the ruler or the lanes pans the time, as the Video
    // Timeline's does; over the names, the board takes it.
    const { startMmbPan, moveMmbPan, endMmbPan } = useTimelineMiddlePan({
        rulerTestId: `frame-kf-ruler-${nodeId}`, lanesTestId: `frame-kf-lanes-${nodeId}`,
        getScale: p.getScale, pxPerSecRef: pxRef, offsetSecRef: offRef, setOffsetSec,
    })
    const onLostCapture = useCallback(() => { endMmbPan() }, [endMmbPan])

    // Pointer capture; screen deltas / scale.
    const scrubRef = useRef<{ startX: number; startT: number } | null>(null)
    const snapT = useCallback((t: number) => pRef.current.snap ? snapToFrame(t, pRef.current.fps) : t, [])
    const onRulerDown = useCallback((e: PointerEvent) => {
        if (e.button === 1) { startMmbPan(e); return }
        e.stopPropagation()
        // Layout space: containerX is screen px.
        const t = snapT(xToTime(localPointer(e).x))
        scrubRef.current = { startX: e.x, startT: t }
        ;(e.currentTarget as { setPointerCapture?: () => void } | undefined)?.setPointerCapture?.()
        setLiveT(t)
        pRef.current.onSetPlayhead(t, "live")
    }, [snapT, xToTime, startMmbPan])
    const onRulerMove = useCallback((e: PointerEvent) => {
        if (moveMmbPan(e)) return
        const s = scrubRef.current
        if (!s) return
        const dt = (e.x - s.startX) / pRef.current.getScale() / pxRef.current
        const t = snapT(Math.max(0, s.startT + dt))
        setLiveT(t)
        pRef.current.onSetPlayhead(t, "live")
    }, [snapT, moveMmbPan])
    const onRulerUp = useCallback((e: PointerEvent) => {
        if (endMmbPan(e)) return
        const s = scrubRef.current
        if (!s) return
        scrubRef.current = null
        ;(e.currentTarget as { releasePointerCapture?: () => void } | undefined)?.releasePointerCapture?.()
        const dt = (e.x - s.startX) / pRef.current.getScale() / pxRef.current
        setLiveT(null)
        pRef.current.onSetPlayhead(snapT(Math.max(0, s.startT + dt)), "commit")
    }, [snapT, endMmbPan])

    // Over the ruler and the lanes, the Video Timeline's gestures.
    const { onBodyMagnify, onBodyScroll } = useTimelineWheel({
        lanesTestId: `frame-kf-ruler-${nodeId}`, lanePad: LANE_PAD, getScale: p.getScale, pxPerSecRef: pxRef, offsetSecRef: offRef,
        setPxPerSec, setOffsetSec, minPxPerSec: MIN_PX_PER_SEC, maxPxPerSec: MAX_PX_PER_SEC,
    })
    // Windowed in JS: only the ~10 visible rows render, so a pan or zoom
    // doesn't re-lay out every diamond.
    const [scrollTop, setScrollTop] = useState(0)
    const scrollTopRef = useRef(scrollTop); scrollTopRef.current = scrollTop
    const maxScrollRef = useRef(0)
    // The label column scrolls the rows, on both platforms: the Video
    // Timeline has no lane scroll (its height follows its tracks). A sideways
    // wheel goes on to the sheet, which pans.
    const onLabelScroll = useCallback((e: ScrollEvent) => {
        if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) return false
        // The delta is the content's motion.
        const next = Math.max(0, Math.min(maxScrollRef.current, scrollTopRef.current - e.deltaY))
        if (next !== scrollTopRef.current) setScrollTop(next)
    }, [])

    const selectedKeys = useMemo((): KeyRef[] => {
        const out: KeyRef[] = []
        for (const row of rows) for (const ch of row.channels ?? []) for (const k of ch.keys) {
            const ref = { id: row.id, channel: ch.channel, t: k.t }
            if (selected.has(keyId(ref))) out.push(ref)
        }
        return out
    }, [rows, selected])
    const selectedKeysRef = useRef(selectedKeys); selectedKeysRef.current = selectedKeys
    const dragRef = useRef<{ startX: number; moved: boolean; keys: KeyRef[]; target?: { releasePointerCapture?: () => void } } | null>(null)
    // A key's down selects and arms the drag, then bubbles to the sheet, which
    // captures and drives the retime: a capture on the nested key never got
    // the release.
    const onKeyDown = useCallback((e: PointerEvent, ref: KeyRef) => {
        // Only the left button picks or drags a key.
        if (!isPrimaryPress(e)) return
        const id = keyId(ref)
        setSelected(prev => {
            if (e.shiftKey) { const n = new Set(prev); if (n.has(id)) n.delete(id); else n.add(id); return n }
            return prev.has(id) ? prev : new Set([id])
        })
        const keys = e.shiftKey || selectedKeysRef.current.some(k => keyId(k) === id) ? [...selectedKeysRef.current.filter(k => keyId(k) !== id), ref] : [ref]
        dragRef.current = { startX: e.x, moved: false, keys }
        setEaseText(null)
    }, [])
    // Takes the gesture explicitly: the release clears dragRef BEFORE it
    // computes the final delta.
    const dragDt = (e: PointerEvent, d: { startX: number }) => {
        const raw = (e.x - d.startX) / pRef.current.getScale() / pxRef.current
        return pRef.current.snap ? snapToFrame(raw, pRef.current.fps) : raw
    }
    const onSheetMove = useCallback((e: PointerEvent) => {
        if (moveMmbPan(e)) return
        const d = dragRef.current
        if (!d) return
        const dt = dragDt(e, d)
        if (!d.moved && Math.abs(e.x - d.startX) < 3) return
        d.moved = true
        setLiveShift({ ids: new Set(d.keys.map(keyId)), dt })
        pRef.current.onMoveKeys(d.keys, dt, "live")
    }, [moveMmbPan])
    const onSheetUp = useCallback((e: PointerEvent) => {
        if (endMmbPan(e)) return
        const d = dragRef.current
        if (!d) return
        dragRef.current = null
        d.target?.releasePointerCapture?.()
        setLiveShift(null)
        if (!d.moved) return
        const dt = dragDt(e, d)
        pRef.current.onMoveKeys(d.keys, dt, "commit")
        setSelected(new Set(d.keys.map(k => keyId({ ...k, t: Math.max(0, k.t + dt) }))))
    }, [endMmbPan])
    const onSheetDown = useCallback((e: PointerEvent) => {
        if (e.button === 1) { startMmbPan(e); return }
        e.stopPropagation()
        const target = e.currentTarget as { setPointerCapture?: () => void; releasePointerCapture?: () => void } | undefined
        if (dragRef.current) {
            // A key armed a drag (its down ran first).
            dragRef.current.target = target
            target?.setPointerCapture?.()
            return
        }
        setSelected(new Set())
        setEaseText(null)
    }, [startMmbPan])

    const deleteSelection = useCallback(() => {
        if (selectedKeysRef.current.length === 0) return
        pRef.current.onDeleteKeys(selectedKeysRef.current)
        setSelected(new Set())
    }, [])

    // Shows the first selected key's ease.
    const currentEase = useMemo((): KeyEase | undefined => {
        const k = selectedKeys[0]
        if (!k) return undefined
        const row = rows.find(r => r.id === k.id)
        const ch = row?.channels?.find(c => c.channel === k.channel)
        return ch?.keys.find(kk => Math.abs(kk.t - k.t) < 1e-4)?.ease
    }, [selectedKeys, rows])
    const activePreset = EASE_PRESETS.find(pr => JSON.stringify(pr.ease) === JSON.stringify(currentEase ?? EASE_PRESETS[3].ease))?.key

    const visibleRows = useMemo(() => {
        const out: Array<{ key: string; row: DopeRow; channel?: DopeChannel }> = []
        for (const row of rows) {
            out.push({ key: row.id, row })
            if (row.expanded) for (const ch of row.channels ?? []) out.push({ key: `${row.id}|${ch.channel}`, row, channel: ch })
        }
        return out
    }, [rows])
    const sheetH = Math.min(visibleRows.length, MAX_VISIBLE_ROWS) * ROW_H
    maxScrollRef.current = Math.max(0, visibleRows.length * ROW_H - sheetH)
    const clampedTop = Math.min(scrollTop, maxScrollRef.current)
    const firstRow = Math.floor(clampedTop / ROW_H)
    const windowRows = useMemo(() => visibleRows.slice(firstRow, firstRow + MAX_VISIBLE_ROWS + 1), [visibleRows, firstRow])
    const windowTop = firstRow * ROW_H - clampedTop
    // Only this panel re-renders per tick; rows are memoized.
    const previewT = usePreviewClock(nodeId)
    const playT = previewT !== null && p.isPreviewing && duration > 0
        ? (p.loop ? previewT % duration : Math.min(previewT, duration))
        : null
    const shownT = liveT ?? playT ?? playhead
    const playheadX = timeToX(shownT)
    const frameNo = Math.round(shownT * fps)
    // A group keys its own channels too (#993).
    const selectedRow = rows.find(r => r.id === p.selectedMemberId)
    const showKeyAll = !!selectedRow && !(selectedRow.channels ?? []).some(c => c.atPlayhead)

    return (
        <View testID={`frame-kf-panel-${nodeId}`} style={{ gap: 6 }}>
            {/* The view, for tests (off-screen): offset s | px per s. */}
            <Text testID={`frame-kf-view-${nodeId}`} style={{ position: "absolute", left: -9999, top: -9999 }}>{`${offsetSec.toFixed(4)}|${pxPerSec.toFixed(3)}`}</Text>
            {/* Transport row */}
            <View testID={`frame-kf-transport-${nodeId}`} style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                <TransportButton testID={`frame-kf-play-${nodeId}`} icon={p.isPreviewing ? "ui-pause" : "ui-play"} tip="frameAnimate.play" onPress={p.onTogglePreview} disabled={!p.hasKeys} />
                <TransportButton testID={`frame-kf-start-${nodeId}`} icon="ui-skip-back" tip="frameAnimate.skipStart" onPress={() => p.onSetPlayhead(0, "commit")} />
                <Text testID={`frame-kf-readout-${nodeId}`} style={{ fontSize: 11, color: colors.textSecondary, marginLeft: 2 }}>
                    {`f${frameNo} · ${shownT.toFixed(2)}s`}
                </Text>
                <Pressable testID={`frame-kf-fps-chip-${nodeId}`} onPress={() => setGearOpen(g => !g)} onPointerDown={(e: PointerEvent) => e.stopPropagation()}
                    style={{ height: 18, paddingHorizontal: 5, borderRadius: 4, alignItems: "center", justifyContent: "center", borderWidth: 1, borderColor: colors.border }}>
                    <Text style={{ fontSize: 10, color: colors.textSecondary }}>{`${fps} fps`}</Text>
                </Pressable>
                <View style={{ flex: 1 }} />
                <TransportButton testID={`frame-kf-loop-${nodeId}`} icon="ui-rotate-cw" tip="frameAnimate.loop" active={p.loop} onPress={p.onToggleLoop} />
                <Tooltip id="frameAnimate.render" testID={`frame-kf-render-tip-${nodeId}`}>
                    <Pressable
                        testID={`frame-kf-render-${nodeId}`}
                        onPress={p.hasKeys ? p.onRenderVideo : undefined}
                        disabled={!p.hasKeys}
                        onPointerDown={(e: PointerEvent) => e.stopPropagation()}
                        style={{ height: 24, paddingHorizontal: 8, borderRadius: 4, flexDirection: "row", alignItems: "center", gap: 5, backgroundColor: colors.surfaceHover, opacity: p.hasKeys ? 1 : 0.4 }}
                    >
                        {p.bakeState === "stale" && <View testID={`frame-kf-render-stale-${nodeId}`} style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: colors.accent }} />}
                        <Text style={{ fontSize: 11, color: colors.text }}>
                            {p.bakeState === "unbaked" ? "Render" : p.bakeState === "stale" ? "Render again" : "Rendered"}
                        </Text>
                    </Pressable>
                </Tooltip>
                <TransportButton testID={`frame-kf-gear-${nodeId}`} icon="ui-ellipsis-vertical" tip="frameAnimate.settings" active={gearOpen} onPress={() => setGearOpen(g => !g)} />
            </View>

            {gearOpen && (
                <View testID={`frame-kf-settings-${nodeId}`} style={{ gap: 4, padding: 6, borderRadius: 4, backgroundColor: colors.surfaceHover }}>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                        <Text style={{ fontSize: 11, color: colors.textSecondary, width: 64 }}>Frame rate</Text>
                        {[24, 25, 30, 60].map(f => (
                            <Pressable key={f} testID={`frame-kf-fps-${f}-${nodeId}`} onPress={() => p.onSetFps(f)} onPointerDown={(e: PointerEvent) => e.stopPropagation()}
                                style={{ height: 20, paddingHorizontal: 6, borderRadius: 4, alignItems: "center", justifyContent: "center", borderWidth: 1, borderColor: fps === f ? colors.accent : colors.border, backgroundColor: fps === f ? colors.surfacePressed : "transparent" }}>
                                <Text style={{ fontSize: 10, color: fps === f ? colors.text : colors.textSecondary }}>{String(f)}</Text>
                            </Pressable>
                        ))}
                    </View>
                    <ToggleControl label="Auto duration" value={p.explicitDuration === undefined} onChange={(auto) => p.onSetDuration(auto ? undefined : Math.max(0.1, duration))} />
                    {p.explicitDuration !== undefined && (
                        <NumberControl label="Duration" value={p.explicitDuration} min={0.1} max={600} step={0.1} valueTestID={`frame-kf-duration-${nodeId}`} trackTestID={`frame-kf-duration-track-${nodeId}`} onChange={(v, phase) => p.onSetDuration(v, phase)} />
                    )}
                    <ToggleControl label="Snap keys to frames" value={p.snap} onChange={p.onToggleSnap} />
                    <Pressable testID={`frame-kf-export-lottie-${nodeId}`} onPress={p.hasKeys ? p.onExportLottie : undefined} onPointerDown={(e: PointerEvent) => e.stopPropagation()}
                        style={{ height: 22, borderRadius: 4, alignItems: "center", justifyContent: "center", borderWidth: 1, borderColor: colors.border, opacity: p.hasKeys ? 1 : 0.4 }}>
                        <Text style={{ fontSize: 11, color: colors.text }}>Export Lottie</Text>
                    </Pressable>
                </View>
            )}

            {/* Ruler + playhead */}
            <View style={{ flexDirection: "row", height: RULER_H }}>
                <View style={{ width: labelW }} />
                {/* Label / lane splitter: drag to resize the label column. */}
                <View
                    testID={`frame-kf-splitter-${nodeId}`}
                    onPointerDown={onSplitDown} onPointerMove={onSplitMove} onPointerUp={onSplitUp}
                    style={{ position: "absolute", left: labelW - 4, top: 0, width: 8, height: RULER_H, zIndex: 2, alignItems: "center", justifyContent: "center", cursor: "col-resize" }}
                >
                    <View style={{ width: 2, height: RULER_H - 6, borderRadius: 1, backgroundColor: colors.border }} />
                </View>
                <View
                    testID={`frame-kf-ruler-${nodeId}`}
                    style={{ width: rulerW, height: RULER_H, overflow: "hidden", borderRadius: 2, backgroundColor: colors.surfaceHover }}
                    onPointerDown={onRulerDown} onPointerMove={onRulerMove} onPointerUp={onRulerUp} onLostPointerCapture={onLostCapture}
                    onMagnify={onBodyMagnify} onScroll={onBodyScroll}
                >
                    {ticks.map(tk => (
                        <View key={tk.frame} style={{ position: "absolute", left: timeToX(tk.t), top: 0, height: RULER_H }}>
                            <View style={{ width: 1, height: tk.major ? 7 : 3, backgroundColor: tk.major ? colors.textSecondary : colors.border }} />
                            {tk.major && <Text style={{ position: "absolute", left: 2, top: 6, width: 40, fontSize: 9, color: colors.textPrimary }} numberOfLines={1}>{tickLabel(tk.frame)}</Text>}
                        </View>
                    ))}
                    {duration > 0 && <View style={{ position: "absolute", left: timeToX(duration), top: 0, width: 1, height: RULER_H, backgroundColor: colors.textSecondary, opacity: 0.6 }} />}
                    <View testID={`frame-kf-playhead-${nodeId}`} style={{ position: "absolute", left: playheadX, top: 0, width: 1, height: RULER_H, backgroundColor: colors.accent, pointerEvents: "none" }} />
                    {showKeyAll && (
                        <Tooltip id="frameAnimate.keyAll" testID={`frame-kf-keyall-tip-${nodeId}`}>
                            <Pressable testID={`frame-kf-keyall-${nodeId}`} onPress={() => p.onKeyAll(selectedRow!.id)} onPointerDown={(e: PointerEvent) => e.stopPropagation()}
                                style={{ position: "absolute", left: playheadX + 3, top: 1, width: 14, height: 14, borderRadius: 3, alignItems: "center", justifyContent: "center", backgroundColor: colors.accentFill }}>
                                <Icon name="ui-circle-plus" size={10} color={colors.text} />
                            </Pressable>
                        </Tooltip>
                    )}
                </View>
            </View>

            {/* Dope sheet */}
            {visibleRows.length === 0 ? (
                <BodyText style={{ fontSize: 11, color: colors.textSecondary }}>
                    Add paths, images or text to this Frame to animate them.
                </BodyText>
            ) : (
                <View
                    testID={`frame-kf-sheet-${nodeId}`}
                    style={{ height: sheetH, overflow: "hidden" }}
                    onPointerDown={onSheetDown} onPointerMove={onSheetMove} onPointerUp={onSheetUp} onLostPointerCapture={onLostCapture}
                    onMagnify={onBodyMagnify} onScroll={onBodyScroll}
                >
                    {/* The lanes' rect, a middle-pan owner (useTimelineMiddlePan). */}
                    <View testID={`frame-kf-lanes-${nodeId}`} style={{ position: "absolute", left: labelW, top: 0, width: rulerW, height: sheetH, pointerEvents: "none" }} />
                    {/* Column divider under the splitter. */}
                    <View style={{ position: "absolute", left: labelW - 1, top: 0, width: 1, height: sheetH, backgroundColor: colors.border, opacity: 0.6, pointerEvents: "none" }} />
                    {/* One needle across the lanes (rows are memoized apart from it). */}
                    {playheadX >= 0 && playheadX <= rulerW && (
                        <View style={{ position: "absolute", left: labelW + playheadX, top: 0, width: 1, height: sheetH, backgroundColor: colors.accent, opacity: 0.5, pointerEvents: "none" }} />
                    )}
                    <SheetRows visibleRows={windowRows} top={windowTop} labelW={labelW} nodeId={nodeId} width={width} rulerW={rulerW} ticks={ticks} timeToX={timeToX}
                        selectedMemberId={p.selectedMemberId} selected={selected} liveShift={liveShift} pRef={pRef} onKeyDown={onKeyDown} onLabelScroll={onLabelScroll} />
                    {visibleRows.length > MAX_VISIBLE_ROWS && (
                        <View testID={`frame-kf-scrollbar-${nodeId}`} style={{ position: "absolute", right: 1, top: (clampedTop / (visibleRows.length * ROW_H)) * sheetH, width: 3, height: Math.max(12, (sheetH / (visibleRows.length * ROW_H)) * sheetH), borderRadius: 2, backgroundColor: colors.border, pointerEvents: "none" }} />
                    )}
                </View>
            )}

            {/* Easing card */}
            {selectedKeys.length > 0 && (
                <View testID={`frame-kf-ease-${nodeId}`} style={{ gap: 4, padding: 6, borderRadius: 4, backgroundColor: colors.surfaceHover }}>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                        <Text style={{ fontSize: 11, color: colors.textSecondary }}>
                            {`Ease out of ${selectedKeys.length === 1 ? "this key" : `${selectedKeys.length} keys`}`}
                        </Text>
                        <View style={{ flex: 1 }} />
                        <Pressable testID={`frame-kf-delete-${nodeId}`} onPress={deleteSelection} onPointerDown={(e: PointerEvent) => e.stopPropagation()} style={{ height: 20, paddingHorizontal: 6, borderRadius: 4, alignItems: "center", justifyContent: "center", backgroundColor: colors.surfacePressed }}>
                            <Text style={{ fontSize: 10, color: colors.text }}>Delete</Text>
                        </Pressable>
                    </View>
                    <View style={{ flexDirection: "row", gap: 2 }}>
                        {EASE_PRESETS.map(pr => (
                            <Pressable key={pr.key} testID={`frame-kf-ease-${pr.key}-${nodeId}`} onPress={() => { p.onSetEase(selectedKeysRef.current, pr.ease); setEaseText(null) }} onPointerDown={(e: PointerEvent) => e.stopPropagation()}
                                style={{ flex: 1, height: 22, borderRadius: 4, alignItems: "center", justifyContent: "center", borderWidth: 1, borderColor: activePreset === pr.key ? colors.accent : colors.border, backgroundColor: activePreset === pr.key ? colors.surfacePressed : "transparent" }}>
                                <Text style={{ fontSize: 10, color: activePreset === pr.key ? colors.text : colors.textSecondary }}>{pr.label}</Text>
                            </Pressable>
                        ))}
                    </View>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                        <EasePreview ease={currentEase} color={colors.accent} grid={colors.border} />
                        <TextInput
                            testID={`frame-kf-ease-input-${nodeId}`}
                            value={easeText ?? easeToText(currentEase)}
                            onChangeText={setEaseText}
                            onBlur={() => { const e = parseEaseText(easeText ?? ""); if (easeText !== null && e) p.onSetEase(selectedKeysRef.current, e); setEaseText(null) }}
                            onKeyDown={(e) => { if (e.key === "Enter") { const ez = parseEaseText(easeText ?? ""); if (ez) p.onSetEase(selectedKeysRef.current, ez); setEaseText(null) } }}
                            style={{ flex: 1, height: 22, fontSize: 11, color: colors.text, backgroundColor: colors.background, borderRadius: 4, paddingHorizontal: 6 }}
                        />
                    </View>
                </View>
            )}

            {/* Trim card (#635): draw-on for the selected path member. */}
            {p.selectedTrim && selectedRow && (
                <View testID={`frame-kf-trim-${nodeId}`} style={{ gap: 2, padding: 6, borderRadius: 4, backgroundColor: colors.surfaceHover }}>
                    <Text style={{ fontSize: 11, color: colors.textSecondary }}>{`Trim ${selectedRow.label}`}</Text>
                    <NumberControl label="Start" value={p.selectedTrim.start * 100} min={0} max={100} step={1} trackTestID={`frame-kf-trim-start-${nodeId}`} valueTestID={`frame-kf-trim-start-value-${nodeId}`}
                        onChange={(v, phase) => p.onSetTrim(selectedRow.id, { ...p.selectedTrim!, start: v / 100 }, phase ?? "commit")} />
                    <NumberControl label="End" value={p.selectedTrim.end * 100} min={0} max={100} step={1} trackTestID={`frame-kf-trim-end-${nodeId}`} valueTestID={`frame-kf-trim-end-value-${nodeId}`}
                        onChange={(v, phase) => p.onSetTrim(selectedRow.id, { ...p.selectedTrim!, end: v / 100 }, phase ?? "commit")} />
                    <NumberControl label="Offset" value={p.selectedTrim.offset * 360} min={-360} max={360} step={1} trackTestID={`frame-kf-trim-offset-${nodeId}`} valueTestID={`frame-kf-trim-offset-value-${nodeId}`}
                        onChange={(v, phase) => p.onSetTrim(selectedRow.id, { ...p.selectedTrim!, offset: v / 360 }, phase ?? "commit")} />
                </View>
            )}

            {!p.hasKeys && visibleRows.length > 0 && (
                <BodyText testID={`frame-kf-empty-${nodeId}`} style={{ fontSize: 11, color: colors.textSecondary }}>
                    Scrub the ruler to a time, then move, scale or fade something. Keys appear here.
                </BodyText>
            )}
        </View>
    )
})
