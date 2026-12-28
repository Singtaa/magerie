// What the timelapse recorder costs the main thread around a big stroke
// (#1141): a size-200 Airbrush on a 4096 canvas. Each stroke on a fresh
// canvas and several on one, so the first stroke's Base (the whole canvas,
// CanvasRecorder.h) reads apart from a later stroke's patch.

// Method: stroke-engine-ab's paced loop (one frame per 16 ms from the pen
// down; a frame that overruns starts the next at once), 90 frames of 16 pen
// events at 176 px a frame, then 30 paced idle frames, each a forceRender
// (App::Update, whose drain pumps the recorder). Each frame's wall time is
// Date.now() around its work. Run with MAGERIE_ENCODE_DIAG=1 for the
// recorder's own [TL-MAIN] split of each pump (main-thread ms per step).
//
// Two arms, interleaved in one process so both see the same machine: the
// readback staging pool on its pre-#1141 policy (setReadbackStagingLegacy,
// an exact size class only and a return past 64 MB idle refused) and on the
// current one (ReadbackStagingPool.h). The mirror is written off the main
// thread in both (#1141's first half, merged in m183).
//
// Output: `[info]` lines per stroke: the pen-down frame, the first 3 frames,
// the stroke's max and frames over 16.7 ms, the idle frames' max and sum, the
// stroke's staging (created / reused from the pool), and the recording's frame
// count after the run (liveness: the recorder ran). With MAGERIE_ENCODE_DIAG=1
// each BeginReadback prints its own line, staging new or pooled and its ms.

import React from "react"
import { bench, benchSuite } from "./runner"
import { mountTestHarness, flushAll } from "../framework/utils"
import { View } from "magerie-react"
import { NodeGraph, createGraphNode, type Graph } from "../../src/node-graph"
import { CommandProvider, CommandRegistry } from "../../src/commands"
import { KeybindingsProvider } from "../../src/keybindings"
import { getBrushCategory } from "../../src/brush-simple"
import { brushDefinitionToSettings } from "../../src/brush-library"
import type { BrushSettings } from "../../src/brush"
import { getPaintSession } from "../../src/canvas"

const native = typeof magerie !== "undefined" && !!magerie.canvas && !!magerie.gpu
const NODE_ID = "bench-tl"
const NODE_W = 1100
const NODE_H = 700
const FRAMES = 90
const IDLE = 30
const SPEED = 176
const MOVES = 16
const PERIOD = 16
const SIZE = 200
const RED = { r: 0.85, g: 0.1, b: 0.1 }
const emptyRegistry = new CommandRegistry<{}>()

function airbrush(size: number): BrushSettings {
    const cat = getBrushCategory("airbrush")
    if (!cat) throw new Error("airbrush category missing")
    return brushDefinitionToSettings(cat.recipe, size, RED, 1)
}

function board(): Graph {
    const node = createGraphNode({ type: "image", x: 40, y: 40, id: NODE_ID })
    return {
        nodes: [{
            ...node, width: NODE_W, height: NODE_H,
            params: { ...node.params, canvasWidth: 4096, canvasHeight: 4096 },
        }],
        connections: [],
    }
}

function Board({ brush }: { brush: BrushSettings }) {
    return (
        <CommandProvider getContext={() => ({})} registry={emptyRegistry}>
            <KeybindingsProvider>
                <View style={{ width: 1280, height: 800 }}>
                    <NodeGraph initialGraph={board()} onAction={() => {}} toolMode="brush" brushSettings={brush} />
                </View>
            </KeybindingsProvider>
        </CommandProvider>
    )
}

function mount(): void {
    mountTestHarness(<Board brush={airbrush(SIZE)} />)
    flushAll()
    for (let i = 0; i < 3; i++) { magerie.advanceTime(16); flushAll() }
    magerie.forceRender()
}

interface StrokeCost {
    down: number
    first: number[]
    max: number
    over: number
    idleMax: number
    idleSum: number
}

/** One stroke on the mounted board, row `row` of the zig-zag (so later
 *  strokes on one canvas paint new pixels), a frame per `period` ms (0: as
 *  fast as they run, the unpaced arm), then IDLE paced idle frames. */
function stroke(row: number, period = PERIOD): StrokeCost {
    const el = magerie.findElementByTestId(`node-${NODE_ID}`)
    if (!el) throw new Error("image node not on screen")
    const r = el.getScreenRect()
    const left = r.x + r.width * 0.15, right = r.x + r.width * 0.85
    const top = r.y + r.height * (0.25 + 0.1 * (row % 5)), bottom = Math.min(r.y + r.height * 0.85, top + r.height * 0.3)
    let x = left, y = top, dir = 1
    const d0 = Date.now()
    magerie.injectPointerEvent("down", x, y, { pressure: 1 })
    flushAll()
    magerie.forceRender()
    const down = Date.now() - d0
    const times: number[] = []
    const t0 = Date.now()
    for (let i = 0; i < FRAMES; i++) {
        const due = t0 + (i + 1) * period
        while (Date.now() < due) { /* one frame per period */ }
        const fromX = x
        x += dir * SPEED
        if (x > right || x < left) { dir = -dir; x += 2 * dir * SPEED; y = Math.min(bottom, y + SIZE * 0.25) }
        const f0 = Date.now()
        for (let k = 1; k <= MOVES; k++) {
            magerie.injectPointerEvent("move", fromX + (x - fromX) * (k / MOVES), y, { pressure: 1 })
        }
        flushAll()
        magerie.forceRender()
        magerie.readPixel(Math.round(x), Math.round(y))
        times.push(Date.now() - f0)
    }
    magerie.injectPointerEvent("up", x, y, { pressure: 1 })
    flushAll()
    const idle: number[] = []
    const i0 = Date.now()
    for (let i = 0; i < IDLE; i++) {
        const due = i0 + (i + 1) * PERIOD
        while (Date.now() < due) { /* one frame per period */ }
        const f0 = Date.now()
        magerie.advanceTime(PERIOD)
        flushAll()
        magerie.forceRender()
        idle.push(Date.now() - f0)
    }
    return {
        down,
        first: times.slice(0, 3),
        max: Math.max(...times),
        over: times.filter(t => t > 16.7).length,
        idleMax: Math.max(...idle),
        idleSum: idle.reduce((a, b) => a + b, 0),
    }
}

function info(msg: string): void {
    console.log("  [info] " + msg)
}

function line(label: string, c: StrokeCost): string {
    return `${label} down=${c.down}ms first3=${c.first.join("/")}ms max=${c.max}ms over16.7=${c.over}/${FRAMES} ` +
        `idle max/sum=${c.idleMax}/${c.idleSum}ms`
}

function staging(): string {
    const s = magerie.canvas!.timelapseCaptureStats()
    return `staging created/reused=${s.stagingCreated}/${s.stagingReused}`
}

function recordedFrames(): number {
    const s = getPaintSession(NODE_ID)
    return s ? s.timelapseQueuedFrameCount() : -1
}

benchSuite("timelapse-stroke-cost", () => {
    bench("airbrush 200 on 4096, paced 16 ms (info)", () => {
        if (!native) { info("native canvas unavailable - skipped"); return }
        try {
            for (const rep of [1, 2]) {
                for (const legacy of [true, false]) {
                    magerie.canvas!.setReadbackStagingLegacy(legacy)
                    // Each arm from an empty pool, as a fresh process: the
                    // arm before leaves items idle, and beside any of them
                    // the old policy refuses the Base, hiding its fault.
                    magerie.canvas!.drainReadbackStaging()
                    const arm = `${legacy ? "pool-legacy" : "pool-now   "} rep ${rep}`
                    info(`arm ${arm} begins`)
                    for (let i = 0; i < 2; i++) {
                        mount()
                        magerie.canvas!.resetTimelapseCaptureStats()
                        const c = stroke(0)
                        info(line(`${arm} fresh canvas, stroke ${i + 1}:`, c) + ` ${staging()} frames=${recordedFrames()}`)
                    }
                    mount()
                    for (let i = 0; i < 3; i++) {
                        magerie.canvas!.resetTimelapseCaptureStats()
                        const c = stroke(i)
                        info(line(`${arm} one canvas,   stroke ${i + 1}:`, c) + ` ${staging()} frames=${recordedFrames()}`)
                    }
                }
            }
        } finally {
            magerie.canvas!.setReadbackStagingLegacy(false)
            mountTestHarness(<View />)
            flushAll()
        }
    }, { warmup: 0, iterations: 1 })

    // The stall of #1141 (comment 16891): an unpaced arm hit a 9.6 s frame
    // beside a 10 s Base encode. Unpaced strokes, fresh canvases and one, with
    // MAGERIE_ENCODE_DIAG=1 naming each main-thread wait and each encode's parts.
    bench("airbrush 200 on 4096, unpaced (info)", () => {
        if (!native) { info("native canvas unavailable - skipped"); return }
        try {
            for (let i = 0; i < 3; i++) {
                mount()
                magerie.canvas!.resetTimelapseCaptureStats()
                const c = stroke(0, 0)
                info(line(`unpaced fresh canvas, stroke ${i + 1}:`, c) + ` ${staging()} frames=${recordedFrames()}`)
            }
            mount()
            for (let i = 0; i < 4; i++) {
                magerie.canvas!.resetTimelapseCaptureStats()
                const c = stroke(i, 0)
                info(line(`unpaced one canvas,   stroke ${i + 1}:`, c) + ` ${staging()} frames=${recordedFrames()}`)
            }
        } finally {
            mountTestHarness(<View />)
            flushAll()
        }
    }, { warmup: 0, iterations: 1 })
})
