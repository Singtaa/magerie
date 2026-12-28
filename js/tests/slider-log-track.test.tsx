// @census nodes
// A slider's "log" track: Noise Scale spans
// 0.1..512, and on a linear track a 40 pt drag went 3.2 to 135. On a log track
// each decade gets the same length. Only the drag and the fill move: a typed
// value and the stored value are the same as on a linear track.
//
// A log track from zero: Terrain Height spans 0..100 m, and
// on a linear track 2 px of drag was +1 m on a 1.5 m default, so the land
// jumped. From 0 the track spans three decades below max and still reaches
// 0. The last describe fails any node slider whose linear track moves more
// than a quarter of its default per point.

import React, { useState } from "react"
import {
    describe, test, expect, mountTestHarness, flushAll, advanceFrames, getRect, getElement, elementExists,
    expectElement, auditLayout, dragFromTo, click, pressKey, settle, getTextInputElement,
} from "./framework"
import { View } from "magerie-react"
import { NodeSliderRow, AppOverlayProvider, registerUiIcons, SLIDER_HANDLE_WIDTH } from "../src/components"
import { ThemeProvider, carbonTheme } from "../src/theme"
import { KeybindingsProvider } from "../src/keybindings"
import { CommandProvider, CommandRegistry } from "../src/commands"
import { trackFractionOf, trackValueAt } from "../src/number-drag"
import type { TrackCurve } from "../src/number-drag"
import { nodeRegistry } from "../src/nodes"
import type { SliderParameterSchema } from "../src/nodes/types"
import { NodeGraphWithProviders } from "./node-graph-utils"
import { createGraphNode } from "../src/node-graph"
import type { Graph } from "../src/node-graph/types"
import type { ChangePhase } from "../src/utils"

registerUiIcons()
const registry = new CommandRegistry<{}>()

type Sent = { v: number; phase: ChangePhase }

/** Noise Scale's range, the reason for the log track. */
const MIN = 0.1
const MAX = 512

function Row({ sent, curve, start }: { sent: Sent[]; curve?: TrackCurve; start: number }) {
    const [value, setValue] = useState(start)
    return (
        <NodeSliderRow label="Scale" value={value} min={MIN} max={MAX} step={0.1} curve={curve}
            allowUnbounded="above" entryMax={8192}
            trackTestID="row" valueTestID="row-value"
            onChange={(v, phase) => { sent.push({ v, phase: phase ?? "commit" }); if (phase !== "live") setValue(v) }} />
    )
}

function mount(node: React.ReactNode): void {
    mountTestHarness(
        <CommandProvider getContext={() => ({})} registry={registry}>
            <KeybindingsProvider>
                <ThemeProvider theme={carbonTheme}>
                    <AppOverlayProvider>
                        {/* About a node card's width: the track is ~150 pt. */}
                        <View testID="host" style={{ width: 180, padding: 12 }}>{node}</View>
                    </AppOverlayProvider>
                </ThemeProvider>
            </KeybindingsProvider>
        </CommandProvider>,
    )
    flushAll()
    advanceFrames(2)
    flushAll()
}

/** Flush React and two frames (no waiting: nothing here is async). */
const step = () => { flushAll(); advanceFrames(2); flushAll() }

/** Screen x of a track fraction, inside the handle's inset. */
function xAt(fraction: number): number {
    const r = getRect("row")
    return r.x + SLIDER_HANDLE_WIDTH / 2 + fraction * (r.width - SLIDER_HANDLE_WIDTH)
}

/** Press where `from` sits on the track, drag `dx` points right; the value it commits. */
function dragFrom(sent: Sent[], curve: TrackCurve | undefined, from: number, dx: number): number {
    const x0 = xAt(trackFractionOf(MIN, MAX, curve, from))
    const y = getRect("row").y + getRect("row").height / 2
    dragFromTo(x0, y, x0 + dx, y, { steps: 4 })
    const commits = sent.filter(s => s.phase === "commit")
    return commits[commits.length - 1].v
}

describe("slider log track: the math", () => {
    test("each decade takes the same length; the ends are min and max", () => {
        expect(trackValueAt(MIN, MAX, "log", 0)).toBeCloseTo(MIN, 9)
        expect(trackValueAt(MIN, MAX, "log", 1)).toBeCloseTo(MAX, 6)
        // 0.1 -> 1 and 1 -> 10 span equal lengths.
        const f1 = trackFractionOf(MIN, MAX, "log", 1)
        const f10 = trackFractionOf(MIN, MAX, "log", 10)
        expect(f10 - f1).toBeCloseTo(f1 - 0, 9)
        for (const v of [0.1, 0.37, 3.2, 8, 135, 300, 512]) {
            expect(trackValueAt(MIN, MAX, "log", trackFractionOf(MIN, MAX, "log", v))).toBeCloseTo(v, 6)
        }
    })

    test("linear stays linear; a log curve over a signed range stays linear", () => {
        expect(trackValueAt(0, 100, undefined, 0.37)).toBeCloseTo(37, 9)
        expect(trackValueAt(0, 100, "linear", 0.37)).toBeCloseTo(37, 9)
        expect(trackValueAt(-100, 100, "log", 0.25)).toBeCloseTo(-50, 9)
        expect(trackFractionOf(-100, 100, "log", -50)).toBeCloseTo(0.25, 9)
    })

    test("a log curve from 0: the ends are 0 and max, three decades below max each the same length", () => {
        expect(trackValueAt(0, 100, "log", 0)).toBe(0)
        expect(trackValueAt(0, 100, "log", 1)).toBeCloseTo(100, 6)
        expect(trackFractionOf(0, 100, "log", 0)).toBe(0)
        expect(trackFractionOf(0, 100, "log", 100)).toBeCloseTo(1, 9)
        expect(trackFractionOf(0, 100, "log", 4000)).toBe(1)
        // Shifted by the low end (0.1 here), each decade takes a third.
        const at = (v: number) => trackFractionOf(0, 100, "log", v - 0.1)
        expect(at(1) - at(0.1)).toBeCloseTo(1 / 3, 3)
        expect(at(10) - at(1)).toBeCloseTo(1 / 3, 3)
        for (const v of [0, 0.01, 0.4, 1.5, 23, 100]) {
            expect(trackValueAt(0, 100, "log", trackFractionOf(0, 100, "log", v))).toBeCloseTo(v, 6)
        }
    })

    test("the fraction clamps outside the track (a typed value above max)", () => {
        expect(trackFractionOf(MIN, MAX, "log", 4000)).toBe(1)
        expect(trackFractionOf(MIN, MAX, "log", 0)).toBe(0)
        expect(trackFractionOf(MIN, MAX, undefined, 4000)).toBe(1)
    })
})

describe("slider log track: NodeSliderRow", () => {
    test("layout: the row sits in its host, readable", () => {
        mount(<Row sent={[]} curve="log" start={3.2} />)
        for (const id of ["row", "row-value", "row-handle"]) {
            expectElement(id).toBeVisible()
            expectElement(id).toBeInsideOf("host")
        }
        expectElement("row-value").toMeetWCAG("AA")
        expect(auditLayout("host").filter(i => i.severity === "error")).toEqual([])
    })

    test("a 40 pt drag from 3.2 stays in the same decade; on a linear track it jumps past 100", () => {
        const linear: Sent[] = []
        mount(<Row sent={linear} start={3.2} />)
        expect(getRect("row").width).toBeLessThan(170)
        // The bug as reported: the linear track.
        expect(dragFrom(linear, undefined, 3.2, 40)).toBeGreaterThan(100)

        const log: Sent[] = []
        mount(<Row sent={log} curve="log" start={3.2} />)
        const v = dragFrom(log, "log", 3.2, 40)
        // 40 pt is about a quarter of this track: about one decade of 0.1..512.
        const travel = 40 / (getRect("row").width - SLIDER_HANDLE_WIDTH)
        const expected = trackValueAt(MIN, MAX, "log", trackFractionOf(MIN, MAX, "log", 3.2) + travel)
        expect(Math.abs(v - expected) / expected).toBeLessThan(0.05)
        expect(v).toBeLessThan(60)
    })

    test("the full track still reaches 512, and the far left 0.1", () => {
        const sent: Sent[] = []
        mount(<Row sent={sent} curve="log" start={3.2} />)
        const r = getRect("row")
        const y = r.y + r.height / 2
        dragFromTo(xAt(0.5), y, r.x + r.width + 20, y, { steps: 4 })
        expect(sent[sent.length - 1].v).toBe(MAX)
        dragFromTo(xAt(0.5), y, r.x - 20, y, { steps: 4 })
        expect(sent[sent.length - 1].v).toBeCloseTo(MIN, 9)
    })

    test("the handle sits where the log track puts the value", () => {
        mount(<Row sent={[]} curve="log" start={8} />)
        const h = getRect("row-handle")
        expect(Math.abs(h.x + h.width / 2 - xAt(trackFractionOf(MIN, MAX, "log", 8)))).toBeLessThan(1)
        // Liveness: on a linear track 8 sits near the left end, far from there.
        expect(trackFractionOf(MIN, MAX, "log", 8) - trackFractionOf(MIN, MAX, undefined, 8)).toBeGreaterThan(0.4)
    })

    test("a typed value commits exactly as typed, past max too", () => {
        const sent: Sent[] = []
        mount(<Row sent={sent} curve="log" start={3.2} />)
        for (const [typed, committed] of [["300", 300], ["2000", 2000], ["3.7", 3.7]] as const) {
            click("row-value")
            step()
            expect(elementExists("node-slider-edit")).toBe(true)
            getTextInputElement("node-slider-edit").setText(typed)
            flushAll()
            pressKey("Enter", "Enter")
            step()
            expect(sent[sent.length - 1]).toEqual({ v: committed, phase: "commit" })
        }
    })
})

describe("slider log track: Noise Scale on the board", () => {
    test("Noise Scale X and Y opt in; the stored range and default are unchanged", () => {
        const def = nodeRegistry.get("noise")!
        for (const key of ["scale", "scaleY"]) {
            const s = def.parameters[key] as SliderParameterSchema
            expect(s.curve).toBe("log")
            expect([s.min, s.max, s.default, s.entryMax]).toEqual([0.1, 512, 8, 8192])
        }
    })

    test("a drag on a Noise node's Scale row follows the log track", async () => {
        const noise = createGraphNode({ type: "noise", x: 120, y: 100, id: "n1", params: { scale: 3.2 } })
        const graph: Graph = { nodes: [noise], connections: [] }
        const writes: number[] = []
        mountTestHarness(
            <NodeGraphWithProviders initialGraph={graph}
                onAction={a => { if (a.type === "paramChange" && a.paramKey === "scale" && !a.interim) writes.push(a.value as number) }} />,
        )
        await settle("elementExists('param-track-n1-scale')", () => elementExists("param-track-n1-scale"))
        const r = getElement("param-track-n1-scale")!.getScreenRect()
        const y = r.y + r.height / 2
        // Press on the handle, where 3.2 sits. Its screen width carries the
        // board's zoom, so the travel is read in track lengths.
        const h = getElement("param-track-n1-scale-handle")!.getScreenRect()
        const x0 = h.x + h.width / 2
        dragFromTo(x0, y, x0 + 40, y, { steps: 4 })
        expect(writes.length).toBeGreaterThan(0)
        const v = writes[writes.length - 1]
        const travel = 40 / (r.width - h.width)
        const expected = trackValueAt(MIN, MAX, "log", trackFractionOf(MIN, MAX, "log", 3.2) + travel)
        expect(Math.abs(v - expected) / expected).toBeLessThan(0.1)
        // What the linear track gave for the same travel: the bug.
        expect(trackValueAt(MIN, MAX, undefined, trackFractionOf(MIN, MAX, undefined, 3.2) + travel) / v).toBeGreaterThan(3)
    })
})

describe("slider log track: Terrain Height on the board", () => {
    test("Terrain Height and Size opt in; the stored range and default are unchanged", () => {
        const def = nodeRegistry.get("terrain")!
        const h = def.parameters.height as SliderParameterSchema
        const z = def.parameters.size as SliderParameterSchema
        expect([h.curve, h.min, h.max, h.default, h.step]).toEqual(["log", 0, 100, 1.5, 0.01])
        expect([z.curve, z.min, z.max, z.default]).toEqual(["log", 0.1, 1000, 10])
    })

    test("a drag on Height from 1.5 m: 4 pt moves it under 0.5 m, 40 pt lands between 3 and 15 m", async () => {
        const terrain = createGraphNode({ type: "terrain", x: 120, y: 100, id: "t1", params: { height: 1.5 } })
        const graph: Graph = { nodes: [terrain], connections: [] }
        const writes: number[] = []
        mountTestHarness(
            <NodeGraphWithProviders initialGraph={graph}
                onAction={a => { if (a.type === "paramChange" && a.paramKey === "height" && !a.interim) writes.push(a.value as number) }} />,
        )
        await settle("elementExists('param-track-t1-height')", () => elementExists("param-track-t1-height"))
        const r = getElement("param-track-t1-height")!.getScreenRect()
        const y = r.y + r.height / 2
        const result: Record<number, number> = {}
        for (const dx of [4, 40]) {
            const h = getElement("param-track-t1-height-handle")!.getScreenRect()
            const x0 = h.x + h.width / 2
            const before = writes.length
            dragFromTo(x0, y, x0 + dx, y, { steps: 4 })
            expect(writes.length).toBeGreaterThan(before)
            result[dx] = writes[writes.length - 1]
            // Back to 1.5 for the next drag, as a typed value would.
            dragFromTo(x0 + dx, y, x0, y, { steps: 4 })
            flushAll()
            advanceFrames(2)
            flushAll()
        }
        console.log(`[terrain-dial] 4 pt 1.5 -> ${result[4]}, 40 pt 1.5 -> ${result[40]} (track ${r.width.toFixed(0)} pt)`)
        // Linear on main: 4 pt was about +2 m and 40 pt about +25 m. About 5% a point now.
        expect(`4 pt: ${result[4] - 1.5 < 0.5 && result[4] > 1.5}, 40 pt: ${result[40] > 3 && result[40] < 15}`)
            .toBe("4 pt: true, 40 pt: true")
    })
})

describe("slider log track: no node slider jumps", () => {
    test("no linear node slider moves more than a quarter of its default per point (200 pt track)", () => {
        const coarse: string[] = []
        for (const def of nodeRegistry.getAll()) {
            const params = def.parameters as Record<string, SliderParameterSchema & { hidden?: boolean }>
            const partners = new Set(Object.values(params).map(p => p.rangeWith).filter(Boolean))
            for (const [key, p] of Object.entries(params)) {
                if (p.type !== "slider" || p.curve === "log" || p.hidden || p.rangeWith || partners.has(key)) continue
                // A seed is a name, not an amount.
                if (/seed/i.test(key)) continue
                const def0 = typeof p.default === "number" ? p.default : NaN
                if (!(def0 > 0) || p.min === undefined || p.max === undefined) continue
                const perPoint = (p.max - p.min) / 200 / def0
                if (perPoint > 0.25) coarse.push(`${def.type}.${key} ${(perPoint * 100).toFixed(0)}%`)
            }
        }
        expect(coarse).toEqual([])
    })
})
