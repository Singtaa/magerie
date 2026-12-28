// Capture loss ends a control's drag the way a release would (#500).
//
// When the OS takes pointer capture mid-drag (alt-tab, a modal), no
// pointer-up arrives; the element gets LostPointerCapture instead. A control
// that streams interim values under capture and commits on pointer-up must
// commit there too, or:
//  - the interim stream is never closed by a final commit, so a merge
//    gesture dangles in useGraphHistory and the next unrelated action
//    finalizes it against a stale before-graph (the redo land is wiped);
//  - the drag ref stays armed, so a later plain HOVER over the control keeps
//    dragging it.
// NumberControl and NodeSliderRow already commit on capture loss; these are
// the rest. Each test drags, takes the capture away, then releases off the
// control and hovers back over it: the drag must have committed exactly once
// as final, and the hover must change nothing. Convention (the #500 review):
// a gesture that streamed interim state COMMITS on capture loss.

import React, { useState } from "react"
import { describe, test, expect, mountTestHarness, flushAll, advanceFrames, click, getRect, elementExists, getText, settle, pointerSequence } from "./framework"
import { View } from "magerie-react"
import { Slider, VerticalSlider, HSVColorPicker, ContextMenuProvider } from "../src/components"
import { BrushRangeSlider, CurvePointsEditor } from "../src/node-graph/controls"
import { NodeGraphWithProviders } from "./node-graph-utils"
import type { Graph } from "../src/node-graph/types"
import type { TimelineClip } from "../src/video"

function rectCenter(id: string): { x: number; y: number; w: number; h: number; left: number; top: number } {
    const r = getRect(id)
    return { x: r.x + r.width / 2, y: r.y + r.height / 2, w: r.width, h: r.height, left: r.x, top: r.y }
}

// Press at (x0, y0), drag to (x1, y1), then the OS takes the capture.
function dragThenLoseCapture(x0: number, y0: number, x1: number, y1: number): void {
    pointerSequence([{ type: "down", x: x0, y: y0 }])
    pointerSequence([
        { type: "move", x: (x0 + x1) / 2, y: (y0 + y1) / 2 },
        { type: "move", x: x1, y: y1 },
    ])
    expect(magerie.injectPointerCaptureLoss()).toBe(true)
    flushAll()
}

// The button comes up somewhere else (the other app), then the pointer
// hovers back across the control with no button down.
function releaseElsewhereThenHover(x0: number, y0: number, x1: number, y1: number): void {
    pointerSequence([{ type: "up", x: 2, y: 2 }])
    pointerSequence([
        { type: "move", x: x0, y: y0 },
        { type: "move", x: x1, y: y1 },
    ])
}

describe("capture loss commits a component slider's drag (#500)", () => {
    test("Slider: onChangeEnd once with the dragged value; a later hover moves nothing", () => {
        const changes: number[] = []
        const ends: number[] = []
        function Harness() {
            const [value, setValue] = useState(10)
            return (
                <View testID="cl-slider-host" style={{ width: 300, height: 40, padding: 8 }}>
                    <Slider testID="cl-slider" value={value} min={0} max={100} step={1}
                        onChange={(v) => { changes.push(v as number); setValue(v as number) }}
                        onChangeEnd={(v) => ends.push(v as number)} />
                </View>
            )
        }
        mountTestHarness(<Harness />)
        const r = rectCenter("cl-slider-host")
        dragThenLoseCapture(r.left + 20, r.y, r.left + r.w * 0.8, r.y)
        // Liveness: the drag streamed values before the capture went.
        expect(changes.length > 0).toBe(true)
        expect(ends.length).toBe(1)
        expect(ends[0]).toBe(changes[changes.length - 1])
        const streamed = changes.length
        releaseElsewhereThenHover(r.left + 30, r.y, r.left + r.w * 0.3, r.y)
        expect(changes.length).toBe(streamed)
        expect(ends.length).toBe(1)
    })

    test("VerticalSlider: onChangeEnd once with the dragged value; a later hover moves nothing", () => {
        const changes: number[] = []
        const ends: number[] = []
        function Harness() {
            const [value, setValue] = useState(10)
            return (
                <View style={{ padding: 8 }}>
                    <VerticalSlider testID="cl-vslider" value={value} min={0} max={100} step={1} width={28} height={200}
                        onChange={(v) => { changes.push(v); setValue(v) }}
                        onChangeEnd={(v) => ends.push(v)} />
                </View>
            )
        }
        mountTestHarness(<Harness />)
        const r = rectCenter("cl-vslider-track")
        dragThenLoseCapture(r.x, r.top + r.h - 10, r.x, r.top + 20)
        expect(changes.length > 0).toBe(true)
        expect(ends.length).toBe(1)
        expect(ends[0]).toBe(changes[changes.length - 1])
        const streamed = changes.length
        releaseElsewhereThenHover(r.x, r.top + r.h - 20, r.x, r.top + r.h / 2)
        expect(changes.length).toBe(streamed)
        expect(ends.length).toBe(1)
    })

    test("HSVColorPicker (square and hue bar): onChangeEnd once each; a later hover changes no colour", () => {
        const changes: string[] = []
        const ends: string[] = []
        function Harness() {
            const [color, setColor] = useState("#336699")
            return (
                <View style={{ padding: 8 }}>
                    <HSVColorPicker testID="cl-hsv" color={color}
                        onChange={(c) => { changes.push(c); setColor(c) }}
                        onChangeEnd={(c) => ends.push(c)} />
                </View>
            )
        }
        mountTestHarness(<Harness />)
        const sv = rectCenter("cl-hsv-sv-area")
        dragThenLoseCapture(sv.left + 10, sv.top + 10, sv.left + sv.w - 20, sv.top + sv.h - 30)
        expect(changes.length > 0).toBe(true)
        expect(ends).toEqual([changes[changes.length - 1]])
        let streamed = changes.length
        releaseElsewhereThenHover(sv.left + 20, sv.top + 20, sv.x, sv.y)
        expect(changes.length).toBe(streamed)

        const hue = rectCenter("cl-hsv-hue-bar")
        dragThenLoseCapture(hue.x, hue.top + 10, hue.x, hue.top + hue.h - 20)
        expect(changes.length > streamed).toBe(true)
        expect(ends.length).toBe(2)
        expect(ends[1]).toBe(changes[changes.length - 1])
        streamed = changes.length
        releaseElsewhereThenHover(hue.x, hue.top + 20, hue.x, hue.y)
        expect(changes.length).toBe(streamed)
        expect(ends.length).toBe(2)
    })
})

describe("capture loss commits a node control's interim drag as final (#500)", () => {
    test("BrushRangeSlider: the dragged handle commits once with interim=false; a later hover moves nothing", () => {
        const calls: { which: "min" | "max"; v: number; interim: boolean }[] = []
        mountTestHarness(
            <View testID="cl-range-host" style={{ width: 240, padding: 12 }}>
                <BrushRangeSlider testID="cl-range" label="Size" minValue={0.25} maxValue={0.75}
                    onChangeMin={(v, phase) => calls.push({ which: "min", v, interim: phase === "live" })}
                    onChangeMax={(v, phase) => calls.push({ which: "max", v, interim: phase === "live" })} />
            </View>,
        )
        const r = rectCenter("cl-range")
        // Grab the max handle (right three quarters) and pull it right.
        dragThenLoseCapture(r.left + r.w * 0.75, r.y, r.left + r.w * 0.9, r.y)
        const interim = calls.filter(c => c.interim)
        const final = calls.filter(c => !c.interim)
        expect(interim.length > 0).toBe(true)
        expect(final.length).toBe(1)
        expect(final[0].which).toBe("max")
        expect(final[0].v).toBe(interim[interim.length - 1].v)
        const count = calls.length
        releaseElsewhereThenHover(r.left + r.w * 0.8, r.y, r.left + r.w * 0.6, r.y)
        expect(calls.length).toBe(count)
    })

    test("CurvePointsEditor: a point drag commits once with interim=false; a later hover moves nothing", () => {
        const calls: { pts: { t: number; v: number }[]; interim: boolean }[] = []
        function Harness() {
            const [value, setValue] = useState([{ t: 0.5, v: 0.5 }, { t: 1.5, v: 0.5 }])
            return (
                <View style={{ width: 300, padding: 8 }}>
                    <CurvePointsEditor testID="cl-curve" label="Curve" value={value} duration={2} vMin={0} vMax={1}
                        onChange={(pts, phase) => {
                            calls.push({ pts, interim: phase === "live" })
                            if (phase !== "live") setValue(pts)
                        }} />
                </View>
            )
        }
        mountTestHarness(<Harness />)
        // The handles render once the canvas has its layout width.
        advanceFrames(2)
        expect(elementExists("cl-curve-point-1")).toBe(true)
        expect(elementExists("cl-curve-point-2")).toBe(false)
        const p = rectCenter("cl-curve-point-1")
        dragThenLoseCapture(p.x, p.y, p.x + 30, p.y - 20)
        const interim = calls.filter(c => c.interim)
        const final = calls.filter(c => !c.interim)
        expect(interim.length > 0).toBe(true)
        expect(final.length).toBe(1)
        expect(final[0].pts).toEqual(interim[interim.length - 1].pts)
        expect(final[0].pts[1].t > 1.5).toBe(true)
        const count = calls.length
        const canvas = rectCenter("cl-curve-canvas")
        releaseElsewhereThenHover(canvas.x - 40, canvas.y, canvas.x + 40, canvas.y + 10)
        expect(calls.length).toBe(count)
    })
})

// Video Timeline: clip trim, volume point, transition wedge

function timelineGraph(clips: TimelineClip[]): Graph {
    return {
        nodes: [{
            id: "vt1",
            type: "videoTimeline",
            x: 60, y: 60, width: 520, height: 260,
            label: "Video Timeline",
            inputs: [{ id: "vt1-in-video-1", name: "Video 1", type: "video" }],
            outputs: [{ id: "vt1-out-video", name: "Video", type: "video" }],
            params: { width: 1280, height: 720, fps: 30, tracks: [{ clips }] } as unknown as Record<string, unknown>,
        }],
        connections: [],
    }
}

async function mountTimeline(clips: TimelineClip[]): Promise<void> {
    magerie.setWindowSize(1400, 1200)
    mountTestHarness(
        <ContextMenuProvider>
            <NodeGraphWithProviders initialGraph={timelineGraph(clips)} />
        </ContextMenuProvider>,
    )
    await settle("getRect('timeline-clip-c1').width > 0", () => getRect("timeline-clip-c1").width > 0)
}

const clip = (id: string, start: number, dur: number, extra?: Partial<TimelineClip>): TimelineClip =>
    ({ id, sourceGuid: "gA", timelineStart: start, duration: dur, sourceIn: start, speed: 1, ...extra } as TimelineClip)

describe("capture loss commits a Video Timeline drag (#500)", () => {
    test("clip trim: the trim commits, the trim UI clears, and a later hover trims nothing", async () => {
        await mountTimeline([clip("c1", 0, 2), clip("c2", 3, 2)])
        const r = getRect("timeline-clip-c1")
        // Grab c1's right edge (inside the lanes; c2 starts a second later)
        // and pull it left: a trim-end.
        dragThenLoseCapture(r.x + r.width - 2, r.y + r.height / 2, r.x + r.width - 40, r.y + r.height / 2)
        const trimmed = getRect("timeline-clip-c1").width
        expect(trimmed < r.width - 20).toBe(true)
        expect(getText("timeline-debug-trimdrag-vt1")).toBe("none")
        releaseElsewhereThenHover(r.x + trimmed - 2, r.y + r.height / 2, r.x + trimmed - 30, r.y + r.height / 2)
        expect(getRect("timeline-clip-c1").width).toBe(trimmed)
    })

    test("volume point: the drag commits and a later hover moves no point", async () => {
        await mountTimeline([clip("c1", 0, 4, { volumeRamps: [{ t: 2, v: 1 }] })])
        const before = getText("timeline-debug-volramps-vt1")
        expect(before).toBe("c1:2.00@1.00")
        // The envelope chrome draws on the selected clip.
        click("timeline-clip-c1")
        expect(elementExists("timeline-volpoint-c1-0")).toBe(true)
        const h = getRect("timeline-volpoint-c1-0")
        dragThenLoseCapture(h.x + 5, h.y + 5, h.x + 5, h.y - 15)
        const after = getText("timeline-debug-volramps-vt1")
        expect(after !== before).toBe(true)
        releaseElsewhereThenHover(h.x + 5, h.y - 10, h.x + 5, h.y + 30)
        expect(getText("timeline-debug-volramps-vt1")).toBe(after)
    })

    test("transition wedge: the resize commits and a later hover resizes nothing", async () => {
        await mountTimeline([
            clip("c1", 0, 2, { transitionOut: { type: "dissolve", durationSec: 0.5 } }),
            clip("c2", 2, 2),
        ])
        expect(getText("timeline-debug-transitions-vt1")).toBe("c1:0.5")
        const w = getRect("timeline-wedge-c1")
        dragThenLoseCapture(w.x + w.width / 2, w.y + w.height / 2, w.x + w.width / 2 + 40, w.y + w.height / 2)
        const after = getText("timeline-debug-transitions-vt1")
        expect(after !== "c1:0.5").toBe(true)
        expect(elementExists("timeline-wedge-c1")).toBe(true)
        const w2 = getRect("timeline-wedge-c1")
        releaseElsewhereThenHover(w2.x + w2.width / 2, w2.y + w2.height / 2, w2.x + w2.width / 2 - 30, w2.y + w2.height / 2)
        expect(getText("timeline-debug-transitions-vt1")).toBe(after)
    })
})
