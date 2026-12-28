// A slider row's drag (#1321): each move writes the value text and the
// track's fill and handle natively (js/src/live/), and React renders nothing
// until the drag ends. A whole row per move was about 12 host elements and
// 4,600 QuickJS allocations; rendering only the two pieces was still React's
// walk to them, about 1,000. The fill has no testID (0 wide at the minimum, a
// collapse to auditLayout), so its edge is read as pixels beside the handle: a
// read over the whole track holds the handle too, and stays green with a fill
// that never moves. These pin that:
// - the row's text, handle and fill follow every move (none freezes mid-drag);
// - a move commits nothing;
// - however the drag ends (release, release outside the window, focus loss,
//   unmount), the row shows the parent's value, and a parent that takes the
//   commit renders once;
// - on the board, the node's own preview follows, and each move's text and
//   fill are on screen by the next frame.

import React from "react"
import { View } from "magerie-react"
import { describe, describeIf, test, expect, mountTestHarness, flushAll, getRect, getText, pointerSequence, readRegion, pixelAt, diffPixels, settle, wallSleep } from "./framework"
import type { Pixels } from "./framework"
import { ThemeProvider } from "../src/theme"
import { NodeSliderRow } from "../src/components"
import { NumberControl } from "../src/node-graph/controls"
import { getCommitCount, getCommitUpdateCount } from "../src/reconciler"
import { isGPUAvailable } from "../src/pipeline"
import type { Graph } from "../src/node-graph"
import { FixtureBuilder } from "../src/fixtures/helpers"
import { DragBoard, dragBoardState, dragParam, frames, quietSpan } from "./test-helpers/dragBoard"

const TRACK = "live-row-track"
const VALUE = "live-row-value"
const HANDLE_WIDTH = 18

let live: Array<{ value: number, phase: string }> = []

function Row({ takesCommit = false }: { takesCommit?: boolean }) {
    // The parent's value stays put through the drag, as NodeGraph's does
    // (an interim write never reaches the UI): only the row can show it.
    // takesCommit: the parent sets its value on the commit, as NodeGraph does.
    const [value, setValue] = React.useState(10)
    return (
        <ThemeProvider>
            <View style={{ width: 240, padding: 20 }}>
                <NodeSliderRow
                    label="Amount"
                    tooltip={{ title: "Amount", description: "How much." }}
                    value={value}
                    min={0}
                    max={100}
                    step={1}
                    trackTestID={TRACK}
                    valueTestID={VALUE}
                    onChange={(v, phase) => {
                        live.push({ value: v, phase: phase ?? "commit" })
                        if (takesCommit && (phase ?? "commit") === "commit") setValue(v)
                    }}
                />
            </View>
        </ThemeProvider>
    )
}

/** Where the handle's centre sits, as a fraction of the track. */
function shownFraction(): number {
    const track = getRect(TRACK)
    const handle = getRect(`${TRACK}-handle`)
    return (handle.x + handle.width / 2 - track.x - HANDLE_WIDTH / 2) / (track.width - HANDLE_WIDTH)
}

// Clear of the handle's shadow, which blurs 3 px past it.
const OFF_HANDLE = 8

/** Where the fill ends, by the track's own pixels: "at the handle" when the
 *  one left of the handle has the colour of the track's start, and the one
 *  right of it the colour of the track's end. The value must keep both ends
 *  clear of the handle: about 8 to 92 of 100 here. */
function fillEdge(): string {
    const track = getRect(TRACK)
    const handle = getRect(`${TRACK}-handle`)
    const y = track.y + track.height / 2
    const at = (x: number) => {
        const p = pixelAt(x, y)
        return `${p.r},${p.g},${p.b}`
    }
    const filled = at(track.x + 5), empty = at(track.x + track.width - 5)
    if (filled === empty) return `unreadable: the track is ${filled} at both ends`
    const left = at(handle.x - OFF_HANDLE), right = at(handle.x + handle.width + OFF_HANDLE)
    if (left === filled && right === empty) return "at the handle"
    return `off the handle: ${left} left of it, ${right} right of it, filled ${filled}, empty ${empty}`
}

describe("slider row drag: the value follows every move (#1321)", () => {
    test("mid-drag, the value text, the handle and the fill show each move's value; release shows the parent's", () => {
        live = []
        mountTestHarness(<Row />)
        flushAll()
        expect(getText(VALUE)).toBe("10")
        const r = getRect(TRACK)
        const y = Math.round(r.y + r.height / 2)
        const xAt = (f: number) => Math.round(r.x + HANDLE_WIDTH / 2 + f * (r.width - HANDLE_WIDTH))
        pointerSequence([{ type: "down", x: xAt(0.3), y }])
        const seen: string[] = []
        for (const f of [0.4, 0.55, 0.7, 0.85]) {
            pointerSequence([{ type: "move", x: xAt(f), y }])
            const sent = live[live.length - 1]
            const shown = shownFraction()
            seen.push(`${sent.phase} ${sent.value}: text ${getText(VALUE)}, handle ${Math.abs(shown - sent.value / 100) < 0.02}, fill ${fillEdge()}`)
        }
        const expected = live.slice(1).map((c) => `live ${c.value}: text ${c.value}, handle true, fill at the handle`)
        expect(seen.length).toBe(4)
        expect(seen.join("; ")).toBe(expected.join("; "))
        pointerSequence([{ type: "up", x: xAt(0.85), y }])
        expect(live[live.length - 1].phase).toBe("commit")
        expect(getText(VALUE)).toBe("10")
        const rest = shownFraction()
        expect(Math.abs(rest - 0.1) < 0.02).toBe(true)
        expect(fillEdge()).toBe("at the handle")
    })

    test("a move commits nothing: the value text, the fill and the handle are written natively", () => {
        live = []
        mountTestHarness(<Row />)
        flushAll()
        const r = getRect(TRACK)
        const y = Math.round(r.y + r.height / 2)
        const xAt = (f: number) => Math.round(r.x + HANDLE_WIDTH / 2 + f * (r.width - HANDLE_WIDTH))
        pointerSequence([{ type: "down", x: xAt(0.2), y }])
        const before = { commits: getCommitCount(), updates: getCommitUpdateCount() }
        const moves = 20
        for (let i = 1; i <= moves; i++) pointerSequence([{ type: "move", x: xAt(0.2 + i * 0.03), y }])
        const after = { commits: getCommitCount(), updates: getCommitUpdateCount() }
        // Liveness: every move reached the row with a new value, and the text shows the last.
        expect(new Set(live.slice(1).map((c) => c.value)).size).toBe(moves)
        expect(getText(VALUE)).toBe(String(live[live.length - 1].value))
        pointerSequence([{ type: "up", x: xAt(0.8), y }])
        expect(`${after.commits - before.commits} commits, ${after.updates - before.updates} host updates over ${moves} moves`)
            .toBe(`0 commits, 0 host updates over ${moves} moves`)
    })

    type End = "up" | "up outside the window" | "the window loses focus" | "unmount"
    for (const end of ["up", "up outside the window", "the window loses focus", "unmount"] as End[]) {
        test(`the drag ends (${end}): the row shows the parent's value, and the next drag works`, () => {
            live = []
            mountTestHarness(<Row />)
            flushAll()
            const r = getRect(TRACK)
            const y = Math.round(r.y + r.height / 2)
            const xAt = (f: number) => Math.round(r.x + HANDLE_WIDTH / 2 + f * (r.width - HANDLE_WIDTH))
            pointerSequence([{ type: "down", x: xAt(0.3), y }])
            for (const f of [0.45, 0.6, 0.75]) pointerSequence([{ type: "move", x: xAt(f), y }])
            // Liveness: mid-drag the row shows the drag's value, not the parent's.
            expect(getText(VALUE)).toBe(String(live[live.length - 1].value))
            expect(getText(VALUE)).not.toBe("10")
            try {
                if (end === "up") pointerSequence([{ type: "up", x: xAt(0.75), y }])
                else if (end === "up outside the window") pointerSequence([{ type: "move", x: -60, y }, { type: "move", x: -120, y: -40 }, { type: "up", x: -120, y: -40 }])
                else if (end === "the window loses focus") expect(magerie.injectWindowDeactivate()).toBe(true)
                else mountTestHarness(<View />)
                flushAll()
                if (end === "unmount") {
                    // A fresh row after one unmounted mid-drag: nothing of the drag is left.
                    mountTestHarness(<Row />)
                    flushAll()
                } else {
                    expect(live[live.length - 1].phase).toBe("commit")
                }
                expect(`text ${getText(VALUE)}, handle at the value ${Math.abs(shownFraction() - 0.1) < 0.02}`).toBe("text 10, handle at the value true")
                // Nothing of the drag is stuck: the next one shows its values and lets go.
                pointerSequence([{ type: "down", x: xAt(0.5), y }, { type: "move", x: xAt(0.65), y }])
                expect(getText(VALUE)).toBe(String(live[live.length - 1].value))
                pointerSequence([{ type: "up", x: xAt(0.65), y }])
                expect(getText(VALUE)).toBe("10")
            } finally {
                if (end === "the window loses focus") magerie._sendOSFocusForTests?.(true)
            }
        })
    }

    test("a parent that takes the commit renders once at release, and the row shows the committed value", () => {
        live = []
        mountTestHarness(<Row takesCommit />)
        flushAll()
        const r = getRect(TRACK)
        const y = Math.round(r.y + r.height / 2)
        const xAt = (f: number) => Math.round(r.x + HANDLE_WIDTH / 2 + f * (r.width - HANDLE_WIDTH))
        pointerSequence([{ type: "down", x: xAt(0.3), y }])
        for (const f of [0.45, 0.6, 0.75]) pointerSequence([{ type: "move", x: xAt(f), y }])
        const c0 = getCommitCount()
        pointerSequence([{ type: "up", x: xAt(0.75), y }])
        const final = live[live.length - 1]
        expect(`${final.phase}; commits at release ${getCommitCount() - c0}; text ${getText(VALUE)}; handle at it ${Math.abs(shownFraction() - final.value / 100) < 0.02}`)
            .toBe(`commit; commits at release 1; text ${final.value}; handle at it true`)
    })
})

const BAR = "live-bar"
const BAR_VALUE = "live-bar-value"

let barLive: Array<{ value: number, phase: string }> = []

/** NumberControl's bar (relative drag, a range, so it has a fill), 0-100 at 10. */
function Bar({ takesCommit = false }: { takesCommit?: boolean }) {
    const [value, setValue] = React.useState(10)
    return (
        <ThemeProvider>
            <View style={{ width: 240, padding: 20 }}>
                <View testID={BAR} style={{ width: 200 }}>
                    <NumberControl
                        label="Amount"
                        value={value}
                        min={0}
                        max={100}
                        step={1}
                        dragMode="relative"
                        valueTestID={BAR_VALUE}
                        onChange={(v, phase) => {
                            barLive.push({ value: v, phase: phase ?? "commit" })
                            if (takesCommit && (phase ?? "commit") === "commit") setValue(v)
                        }}
                    />
                </View>
            </View>
        </ThemeProvider>
    )
}

/** Whether the fill ends where `value` puts it, by one row of the bar's pixels
 *  under its text: the row starts in the fill's colour and changes once, to
 *  the empty bar's, within a point of the value's place. */
function barFill(value: number): string {
    const r = getRect(BAR)
    const row = readRegion({ x: r.x, y: r.y + 21, width: r.width, height: 1 })
    const at = (x: number) => {
        const p = row.at(x, 0)
        return `${p.r},${p.g},${p.b}`
    }
    // 5 in from each end: past the bar's round corners.
    const last = row.width - 5
    const filled = at(5), empty = at(last)
    if (filled === empty) return `unreadable: the bar is ${filled} at both ends`
    let end = 5
    while (at(end) === filled) end++
    // The edge's own pixel may be a blend of the two.
    for (let x = end + 1; x < last; x++) if (at(x) !== empty) return `unreadable: ${at(x)} at ${x}, past the fill's end at ${end}`
    const want = value / 100 * r.width
    return Math.abs(end - want) <= 1 ? "at the value" : `ends at ${end} of ${r.width}, the value is at ${want}`
}

/** A sum over the bar's pixels, its text included: equal when the bar looks
 *  the same again. It cannot tell a fill that moved from a text that did. */
function barSum(): number {
    const r = getRect(BAR)
    const px = readRegion({ x: r.x, y: r.y, width: r.width, height: 24 })
    let t = 0
    for (let i = 0; i < px.data.length; i += 4) t += px.data[i] * 3 + px.data[i + 1] * 5 + px.data[i + 2] * 7
    return t
}

describe("number bar drag: the value follows every move, natively (#1321, 1e)", () => {
    const at = () => {
        const r = getRect(BAR)
        return { x0: Math.round(r.x + 40), y: Math.round(r.y + 12) }
    }

    test("a move writes the value text and fill and commits nothing; release shows the parent's value", () => {
        barLive = []
        mountTestHarness(<Bar />)
        flushAll()
        expect(getText(BAR_VALUE)).toBe("10")
        const { x0, y } = at()
        // Hovered first: the bar's hover background stays through the drag and after.
        pointerSequence([{ type: "move", x: x0, y }])
        flushAll()
        const sum0 = barSum()
        pointerSequence([{ type: "down", x: x0, y }, { type: "move", x: x0 + 6, y }])
        const before = { commits: getCommitCount(), updates: getCommitUpdateCount() }
        const seen: string[] = []
        const moves = 20
        for (let i = 1; i <= moves; i++) {
            pointerSequence([{ type: "move", x: x0 + 6 + i * 3, y }])
            seen.push(`${barLive[barLive.length - 1].value}=${getText(BAR_VALUE)}`)
        }
        const after = { commits: getCommitCount(), updates: getCommitUpdateCount() }
        flushAll()
        const last = barLive[barLive.length - 1].value
        const fill = barFill(last)
        // Liveness: every move reached the bar with a new value.
        expect(new Set(barLive.map((c) => c.value)).size).toBe(moves + 1)
        expect(seen.every((x) => x.split("=")[0] === x.split("=")[1])).toBe(true)
        pointerSequence([{ type: "up", x: x0 + 6 + moves * 3, y }])
        expect(last).toBeGreaterThan(30)
        expect(`fill ${fill}; ${after.commits - before.commits} commits, ${after.updates - before.updates} host updates over ${moves} moves`)
            .toBe(`fill at the value; 0 commits, 0 host updates over ${moves} moves`)
        expect(barLive[barLive.length - 1].phase).toBe("commit")
        flushAll()
        expect(`text ${getText(BAR_VALUE)}; fill ${barFill(10)}; the bar as before ${barSum() === sum0}`).toBe("text 10; fill at the value; the bar as before true")
    })

    type End = "up" | "up outside the window" | "the window loses focus" | "unmount"
    for (const end of ["up", "up outside the window", "the window loses focus", "unmount"] as End[]) {
        test(`the bar's drag ends (${end}): it shows the parent's value, and the next drag works`, () => {
            barLive = []
            mountTestHarness(<Bar />)
            flushAll()
            const { x0, y } = at()
            pointerSequence([{ type: "down", x: x0, y }])
            for (const dx of [8, 16, 24]) pointerSequence([{ type: "move", x: x0 + dx, y }])
            // Liveness: mid-drag the bar shows the drag's value, not the parent's.
            expect(getText(BAR_VALUE)).toBe(String(barLive[barLive.length - 1].value))
            expect(getText(BAR_VALUE)).not.toBe("10")
            try {
                if (end === "up") pointerSequence([{ type: "up", x: x0 + 24, y }])
                else if (end === "up outside the window") pointerSequence([{ type: "move", x: -60, y }, { type: "move", x: -120, y: -40 }, { type: "up", x: -120, y: -40 }])
                else if (end === "the window loses focus") expect(magerie.injectWindowDeactivate()).toBe(true)
                else mountTestHarness(<View />)
                flushAll()
                if (end === "unmount") {
                    mountTestHarness(<Bar />)
                    flushAll()
                } else {
                    expect(barLive[barLive.length - 1].phase).toBe("commit")
                }
                expect(getText(BAR_VALUE)).toBe("10")
                // Nothing of the drag is stuck: the next one shows its values and lets go.
                pointerSequence([{ type: "down", x: x0, y }, { type: "move", x: x0 + 12, y }])
                expect(getText(BAR_VALUE)).toBe(String(barLive[barLive.length - 1].value))
                pointerSequence([{ type: "up", x: x0 + 12, y }])
                expect(getText(BAR_VALUE)).toBe("10")
            } finally {
                if (end === "the window loses focus") magerie._sendOSFocusForTests?.(true)
            }
        })
    }

    test("a parent that takes the bar's commit renders once at release, and the bar shows the committed value", () => {
        barLive = []
        mountTestHarness(<Bar takesCommit />)
        flushAll()
        const { x0, y } = at()
        pointerSequence([{ type: "down", x: x0, y }])
        for (const dx of [8, 16, 24]) pointerSequence([{ type: "move", x: x0 + dx, y }])
        const c0 = getCommitCount()
        pointerSequence([{ type: "up", x: x0 + 24, y }])
        const final = barLive[barLive.length - 1]
        expect(`${final.phase}; commits at release ${getCommitCount() - c0}; text ${getText(BAR_VALUE)}`)
            .toBe(`commit; commits at release 1; text ${final.value}`)
    })
})

function noiseBoard(): { graph: Graph, noise: string } {
    const g = new FixtureBuilder()
    g.addNode({ type: "noise", x: 120, y: 120, label: "Noise", params: { type: "perlin", scale: 4, seed: 7, octaves: 4, width: 256, height: 256 } as never })
    const graph = g.build() as unknown as Graph
    return { graph, noise: graph.nodes.find(n => n.type === "noise")!.id }
}

/** A sum over the node's preview on screen: changes when its picture does. */
function previewSum(nodeId: string): number {
    const px = readRegion(`node-preview-${nodeId}`)
    let s = 0
    for (let i = 0; i < px.data.length; i += 4) s += px.data[i] * 3 + px.data[i + 1] * 5 + px.data[i + 2] * 7
    return s
}

describeIf(isGPUAvailable() && typeof magerie.injectPointerEvent === "function", "slider row drag on the board: the node's preview follows (#1321)", () => {
    test("mid-drag on a Noise's Scale, the value text and the node's own preview change before release", async () => {
        const { graph, noise } = noiseBoard()
        dragBoardState.paramChanges = 0
        dragBoardState.lastParams = new Map()
        mountTestHarness(<DragBoard graph={graph} />)
        flushAll()
        await settle("the Noise preview draws", () => magerie.findElementByTestId(`node-preview-image-${noise}`) !== undefined, {
            budgetMs: 15000,
            diagnose: () => ({ ids: (magerie.getRegisteredTestIds?.() ?? []).filter((i: string) => i.includes(noise) && /preview|output/.test(i)).join(" "), out: dragBoardState.pipe?.engine.getNodeOutput(noise, "out-image")?.type ?? "none" }),
        })
        await wallSleep(200)
        const text0 = getText(`driven-value-${noise}-scale`)
        const sum0 = previewSum(noise)
        let mid = { text: "", sum: 0 }
        const drag = await dragParam(noise, "scale", 1600, () => {
            mid = { text: getText(`driven-value-${noise}-scale`), sum: previewSum(noise) }
        }, 1600 * 0.25)
        // Liveness: the drag sent its moves.
        expect(drag.paramChanges).toBeGreaterThan(20)
        expect(`text changed ${mid.text !== text0}, preview changed ${mid.sum !== sum0}`).toBe("text changed true, preview changed true")
        await settle("the release commits", () => dragBoardState.lastParams.get(noise)?.scale !== undefined)
    })

    test("each move's value text and fill are on screen by the next frame", async () => {
        const { graph, noise } = noiseBoard()
        dragBoardState.paramChanges = 0
        dragBoardState.lastParams = new Map()
        mountTestHarness(<DragBoard graph={graph} />)
        flushAll()
        await settle("the Noise preview draws", () => magerie.findElementByTestId(`node-preview-image-${noise}`) !== undefined, { budgetMs: 15000 })
        await wallSleep(200)
        const text = `driven-value-${noise}-scale`
        const track = `param-track-${noise}-scale`
        // The pixels themselves, not a sum over them: a sum can come out the
        // same for two pictures, which reads as a fill that never moved.
        const same = (a: Pixels, b: Pixels) => a.width === b.width && a.height === b.height && diffPixels(a, b).count === 0
        const shown = () => ({ text: getText(text), x: handleX(), textPixels: readRegion(text), trackPixels: readRegion(track) })
        // A move whose text differs from the last checked state and whose
        // handle is at least 2 px from it (a smaller step can leave the fill's
        // pixels the same): its frame. One frame drawn after it, the text's
        // and the track's pixels must both differ from that state's. The drag
        // sweeps out and back, so a sample counts only if the value is still
        // that far from the checked state when it is read, and none is taken
        // around the turn.
        const handleX = () => getRect(`${track}-handle`).x
        const away = (from: { text: string, x: number }) => getText(text) !== from.text && Math.abs(handleX() - from.x) >= 2
        let last = shown()
        let pend: { frame: number } | null = null
        const late: string[] = []
        let checked = 0
        // Until enough frames were checked, not for a fixed time: a loaded box
        // draws few of them in one sweep (8 of the 11 needed on 16 Dec 2026).
        const SWEEP_MS = 1600
        await dragParam(noise, "scale", { ...quietSpan(SWEEP_MS), until: () => checked > 10 }, undefined, SWEEP_MS, "up", (el) => {
            if (pend && frames() >= pend.frame + 1) {
                const now = shown()
                if (away(last)) {
                    checked++
                    const step = `${last.text} to ${now.text}, handle ${last.x.toFixed(1)} to ${now.x.toFixed(1)}`
                    if (same(now.textPixels, last.textPixels)) late.push(`text at frame ${pend.frame}: ${step}`)
                    if (same(now.trackPixels, last.trackPixels)) late.push(`fill at frame ${pend.frame}: ${step}`)
                }
                last = now
                pend = null
            }
            // The hand turns mid-sweep, and between one sweep and the next.
            const phase = (el / SWEEP_MS) % 1
            const nearTurn = (phase > 0.42 && phase < 0.58) || (el > SWEEP_MS * 0.5 && (phase < 0.08 || phase > 0.92))
            if (!pend && !nearTurn && checked < 40 && away(last)) pend = { frame: frames() }
        })
        expect(checked).toBeGreaterThan(10)
        expect(late).toEqual([])
    })
})
