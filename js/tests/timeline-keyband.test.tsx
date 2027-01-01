// The shared timeline's key band (docs/design/shared-timeline.md, phase 1):
// keys drawn natively from typed arrays a row; click, Shift-click, box and
// drag (Alt: scale about the playhead) come back as plain words. A small
// adapter here keeps the keys and applies the words, as an editor's would.

import React, { useState } from "react"
import { describe, test, expect, afterEach, mountTestHarness, getElement, clickAt, dragFromTo, pointerSequence, flushAndRender, expectElement, auditLayout, pixelAt, readRegion } from "./framework"
import { View } from "../src/components"
import { useSharedValue } from "../src/animation"
import type { SharedValue } from "../src/animation"
import { useColors } from "../src/theme"
import { KeyBand, KeyFlag } from "../src/timeline"
import type { TimelineBandAction, TimelineRowKeys, TimelineRowSpec } from "../src/timeline"

const BG = "#1b1c1f"
const ROW_H = 22
// 0 to 60 across 600 px: 10 px a frame.
const W = 600

const ROWS: TimelineRowSpec[] = [
    { id: "ball", depth: 0, kind: "group" },
    { id: "ball.position", depth: 1, kind: "track" },
    { id: "ball.size", depth: 1, kind: "track" },
    { id: "lamp", depth: 0, kind: "group", folded: true },
    { id: "lamp.shown", depth: 1, kind: "track" },
]

function keys(frames: number[], eases: number[], flags?: number[]): TimelineRowKeys {
    return { frames: Float32Array.from(frames), eases: Uint8Array.from(eases), flags: Uint8Array.from(flags ?? frames.map(() => 0)) }
}

function startKeys(): Record<string, TimelineRowKeys> {
    return {
        "ball.position": keys([10, 20, 40], [0, 1, 2]),
        "ball.size": keys([20, 50], [0, 0], [0, KeyFlag.Derived]),
        "lamp.shown": keys([30], [2]),
    }
}

let actions: TimelineBandAction[] = []
let themeColors: { text: string; accent: string } = { text: "#ffffff", accent: "#0000ff" }
let playheadValue: SharedValue<number> | null = null

/** The adapter: keeps the keys, applies select and the drags' commits. */
function Harness() {
    const colors = useColors()
    themeColors = { text: colors.text, accent: colors.accent }
    const playhead = useSharedValue(0)
    playheadValue = playhead
    const [rows] = useState(ROWS)
    const [data, setData] = useState(startKeys)
    const onAction = (a: TimelineBandAction) => {
        actions.push(a)
        setData(old => {
            const next: Record<string, TimelineRowKeys> = { ...old }
            const touch = (row: string) => {
                const k = old[row]!
                if (next[row] === k) next[row] = { frames: k.frames.slice(), eases: k.eases.slice(), flags: k.flags.slice() }
                return next[row]!
            }
            if (a.type === "select") {
                if (a.mode === "set") for (const row of Object.keys(old)) if (old[row]!.flags.some(f => f & KeyFlag.Selected)) touch(row).flags.forEach((f, i, arr) => { arr[i] = f & ~KeyFlag.Selected })
                for (const ref of a.keys) {
                    const k = touch(ref.row)
                    k.flags[ref.index] = a.mode === "toggle" ? k.flags[ref.index]! ^ KeyFlag.Selected : k.flags[ref.index]! | KeyFlag.Selected
                }
            } else if ((a.type === "move" || a.type === "scale") && a.phase === "commit") {
                for (const ref of a.keys) {
                    const k = touch(ref.row)
                    const f = k.frames[ref.index]!
                    k.frames[ref.index] = a.type === "move" ? f + a.by : Math.round(a.about + (f - a.about) * a.factor)
                }
                // Re-sort each touched row on the commit.
                for (const row of Object.keys(next)) {
                    if (next[row] === old[row]) continue
                    const k = next[row]!
                    const order = [...k.frames.keys()].sort((x, y) => k.frames[x]! - k.frames[y]!)
                    next[row] = { frames: Float32Array.from(order, i => k.frames[i]!), eases: Uint8Array.from(order, i => k.eases[i]!), flags: Uint8Array.from(order, i => k.flags[i]!) }
                }
            }
            return next
        })
    }
    return (
        <View testID="band-host" style={{ position: "absolute", left: 20, top: 20, width: W, height: ROW_H * 4, backgroundColor: BG }}>
            <KeyBand testID="band" rows={rows} keys={data} first={0} last={60} playhead={playhead} rowHeight={ROW_H} onAction={onAction} style={{ width: W, height: ROW_H * 4 }} />
        </View>
    )
}

function mount() {
    actions = []
    mountTestHarness(<Harness />)
    flushAndRender()
}

/** Screen point of a frame on a row. */
function at(row: string, frame: number): { x: number; y: number } {
    const el = getElement("band") as unknown as { getScreenRect(): { x: number; y: number }; frameX(f: number): number; rowCenterY(id: string): number }
    const r = el.getScreenRect()
    const y = el.rowCenterY(row)
    if (y < 0) throw new Error(`row ${row} is not shown`)
    return { x: r.x + el.frameX(frame), y: r.y + y }
}

function pixel(p: { x: number; y: number }): [number, number, number] {
    flushAndRender()
    const px = pixelAt(Math.round(p.x), Math.round(p.y))
    return [px.r, px.g, px.b]
}

function hex(c: string): [number, number, number] {
    return [parseInt(c.slice(1, 3), 16), parseInt(c.slice(3, 5), 16), parseInt(c.slice(5, 7), 16)]
}

function near(a: number[], b: number[], tol = 10): boolean {
    return a.every((v, i) => Math.abs(v - b[i]!) <= tol)
}

const describeKeys = (a: TimelineBandAction | undefined) => a && "keys" in a ? a.keys.map(k => `${k.row}#${k.index}`).join(" ") : ""

describe("timeline key band", () => {
    afterEach(() => {
        actions = []
    })

    test("draws each row's keys; a group shows its children's union; a folded group hides its rows; derived keys are hollow", () => {
        mount()
        expectElement("band").toBeVisible()
        expectElement("band").toBeInsideOf("band-host")
        expect(auditLayout("band-host").filter(i => i.severity === "error")).toHaveLength(0)
        const key = hex(themeColors.text), bg = hex(BG)
        console.log(`key ${pixel(at("ball.position", 10))}  gap ${pixel(at("ball.position", 15))}  derived ${pixel(at("ball.size", 50))}`)
        expect(near(pixel(at("ball.position", 10)), key)).toBe(true)
        expect(near(pixel(at("ball.position", 20)), key)).toBe(true)
        expect(near(pixel(at("ball.position", 40)), key)).toBe(true)
        expect(near(pixel(at("ball.position", 15)), bg)).toBe(true)
        // The group row: marks where its children have keys, none elsewhere.
        expect(near(pixel(at("ball", 20)), bg)).toBe(false)
        expect(near(pixel(at("ball", 30)), bg)).toBe(true)
        // Folded: its track hidden, its union still drawn on its own row.
        expect((getElement("band") as unknown as { rowCenterY(id: string): number }).rowCenterY("lamp.shown")).toBe(-1)
        expect(near(pixel(at("lamp", 30)), bg)).toBe(false)
        // A derived key: an outline with the background in the middle.
        const derived = at("ball.size", 50)
        expect(near(pixel(derived), key)).toBe(false)
        expect(near(pixel({ x: derived.x, y: derived.y - 5 }), bg)).toBe(false)
    })

    test("click selects a key, drawn in the accent; Shift-click toggles; a click on nothing clears", () => {
        mount()
        const k20 = at("ball.position", 20), k10 = at("ball.position", 10)
        clickAt(k20.x, k20.y)
        expect(actions.length).toBe(1)
        expect(actions[0]!.type).toBe("select")
        expect(describeKeys(actions[0])).toBe("ball.position#1")
        expect((actions[0] as { mode: string }).mode).toBe("set")
        expect(near(pixel(k20), hex(themeColors.accent))).toBe(true)
        expect(near(pixel(k10), hex(themeColors.text))).toBe(true)
        clickAt(k10.x, k10.y, { modifiers: magerie.Modifier.Shift })
        expect((actions[1] as { mode: string }).mode).toBe("toggle")
        expect(describeKeys(actions[1])).toBe("ball.position#0")
        expect(near(pixel(k10), hex(themeColors.accent))).toBe(true)
        const empty = at("ball.position", 30)
        clickAt(empty.x, empty.y)
        expect(actions[2]!.type).toBe("select")
        expect(describeKeys(actions[2])).toBe("")
        expect(near(pixel(k20), hex(themeColors.text))).toBe(true)
    })

    test("a picked key draws larger and ringed: the ring where an unpicked key has ended, the accent inside it", () => {
        mount()
        const k20 = at("ball.position", 20)
        // A smooth key (an octagon, flats to the sides) ends 5.1 px out at this
        // row height; picked, the accent ends 6.8 px out and the ring 8.1 px.
        const ringAt = { x: k20.x + 7.5, y: k20.y }
        const bg = hex(BG)
        expect(near(pixel(ringAt), bg)).toBe(true)
        clickAt(k20.x, k20.y)
        expect(describeKeys(actions[0])).toBe("ball.position#1")
        // Picked: the accent reaches past the old edge, then the ring in the key
        // colour. Read the last device pixel that lies whole inside 6.7 px (at
        // 100% scale the one at 5.5 px can reach past the edge, #1537): a key
        // left at 5.1 px covers under half of it.
        const left = Math.floor(k20.x), top = Math.floor(k20.y)
        const px = readRegion({ x: left, y: top, width: 9, height: 1 }, { device: true })
        const last = px.at(Math.floor((k20.x + 6.7) * px.scale) - 1 - Math.trunc(left * px.scale), Math.floor(k20.y * px.scale) - Math.trunc(top * px.scale))
        const read = [last.r, last.g, last.b]
        console.log(`picked: centre ${pixel(k20)}  last whole pixel ${read}  7.5 px ${pixel(ringAt)}`)
        expect(near(read, hex(themeColors.accent)), `the accent past 5.1 px: ${read}`).toBe(true)
        // The ring is under 2 px wide, so one of the pixels 6 to 9 px out is wholly in it.
        const ring = [6, 7, 8, 9].map(dx => pixel({ x: k20.x + dx, y: k20.y }))
        expect(ring.some(p => near(p, hex(themeColors.text), 30))).toBe(true)
        // An unpicked key beside it keeps its size.
        const k10 = at("ball.position", 10)
        expect(near(pixel({ x: k10.x + 7.5, y: k10.y }), bg)).toBe(true)
    })

    test("a union mark resolves to its children's keys; a derived key is not selectable", () => {
        mount()
        const ball20 = at("ball", 20)
        clickAt(ball20.x, ball20.y)
        expect(describeKeys(actions[0])).toBe("ball.position#1 ball.size#0")
        const lamp30 = at("lamp", 30)
        clickAt(lamp30.x, lamp30.y)
        expect(describeKeys(actions[1])).toBe("lamp.shown#0")
        // The derived key at 50 is nothing to click: an empty select.
        const d = at("ball.size", 50)
        clickAt(d.x, d.y)
        expect(actions[2]!.type).toBe("select")
        expect(describeKeys(actions[2])).toBe("")
    })

    test("a box selects what it covers (Shift adds), never a derived key", () => {
        mount()
        // Rows ball.position and ball.size, frames 15 to 55.
        const from = at("ball.position", 15), to = at("ball.size", 55)
        dragFromTo(from.x, from.y - 6, to.x, to.y + 6, { steps: 6 })
        const last = actions[actions.length - 1]!
        expect(last.type).toBe("select")
        expect(describeKeys(last)).toBe("ball.position#1 ball.position#2 ball.size#0")
        expect((last as { mode: string }).mode).toBe("set")
        expect(near(pixel(at("ball.position", 40)), hex(themeColors.accent))).toBe(true)
        const a = at("ball.position", 5), b = at("ball.position", 12)
        dragFromTo(a.x, a.y - 6, b.x, b.y + 6, { steps: 4, modifiers: magerie.Modifier.Shift })
        const added = actions[actions.length - 1]!
        expect((added as { mode: string }).mode).toBe("add")
        expect(describeKeys(added)).toBe("ball.position#0")
    })

    test("drag moves a key by whole frames: the band draws it live, then one commit the adapter re-sorts", () => {
        mount()
        const k10 = at("ball.position", 10)
        const to = at("ball.position", 25)
        // Down, then moves to frame 25 with no up: the live drag.
        pointerSequence([
            { type: "down", x: k10.x, y: k10.y },
            { type: "move", x: k10.x + 20, y: k10.y, buttons: 1 },
            { type: "move", x: to.x, y: to.y, buttons: 1 },
        ], { flush: "all" })
        expect(actions[0]!.type).toBe("select")
        const live = actions.filter(a => a.type === "move")
        expect(live.length > 0).toBe(true)
        expect(live.every(a => (a as { phase: string }).phase === "live")).toBe(true)
        expect((live[live.length - 1] as { by: number }).by).toBe(15)
        // Drawn at 25 by the band itself, nothing left at 10.
        expect(near(pixel(at("ball.position", 25)), hex(themeColors.accent))).toBe(true)
        expect(near(pixel(k10), hex(BG))).toBe(true)
        pointerSequence([{ type: "up", x: to.x, y: to.y }])
        const commit = actions[actions.length - 1] as { type: string; by: number; phase: string }
        expect(commit.type).toBe("move")
        expect(commit.phase).toBe("commit")
        expect(commit.by).toBe(15)
        expect(describeKeys(actions[actions.length - 1])).toBe("ball.position#0")
        // The adapter's re-sorted keys: 20, 25, 40.
        expect(near(pixel(at("ball.position", 25)), hex(themeColors.accent))).toBe(true)
        expect(near(pixel(at("ball.position", 20)), hex(themeColors.text))).toBe(true)
        expect(near(pixel(k10), hex(BG))).toBe(true)
    })

    test("Alt-drag scales the selection about the playhead; the playhead is a shared value", () => {
        mount()
        const k10 = at("ball.position", 10), k20 = at("ball.position", 20)
        clickAt(k10.x, k10.y)
        clickAt(k20.x, k20.y, { modifiers: magerie.Modifier.Shift })
        actions = []
        // The playhead at 0; drag the key at 20 to 30: a factor of 1.5.
        const to = at("ball.position", 30)
        dragFromTo(k20.x, k20.y, to.x, to.y, { steps: 5, modifiers: magerie.Modifier.Alt })
        const commit = actions[actions.length - 1] as { type: string; about: number; factor: number; phase: string }
        expect(commit.type).toBe("scale")
        expect(commit.phase).toBe("commit")
        expect(commit.about).toBe(0)
        expect(commit.factor).toBe(1.5)
        expect(describeKeys(actions[actions.length - 1])).toBe("ball.position#0 ball.position#1")
        // 10 and 20 became 15 and 30.
        expect(near(pixel(at("ball.position", 15)), hex(themeColors.accent))).toBe(true)
        expect(near(pixel(at("ball.position", 30)), hex(themeColors.accent))).toBe(true)
        // Moving the shared value moves the playhead line with no React render.
        const line = at("ball.size", 35)
        expect(near(pixel(line), hex(BG))).toBe(true)
        playheadValue!.value = 35
        expect(near(pixel(line), hex(themeColors.accent), 24)).toBe(true)
    })
})
