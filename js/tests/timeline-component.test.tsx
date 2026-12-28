// The shared timeline component (docs/design/shared-timeline.md, phase 2):
// the transport, the ruler (ticks, loop, events and a clip's marks, scrub),
// the rows column (fold, key marks) and the band beside it, over a small
// adapter as an editor's would be.

import React, { useState } from "react"
import { describe, test, expect, afterEach, mountTestHarness, getElement, click, clickAt, dragFromTo, flushAndRender, expectElement, auditLayout, getText, pixelAt, elementExists } from "./framework"
import { View, registerUiIcons } from "../src/components"
import { useSharedValue } from "../src/animation"
import type { SharedValue } from "../src/animation"
import { useColors } from "../src/theme"
import { Timeline } from "../src/timeline"
import type { TimelineAction, TimelineRow, TimelineRowKeys } from "../src/timeline"

const ROWS: TimelineRow[] = [
    { id: "mage", label: "Mage", depth: 0, kind: "group" },
    { id: "mage.clips", label: "Clips", depth: 1, kind: "blocks", blocks: [{ from: 12, to: 48, label: "Cast", kind: "clip", marks: [32] }] },
    { id: "mage.position", label: "Position", depth: 1, kind: "track", keyMark: "off" },
    { id: "fireball", label: "Fireball", depth: 0, kind: "group", folded: true },
    { id: "fireball.shown", label: "Shown", depth: 1, kind: "track", keyMark: "on" },
]

const KEYS: Record<string, TimelineRowKeys> = {
    "mage.position": { frames: Float32Array.from([0, 24]), eases: Uint8Array.from([1, 1]), flags: new Uint8Array(2) },
    "fireball.shown": { frames: Float32Array.from([32]), eases: Uint8Array.from([2]), flags: new Uint8Array(1) },
}

let actions: TimelineAction[] = []
let playheadValue: SharedValue<number> | null = null
let accent = "#000000"

function Harness() {
    accent = useColors().accent
    const playhead = useSharedValue(0)
    playheadValue = playhead
    const [rows, setRows] = useState(ROWS)
    const [frame, setFrame] = useState(0)
    const onAction = (a: TimelineAction) => {
        actions.push(a)
        if (a.type === "fold") setRows(rs => rs.map(r => (r.id === a.row ? { ...r, folded: a.folded } : r)))
        if (a.type === "scrub") setFrame(a.frame)
    }
    return (
        <View testID="timeline-host" style={{ position: "absolute", left: 20, top: 20, width: 900, height: 300 }}>
            <Timeline testID="tl" rows={rows} keys={KEYS} length={72} fps={30} playhead={playhead} frame={frame} loop={[12, 60]}
                events={[{ name: "release", frame: 32 }, { name: "hit", frame: 51 }]} marks={[{ name: "cast.release", frame: 32 }]}
                onAction={onAction} style={{ width: 900, height: 300 }} />
        </View>
    )
}

function mount() {
    registerUiIcons()
    actions = []
    mountTestHarness(<Harness />)
    flushAndRender()
}

type Band = { getScreenRect(): { x: number; y: number; width: number; height: number }; frameX(f: number): number; rowCenterY(id: string): number }
const band = () => getElement("tl-band") as unknown as Band

// The first ruler label past 0, which the playhead's cap at 0 covers.
const firstTick = () => [5, 10, 12, 15, 24, 30].map(f => `tl-tick-${f}`).find(id => elementExists(id)) ?? "tl-tick-none"

function hex(c: string): number[] {
    return [parseInt(c.slice(1, 3), 16), parseInt(c.slice(3, 5), 16), parseInt(c.slice(5, 7), 16)]
}

describe("timeline component", () => {
    afterEach(() => { actions = [] })

    test("lays out the transport, the ruler, the names and the band in the card, readable", () => {
        mount()
        expect(auditLayout("timeline-host").filter(i => i.severity === "error")).toHaveLength(0)
        for (const id of ["tl-transport", "tl-ruler", "tl-names", "tl-band", "tl-label-mage", "tl-label-mage.position", "tl-counter", firstTick(), "tl-event-release", "tl-mark-cast.release", "tl-block-mage.clips-12", "tl-loop"]) {
            expectElement(id).toBeVisible()
            expectElement(id).toBeInsideOf("tl")
        }
        for (const id of ["tl-label-mage", "tl-label-mage.position", "tl-counter", firstTick()]) expectElement(id).toMeetWCAG("AA")
        expect(getText("tl-counter")).toBe("f 0 / 72")
        // The band's rows line up with the names: the same row, the same height.
        const row = getElement("tl-row-mage.position").getScreenRect()
        const b = band()
        expect(Math.abs(b.getScreenRect().y + b.rowCenterY("mage.position") - (row.y + row.height / 2)) <= 1).toBe(true)
        // A block sits at its frames.
        const block = getElement("tl-block-mage.clips-12").getScreenRect()
        expect(Math.abs(block.x - (b.getScreenRect().x + b.frameX(12))) <= 1).toBe(true)
        // An event and a clip's mark on one frame: the mark reads left of it, the event right; no overlap.
        const ev = getElement("tl-event-release").getScreenRect(), mk = getElement("tl-mark-cast.release").getScreenRect()
        expect(mk.x + mk.width <= ev.x + 2).toBe(true)
        // A key at frame 0 and one at the end draw whole: frames map inside the band's pad.
        expect(b.frameX(0) >= 6).toBe(true)
        expect(b.getScreenRect().width - b.frameX(72) >= 6).toBe(true)
        // Folded: Fireball's track is neither named nor drawn.
        expect(magerie.findElementByTestId("tl-label-fireball.shown") ?? null).toBe(null)
        expect(b.rowCenterY("fireball.shown")).toBe(-1)
    })

    test("a chevron folds and opens a group, in names and band alike", () => {
        mount()
        click("tl-fold-fireball")
        expect(actions[actions.length - 1]).toEqual({ type: "fold", row: "fireball", folded: false })
        flushAndRender()
        expectElement("tl-label-fireball.shown").toBeVisible()
        expect(band().rowCenterY("fireball.shown") > 0).toBe(true)
        click("tl-fold-mage")
        expect(actions[actions.length - 1]).toEqual({ type: "fold", row: "mage", folded: true })
        flushAndRender()
        expect(magerie.findElementByTestId("tl-label-mage.position") ?? null).toBe(null)
        expect(band().rowCenterY("mage.position")).toBe(-1)
    })

    test("a key mark sends key for its row", () => {
        mount()
        click("tl-key-mage.position")
        expect(actions[actions.length - 1]).toEqual({ type: "key", row: "mage.position" })
    })

    test("the ruler scrubs: live whole frames, then a commit; the playhead moves on both bands", () => {
        mount()
        const ruler = getElement("tl-ruler").getScreenRect()
        const b = band()
        const xAt = (f: number) => b.getScreenRect().x + b.frameX(f)
        const y = ruler.y + ruler.height / 2
        dragFromTo(xAt(10), y, xAt(40), y, { steps: 6 })
        const scrubs = actions.filter(a => a.type === "scrub") as Array<{ frame: number; phase: string }>
        expect(scrubs.length >= 2).toBe(true)
        expect(scrubs[0]!.frame).toBe(10)
        expect(scrubs.slice(0, -1).every(s => s.phase === "live")).toBe(true)
        expect(scrubs[scrubs.length - 1]).toEqual({ type: "scrub", frame: 40, phase: "commit" } as never)
        expect(playheadValue!.value).toBe(40)
        flushAndRender()
        expect(getText("tl-counter")).toBe("f 40 / 72")
        // The playhead's cap on the ruler reads the frame, centred on the playhead.
        expect(getText("tl-playhead-frame")).toBe("40")
        expectElement("tl-playhead-cap").toBeInsideOf("tl-ruler")
        const cap = getElement("tl-playhead-cap").getScreenRect()
        expect(Math.abs(cap.x + cap.width / 2 - xAt(40)) < 1.5).toBe(true)
        // A ruler label the cap covers steps aside: no half number past its edge.
        const key = getElement("tl-playhead-frame").getScreenRect()
        const shown = Array.from({ length: 73 }, (_, f) => `tl-tick-${f}`).filter(id => elementExists(id))
        expect(shown.length >= 5).toBe(true)
        for (const id of shown) {
            const r = getElement(id).getScreenRect()
            expect(r.x + r.width < key.x - 6 || r.x > key.x + key.width + 6).toBe(true)
        }
        // The playhead line at 40 in the rows, on a track with no key there.
        const p = pixelAt(Math.round(xAt(40)), Math.round(b.getScreenRect().y + b.rowCenterY("mage.position")))
        const a = hex(accent)
        expect(Math.abs(p.r - a[0]!) + Math.abs(p.g - a[1]!) + Math.abs(p.b - a[2]!) < 40).toBe(true)
    })

    test("the transport sends its words", () => {
        mount()
        click("tl-transport-play")
        click("tl-transport-loop")
        click("tl-transport-start")
        expect(actions.map(a => (a.type === "transport" ? a.do : a.type))).toEqual(["play", "loop", "start"])
    })

    test("keys in the component's band still select through to the adapter", () => {
        mount()
        const b = band()
        const r = b.getScreenRect()
        clickAt(r.x + b.frameX(24), r.y + b.rowCenterY("mage.position"))
        const last = actions[actions.length - 1] as { type: string; keys: Array<{ row: string; index: number }> }
        expect(last.type).toBe("select")
        expect(last.keys).toEqual([{ row: "mage.position", index: 1 }])
    })
})
