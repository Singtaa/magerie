// A number in a property row: the value box, which a horizontal drag
// changes (Blender's way: `step` a point, a tenth of it with Shift, the drag
// starting again from where it is when Shift goes down or up) and a
// click opens for typing (Enter commits, Escape drops it, Tab goes to the
// next field, typed maths as every number field: "+0.5", "*2"). A drag
// sends "live" values and one "commit" at the end; typing one "commit".
// PropertyPercent is the same field for a 0 to 1 value shown as a percent,
// with a fill behind the number: its edge follows the drag, so the box's
// width is the whole range (a fill is for percentages only).

import React, { useEffect, useRef, useState } from "react"
import { View, Text } from "../../primitives"
import { TextInput } from "../TextInput"
import { EditBackdrop, useFieldKeys } from "../nodes"
import { useAppOverlay } from "../AppOverlay"
import { isPrimaryPress } from "../contextClick"
import { setTextInputFocused, useTextInputFocusAhead } from "../../keybindings"
import { resolveTypedNumber, shownNumber } from "../../utils"
import { useColors, useSizing, useSpacing, useTypography } from "../../theme"
import type { PointerEvent } from "../../styles"
import type { TextInputElement } from "../../magerie"
import type { PropertyNumberProps, PropertyPercentProps } from "./types"

/** The editor's TextInput: one field types at a time. */
const EDITOR = "property-number-edit"
/** A press that moves less than this is a click, not a drag. */
const DRAG_SLOP = 3

function decimalsOf(step: number): number {
    const s = String(step)
    const dot = s.indexOf(".")
    return dot < 0 ? 0 : s.length - dot - 1
}

export function PropertyNumber(props: PropertyNumberProps) {
    return <NumberField {...props} />
}

const percentText = (v: number) => `${Math.round(v * 100)}%`
const percentValue = (t: string) => parseFloat(t) / 100

export function PropertyPercent({ value, onChange, testID }: PropertyPercentProps) {
    return <NumberField value={value} onChange={onChange} step={0.01} min={0} max={1} format={percentText} parse={percentValue} testID={testID} fill />
}

/** The field; `fill` (PropertyPercent's) draws the value as a bar behind
 *  the number and paces the drag to the box: min to max across its width. */
function NumberField({ value, onChange, step = 0.01, min, max, format, parse, testID, fill }: PropertyNumberProps & { fill?: boolean }) {
    const colors = useColors()
    const sizing = useSizing()
    const spacing = useSpacing()
    const t = useTypography()
    const appOverlay = useAppOverlay()
    const focusAhead = useTextInputFocusAhead()

    const [editing, setEditing] = useState(false)
    const [text, setText] = useState("")
    const [session, setSession] = useState(0)
    const [caretAtEnd, setCaretAtEnd] = useState(false)
    const [live, setLive] = useState<number | null>(null)
    const [boxWidth, setBoxWidth] = useState(0)

    const valueRef = useRef(value)
    valueRef.current = value
    const drag = useRef<{ x: number; from: number; moved: boolean; last: number; fine: boolean } | null>(null)
    const opened = useRef("")
    const closed = useRef(false)
    // Absorbs the blur the unmounting editor fires after an intentional close.
    const skipBlur = useRef(false)

    const clamp = (v: number) => Math.max(min ?? -Infinity, Math.min(max ?? Infinity, v))
    const snap = (v: number, to: number) => Number((Math.round(v / to) * to).toFixed(decimalsOf(to)))
    const show = (v: number) => format ? format(v) : v.toFixed(decimalsOf(step))
    const shown = show(live ?? value)

    const blurEditor = () => {
        (magerie.findElementByTestId?.(EDITOR) as TextInputElement | undefined)?.setFocused(false)
        setTextInputFocused(false)
    }
    const open = (typed?: string) => {
        closed.current = false
        opened.current = show(valueRef.current)
        setText(typed ?? opened.current)
        setCaretAtEnd(typed !== undefined)
        setSession(s => s + 1)
        setEditing(true)
        focusAhead()
    }
    const commit = () => {
        if (closed.current) return
        closed.current = true
        skipBlur.current = true
        const base = parse ? shownNumber(show(valueRef.current)) : valueRef.current
        const typed = resolveTypedNumber(text, base, parse, opened.current)
        if (typed && "value" in typed && Number.isFinite(typed.value)) onChange(clamp(typed.value), "commit")
        setEditing(false)
    }
    const cancel = () => {
        if (skipBlur.current) {
            skipBlur.current = false
            return
        }
        if (closed.current) return
        closed.current = true
        skipBlur.current = true
        setEditing(false)
        blurEditor()
    }
    const keys = useFieldKeys({
        isEditing: editing,
        editorTestID: EDITOR,
        open,
        commit: () => { commit(); blurEditor() },
        cancel: () => { skipBlur.current = false; cancel() },
    })

    // A press anywhere but the editor commits (TextInput blurs only when focus
    // moves to another focusable).
    const commitRef = useRef(commit)
    commitRef.current = commit
    useEffect(() => {
        if (!editing || !appOverlay) return
        appOverlay.setOverlay(<EditBackdrop testID={`${EDITOR}-backdrop`} fieldTestID={EDITOR} onPressOutside={() => commitRef.current()} />)
        return () => appOverlay.setOverlay(null)
    }, [editing, appOverlay])

    const endDrag = () => {
        const d = drag.current
        drag.current = null
        if (!d) return
        if (d.moved) {
            setLive(null)
            onChange(d.last, "commit")
        } else keys.start()
    }

    // Its wrapper takes the value column's width; the box stretches across it.
    const box = {
        height: sizing.controlHeight,
        borderRadius: sizing.radiusSm,
        backgroundColor: colors.backgroundTertiary,
        flexDirection: "row" as const,
        alignItems: "center" as const,
        paddingLeft: spacing.sm,
        paddingRight: spacing.sm,
    }

    if (editing) {
        return (
            <View testID={keys.rootTestID} style={{ flex: 1 }} onPointerDown={(e: PointerEvent) => e.stopPropagation()}>
                <TextInput
                    key={session}
                    testID={EDITOR}
                    value={text}
                    onChangeText={setText}
                    onBlur={cancel}
                    onKeyDown={keys.onEditKeyDown}
                    selection={{ start: caretAtEnd ? text.length : 0, end: text.length }}
                    // Typing: the darker ground, as NumberControl's editor.
                    style={{ ...box, backgroundColor: colors.background, color: colors.text, fontSize: t.fontSizeMd }}
                    autoFocus
                />
            </View>
        )
    }

    return (
        <View testID={keys.rootTestID} style={{ flex: 1 }}>
            {keys.heldInput}
            <View
                testID={testID}
                style={{ ...box, borderWidth: keys.held ? 1 : 0, borderColor: colors.borderFocused, ...(fill ? { overflow: "hidden" as const } : null) }}
                onLayout={fill ? e => setBoxWidth(e.width) : undefined}
                onPointerDown={(e: PointerEvent) => {
                    if (!isPrimaryPress(e)) return
                    e.stopPropagation()
                    drag.current = { x: e.x, from: valueRef.current, moved: false, last: valueRef.current, fine: e.shiftKey }
                    e.currentTarget?.setPointerCapture?.()
                }}
                onPointerMove={(e: PointerEvent) => {
                    const d = drag.current
                    if (!d) return
                    e.stopPropagation()
                    // Shift down or up re-bases: the distance so far keeps the
                    // rate it was dragged at, the rest takes the new one.
                    if (e.shiftKey !== d.fine) {
                        if (d.moved) { d.from = d.last; d.x = e.x }
                        d.fine = e.shiftKey
                    }
                    const dx = e.x - d.x
                    if (!d.moved && Math.abs(dx) < DRAG_SLOP) return
                    d.moved = true
                    // A point: a step, or with a fill the range over the box's
                    // width, so the bar's edge stays under the pointer.
                    const perPoint = fill && min !== undefined && max !== undefined && boxWidth > 0 ? (max - min) / boxWidth : step
                    const grain = e.shiftKey ? step / 10 : step
                    const next = clamp(snap(d.from + dx * (e.shiftKey ? perPoint / 10 : perPoint), grain))
                    if (next === d.last) return
                    d.last = next
                    setLive(next)
                    onChange(next, "live")
                }}
                onPointerUp={(e: PointerEvent) => {
                    if (!drag.current) return
                    e.stopPropagation()
                    endDrag()
                }}
                // The OS took the pointer mid-drag: no up comes, so commit.
                onLostPointerCapture={() => { if (drag.current?.moved) endDrag(); else drag.current = null }}
            >
                {/* A share of the box, so it draws on the first frame, unmeasured. */}
                {fill && min !== undefined && max !== undefined && (
                    <View testID={testID ? `${testID}-fill` : undefined} style={{
                        position: "absolute", left: 0, top: 0, bottom: 0, backgroundColor: colors.accentFill,
                        width: `${Math.max(0, Math.min(1, ((live ?? value) - min) / (max - min || 1))) * 100}%`,
                    }} />
                )}
                <Text testID={testID ? `${testID}-text` : undefined} numberOfLines={1} style={{ flex: 1, fontSize: t.fontSizeMd, color: colors.text }}>{shown}</Text>
            </View>
        </View>
    )
}
