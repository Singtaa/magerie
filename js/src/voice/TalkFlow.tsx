// The panel's text box (docs/design/voice-notes.md section
// 10.2j): everything said, in one flow, the newest words in view at its
// bottom. A note that goes stays in its place, dimmer. Scrolled up it holds
// still while the talk goes on; its end, or the arrow, follows it again.
// Notes left unread from before stand first. Only rows near the view mount.

import React, { memo, useCallback, useMemo, useRef, useState } from "react"
import { View, Text, Pressable, Button, Icon } from "../components"
import type { ScrollEvent } from "../styles"
import { useColors, useOverlay, useSizing, useSpacing, useTypography } from "../theme"
import { hexToRgb } from "../utils"
import { flowRows, flowTops, rowsInView } from "./flow"
import { deleteLeftVoiceNote, sendLeftVoiceNote } from "./session"
import type { VoiceFlowRow, VoiceFlowSpan, VoiceLeftNote, VoiceState } from "./types"

/** The box's lines before it scrolls, and its least height, points. */
const LINES = 14
const LEAST = 72
/** The arrow's button, from the box's corner. */
const ARROW = 24
/** Heights kept: more than an hour's notes. */
const HEIGHTS_KEPT = 4000

const heights = new Map<string, number>()

/** A row's height as its Text wraps, measured once for each text. */
function heightOf(text: string, fontSize: number, width: number): number {
    const key = `${fontSize}/${width}/${text}`
    const known = heights.get(key)
    if (known !== undefined) return known
    const h = Math.ceil(magerie.measureText(text, { fontSize, maxWidth: width })?.height ?? fontSize * 1.4)
    if (heights.size > HEIGHTS_KEPT) heights.clear()
    heights.set(key, h)
    return h
}

const Row = memo(function Row({ row }: { row: VoiceFlowRow }) {
    const colors = useColors()
    const overlay = useOverlay()
    const typography = useTypography()
    const color: Record<VoiceFlowSpan["as"], string> = {
        words: colors.text, name: colors.accent, live: overlay.titlebarText, gone: overlay.titlebarText, to: colors.accent,
    }
    return (
        <Text
            testID={row.key === "now" ? "voice-notes-text" : `voice-notes-${row.key}`}
            selectable
            style={{ fontSize: typography.fontSizeBase, color: colors.text, textBoxTrim: "none" }}
            segments={row.spans.map((s) => {
                const c = hexToRgb(color[s.as])
                return { text: s.text, r: c.r, g: c.g, b: c.b, a: 1 }
            })}
        />
    )
})

/** A note no agent read before this board was closed: nothing sends it but the person. */
const LeftRow = memo(function LeftRow({ note, i, canSend }: { note: VoiceLeftNote; i: number; canSend: boolean }) {
    const colors = useColors()
    const spacing = useSpacing()
    const typography = useTypography()
    return (
        <View style={{ flexDirection: "row", alignItems: "center", gap: spacing.xs }}>
            <Text testID={`voice-notes-left-${i}`} numberOfLines={1} style={{ flex: 1, fontSize: typography.fontSizeBase, color: colors.text, textOverflow: "ellipsis" }}>{note.words}</Text>
            <Button testID={`voice-notes-left-${i}-send`} label="Send" size="sm" variant="ghost" disabled={!canSend} onPress={() => sendLeftVoiceNote(note.dir)} />
            <Button testID={`voice-notes-left-${i}-delete`} label="Delete" size="sm" variant="ghost" onPress={() => deleteLeftVoiceNote(note.dir)} />
        </View>
    )
})

type Said = Pick<VoiceState, "pieces" | "text" | "live" | "marks" | "left">

/** `width`: the box's, points; `canSend`: an agent is picked, for the left notes. */
export const TalkFlow = memo(function TalkFlow({ pieces, text, live, marks, left, canSend, width }: Said & { canSend: boolean; width: number }) {
    const colors = useColors()
    const overlay = useOverlay()
    const sizing = useSizing()
    const spacing = useSpacing()
    const typography = useTypography()
    const fontSize = typography.fontSizeBase
    const pad = spacing.sm
    /** Where the person scrolled to; null: at the newest words. */
    const [held, setHeld] = useState<number | null>(null)
    // The words being said get shorter at times; their room does not.
    const room = useRef({ notes: 0, height: 0 })

    const { rows, tops, newest } = useMemo(() => {
        const said = flowRows({ pieces, text, live, marks })
        const inner = width - 2 * pad
        if (room.current.notes !== pieces.length || (text === "" && live === "")) room.current = { notes: pieces.length, height: 0 }
        const hs = said.map((row) => {
            const h = heightOf(row.measure, fontSize, inner)
            if (row.key !== "now") return h
            room.current.height = Math.max(room.current.height, h)
            return room.current.height
        })
        const head = left.length > 0 ? [heightOf("1", fontSize, inner), ...left.map(() => sizing.controlHeightSm)] : []
        const all = flowTops([...head, ...hs])
        const last = head.length + said.length
        return { rows: said, tops: all, newest: { top: all[Math.max(0, last - 1)], end: all[last] } }
    }, [pieces, text, live, marks, left, width, pad, fontSize, sizing.controlHeightSm])

    const line = heightOf("1", fontSize, 0)
    const most = Math.ceil(LINES * line)
    const total = tops[tops.length - 1]
    const height = Math.max(LEAST - 2 * pad, Math.min(total, most))
    const end = Math.max(0, total - height)
    const follow = Math.min(end, Math.max(0, Math.max(newest.top, newest.end - 2 * line)))
    const y = held === null ? follow : Math.min(held, end)

    const onScroll = useCallback((e: ScrollEvent) => {
        setHeld((was) => {
            const next = Math.max(0, Math.min(end, (was === null ? follow : Math.min(was, end)) - e.deltaY))
            return Math.abs(next - follow) < 1 ? null : next
        })
    }, [end, follow])

    const { from, to } = rowsInView(tops, y, height)
    const heads = left.length > 0 ? left.length + 1 : 0
    const shown: React.ReactNode[] = []
    for (let i = from; i < to; i++) {
        const key = i >= heads ? rows[i - heads].key : i === 0 ? "left" : left[i - 1].dir
        shown.push(
            <View key={key} style={{ position: "absolute", left: 0, right: 0, top: tops[i] }}>
                {i >= heads ? <Row row={rows[i - heads]} />
                    : i > 0 ? <LeftRow note={left[i - 1]} i={i - 1} canSend={canSend} />
                    : (
                        <Text testID="voice-notes-left-title" style={{ fontSize, color: overlay.titlebarText, textBoxTrim: "none" }}>
                            {left.length === 1 ? "1 note from before was not read" : `${left.length} notes from before were not read`}
                        </Text>
                    )}
            </View>,
        )
    }

    return (
        <View
            testID="voice-notes-flow"
            onScroll={onScroll}
            style={{ height: height + 2 * pad, borderRadius: sizing.radiusSm, backgroundColor: overlay.actionBarWell, padding: pad }}
        >
            <View style={{ flex: 1, overflow: "hidden" }}>
                <View
                    testID="voice-notes-flow-rows"
                    style={{
                        position: "absolute", left: 0, right: 0, top: 0, height: total,
                        transform: [{ translateY: -y }],
                        // Following, the lines glide up; under the person's wheel they go with it.
                        transition: held === null ? "transform 120ms ease-out" : undefined,
                    }}
                >
                    {shown}
                </View>
            </View>
            {held !== null && y < follow && (
                <View style={{ position: "absolute", right: spacing.xs, bottom: spacing.xs }}>
                    <Pressable testID="voice-notes-latest" onPress={() => setHeld(null)}>
                        {({ hovered }) => (
                            <View
                                style={{
                                    width: ARROW, height: ARROW, alignItems: "center", justifyContent: "center", borderRadius: sizing.radiusFull,
                                    backgroundColor: hovered ? colors.surfaceHover : colors.surface,
                                }}
                            >
                                <Icon name="ui-chevron-down" size={sizing.iconSizeSm} color={colors.text} />
                            </View>
                        )}
                    </Pressable>
                </View>
            )}
        </View>
    )
})
