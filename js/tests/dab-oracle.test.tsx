// #770 P0: the dab-stream oracle.
//
// #770 moves the stroke engine (StrokeCoordinator, the catch-up, the routing in
// usePainting) from JS to C++. Before a line of it moves, this file pins what
// today's JS engine sends to the canvas, so the native engine can be held to
// the same stream byte for byte. The player itself is test-helpers/
// strokePlayer.tsx, shared with the brush response probe.
//
// THE SEAM. A test-only tap in the native stroke API (src/core/canvas/
// DabStreamTap.h) records every call that reaches a canvas: BeginStroke with
// every numeric StrokeOpts field, every Dab with every DabOpts field after the
// binding's double-to-float cast, the batch boundaries, Commit, Cancel,
// ClearStrokeLayer, RenderDabs, and the selection mask. Both engines end at
// that seam, so the oracle compares like with like.
//
// THE INPUT. A case is data: the nodes, the brush, and an event list (pointer
// down / move / up with position, pressure, tilt, device time and the
// injected flag; frame ticks; view changes; layer switches). The player runs
// it against a real usePainting with every machine read cut off: the paint
// clock is the case's, the strokes are named by the case (the per-stroke RNG
// seed), requestAnimationFrame is the player's queue, there is no physical
// pointer, and the uptime clock is fixed. Each event is stamped into the tap,
// so a divergence names the event, the batch and the dab. After the last event
// the player keeps the case's frame clock running until nothing is scheduled
// (the lift's settle), and those drain ticks are part of the recorded input.
//
// THE GOLDENS. js/tests/fixtures/dab-oracle/<case>.dabo holds a case's input
// and stream; the compare is byte-exact (floats by their bits). Re-recording
// takes an explicit flag and a bumped format version, and the sentinel test
// fails on any golden that changed without one: see test-helpers/dabOracle.ts
// and docs/dab-oracle.md.
//
// KNOWN RED. Tick rate: today's engine fires births and the catch-up on
// whatever frame runs, so the same hand gives a different stream at 30, 60,
// 120, 144 and 240 Hz and at a different vsync phase. Route B (#770: births at
// sample time, the catch-up on a 60 Hz grid, its re-fires released on a 720 Hz
// sub-grid, events run up to the input watermark) makes them one stream. Until
// then each rate asserts it is STILL different; see KNOWN_RED_TICK_RATES.
//
// Not covered: PressureScratchCanvas (the calibration wizard's pad) runs its
// own coordinator on the wall clock and never reaches usePainting; the live-
// pointer catch-up's synthesis (#488) gates on Date.now(), so the oracle keeps
// it inert (no pointer source) and pins only that injected input is never
// classified. Both are #770 P1 items: the native engine takes the stroke clock.

import { describe, describeIf, test, expect, skip, runState, progress } from "./framework"
import { createDefaultBrushDefinition } from "../src/brush"
import type { BrushSettings } from "../src/brush"
import { presetToBrushSettings, getMalBrushPresets } from "../src/brush-library"
import { getMalSingleton } from "../src/mal"
import { isGPUAvailable } from "../src/pipeline"
import type { BrushNodeParams } from "../src/document"
import {
    checkGolden, checkSentinel, recordFlag, withoutFrames, firstDivergence, countOp, TapOp,
    EPOCH_S, bez, hump, penTimes, stroke, withTicks, imageNode, playCase,
} from "./test-helpers"
import type { NodeSpec, Setup, OracleCase, Path, StrokeSpec, CaseRun } from "./test-helpers"
import { DAB_ORACLE_ENGINES, holds } from "./dab-oracle-engines"
import type { DabOracleEngine } from "./dab-oracle-engines"


// Brushes

const INK = { r: 0.1, g: 0.2, b: 0.7 }
const ROUND: BrushSettings = { size: 8, color: INK, opacity: 1, spacing: 0.1, blendMode: "normal" }
/** Pen Taper End Length 1: a 150 ms catch-up (WIDTH_CATCHUP_MAX_MS). */
const TAPERED: BrushSettings = { ...ROUND, taperEndLength: 1, taperSize: 0.8, taperTip: 0.1 }
/** Everything per-dab at once: pressure size + opacity, tilt size, scatter,
 *  spacing jitter, rotation scatter, and a 90 ms catch-up. The edge inputs
 *  run through this. */
const DYNAMIC: BrushSettings = {
    ...ROUND,
    size: 10,
    dynamics: { size: { min: 0.2, max: 1, curve: 1.5 }, opacity: { min: 0.4, max: 1, curve: 1 } },
    tiltSize: 0.4,
    spacingJitter: 0.3,
    jitterLateral: 0.2,
    rotationScatter: 0.5,
    taperEndLength: 0.6,
    taperSize: 0.7,
    taperTip: 0.2,
}
const WET: BrushSettings = {
    ...ROUND, size: 10, pull: 0.6, wetMixBlur: 0.4, dilution: 0.5, charge: 0.8, renderingMode: "intenseBlending",
}

const ONE_NODE = [imageNode("A", 0, 0, 256, 256)]
const T60 = { anchor: 1000, hz: 60 }

// The cases

function oneStroke(name: string, brush: BrushSettings, spec: Omit<StrokeSpec, "at">, extra: Partial<Setup> = {}, nodes = ONE_NODE, ticks = T60): OracleCase {
    const setup: Setup = { nodes, brush, ticks, ...extra }
    return { name, setup, events: withTicks(stroke({ at: 1000, ...spec }), ticks) }
}

const S_CURVE = bez(40, 200, 128, 20, 220, 180)

function coreCases(): OracleCase[] {
    const cases: OracleCase[] = []

    cases.push(oneStroke("pen/plain-60hz", ROUND, { hz: 240, n: 60, path: S_CURVE }))
    cases.push(oneStroke("pen/taper-end-150ms", TAPERED, { hz: 240, n: 60, path: S_CURVE, liftMs: 2 }))
    cases.push(oneStroke("mouse/synthetic-taper-37ms", ROUND,
        { hz: 125, n: 30, path: S_CURVE, device: "mouse", pressure: () => 0.5, liftMs: 2 }))
    cases.push(oneStroke("settle/pen-taper-end", TAPERED,
        { hz: 240, n: 60, path: S_CURVE, liftMs: 1 }, { settle: true }))
    cases.push(oneStroke("settle/mouse-end-taper-freeze", ROUND,
        { hz: 125, n: 30, path: S_CURVE, device: "mouse", pressure: () => 0.5, liftMs: 1 }, { settle: true }))

    // A shape texture made at run time: the tap names it by its pixels (the
    // library cases' shapes and grains are named by their files).
    cases.push(oneStroke("texture/uploaded-shape", TAPERED,
        { hz: 240, n: 48, path: S_CURVE, liftMs: 2 }, { uploadedShape: 64 }))

    // Routing: dabs that cross a node edge while the catch-up re-fires them,
    // two nodes under one dab, a brush node's pad, a lasso mask.
    cases.push(oneStroke("route/node-edge-mid-catchup", TAPERED,
        { hz: 240, n: 72, path: bez(60, 100, 200, 140, 340, 110), liftMs: 2 }, {},
        [imageNode("A", 0, 0, 200, 200), imageNode("B", 200, 0, 200, 200)]))
    cases.push(oneStroke("route/overlapping-nodes", TAPERED,
        { hz: 240, n: 72, path: bez(40, 100, 200, 260, 340, 200), liftMs: 2 }, {},
        [imageNode("A", 0, 0, 256, 256), imageNode("B", 128, 64, 256, 256)]))
    {
        const brushNode: NodeSpec = {
            id: "BR", type: "brush", x: 0, y: 0, w: 240, h: 240,
            params: createDefaultBrushDefinition() as unknown as BrushNodeParams,
        }
        const events = withTicks(stroke({ at: 1000, hz: 240, n: 48, path: bez(40, 60, 120, 200, 200, 120) }), T60)
        events.push({ op: "preview", at: events[events.length - 1].at, node: "BR" })
        cases.push({ name: "route/brush-node-recording", setup: { nodes: [brushNode], brush: ROUND, ticks: T60 }, events })
    }
    cases.push(oneStroke("route/lasso-mask", TAPERED,
        { hz: 240, n: 60, path: bez(20, 60, 128, 240, 236, 100) },
        { lasso: [{ x: 0, y: 0 }, { x: 128, y: 0 }, { x: 128, y: 256 }, { x: 0, y: 256 }] }))
    // A lasso that misses one of two nodes: that node's stamp plan is null,
    // so it never begins a stroke; the other paints under the mask.
    cases.push(oneStroke("route/lasso-misses-one-node", ROUND,
        { hz: 240, n: 60, path: bez(40, 100, 200, 60, 360, 100) },
        { lasso: [{ x: 240, y: 20 }, { x: 380, y: 20 }, { x: 380, y: 180 }, { x: 240, y: 180 }] },
        [imageNode("A", 0, 0, 200, 200), imageNode("B", 200, 0, 200, 200)]))

    // Wet: the stateful dab path, and scaleWetTerms on a 2x canvas.
    cases.push(oneStroke("wet/pull-blur-2x-canvas", WET,
        { hz: 240, n: 48, path: S_CURVE }, {}, [imageNode("A", 0, 0, 256, 256, { canvas: 512 })]))

    // QuickShape: draw a line, hold still past the dwell (750 ms) so it snaps,
    // then drag the snapped line's end (live edit), then lift.
    {
        const line = stroke({ at: 1000, hz: 120, n: 30, path: bez(40, 128, 120, 128, 200, 128), noUp: true })
        const holdEnd = line[line.length - 1].at + 900
        const edit = stroke({ at: holdEnd, hz: 120, n: 12, path: bez(200, 128, 200, 84, 200, 40) }).slice(1)
        cases.push({
            name: "quickshape/hold-snap-live-edit",
            setup: { nodes: ONE_NODE, brush: ROUND, ticks: T60 },
            events: withTicks([...line, ...edit], T60),
        })
    }

    // Pinch-zoom and pan mid-stroke: the container keeps moving smoothly while
    // the world under it jumps.
    {
        const ev = stroke({ at: 1000, hz: 240, n: 60, path: S_CURVE })
        ev.splice(30, 0, { op: "view", at: ev[29].at, scale: 1.25, ox: 12, oy: -8 })
        cases.push({ name: "view/zoom-pan-mid-stroke", setup: { nodes: ONE_NODE, brush: TAPERED, ticks: T60 }, events: withTicks(ev, T60) })
    }

    // Layer switch between two strokes.
    {
        const s1 = stroke({ at: 1000, hz: 240, n: 40, path: bez(40, 60, 128, 20, 220, 60) })
        const s2 = stroke({ at: 1500, hz: 240, n: 40, path: bez(40, 180, 128, 240, 220, 180) })
        cases.push({
            name: "layers/switch-between-strokes",
            setup: { nodes: [imageNode("A", 0, 0, 256, 256, { layers: ["L1", "L2"] })], brush: TAPERED, ticks: T60 },
            events: withTicks([...s1, { op: "layer", at: 1400, node: "A", layer: "L2" }, ...s2], T60),
        })
    }

    // Cancel mid-stroke: a second pointer-down without an up abandons the
    // first stroke (the in-flight canvas strokes are cancelled).
    {
        const s1 = stroke({ at: 1000, hz: 240, n: 24, path: bez(40, 60, 128, 20, 220, 60), noUp: true })
        const s2 = stroke({ at: 1150, hz: 240, n: 24, path: bez(40, 180, 128, 240, 220, 180) })
        cases.push({ name: "cancel/abandoned-mid-stroke", setup: { nodes: ONE_NODE, brush: TAPERED, ticks: T60 }, events: withTicks([...s1, ...s2], T60) })
    }

    // Injected input with a live cursor parked on the path and device times
    // that make every sample 5 s old: if the classifier read injected samples,
    // the ones near the cursor would trust it and then drop as stale (#488).
    cases.push(oneStroke("input/injected-parked-cursor", TAPERED,
        { hz: 240, n: 48, path: S_CURVE, injected: true, ts: (_i, at) => EPOCH_S + (at - 5000) / 1000 },
        { cursor: { x: 128, y: 110 } }))

    // A pen-like recording: irregular intervals (a 240 Hz tablet with jitter
    // and one dropped report), drifting tilt, pressure with sensor noise. A
    // stand-in until a real device capture is committed (none exists yet).
    {
        const times = penTimes(1000, 90)
        let seed = 12345
        const noise = () => {
            seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
            return (seed / 4294967296 - 0.5) * 0.04
        }
        cases.push(oneStroke("pen/recorded-like-240hz", DYNAMIC, {
            hz: 240, n: 90, path: bez(30, 220, 90, 10, 230, 150), time: i => times[i],
            pressure: u => hump(u) + noise(), tilt: u => [-20 + 40 * u, 35 - 10 * u],
        }))
    }

    // On a convergence boundary: End Length 0.5 is a 75 ms catch-up, exactly
    // 9 frames at 120 Hz, with every sample on a frame instant. Which dabs
    // converge on the 9th frame and which on the 10th is decided by the last
    // bit of the frame times, so any drift in how a frame instant or an age is
    // computed (accumulated periods, float32 time) goes red here.
    {
        const t120 = { anchor: 1000, hz: 120 }
        const brush: BrushSettings = { ...TAPERED, taperEndLength: 0.5 }
        cases.push(oneStroke("boundary/catchup-75ms-at-120hz", brush,
            { hz: 120, n: 40, path: S_CURVE, liftMs: 1000 / 120 }, {}, ONE_NODE, t120))
    }
    // Flow that rises with the brush's size (the Airbrush at Max, 27 Oct): a
    // diameter of 80 sits 60% of the way from 20 to 120, so every dab's flow
    // is 0.6 x 1.15. The gain has to reach the dab in both engines.
    cases.push(oneStroke("flow/size-gain", {
        ...ROUND, size: 40, dynamics: { flow: { min: 0.6, max: 0.6, curve: 1 } },
        flowSizeFrom: 20, flowSizeTo: 120, flowSizeGain: 0.25,
    }, { hz: 240, n: 40, path: S_CURVE }))

    return cases
}

// JS semantics at the edges of the input: what the native port must match.
function edgeCases(): OracleCase[] {
    const cases: OracleCase[] = []
    const line = (y: number): Path => u => [40 + 176 * u, y]
    cases.push(oneStroke("edge/round-half", DYNAMIC, {
        hz: 240, n: 40, path: u => [40.5 + 2 * Math.floor(u * 39), 120.5],
        pressure: () => 0.5, time: i => 1000.5 + i * 4.5,
    }))
    cases.push(oneStroke("edge/negative-coords", DYNAMIC,
        { hz: 240, n: 48, path: bez(-380, -280, -300, -100, -150, -160) }, {},
        [imageNode("A", -400, -300, 256, 256)]))
    cases.push(oneStroke("edge/long-accumulation", { ...ROUND, size: 1.5, spacing: 0.05 },
        { hz: 240, n: 240, path: bez(10, 20, 240, 128, 20, 236), pressure: () => 1 }))
    cases.push(oneStroke("edge/negative-zero", DYNAMIC, {
        hz: 240, n: 30, path: u => (u === 0 ? [-0, -0] : [180 * u, 150 * u]),
        pressure: u => (u === 0 ? -0 : hump(u)), tilt: u => (u === 0 ? [-0, -0] : [10, -0]),
    }))
    cases.push(oneStroke("edge/nan-pressure", DYNAMIC,
        { hz: 240, n: 40, path: line(90), pressure: (u, i) => (i === 12 ? NaN : hump(u)) }))
    cases.push(oneStroke("edge/infinite-pressure", DYNAMIC,
        { hz: 240, n: 40, path: line(150), pressure: (u, i) => (i === 12 ? Infinity : i === 24 ? -Infinity : hump(u)) }))
    cases.push(oneStroke("edge/zero-length-segments", DYNAMIC,
        { hz: 240, n: 40, path: u => (u > 0.3 && u < 0.5 ? [100, 100] : [40 + 160 * u, 60 + 100 * u]) }))
    cases.push(oneStroke("edge/single-sample-tap", DYNAMIC, { hz: 240, n: 1, path: () => [128, 128], liftMs: 40 }))
    // Every 5th sample repeats the previous sample's stamp exactly (the same
    // formula, so the same bits); every 7th steps 9 ms back.
    const at240 = (i: number) => 1000 + (i * 1000) / 240
    cases.push(oneStroke("edge/backwards-equal-timestamps", DYNAMIC, {
        hz: 240, n: 40, path: line(200),
        ts: i => (i % 7 === 3 ? EPOCH_S + (at240(i) - 9) / 1000 : i % 5 === 2 ? EPOCH_S + at240(i - 1) / 1000 : EPOCH_S + at240(i) / 1000),
    }))
    cases.push(oneStroke("edge/huge-coordinates", DYNAMIC,
        { hz: 240, n: 48, path: bez(1e7 + 30, 1e7 + 30, 1e7 + 128, 1e7 + 240, 1e7 + 220, 1e7 + 40) }, {},
        [imageNode("A", 1e7, 1e7, 256, 256)]))
    cases.push(oneStroke("edge/pressure-exactly-0-and-1", DYNAMIC,
        { hz: 240, n: 48, path: line(230), pressure: (_u, i) => (Math.floor(i / 8) % 2 === 0 ? 0 : 1) }))
    return cases
}

// Tick rate: one hand, one stroke, drawn on several displays. Three families,
// each compared with its own 60 Hz member (docs/native-stroke-engine.md):
//  - tickrate: the plain case. Its lift lands 2 ms after the last sample,
//    between two release slices of the last grid tick (the lift barrier).
//  - tickrate-births: samples on a jittered 1 ms-grained clock, so births land
//    between the release slices of a grid tick's re-fires.
//  - tickrate-late: every sample reaches the app 2-6 ms after it was taken, so
//    an engine that runs a grid tick before the samples up to it have arrived
//    commits a different stream per display (the input watermark).
type TickFamily = "tickrate" | "tickrate-births" | "tickrate-late"
const TICK_RATES: Array<{ name: string; family: TickFamily; hz: number; phase: number }> = [
    { name: "tickrate/30hz", family: "tickrate", hz: 30, phase: 0 },
    { name: "tickrate/60hz", family: "tickrate", hz: 60, phase: 0 },
    { name: "tickrate/120hz", family: "tickrate", hz: 120, phase: 0 },
    { name: "tickrate/144hz", family: "tickrate", hz: 144, phase: 0 },
    { name: "tickrate/240hz", family: "tickrate", hz: 240, phase: 0 },
    { name: "tickrate/60hz-phase-7ms", family: "tickrate", hz: 60, phase: 7 },
    { name: "tickrate-births/60hz", family: "tickrate-births", hz: 60, phase: 0 },
    { name: "tickrate-births/120hz", family: "tickrate-births", hz: 120, phase: 0 },
    { name: "tickrate-births/144hz", family: "tickrate-births", hz: 144, phase: 0 },
    { name: "tickrate-births/240hz", family: "tickrate-births", hz: 240, phase: 0 },
    { name: "tickrate-late/60hz", family: "tickrate-late", hz: 60, phase: 0 },
    { name: "tickrate-late/120hz", family: "tickrate-late", hz: 120, phase: 0 },
    { name: "tickrate-late/144hz", family: "tickrate-late", hz: 144, phase: 0 },
    { name: "tickrate-late/240hz", family: "tickrate-late", hz: 240, phase: 0 },
]
const LATE_MS = [2, 5, 3, 6, 4]
function tickRateCases(): OracleCase[] {
    return TICK_RATES.map(r => {
        const ticks = { anchor: 1000 + r.phase, hz: r.hz }
        if (r.family === "tickrate-births") {
            // A fast stroke at size 20 keeps a long unconverged tail, so each
            // grid tick has many re-fires to release while births land.
            const times = penTimes(1000, 80)
            return oneStroke(r.name, { ...TAPERED, size: 20 }, {
                hz: 240, n: 80, path: bez(20, 30, 300, 128, 20, 230), time: i => times[i], liftMs: 3,
            }, { strokeIds: r.family }, [imageNode("A", 0, 0, 320, 260)], ticks)
        }
        if (r.family === "tickrate-late") {
            return oneStroke(r.name, TAPERED, {
                hz: 240, n: 96, path: bez(30, 40, 240, 128, 40, 220), delay: i => LATE_MS[i % LATE_MS.length], liftMs: 2,
            }, { strokeIds: r.family }, ONE_NODE, ticks)
        }
        return oneStroke(r.name, TAPERED, { hz: 240, n: 96, path: bez(30, 40, 240, 128, 40, 220), liftMs: 2 }, { strokeIds: r.family }, ONE_NODE, ticks)
    })
}

/** Members whose committed stream still differs from their family's 60 Hz
 *  one (today's engine fires on whatever frame runs). Each entry asserts it
 *  is STILL different; #770 P2 (route B with the release spread and the input
 *  watermark) turns them green, and each must then leave this list. The list
 *  only shrinks: lower KNOWN_RED_CEILING with it, never raise it. */
const KNOWN_RED_TICK_RATES = [
    "tickrate/30hz", "tickrate/120hz", "tickrate/144hz", "tickrate/240hz", "tickrate/60hz-phase-7ms",
    "tickrate-births/120hz", "tickrate-births/144hz", "tickrate-births/240hz",
    "tickrate-late/120hz", "tickrate-late/144hz", "tickrate-late/240hz",
]
const KNOWN_RED_CEILING = 11
const baselineOf = (family: TickFamily) => `${family}/60hz`


// Running a case
function runCase(engine: DabOracleEngine, c: OracleCase): CaseRun {
    engine.enable()
    try {
        return playCase(c)
    } finally {
        engine.disable()
    }
}

/** How many TextureIdentity records name their texture by this source
 *  (DabStreamTap.h DabTapTextureSource: 1 a file, 2 its pixels). */
function textureIdentities(records: Uint32Array, source: number): number {
    const bits = new Uint32Array(new Float32Array([source]).buffer)[0]
    let n = 0
    for (let i = 0; i < records.length; i += 12) {
        if (records[i] === TapOp.TextureIdentity && records[i + 6] === bits) n++
    }
    return n
}

/** Per engine: the cases compared, and whether its tree's sentinel passed.
 *  The "it ran" check outside the GPU gate reads them. */
const verified = new Map<string, number>()
const sentinelPassed = new Set<string>()

/** Gate a run's liveness, then compare it with the engine's golden. */
function verify(engine: DabOracleEngine, c: OracleCase, run: CaseRun): void {
    verified.set(engine.name, (verified.get(engine.name) ?? 0) + 1)
    // Liveness first: a stream that never reached the canvas matches a golden
    // of nothing for free.
    expect(countOp(run.records, TapOp.BeginStroke) + countOp(run.records, TapOp.RenderDabs)).toBeGreaterThan(0)
    expect(countOp(run.records, TapOp.Dab)).toBeGreaterThan(0)
    if (c.setup.uploadedShape) expect(`pixel-named textures: ${textureIdentities(run.records, 2) > 0}`).toBe("pixel-named textures: true")
    checkGolden(c.name, run.input, run.records, run.events, { tree: engine.tree, verifyOnly: !engine.records })
}

// Tests

const CORE = coreCases()
const EDGES = edgeCases()
const TICKS = tickRateCases()

let LIBRARY: OracleCase[] | null = null
/** Every library brush, by pen and by mouse. Built on first use: the
 *  bundled library loads after this module does. */
function libraryCases(): OracleCase[] {
    if (LIBRARY) return LIBRARY
    const mal = getMalSingleton()
    if (!mal) throw new Error("dab oracle: the bundled library (assets/mal/library.mage) did not load")
    const presets = getMalBrushPresets(mal)
    if (presets.length === 0) throw new Error("dab oracle: the bundled library has no brush presets")
    const cases: OracleCase[] = []
    for (const preset of presets) {
        const slug = preset.name.toLowerCase().replace(/[^a-z0-9]+/g, "-")
        const brush = presetToBrushSettings(preset, 24, INK, 1)
        for (const device of ["pen", "mouse"] as const) {
            cases.push(oneStroke(`library/${slug}-${device}`, brush, {
                hz: device === "pen" ? 240 : 125, n: device === "pen" ? 48 : 25,
                path: bez(40, 220, 160, 40, 300, 200), device,
                pressure: device === "pen" ? hump : () => 0.5,
                tilt: device === "pen" ? u => [-15 + 30 * u, 30] : undefined,
                liftMs: 2,
            }, {}, [imageNode("A", 0, 0, 340, 260)]))
        }
    }
    LIBRARY = cases
    return cases
}

/** One engine's suite. "js" keeps the P0 titles; every other engine's tests
 *  are prefixed with its name, so `-Filter "native-all-routeb"` runs one. */
function engineSuite(engine: DabOracleEngine): void {
    const own = engine.name === "js"
    const title = (name: string) => (own ? name : `[${engine.name}] ${name}`)
    const held = (c: OracleCase) => holds(engine, c.name)
    /** An engine that only verifies has nothing to compare with while its
     *  tree is being re-recorded. */
    const treeBusy = () => !engine.records && recordFlag(engine.tree) !== null
    const run = (c: OracleCase) => {
        if (treeBusy()) return skip(runState("golden re-record", `${engine.tree} has .record; ${engine.name} verifies after`))
        verify(engine, c, runCase(engine, c))
    }

    describeIf(isGPUAvailable(), own ? "dab-stream oracle (#770 P0)" : `dab-stream oracle (#770): engine ${engine.name}`, () => {
        for (const c of [...CORE, ...EDGES]) {
            if (held(c)) test(title(c.name), () => { run(c) })
        }

        if (engine.records) {
            test(title("the same input replays to the same stream (no machine state leaks in)"), () => {
                // The determinism the goldens rest on: two runs in one process,
                // with the wall clock moving between them, agree word for word.
                // The QuickShape snap is here because its random rotations came
                // from Math.random until the oracle caught it.
                for (const name of ["settle/pen-taper-end", "quickshape/hold-snap-live-edit"]) {
                    const c = CORE.find(k => k.name === name)!
                    const a = runCase(engine, c)
                    const t0 = Date.now()
                    while (Date.now() - t0 < 30) { /* let the wall clock move */ }
                    const b = runCase(engine, c)
                    expect(countOp(a.records, TapOp.Dab)).toBeGreaterThan(0)
                    expect(`${name}: ${firstDivergence(a.records, b.records, a.events) ?? "identical"}`).toBe(`${name}: identical`)
                }
            })
        }

        const tickRuns = new Map<string, CaseRun>()
        for (const c of TICKS) {
            if (!held(c)) continue
            test(title(c.name), () => {
                if (treeBusy()) return skip(runState("golden re-record", engine.tree))
                const r = runCase(engine, c)
                tickRuns.set(c.name, r)
                verify(engine, c, r)
            })
        }

        if (engine.tickRates === "known-red") {
            test(title("tick rate: KNOWN RED until #770 route B (each rate still commits a different stream)"), () => {
                expect(KNOWN_RED_TICK_RATES.length).toBeLessThanOrEqual(KNOWN_RED_CEILING)
                const nowGreen: string[] = []
                for (const r of TICK_RATES) {
                    const diff = tickRateDifference(tickRuns, r)
                    if (diff === undefined) continue
                    const knownRed = KNOWN_RED_TICK_RATES.includes(r.name)
                    if (knownRed && diff === null) nowGreen.push(r.name)
                    if (!knownRed && diff !== null) {
                        throw new Error(`${r.name} commits a different stream from ${baselineOf(r.family)} and is not known red: ${diff}`)
                    }
                    if (knownRed && diff !== null) console.log(`[dab-oracle] known red (#770 route B): ${r.name} vs ${baselineOf(r.family)}: ${diff}`)
                }
                if (nowGreen.length > 0) {
                    throw new Error(`now identical to their 60 Hz member: ${nowGreen.join(", ")}. Route B works for them: ` +
                        `delete them from KNOWN_RED_TICK_RATES and lower KNOWN_RED_CEILING`)
                }
            })
        } else if (engine.tickRates === "identical") {
            test(title("tick rate: every rate commits its family's 60 Hz stream"), () => {
                const red: string[] = []
                for (const r of TICK_RATES) {
                    const diff = tickRateDifference(tickRuns, r)
                    if (diff) red.push(`${r.name} vs ${baselineOf(r.family)}: ${diff}`)
                }
                if (red.length > 0) throw new Error(`${red.length} rate(s) commit a different stream:\n${red.join("\n")}`)
            })
        }

        test(title("every library brush, pen and mouse"), () => {
            if (treeBusy()) return skip(runState("golden re-record", engine.tree))
            const cases = libraryCases().filter(held)
            if (cases.length === 0) return skip(progress(`${engine.name} is not held to the library yet`))
            const failures: string[] = []
            let fileNamed = 0
            for (const c of cases) {
                try {
                    const r = runCase(engine, c)
                    fileNamed += textureIdentities(r.records, 1)
                    verify(engine, c, r)
                } catch (e) {
                    failures.push((e as Error).message)
                }
            }
            if (failures.length > 0) throw new Error(`${failures.length} library case(s) failed:\n${failures.join("\n")}`)
            // The library's shapes and grains are files: the tap must name them so.
            expect(fileNamed).toBeGreaterThan(0)
        })

        if (!engine.records) {
            test(title("progress: the cases not yet held"), () => {
                if (treeBusy()) return skip(runState("golden re-record", engine.tree))
                const rest = [...CORE, ...EDGES, ...TICKS, ...libraryCases()].filter(c => !held(c))
                if (rest.length === 0) return skip(progress(`${engine.name} is held to every case`))
                const matching: string[] = []
                for (const c of rest) {
                    try {
                        const r = runCase(engine, c)
                        checkGolden(c.name, r.input, r.records, r.events, { tree: engine.tree, verifyOnly: true })
                        matching.push(c.name)
                    } catch (e) {
                        console.log(`[dab-oracle] ${engine.name}, not yet held: ${(e as Error).message.split("\n")[0]}`)
                    }
                }
                console.log(`[dab-oracle] ${engine.name}: ${rest.length - matching.length} of ${rest.length} cases outside its green set still differ`)
                if (matching.length > 0) {
                    throw new Error(`${engine.name} now matches ${matching.length} case(s) outside its green set: ${matching.join(", ")}. ` +
                        `Add them to its green set in dab-oracle-engines.ts (the set only grows)`)
                }
            })
        }

        if (engine.records) {
            test(title("sentinel: every golden is the one recorded under this format version"), () => {
                checkSentinel([...CORE, ...EDGES, ...TICKS, ...libraryCases()].map(c => c.name), engine.tree)
                sentinelPassed.add(engine.name)
            })
        }
    })
}

/** A tick-rate member's committed stream (frames taken out) against its
 *  family's 60 Hz member: null when identical, the first divergence when not,
 *  undefined for the baseline itself. */
function tickRateDifference(runs: Map<string, CaseRun>, r: (typeof TICK_RATES)[number]): string | null | undefined {
    const baseline = baselineOf(r.family)
    if (r.name === baseline) return undefined
    const base = runs.get(baseline)
    if (!base) throw new Error(`tick-rate baseline ${baseline} did not run`)
    const run = runs.get(r.name)
    if (!run) throw new Error(`tick-rate case ${r.name} did not run`)
    return firstDivergence(withoutFrames(base.records), withoutFrames(run.records))
}

// An engine not in this build (its binding or switch is not merged yet) has
// no suite at all, rather than a skipped one: a skipped capability suite fails
// a full run as under-coverage (#437).
const ENGINES_HERE = DAB_ORACLE_ENGINES.filter(e => e.available())

// ONE top-level suite: the runner shards top-level suites across processes,
// and "it ran" reads what the engine suites compared in its own process
// (`verified`, `sentinelPassed`), so all of them must land in the same shard.
// As separate top-level suites, a sharded run put "it ran" where no engine had
// compared anything ("js: compared 0 of 64").
describe("dab-stream oracle (#770)", () => {
    for (const engine of ENGINES_HERE) engineSuite(engine)

    // Outside the GPU gate on purpose (#437): with magerie.gpu unbound at
    // boot, every describeIf(isGPUAvailable()) suite skips, and a filtered run
    // (the P1 loop, -Filter dab-oracle) has no under-coverage guard, so it
    // would stay green with nothing compared. #770's port is held to this
    // oracle, so the oracle not running is a failure.
    describe("dab-stream oracle (#770 P0): it ran", () => {
        test("the oracle compared every case and the sentinel passed on this host", () => {
            if (magerie.getenv?.("MAGERIE_HEADLESS") === "1") return skip(runState("headless", "MAGERIE_HEADLESS=1: a host with no renderer, by design"))
            expect(`magerie.gpu bound: ${isGPUAvailable()}`).toBe("magerie.gpu bound: true")
            const all = [...CORE, ...EDGES, ...TICKS, ...libraryCases()]
            console.log(`[dab-oracle] engines in this build: ${ENGINES_HERE.map(e => e.name).join(", ")}`)
            expect(ENGINES_HERE.some(e => e.name === "js")).toBe(true)
            for (const engine of ENGINES_HERE) {
                if (!engine.records && recordFlag(engine.tree) !== null) continue
                const n = all.filter(c => holds(engine, c.name)).length
                expect(`${engine.name}: compared ${verified.get(engine.name) ?? 0} of ${n}`).toBe(`${engine.name}: compared ${n} of ${n}`)
                if (engine.records) expect(`${engine.name}: sentinel passed ${sentinelPassed.has(engine.name)}`).toBe(`${engine.name}: sentinel passed true`)
            }
        })
    })
})
