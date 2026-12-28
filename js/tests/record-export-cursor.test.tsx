// Record Mode export: the cursor in the video (record/ExportCursor.h). The
// window capture leaves the OS cursor out, so an export's frames draw the one
// the replayed app shows: its brush outline at the live size, or the OS's
// own cursor for the style under the pointer. Each take here is recorded,
// then replayed with the test capture (one frame a tick); every replayed
// frame's drawn cursor is checked against the replayed app's own state.

import React from "react"
import { describe, test, expect, beforeEach, afterEach, advanceFrames, wallSleep, getRect, stubNative, flushAndRender, readRegion } from "./framework"
import { View } from "magerie-react"
import { createGraphNode } from "../src/node-graph"
import type { Graph } from "../src/node-graph/types"
import type { NativeExportEvent } from "../src/magerie"
import { clearCursorImageCache } from "../src/brush"
import { isWindowsPlatform } from "../src/utils"
import { releaseBoard } from "./graph-content-area-harness"
import { recordAndReplay, hand } from "./take-harness"

const fs = () => magerie.fs
const rec = () => magerie.record!
type Drawn = NonNullable<ReturnType<NonNullable<NonNullable<typeof magerie.record>["_exportCursorForTests"]>>>

/** The export's capture, started for the replay's play. */
function exportForReplay(dir: string, events: NativeExportEvent[]) {
    return async () => {
        const started = rec().exportStart({ path: fs().join(dir, "out.mp4"), fps: 60, cursor: true }, (e) => events.push(e))
        expect(started.ok ? "started" : started.error).toBe("started")
        for (let i = 0; i < 50 && events.length === 0; i++) {
            advanceFrames(1)
            await wallSleep(4)
        }
        expect(events.map((e) => e.type)).toEqual(["started"])
    }
}

/** The frame the replay's tick asks for, drawn (a test's frames tick the
 *  player with no render), and its cursor. */
function drawnNow(): Drawn | null {
    flushAndRender()
    return rec()._exportCursorForTests!()
}

function caseDir(): string {
    const dir = fs().join(fs().processCacheDir("record-export-cursor"), `case-${Date.now()}-${Math.round(Math.random() * 1e6)}`)
    fs().mkdir(dir, true)
    return dir
}

function setUp(): void {
    releaseBoard()
    clearCursorImageCache()
    rec()._fakeExportCaptureForTests!(true)
}
function tearDown(): void {
    rec().exportStop()
    rec()._fakeExportCaptureForTests!(false)
    magerie.clearCustomCursor()
    magerie.setCursorOverride("")
    releaseBoard()
}

describe("Record Mode export: the brush outline in the video follows the brush's size", () => {
    beforeEach(setUp)
    afterEach(tearDown)

    test("four Brush Size Up presses mid-take: each frame draws the outline the app gave the OS at that moment, larger after each press", async () => {
        const start = { nodes: [createGraphNode({ type: "image", id: "img1", x: 100, y: 100, width: 620, height: 620 })], connections: [] } as unknown as Graph
        const dir = caseDir()
        const events: NativeExportEvent[] = []
        // The bitmaps the replayed app hands the OS, in order.
        const handed: number[] = []
        let replaying = false
        const realSet = magerie.setCustomCursor
        stubNative(magerie, "setCustomCursor", (buf, w, h, hx, hy, scale) => {
            if (replaying) handed.push(w)
            realSet.call(magerie, buf, w, h, hx, hy, scale)
        })
        const frames: Drawn[] = []
        const outcome = await recordAndReplay({
            start,
            tool: "brush",
            script: async () => {
                const node = getRect("node-img1")
                const x = node.x + node.width / 2, y = node.y + node.height / 2
                await hand.move(x - 20, y, 3)
                await hand.move(x, y, 3)
                for (let i = 0; i < 4; i++) {
                    await hand.key("]", "BracketRight")
                    await hand.pause(120)
                }
                await hand.move(x + 20, y, 3)
                await hand.pause(200)
            },
            replay: {
                beforePlay: async () => {
                    await exportForReplay(dir, events)()
                    replaying = true
                },
                eachFrame: () => {
                    const d = drawnNow()
                    if (d && d.kind !== "") frames.push(d)
                },
            },
        })
        replaying = false
        // Liveness: the take replayed whole, the export drew frames, and the
        // replayed app handed the OS a larger bitmap at each press.
        expect(outcome.dispatched).toBe(outcome.rows)
        expect(frames.length).toBeGreaterThan(30)

        // Every frame over the canvas draws the outline: the app's bitmap,
        // the one it gave the OS last, at its size in points.
        const scale = magerie.getDevicePixelRatio()
        const custom = frames.filter((f) => f.kind === "custom")
        expect(custom.length).toBeGreaterThan(20)
        for (const f of custom) {
            expect(f.drawn).toBe(true)
            expect(f.width).toBeCloseTo(f.customWidth / scale, 3)
        }
        // It grows with each press: the widths drawn, in order, are the size
        // before the first press, then each size the presses handed. The
        // size before is handed before the play, or once it starts, by what
        // ran before (record-replay, in a shard): either way, not a press.
        const drawnSizes: number[] = []
        for (const f of custom) if (drawnSizes[drawnSizes.length - 1] !== f.customWidth) drawnSizes.push(f.customWidth)
        const sizes = handed.filter((w, i) => i === 0 || w !== handed[i - 1])
        const pressed = sizes[0] === drawnSizes[0] ? sizes.slice(1) : sizes
        const seen = `handed ${JSON.stringify(sizes)}, drawn ${JSON.stringify(drawnSizes)}`
        expect(`${pressed.length}: ${seen}`).toBe(`4: ${seen}`)
        expect(pressed).toEqual([...pressed].sort((a, b) => a - b))
        expect(drawnSizes.slice(1)).toEqual(pressed)
        expect(drawnSizes[0]).toBeLessThan(pressed[0])
        // The outline sits on the pointer: its hotspot is the bitmap's middle.
        const last = custom[custom.length - 1]
        expect(Math.abs(last.x + last.width / 2 - last.pointerX)).toBeLessThan(1)
        expect(Math.abs(last.y + last.height / 2 - last.pointerY)).toBeLessThan(1)
        const done = events[1]
        if (!done || done.type !== "finished") throw new Error(`no finished event: ${JSON.stringify(events)}`)
        expect(done.ok).toBe(true)
    })
})

// Cells a take points at, one a cursor style, over the board's empty part.
const CELLS = ["pointer", "text", "ew-resize", "ns-resize", "crosshair", "grab", "move", "not-allowed", "none"] as const
const CELL = { x: 40, y: 600, width: 70, height: 50, gap: 10 }
const cellCentre = (i: number) => ({ x: CELL.x + i * (CELL.width + CELL.gap) + CELL.width / 2, y: CELL.y + CELL.height / 2 })

function Cells() {
    return (
        <View style={{ position: "absolute", left: 0, top: 0, width: 1280, height: 800, pointerEvents: "box-none" }}>
            {CELLS.map((style, i) => (
                <View key={style} testID={`cursor-cell-${style}`}
                    style={{ position: "absolute", left: CELL.x + i * (CELL.width + CELL.gap), top: CELL.y, width: CELL.width, height: CELL.height, backgroundColor: "#3a3a3a", cursor: style }} />
            ))}
        </View>
    )
}

// The export's kind as the platform probe names the cursor it shows.
function shownAs(kind: string): string {
    if (kind === "default") return "arrow"
    // Windows has no hand pair: grab shows its hand, grabbing the move arrows
    // (WindowsWindow.cpp ResolveCursorForCurrentState).
    if (isWindowsPlatform() && kind === "grab") return "pointer"
    if (isWindowsPlatform() && kind === "grabbing") return "move"
    if (kind === "col-resize" || kind === "e-resize" || kind === "w-resize") return "ew-resize"
    if (kind === "row-resize" || kind === "n-resize" || kind === "s-resize") return "ns-resize"
    return kind
}

/** The luminance spread across a drawn cursor's rect, from the frame just
 *  drawn: its art is in the pixels, not only in the rect. */
function inkContrast(d: Drawn): number {
    const px = readRegion({ x: d.x, y: d.y, width: d.width, height: d.height }, { device: true })
    let lo = 255, hi = 0
    for (let y = 0; y < px.height; y++) {
        for (let x = 0; x < px.width; x++) {
            const p = px.at(x, y)
            const l = 0.2126 * p.r + 0.7152 * p.g + 0.0722 * p.b
            lo = Math.min(lo, l)
            hi = Math.max(hi, l)
        }
    }
    return hi - lo
}

/** The take over the cells: the empty board first (the arrow), then each
 *  cell, 8 rows a cell, and back. */
async function pointAtEachCell(): Promise<void> {
    await hand.move(640, 300, 3)
    for (let i = 0; i < CELLS.length; i++) {
        const c = cellCentre(i)
        await hand.move(c.x, c.y, 8)
    }
    await hand.move(640, 300, 3)
    await hand.pause(100)
}

/** Hold the main thread `ms` of wall time, as a loaded machine's late
 *  frame does. */
function stallMainThread(ms: number): void {
    const until = Date.now() + ms
    while (Date.now() < until) { /* the stall */ }
}

describe("Record Mode export: each frame's cursor is the one the replayed app shows", () => {
    beforeEach(setUp)
    afterEach(tearDown)

    test("arrow, hand, text bar, both resizes, crosshair, grab, move, not-allowed and hidden: the kind drawn equals the window's cursor at every frame", async () => {
        const probe = magerie._cursorStateForTests?.()
        if (!probe) throw new Error("this platform has no cursor probe")
        const start = { nodes: [], connections: [] } as unknown as Graph
        const dir = caseDir()
        const events: NativeExportEvent[] = []
        const mismatches: string[] = []
        const seen = new Map<string, Drawn>()
        // Each kind's first frame that drew it, and the frames after that
        // which drew nothing (#1166: an image the platform fails to give is
        // asked for again, so a kind may start undrawn, but once drawn it
        // stays drawn).
        const drawnFirst = new Map<string, Drawn>()
        const lapses: string[] = []
        // The darkest and lightest pixel inside each kind's drawn rect, the
        // first frame it draws: a cursor's art is a dark shape with a light
        // edge or the reverse, so a drawn image shows both.
        const contrast = new Map<string, number>()
        const outcome = await recordAndReplay({
            start,
            tool: "pointer",
            overlay: <Cells />,
            script: pointAtEachCell,
            replay: {
                beforePlay: exportForReplay(dir, events),
                eachFrame: () => {
                    const d = drawnNow()
                    if (!d || d.kind === "") return
                    const shown = magerie._cursorStateForTests!()!.cursor
                    if (shownAs(d.kind) !== shown && mismatches.length < 8) mismatches.push(`at ${d.pointerX},${d.pointerY}: drew ${d.kind}, the window shows ${shown}`)
                    if (!seen.has(d.kind)) seen.set(d.kind, d)
                    if (d.drawn && !drawnFirst.has(d.kind)) drawnFirst.set(d.kind, d)
                    if (!d.drawn && drawnFirst.has(d.kind) && lapses.length < 8) lapses.push(`${d.kind} at ${d.pointerX},${d.pointerY}`)
                    if (d.drawn && !contrast.has(d.kind)) contrast.set(d.kind, inkContrast(d))
                },
            },
        })
        // Liveness: the take replayed whole and reached every cell.
        expect(outcome.dispatched).toBe(outcome.rows)
        expect([...seen.keys()].sort()).toEqual(["default", ...CELLS].sort())
        expect(mismatches).toEqual([])
        // Each kind draws the OS's image for it, but "none", which draws nothing.
        for (const kind of seen.keys()) {
            const expectDrawn = kind !== "none"
            const d = drawnFirst.get(kind)
            expect(`${kind} ${d !== undefined}`).toBe(`${kind} ${expectDrawn}`)
            if (d) expect(d.width * d.height).toBeGreaterThan(64)
            if (d) expect(`${kind} ${(contrast.get(kind) ?? 0) > 120}`).toBe(`${kind} true`)
        }
        expect(lapses).toEqual([])
        const done = events[1]
        if (!done || done.type !== "finished") throw new Error(`no finished event: ${JSON.stringify(events)}`)
        expect(done.ok).toBe(true)
    })

    test("a frame 400 ms late mid-take (the main thread stalled): the take goes on by two video frames only, so every cell's cursor is still in a frame (#1166)", async () => {
        const start = { nodes: [], connections: [] } as unknown as Graph
        const dir = caseDir()
        const events: NativeExportEvent[] = []
        const seen = new Set<string>()
        // The take time and rows the stalled frame moved through.
        let stalled = false
        let before: { nowMs: number; next: number } | null = null
        let across: { ms: number; rows: number; wallMs: number } | null = null
        let stallStart = 0
        const outcome = await recordAndReplay({
            start,
            tool: "pointer",
            overlay: <Cells />,
            script: pointAtEachCell,
            replay: {
                beforePlay: exportForReplay(dir, events),
                eachFrame: () => {
                    const d = drawnNow()
                    const s = rec().playStatus()!
                    if (before && !across) across = { ms: s.nowMs - before.nowMs, rows: s.next - before.next, wallMs: Date.now() - stallStart }
                    if (d && d.kind !== "") seen.add(d.kind)
                    // The stall: on the first frame over the first cell, so
                    // the next frame comes 400 ms late, three cells' worth
                    // of the take's rows due at once.
                    if (!stalled && d?.kind === "pointer") {
                        stalled = true
                        before = { nowMs: s.nowMs, next: s.next }
                        stallStart = Date.now()
                        stallMainThread(400)
                    }
                },
            },
        })
        // Liveness: the take replayed whole, the stall happened over the
        // first cell, and the next frame came that late.
        expect(outcome.dispatched).toBe(outcome.rows)
        expect(stalled).toBe(true)
        if (!across) throw new Error("no frame after the stall")
        const a: { ms: number; rows: number; wallMs: number } = across
        expect(a.wallMs).toBeGreaterThanOrEqual(400)
        // The claim: every cell's cursor is the kind of some frame.
        expect([...seen].sort()).toEqual(["default", ...CELLS].sort())
        // The mechanism: the late frame ran two 60 fps frames' rows at most
        // (33.3 ms; the take's rows are a 16 ms frame or more apart, so 3),
        // not the stall's 400 ms of them (about 25). Counted in rows: the
        // take time read after the frame runs on with the wall through the
        // frame's own work, which load stretches (seen: 48 ms, 2 rows).
        const moved = `${a.rows} rows, ${Math.round(a.ms)} ms of take`
        expect(`${moved}: ${a.rows <= 3}`).toBe(`${moved}: true`)
        expect(rec().playStatus()!.paced).toBeGreaterThan(0)
        const done = events[1]
        if (!done || done.type !== "finished") throw new Error(`no finished event: ${JSON.stringify(events)}`)
        expect(done.ok).toBe(true)
    })

    test("an arrow the platform fails to give once is asked for again: a later frame of the same export draws it (#1166)", async () => {
        const start = { nodes: [], connections: [] } as unknown as Graph
        const dir = caseDir()
        const events: NativeExportEvent[] = []
        const arrows: Drawn[] = []
        let armed = false
        const outcome = await recordAndReplay({
            start,
            tool: "pointer",
            script: async () => {
                await hand.move(640, 300, 3)
                // Longer than the export's 250 ms before it asks again.
                await hand.pause(700)
                await hand.move(660, 310, 3)
                await hand.pause(100)
            },
            replay: {
                beforePlay: async () => {
                    await exportForReplay(dir, events)()
                    armed = rec()._failExportCursorImagesForTests!(1)
                },
                eachFrame: () => {
                    const d = drawnNow()
                    if (d && d.kind === "default") arrows.push(d)
                },
            },
        })
        // Liveness: the seam took, the take replayed whole, and its first
        // arrow found no image.
        expect(armed).toBe(true)
        expect(outcome.dispatched).toBe(outcome.rows)
        expect(arrows.length).toBeGreaterThan(10)
        expect(arrows[0].drawn).toBe(false)
        // The claim: the export asked again, and the arrow draws from then on.
        const first = arrows.findIndex((a) => a.drawn)
        expect(first > 0 ? "drawn later" : "never drawn").toBe("drawn later")
        expect(arrows.slice(first).filter((a) => !a.drawn).length).toBe(0)
        const done = events[1]
        if (!done || done.type !== "finished") throw new Error(`no finished event: ${JSON.stringify(events)}`)
        expect(done.ok).toBe(true)
    })
})
