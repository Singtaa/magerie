// The shared timeline (docs/design/shared-timeline.md, phase 2): the
// transport, the ruler (frames, the loop range, the events as flags and a
// clip's own marks), the rows column (names, folding, key marks, a row's own
// controls, a picked row) and the key band beside it. It holds no keys: an adapter hands it rows and arrays and
// takes back plain words through onAction.
//
// The playhead is a shared value the caller owns: a scrub moves it here
// natively, and both bands draw it from the value, so it moves with no
// React render. The counter shows `frame`, which the adapter updates.

import React, { useCallback, useMemo, useRef, useState } from "react"
import { View, Text, Icon, Pressable, Keycap } from "../components"
import type { ViewStyle, StyleProp, LayoutEvent, PointerEvent } from "../styles"
import type { SharedValue } from "../animation"
import { useColors, useSizing, useSpacing, useTypography } from "../theme"
import { KeyBand } from "./KeyBand"
import type { TimelineAction, TimelineFlag, TimelineRow, TimelineRowKeys, TimelineTransport } from "./types"

export interface TimelineProps {
    rows: TimelineRow[]
    keys: Record<string, TimelineRowKeys | undefined>
    /** The clip or scene length in frames: the ruler runs 0 to this. */
    length: number
    fps: number
    playhead: SharedValue<number>
    /** The frame the counter shows (the adapter's current frame). */
    frame: number
    playing?: boolean
    loop?: [number, number] | null
    /** The scene's named events, as flags. */
    events?: TimelineFlag[]
    /** A clip's own marks: read-only, in their own colour. */
    marks?: TimelineFlag[]
    onAction: (action: TimelineAction) => void
    style?: StyleProp<ViewStyle>
    testID?: string
}

const TIMELINE_NAME_WIDTH = 180
const TRANSPORT_HEIGHT = 36
const RULER_HEIGHT = 40
const INDENT = 16
// Frame steps a ruler label may fall on.
const STEPS = [1, 2, 5, 10, 12, 15, 24, 30, 60, 120, 300, 600, 1200]
const MIN_LABEL_PX = 48
// The playhead cap's box: wide enough for "9999", centred on the playhead.
const CAP_W = 48
// Its Keycap's height and side padding (the "sm" size): a label under it steps aside.
const CAP_KEY_H = 18
const CAP_KEY_PAD = 6

/** The rows shown: none under a folded group. */
function visibleRows<R extends { depth: number; kind: string; folded?: boolean }>(rows: R[]): R[] {
    const out: R[] = []
    let foldDepth = -1
    for (const row of rows) {
        if (foldDepth >= 0 && row.depth > foldDepth) continue
        foldDepth = -1
        out.push(row)
        if (row.kind === "group" && row.folded) foldDepth = row.depth
    }
    return out
}

export function Timeline({ rows, keys, length, fps, playhead, frame, playing = false, loop = null, events = [], marks = [], onAction, style, testID = "timeline" }: TimelineProps) {
    const colors = useColors()
    const sizing = useSizing()
    const spacing = useSpacing()
    const t = useTypography()
    const rowH = sizing.controlHeight
    const [lane, setLane] = useState(0)
    const [rowsH, setRowsH] = useState(0)
    const [scrollY, setScrollY] = useState(0)
    const shown = useMemo(() => visibleRows(rows), [rows])
    const bandRows = useMemo(() => rows.map(({ id, depth, kind, folded }) => ({ id, depth, kind, folded })), [rows])
    const onActionRef = useRef(onAction)
    onActionRef.current = onAction
    const send = useCallback((a: TimelineAction) => onActionRef.current(a), [])

    const span = Math.max(1, length)
    // Frames map inside a pad on both sides, as the bands do, so an end key draws whole.
    const pad = spacing.sm
    const x = (f: number) => pad + (f / span) * Math.max(1, lane - 2 * pad)
    const maxScroll = Math.max(0, shown.length * rowH - rowsH)
    const scroll = Math.min(scrollY, maxScroll)

    // The ruler scrubs: whole frames, the shared value set natively.
    const scrubbing = useRef(false)
    const lastScrub = useRef(-1)
    const scrubTo = (localX: number, phase: "live" | "commit") => {
        const f = Math.max(0, Math.min(span, Math.round(((localX - pad) / Math.max(1, lane - 2 * pad)) * span)))
        playhead.value = f
        if (phase === "commit" || f !== lastScrub.current) send({ type: "scrub", frame: f, phase })
        lastScrub.current = f
    }

    const step = STEPS.find(s => x(s) >= MIN_LABEL_PX) ?? STEPS[STEPS.length - 1]!
    const labelWidth = (f: number) => magerie.measureText(`${f}`, { fontSize: t.fontSizeSm })?.width ?? 0
    // A label reads right of its tick; one that would run past the band (the end's) reads left.
    const readsLeft = (f: number) => x(f) + spacing.xs + labelWidth(f) > lane
    const labels: number[] = []
    if (lane > 0) for (let f = 0; f <= span; f += step) labels.push(f)
    // The label before the last one, read left, gives way to it when the two
    // would stand closer than half a label step.
    const last = labels[labels.length - 1]
    if (last !== undefined && labels.length > 1 && readsLeft(last)) {
        const before = labels[labels.length - 2]!
        if (x(before) + spacing.xs + labelWidth(before) > x(last) - spacing.xs - labelWidth(last) - MIN_LABEL_PX / 2) labels.splice(labels.length - 2, 1)
    }
    // A label the playhead's cap covers, even in part, steps aside: no half
    // number shows past the cap's edge.
    const capAt = x(Math.min(Math.max(frame, 0), span))
    const capHalf = Math.max(CAP_KEY_H, labelWidth(Math.round(frame)) + CAP_KEY_PAD * 2) / 2 + 2
    const shownLabels = labels.filter(f => {
        const from = readsLeft(f) ? x(f) - spacing.xs - labelWidth(f) : x(f)
        const to = readsLeft(f) ? x(f) : x(f) + spacing.xs + labelWidth(f)
        return to < capAt - capHalf || from > capAt + capHalf
    })

    const transport = (name: string, what: TimelineTransport, on?: boolean) => (
        <Pressable testID={`${testID}-transport-${what}`} onPress={() => send({ type: "transport", do: what })}
            style={{ width: sizing.controlHeight, height: sizing.controlHeight, borderRadius: sizing.radiusSm, backgroundColor: on ? colors.accentFill : colors.backgroundTertiary, alignItems: "center", justifyContent: "center" }}>
            <Icon name={name} size={sizing.iconSizeSm} color={colors.text} />
        </Pressable>
    )
    const seconds = (frame / Math.max(1, fps)).toFixed(2)

    return (
        <View testID={testID} style={[{ backgroundColor: colors.backgroundSecondary, borderRadius: sizing.radiusMd, borderWidth: 1, borderColor: colors.border, overflow: "hidden" }, style]}>
            <View testID={`${testID}-transport`} style={{ height: TRANSPORT_HEIGHT, flexDirection: "row", alignItems: "center", paddingLeft: spacing.sm, paddingRight: spacing.sm, gap: spacing.xs }}>
                {transport("ui-skip-back", "start")}
                {transport("ui-chevron-left", "back")}
                {transport(playing ? "ui-pause" : "ui-play", "play", playing)}
                {transport("ui-chevron-right", "forward")}
                {transport("ui-repeat", "loop", loop !== null)}
                <View style={{ width: spacing.sm }} />
                <Text testID={`${testID}-counter`} style={{ fontSize: t.fontSizeMd, color: colors.text, fontFamily: "monospace" }}>{`f ${frame} / ${length}`}</Text>
                <Text testID={`${testID}-seconds`} style={{ fontSize: t.fontSizeMd, color: colors.textSecondary, fontFamily: "monospace", marginLeft: spacing.sm }}>{`${seconds} s`}</Text>
            </View>
            <View style={{ height: 1, backgroundColor: colors.border }} />
            <View style={{ flex: 1, flexDirection: "row" }}>
                {/* The names: indented, a chevron folds a group, the key mark keys a row at the playhead. */}
                <View testID={`${testID}-names`} style={{ width: TIMELINE_NAME_WIDTH, overflow: "hidden" }}>
                    <View style={{ height: RULER_HEIGHT }} />
                    <View style={{ flex: 1, overflow: "hidden" }}>
                        <View style={{ position: "absolute", left: 0, right: 0, top: -scroll }}>
                            {shown.map(row => (
                                <View key={row.id} testID={`${testID}-row-${row.id}`} style={{ height: rowH, flexDirection: "row", alignItems: "center", paddingLeft: spacing.sm + row.depth * INDENT, paddingRight: spacing.sm, gap: spacing.xs, backgroundColor: row.picked ? colors.surfaceActive : "transparent" }}>
                                    <View style={{ width: sizing.iconSizeSm }}>
                                        {row.kind === "group" ? (
                                            <Pressable testID={`${testID}-fold-${row.id}`} onPress={() => send({ type: "fold", row: row.id, folded: !row.folded })} style={{ hitSlop: spacing.xs }}>
                                                <Icon name={row.folded ? "ui-chevron-right" : "ui-chevron-down"} size={sizing.iconSizeSm} color={colors.textSecondary} />
                                            </Pressable>
                                        ) : null}
                                    </View>
                                    {row.pickable ? (
                                        <Pressable testID={`${testID}-pick-${row.id}`} onPress={() => send({ type: "pick", row: row.id })} style={{ flex: 1, height: rowH, justifyContent: "center" }}>
                                            <Text testID={`${testID}-label-${row.id}`} numberOfLines={1} style={{ fontSize: t.fontSizeMd, color: colors.text }}>{row.label}</Text>
                                        </Pressable>
                                    ) : (
                                        <Text testID={`${testID}-label-${row.id}`} numberOfLines={1} style={{ flex: 1, fontSize: t.fontSizeMd, color: row.kind === "group" ? colors.text : colors.textSecondary }}>{row.label}</Text>
                                    )}
                                    {row.accessory ?? null}
                                    {row.keyMark ? (
                                        <Pressable testID={`${testID}-key-${row.id}`} onPress={() => send({ type: "key", row: row.id })} style={{ hitSlop: spacing.xs }}>
                                            <Icon name="ui-key" size={sizing.iconSizeSm} color={row.keyMark === "on" ? colors.accent : colors.textSecondary} />
                                        </Pressable>
                                    ) : null}
                                </View>
                            ))}
                        </View>
                    </View>
                </View>
                <View style={{ width: 1, backgroundColor: colors.border }} />
                <View style={{ flex: 1, marginRight: spacing.sm }} onLayout={(e: LayoutEvent) => setLane(e.width)}>
                    {/* The ruler: frames, the loop band, events and marks; press or drag scrubs. */}
                    <View testID={`${testID}-ruler`} style={{ height: RULER_HEIGHT }}
                        onPointerDown={(e: PointerEvent) => {
                            e.stopPropagation()
                            e.currentTarget?.setPointerCapture?.()
                            scrubbing.current = true
                            lastScrub.current = -1
                            scrubTo(e.containerX, "live")
                        }}
                        onPointerMove={(e: PointerEvent) => {
                            if (!scrubbing.current) return
                            e.stopPropagation()
                            scrubTo(e.containerX, "live")
                        }}
                        onPointerUp={(e: PointerEvent) => {
                            if (!scrubbing.current) return
                            e.stopPropagation()
                            scrubbing.current = false
                            scrubTo(e.containerX, "commit")
                        }}>
                        <View style={{ position: "absolute", left: 0, right: 0, top: 0, bottom: 0, pointerEvents: "none" }}>
                            {loop ? <View testID={`${testID}-loop`} style={{ position: "absolute", left: x(loop[0]), width: Math.max(1, x(loop[1]) - x(loop[0])), top: 0, height: 4, backgroundColor: colors.accentFill }} /> : null}
                            {shownLabels.map(f => {
                                const left = readsLeft(f)
                                return (
                                    <View key={f} style={{ position: "absolute", top: 0, flexDirection: left ? "row-reverse" : "row", ...(left ? { right: lane - x(f) - 1 } : { left: x(f) }) }}>
                                        <View style={{ width: 1, height: spacing.sm, backgroundColor: colors.border }} />
                                        <Text testID={`${testID}-tick-${f}`} style={{ marginLeft: left ? 0 : spacing.xs, marginRight: left ? spacing.xs : 0, marginTop: spacing.xs, fontSize: t.fontSizeSm, color: colors.textSecondary }}>{`${f}`}</Text>
                                    </View>
                                )
                            })}
                            {/* Events read right of their flag; a clip's marks left of theirs, so the two can share a frame. */}
                            {events.map(flag => (
                                <View key={`e-${flag.name}`} testID={`${testID}-event-${flag.name}`} style={{ position: "absolute", left: x(flag.frame) - 1, top: 22, flexDirection: "row", alignItems: "center" }}>
                                    <View style={{ width: 2, height: 14, backgroundColor: colors.warning }} />
                                    <Text style={{ fontSize: t.fontSizeSm, fontWeight: t.fontWeightMedium, color: colors.text, marginLeft: spacing.xs }}>{flag.name}</Text>
                                </View>
                            ))}
                            {marks.map(flag => (
                                <View key={`m-${flag.name}`} testID={`${testID}-mark-${flag.name}`} style={{ position: "absolute", right: lane - x(flag.frame) - 1, top: 22, flexDirection: "row", alignItems: "center" }}>
                                    <Text style={{ fontSize: t.fontSizeSm, color: colors.textSecondary, marginRight: spacing.xs }}>{flag.name}</Text>
                                    <View style={{ width: 2, height: 14, backgroundColor: colors.textSecondary }} />
                                </View>
                            ))}
                            <KeyBand testID={`${testID}-ruler-playhead`} rows={[]} keys={{}} first={0} last={span} playhead={playhead} padX={pad} style={{ position: "absolute", left: 0, right: 0, top: 0, bottom: 0 }} />
                            {/* The playhead's cap: the frame it stands on, the handle a scrub reads by. */}
                            <View testID={`${testID}-playhead-cap`} style={{ position: "absolute", left: x(Math.min(Math.max(frame, 0), span)) - CAP_W / 2, width: CAP_W, top: 2, alignItems: "center" }}>
                                <Keycap label={`${Math.round(frame)}`} textTestID={`${testID}-playhead-frame`} backgroundColor={colors.accent} color={colors.textInverse} fontWeight={t.fontWeightSemibold} />
                            </View>
                        </View>
                    </View>
                    {/* The rows: the band draws the keys; blocks rows draw their blocks over it. */}
                    <View style={{ flex: 1, overflow: "hidden" }} onLayout={(e: LayoutEvent) => setRowsH(e.height)}
                        onScroll={(e: { deltaY: number }) => {
                            if (maxScroll <= 0) return false
                            setScrollY(Math.max(0, Math.min(maxScroll, scroll + e.deltaY)))
                            return true
                        }}>
                        <KeyBand testID={`${testID}-band`} rows={bandRows} keys={keys} first={0} last={span} playhead={playhead} rowHeight={rowH} scrollY={scroll} padX={pad} onAction={send}
                            style={{ position: "absolute", left: 0, right: 0, top: 0, bottom: 0 }} />
                        <View style={{ position: "absolute", left: 0, right: 0, top: -scroll, pointerEvents: "box-none" }}>
                            {shown.map((row, i) => (row.blocks ?? []).map(b => (
                                <View key={`${row.id}-${b.from}-${b.label}`} testID={`${testID}-block-${row.id}-${b.from}`}
                                    style={{ position: "absolute", left: x(b.from), width: Math.max(2, x(b.to) - x(b.from) - 2), top: i * rowH + 3, height: rowH - 6, borderRadius: sizing.radiusSm, backgroundColor: b.kind === "clip" ? colors.accentFill : colors.backgroundTertiary, borderWidth: b.kind === "clip" ? 0 : 1, borderColor: colors.warning, justifyContent: "center", paddingLeft: spacing.sm, overflow: "hidden", pointerEvents: "none" }}>
                                    <Text numberOfLines={1} style={{ fontSize: t.fontSizeSm, fontWeight: t.fontWeightMedium, color: colors.text }}>{b.label}</Text>
                                    {(b.marks ?? []).map(m => <View key={m} style={{ position: "absolute", left: x(m) - x(b.from) - 1, top: 0, bottom: 0, width: 2, backgroundColor: colors.text }} />)}
                                </View>
                            )))}
                        </View>
                    </View>
                </View>
            </View>
        </View>
    )
}
