// Stroke-engine A/B (#770): the native and the JS stroke engines on the same
// stroke, compared on what the stroke makes the GPU do (dabs and fused-kernel
// work per frame), unpaced and paced to a fixed frame period.
//
// Why this bench exists (Windows, RTX 3080 at a 166 W power cap, 2026-10-11).
// An unpaced A/B (frames back to back, a readPixel sync per frame, the
// pointer moved a fixed distance per frame: the frame-split method) read the
// native engine as costing 15-30% more stamp GPU time. It does not cost more
// work. With D3D11 timestamps and the counter below on the same stroke, both
// engines gave the kernel the same work (Airbrush size 200 route A: 322-328
// vs 317-318 M thread-dab iterations per frame, the same bins, the same 16F
// target, the same dab mix). The unpaced method measured CPU speed twice
// over:
//
// 1. The GPU clock. Native spends 1-3 ms less CPU per frame, so the GPU idles
//    less between frames (89% vs 60% busy at size 100), and a power-capped
//    GPU clocks down (SM 1382 vs 1579 MHz, nvidia-smi throttle reason SW power
//    cap). Every pass slowed, the identical UI frame too, and cost per unit
//    of work followed the duty cycle, not the engine (size 200: 16.9, 18.0,
//    20.3, 23.4 us per M iterations at 57, 66, 80, 92% busy, the two engines
//    interleaved on that curve).
// 2. The input speed. The pointer moved 176 px per frame, so it moved faster
//    per ms on the engine with shorter frames: route A re-stamped a longer
//    time-based tip zone (+10% dabs at size 100, the same final fires) and
//    route B released more per 60 Hz grid tick (worst frame 560 vs 271 dabs).
//
// Paced to a fixed period both go away. Dabs and work per frame match within
// a few percent, and stamp GPU time matches wherever the GPU has headroom.
// Where it has none (size 200 route A, frames over budget), giving native the
// GPU rest js gets (2 ms of idle per frame: 76% vs 81% busy) brings its cost
// per unit of work to js's (19.9 vs 21.5 us per M iterations), at equal frame
// wall time (8.97 vs 9.09 ms).
//
// This bench on that box (468362a6): unpaced, size 100 reads DIFFERENT WORK
// (route A dabs 1.087 and work 1.065 native / js; route B 0.963 and 0.938, its
// worst frame 1.78x), and route B's worst frame is 1.88x at size 200. Paced at
// 16 ms, every cell reads same work (dabs 0.999-1.005, work 0.996-1.004, worst
// frame 0.85-1.00), and native's frame wall median is the lower in all four.
//
// So an engine A/B paces its frames and compares the work. GPU milliseconds
// on a power-capped GPU are a measure of its clock, which a faster CPU side
// lowers (js/tests/bench/README.md, "GPU time on a power-capped GPU").
//
// Method: the paint-frame-cost board (4096 px canvas on an 1100x700 Image node,
// brush tool), Airbrush at sizes 100 and 200, 90 frames of 16 pointer events
// spanning 176 px (a 1 kHz mouse), a readPixel per frame. The engines flip in
// process before each stroke (setNativeStrokeCoordinator + setNativeDabRouter,
// the switches MAGERIE_STROKE_ENGINE=js sets), in the order native, js, js,
// native, so drift cancels. Per cell: frame wall ms, dabs and kernel work per
// frame (magerie.canvas._fusedDabWorkTake, src/core/canvas/DabTileBins.h), and
// the native / js ratios with a verdict: "same work" when dabs and iterations
// per frame agree within 5%. Date.now() is the only clock (1 ms resolution),
// so the paced period is whole milliseconds. `.\bench.ps1 -Filter stroke-engine-ab`.
//
// A second entry measures the width catch-up (the end taper) on the same
// board: Ink and Pencil with taper on and off, final fires vs re-fires from
// the dab tap (magerie.canvas._dabTap, aux = finalFire), and the lift.

import React from "react"
import { bench, benchSuite } from "./runner"
import { mountTestHarness, flushAll, advanceFrames } from "../framework/utils"
import { View } from "magerie-react"
import { NodeGraph, createGraphNode, type Graph } from "../../src/node-graph"
import { setNativeDabRouter, nativeDabRouterEnabled } from "../../src/node-graph/hooks"
import { CommandProvider, CommandRegistry } from "../../src/commands"
import { KeybindingsProvider } from "../../src/keybindings"
import { getBrushCategory, categoryParams } from "../../src/brush-simple"
import { brushDefinitionToSettings } from "../../src/brush-library"
import {
    setNativeStrokeCoordinator, hasNativeStrokeCoordinator, setStrokeRouteB,
    NATIVE_STROKE_ENGINE_DEFAULT, STROKE_ROUTE_B_DEFAULT, type BrushSettings, type BrushDefinition,
} from "../../src/brush"
import { TapOp } from "../test-helpers"

const native = typeof magerie !== "undefined" && !!magerie.canvas && !!magerie.gpu
const NODE_ID = "bench-paint"
const NODE_W = 1100
const NODE_H = 700
const FRAMES = 90
const SPEED = 176
const MOVES = 16
const RED = { r: 0.85, g: 0.1, b: 0.1 }
const emptyRegistry = new CommandRegistry<{}>()

type Engine = "native" | "js"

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

interface Frame {
    wallMs: number
    dabs: number
    iterations: number
    batches: number
    /** Final fires (births) and catch-up re-fires among the dabs that reached
     *  the canvas, from the dab tap; 0 when the stroke runs without it. */
    finals: number
    refires: number
}

interface StrokeRun {
    /** Pen down, its frame drawn. */
    down: Frame
    frames: Frame[]
    /** Pen up and the frames after it (the end taper re-fires the tip here). */
    lift: Frame
}

/** The Airbrush recipe the engine A/B runs (as the frame-split bench built it). */
function airbrush(size: number): BrushSettings {
    const cat = getBrushCategory("airbrush")
    if (!cat) throw new Error("airbrush category missing")
    return brushDefinitionToSettings(cat.recipe, size, RED, 1)
}

/** A category's brush as a chip click builds it (`categoryParams`: the recipe
 *  with every macro at its default), then `overrides`. */
function categoryBrush(id: string, size: number, overrides: Partial<BrushDefinition> = {}): BrushSettings {
    const cat = getBrushCategory(id)
    if (!cat) throw new Error(`${id} category missing`)
    const def = { ...categoryParams(cat), ...overrides } as unknown as BrushDefinition
    return brushDefinitionToSettings(def, size, RED, 1)
}

/** The tap's records since the last take, as final fires and re-fires
 *  (DabTapOp.Dab, aux = finalFire; 12 words a record, DabStreamTap.h). */
function takeFires(): { finals: number; refires: number } {
    const words = new Uint32Array(magerie.canvas!._dabTapTake())
    let finals = 0, refires = 0
    for (let i = 0; i < words.length; i += 12) {
        if (words[i] !== TapOp.Dab) continue
        if (words[i + 2]) finals++
        else refires++
    }
    return { finals, refires }
}

/** Both switches that MAGERIE_STROKE_ENGINE=js sets, for the next stroke. */
function selectEngine(engine: Engine): void {
    setNativeStrokeCoordinator(engine === "native")
    setNativeDabRouter(engine === "native")
    if (engine === "native" && !(hasNativeStrokeCoordinator() && nativeDabRouterEnabled())) {
        throw new Error("stroke-engine-ab: this build has no native stroke engine")
    }
}

/** One stroke; `periodMs` 0 runs frames back to back, else one frame per
 *  period from the pen down (a frame that overruns starts the next at once).
 *  `size` sets the zig-zag's row step; `tap` counts final fires and re-fires. */
function stroke(engine: Engine, brush: BrushSettings, size: number, routeB: boolean, periodMs: number, tap = false): StrokeRun {
    selectEngine(engine)
    setStrokeRouteB(routeB)
    mountTestHarness(<Board brush={brush} />)
    flushAll()
    advanceFrames(3)
    flushAll()
    const el = magerie.findElementByTestId(`node-${NODE_ID}`)
    if (!el) throw new Error("image node not on screen")
    const r = el.getScreenRect()
    const left = r.x + r.width * 0.15, right = r.x + r.width * 0.85
    const top = r.y + r.height * 0.3, bottom = r.y + r.height * 0.7
    let x = left, y = top, dir = 1
    const canvas = magerie.canvas!
    magerie.forceRender()
    canvas._fusedDabWork(true)
    if (tap) canvas._dabTap(true)
    const sample = (wallMs: number): Frame => {
        const w = canvas._fusedDabWorkTake()
        return { wallMs, dabs: w.dabs, iterations: w.iterations, batches: w.batches, ...(tap ? takeFires() : { finals: 0, refires: 0 }) }
    }
    const frames: Frame[] = []
    let down: Frame | null = null
    let lift: Frame | null = null
    try {
        const d0 = Date.now()
        magerie.injectPointerEvent("down", x, y, { pressure: 1 })
        flushAll()
        magerie.forceRender()
        down = sample(Date.now() - d0)
        const t0 = Date.now()
        for (let i = 0; i < FRAMES; i++) {
            if (periodMs > 0) {
                const due = t0 + (i + 1) * periodMs
                while (Date.now() < due) { /* one frame per period */ }
            }
            const fromX = x
            x += dir * SPEED
            if (x > right || x < left) { dir = -dir; x += 2 * dir * SPEED; y = Math.min(bottom, y + size * 0.5) }
            const f0 = Date.now()
            for (let k = 1; k <= MOVES; k++) {
                magerie.injectPointerEvent("move", fromX + (x - fromX) * (k / MOVES), y, { pressure: 1 })
            }
            flushAll()
            magerie.forceRender()
            magerie.readPixel(Math.round(x), Math.round(y))
            frames.push(sample(Date.now() - f0))
        }
        const l0 = Date.now()
        magerie.injectPointerEvent("up", x, y, { pressure: 1 })
        flushAll()
        advanceFrames(4)
        magerie.forceRender()
        magerie.readPixel(Math.round(x), Math.round(y))
        lift = sample(Date.now() - l0)
    } finally {
        if (tap) canvas._dabTap(false)
        canvas._fusedDabWork(false)
        setNativeStrokeCoordinator(NATIVE_STROKE_ENGINE_DEFAULT)
        setNativeDabRouter(NATIVE_STROKE_ENGINE_DEFAULT)
        setStrokeRouteB(STROKE_ROUTE_B_DEFAULT)
        mountTestHarness(<View />)
        flushAll()
    }
    if (!down || !lift) throw new Error("stroke-engine-ab: the stroke did not finish")
    return { down, frames, lift }
}

interface Cell {
    wall: number[]   // every frame of every rep
    dabs: number[]
    iterations: number[]
    batches: number
}

function q(sorted: number[], p: number): number {
    return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))]
}

const mean = (v: number[]) => v.reduce((a, b) => a + b, 0) / Math.max(1, v.length)
const max = (v: number[]) => v.reduce((a, b) => Math.max(a, b), 0)

function describeCell(c: Cell): string {
    const wall = [...c.wall].sort((a, b) => a - b)
    return `wall ms median/p90/max=${q(wall, 0.5)}/${q(wall, 0.9)}/${wall[wall.length - 1]} ` +
        `dabs/frame mean/max=${mean(c.dabs).toFixed(1)}/${max(c.dabs)} ` +
        `Miters/frame mean/max=${(mean(c.iterations) / 1e6).toFixed(1)}/${(max(c.iterations) / 1e6).toFixed(1)} ` +
        `fused batches=${c.batches}`
}

function info(msg: string): void {
    console.log("  [info] " + msg)
}

benchSuite("stroke-engine-ab", () => {
    bench("native vs js, unpaced and paced (info)", () => {
        if (!native) { info("native canvas unavailable - skipped"); return }
        if (!hasNativeStrokeCoordinator()) { info("no native stroke engine in this build - skipped"); return }
        stroke("native", airbrush(50), 50, true, 0)   // warm-up: shaders, the brush shape, the first mounts
        for (const periodMs of [0, 16]) {
            for (const size of [100, 200]) {
                for (const routeB of [false, true]) {
                    const cells: Record<Engine, Cell> = {
                        native: { wall: [], dabs: [], iterations: [], batches: 0 },
                        js: { wall: [], dabs: [], iterations: [], batches: 0 },
                    }
                    for (const engine of ["native", "js", "js", "native"] as const) {
                        for (const f of stroke(engine, airbrush(size), size, routeB, periodMs).frames) {
                            const c = cells[engine]
                            c.wall.push(f.wallMs)
                            c.dabs.push(f.dabs)
                            c.iterations.push(f.iterations)
                            c.batches += f.batches
                        }
                    }
                    const label = `${periodMs ? `paced ${periodMs}ms` : "unpaced   "} size=${size} route ${routeB ? "B" : "A"}`
                    for (const engine of ["native", "js"] as const) info(`${label} ${engine.padEnd(6)} ${describeCell(cells[engine])}`)
                    const ratio = (f: (c: Cell) => number) => f(cells.native) / Math.max(1e-9, f(cells.js))
                    const dabs = ratio(c => mean(c.dabs))
                    const iters = ratio(c => mean(c.iterations))
                    const worst = ratio(c => max(c.dabs))
                    const same = Math.abs(dabs - 1) <= 0.05 && Math.abs(iters - 1) <= 0.05
                    info(`${label} native/js dabs ${dabs.toFixed(3)} work ${iters.toFixed(3)} worst-frame dabs ${worst.toFixed(2)}: ${same ? "same work" : "DIFFERENT WORK"}`)
                }
            }
        }
    }, { warmup: 0, iterations: 1 })

    // What the width catch-up (the end taper, #248) costs: Ink and Pencil as a
    // chip click builds them (taper on), and with taperEndLength 0 (catch-up
    // off: its convergence time is End Length x WIDTH_CATCHUP_MAX_MS), on the
    // native engine and the shipping route, paced 16 ms, two strokes a case.
    // Per stroke: final fires (births), catch-up re-fires, fires per birth, and
    // the lift (pen up and the frames after it). Per frame: dabs, re-fires,
    // kernel work and wall time. Brush-engine review item 4.
    bench("catch-up fires, taper on and off (info)", () => {
        if (!native) { info("native canvas unavailable - skipped"); return }
        if (!hasNativeStrokeCoordinator()) { info("no native stroke engine in this build - skipped"); return }
        stroke("native", categoryBrush("ink", 50), 50, STROKE_ROUTE_B_DEFAULT, 0)   // warm-up
        for (const id of ["ink", "pencil"]) {
            for (const size of [100, 200]) {
                for (const taper of ["on", "off"] as const) {
                    const brush = categoryBrush(id, size, taper === "off" ? { taperEndLength: 0 } : {})
                    const runs = [0, 1].map(() => stroke("native", brush, size, STROKE_ROUTE_B_DEFAULT, 16, true))
                    const frames = runs.flatMap(r => r.frames)
                    const perStroke = (f: (r: StrokeRun) => number) => mean(runs.map(f))
                    const all = (r: StrokeRun) => [r.down, ...r.frames, r.lift]
                    const finals = perStroke(r => all(r).reduce((a, f) => a + f.finals, 0))
                    const refires = perStroke(r => all(r).reduce((a, f) => a + f.refires, 0))
                    const wall = frames.map(f => f.wallMs).sort((a, b) => a - b)
                    info(
                        `${id.padEnd(6)} size=${size} taper ${taper.padEnd(3)} (start ${brush.taperStartLength ?? 0} end ${brush.taperEndLength ?? 0}) ` +
                        `per stroke: finals ${finals.toFixed(0)} re-fires ${refires.toFixed(0)} fires/birth ${((finals + refires) / Math.max(1, finals)).toFixed(2)} ` +
                        `lift dabs ${perStroke(r => r.lift.dabs).toFixed(0)} (re-fires ${perStroke(r => r.lift.refires).toFixed(0)}) ` +
                        `Miters ${(perStroke(r => r.lift.iterations) / 1e6).toFixed(1)} ms ${perStroke(r => r.lift.wallMs).toFixed(0)}; ` +
                        `per frame: dabs mean/max ${mean(frames.map(f => f.dabs)).toFixed(1)}/${max(frames.map(f => f.dabs))} ` +
                        `re-fires mean/max ${mean(frames.map(f => f.refires)).toFixed(1)}/${max(frames.map(f => f.refires))} ` +
                        `Miters mean/max ${(mean(frames.map(f => f.iterations)) / 1e6).toFixed(1)}/${(max(frames.map(f => f.iterations)) / 1e6).toFixed(1)} ` +
                        `wall ms median/p90/max ${q(wall, 0.5)}/${q(wall, 0.9)}/${wall[wall.length - 1]}`,
                    )
                }
            }
        }
    }, { warmup: 0, iterations: 1 })
})
