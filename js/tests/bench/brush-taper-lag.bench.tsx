// Brush width-catch-up lag + cost instrument (#248 / #394).
//
// The width catch-up IS the end taper and the source of the felt "lag": every
// dab is stamped at a tip floor and grown to full over a trailing window
// (catchupMs = taperEndLength * 150ms), re-stamped on usePainting's 33ms paint
// timer. So the pen always drags a thin, filling-in lead behind it. The user
// wants to KEEP the catch-up (its live grow is the only end taper with no
// at-lift snap) but REDUCE that lead lag.
//
// This benchmark turns the lag into a NUMBER we can watch, and exposes the
// central lever -- the tick cadence -- so we can see, empirically, whether
// driving the grow faster (e.g. per display frame) shrinks the lead without
// blowing up GPU re-stamp cost. It reuses the proven mal-brush-live-tip
// instrument: drive the REAL StrokeCoordinator (catch-up enabled, exactly like
// usePainting) into a REAL native canvas, read the LIVE composite mid-stroke,
// and measure how far behind the pen the rendered ink is still below 10% of the
// converged body alpha (the "onset gap" = the visible lag distance).
//
// Metrics emitted as `[info]` lines (surfaced by bench.sh):
//   gapPx   - onset gap in pixels (lower = less lag). gapMs = gapPx / speed.
//   restamp - dab re-stamps the catch-up tick issued over the stroke (GPU cost;
//             rises with tick rate). live = dabs stamped by the forward pass.
// The `bench()` timing entries measure the wall-clock of a full catch-up stroke
// (forward pass + ticks) so a cadence change's cost shows up against a baseline.
//
// Brushes are synthetic round brushes parameterized to MIRROR the shipped MAL
// presets' taper (pulled from assets/mal/library.mage): the width catch-up only
// reads taperEndLength/Size/Tip/Pressure + size + smoothing, not the shape
// texture, so the WIDTH lag is identical to the shipped brush. Deterministic,
// no MAL load required.

import { bench, benchSuite } from "./runner"
import { StrokeCoordinator, createDefaultBrushDefinition } from "../../src/brush"
import type { BrushSettings, BrushDefinition } from "../../src/brush"
import { brushDefinitionToSettings } from "../../src/brush-library"
import { brushSettingsToCanvasStrokeOpts } from "../../src/canvas"

const native = typeof magerie !== "undefined" && !!magerie.canvas && !!magerie.gpu

// Sim geometry (mirrors mal-brush-live-tip.test.tsx so the gap numbers are
// directly comparable to that pinned harness).
const SPEED_PX_S = 2400      // fast stroke widens the lag separation
const SAMPLE_DT_S = 0.008    // ~120Hz pen input
const SIM_END_S = 0.4
const RADIUS = 15
const CANVAS_W = 1100
const CANVAS_H = 64
const START_X = 60
const CENTER_Y = 32
const BLACK = { r: 0, g: 0, b: 0 }

// Synthetic brushes mirroring the shipped MAL taper params (library.mage).
function brush(over: Partial<BrushDefinition>): BrushSettings {
    return brushDefinitionToSettings(
        { ...createDefaultBrushDefinition(), ...over } as BrushDefinition,
        RADIUS, BLACK, 1,
    )
}
const BRUSHES: Array<{ name: string; settings: BrushSettings; pressure: number }> = [
    {
        name: "StudioPen-like (end0.4 size0.9 sm0.3)",
        pressure: 0.5,
        settings: brush({
            smoothing: 0.3, taperStartLength: 0.25, taperEndLength: 0.4,
            taperSize: 0.9, taperOpacity: 0, taperPressure: 0.3, taperTip: 0,
            sizeMin: 0.003, sizeMax: 1, opacityMin: 0.01, opacityMax: 1,
        }),
    },
    {
        name: "Fineliner-like (end0.1 size0.5 sm0.4)",
        pressure: 0.5,
        settings: brush({
            smoothing: 0.4, taperStartLength: 0.12, taperEndLength: 0.1,
            taperSize: 0.5, taperOpacity: 1, taperPressure: 0, taperTip: 0,
            sizeMin: 1, sizeMax: 1, opacityMin: 1, opacityMax: 1,
        }),
    },
    {
        name: "StrongTaper (end0.6 size1.0 tip0)",
        pressure: 0.5,
        settings: brush({
            smoothing: 0.3, taperStartLength: 0, taperEndLength: 0.6,
            taperSize: 1.0, taperOpacity: 0, taperPressure: 0, taperTip: 0,
            sizeMin: 1, sizeMax: 1, opacityMin: 1, opacityMax: 1,
        }),
    },
]

interface StrokeMetrics {
    gapPx: number       // ONSET: distance to where ink first reaches 10% body (px)
    fill50Px: number    // distance behind the pen until the stroke reaches 50% body width
    fill90Px: number    // distance behind the pen until the stroke reaches 90% body width
    restamp: number     // dab re-stamps issued by the catch-up tick
    live: number        // dabs stamped by the forward pass
    bodyAlpha: number   // converged body alpha (sanity: stroke actually painted)
}

/** Drive the real catch-up stroke through a native canvas at a given tick
 *  cadence and measure the live onset gap + the re-stamp/forward dab counts.
 *  `tickMs <= 0` runs WITHOUT any grow tick (the inherent floor under-render:
 *  the worst case the tick has to fill, and the lower bound on lag as the tick
 *  rate -> 0). */
function simulate(settings: BrushSettings, pressure: number, tickMs: number): StrokeMetrics {
    const opts = brushSettingsToCanvasStrokeOpts(settings)
    const handle = magerie.canvas!.create(CANVAS_W, CANVAS_H)!
    const layer = handle.addLayer()
    let restamp = 0, live = 0, inTick = false
    try {
        if (!handle.beginStroke(layer, opts)) throw new Error("beginStroke failed")
        const coord = new StrokeCoordinator((d) => {
            if (inTick) restamp++; else live++
            handle.dab(d.x, d.y, d.size, d.dabOpacity, d.rotation)
        })
        // usePainting enables the catch-up on stroke start (catchupActive is
        // derived in beginStroke, so this must precede it).
        coord.setCatchupEnabled(true)
        coord.beginStroke(START_X, CENTER_Y, pressure, settings, "taper-lag-bench", 0)
        let penX = START_X
        let lastTickMs = 0
        for (let t = SAMPLE_DT_S; t <= SIM_END_S + 1e-9; t += SAMPLE_DT_S) {
            penX = START_X + SPEED_PX_S * t
            coord.strokeTo(penX, CENTER_Y, pressure, t)
            const tMs = t * 1000
            if (tickMs > 0 && tMs - lastTickMs >= tickMs) {
                inTick = true
                coord.tickCatchup(tMs)
                inTick = false
                lastTickMs = tMs
            }
        }
        const tex = magerie.gpu!.readbackTexture(handle.compositeTextureId())
        if (!tex) throw new Error("composite readback failed")
        const colMax = (x: number): number => {
            let m = 0
            for (let y = CENTER_Y - 20; y <= CENTER_Y + 20; y++) {
                m = Math.max(m, tex.data[(y * tex.width + x) * 4 + 3])
            }
            return m
        }
        // Converged body alpha = median of a window well behind the pen.
        const body: number[] = []
        for (let x = Math.round(penX - 400); x <= Math.round(penX - 200); x += 4) body.push(colMax(x))
        body.sort((a, b) => a - b)
        const bodyAlpha = body[Math.floor(body.length / 2)]
        const threshold = Math.max(4, bodyAlpha * 0.1)
        let frontX = 0
        for (let x = 0; x < tex.width; x++) if (colMax(x) >= threshold && x > frontX) frontX = x
        // Fill distance: scanning BACK from the pen, how far until the stroke
        // reaches a fraction of the converged body alpha. This is the visible
        // thin-lead length -- the part still filling in behind the pen, which is
        // what reads as "lag". 50% = roughly-there, 90% = essentially full.
        const penXi = Math.min(tex.width - 1, Math.round(penX))
        const fillBehind = (frac: number): number => {
            const want = Math.max(4, bodyAlpha * frac)
            for (let x = penXi; x >= 0; x--) if (colMax(x) >= want) return penXi - x
            return penXi   // never reaches it within the canvas
        }
        return { gapPx: penX - frontX, fill50Px: fillBehind(0.5), fill90Px: fillBehind(0.9), restamp, live, bodyAlpha }
    } finally {
        handle.cancelStroke()
        handle.release()
    }
}

function info(msg: string): void {
    console.log("  [info] " + msg)
}

interface StutterMetrics {
    cov: number         // stddev/mean of per-frame ink advance (jumpiness: 0 = perfectly smooth)
    peakRatio: number   // max frame advance / mean (how big the worst pulse is vs average)
    stallFrac: number   // fraction of frames that barely advanced (< 20% of mean) = visibly frozen
    frames: number
    tickFires: number
}

/** Measure the TEMPORAL jumpiness of the catch-up: drive the stroke and read
 *  the live composite EVERY display frame (120Hz), tracking total ink (alpha
 *  sum over a band). The forward pass adds new floor dabs every frame (smooth),
 *  but the catch-up GROW only fires on the tick, so at a 33ms tick on a 120Hz
 *  display the fill advances in pulses: ~3 near-frozen frames then one jump.
 *  Quantified as the coefficient of variation of the per-frame ink advance
 *  (higher = jerkier) + the fraction of near-frozen frames. A per-frame tick
 *  should collapse the cov toward the forward-pass floor even though the
 *  steady-state thin-lead length (fill90) is unchanged. */
function measureStutter(settings: BrushSettings, pressure: number, tickMs: number): StutterMetrics {
    const opts = brushSettingsToCanvasStrokeOpts(settings)
    const handle = magerie.canvas!.create(CANVAS_W, CANVAS_H)!
    const layer = handle.addLayer()
    try {
        if (!handle.beginStroke(layer, opts)) throw new Error("beginStroke failed")
        const coord = new StrokeCoordinator((d) => handle.dab(d.x, d.y, d.size, d.dabOpacity, d.rotation))
        coord.setCatchupEnabled(true)
        coord.beginStroke(START_X, CENTER_Y, pressure, settings, "taper-stutter-bench", 0)
        const inkSum = (): number => {
            const tex = magerie.gpu!.readbackTexture(handle.compositeTextureId())
            if (!tex) return 0
            let s = 0
            for (let y = CENTER_Y - 25; y <= CENTER_Y + 25; y++) {
                const row = y * tex.width
                for (let x = 0; x < tex.width; x++) s += tex.data[(row + x) * 4 + 3]
            }
            return s
        }
        const sums: number[] = [inkSum()]
        let lastTickMs = 0, tickFires = 0
        // 120Hz display frames; read the composite the user would see each frame.
        for (let t = SAMPLE_DT_S; t <= 0.25 + 1e-9; t += SAMPLE_DT_S) {
            coord.strokeTo(START_X + SPEED_PX_S * t, CENTER_Y, pressure, t)
            const tMs = t * 1000
            if (tickMs > 0 && tMs - lastTickMs >= tickMs) {
                coord.tickCatchup(tMs); lastTickMs = tMs; tickFires++
            }
            sums.push(inkSum())
        }
        const deltas: number[] = []
        for (let i = 1; i < sums.length; i++) deltas.push(Math.max(0, sums[i] - sums[i - 1]))
        const mean = deltas.reduce((a, b) => a + b, 0) / Math.max(1, deltas.length)
        const variance = deltas.reduce((a, d) => a + (d - mean) ** 2, 0) / Math.max(1, deltas.length)
        const sd = Math.sqrt(variance)
        const maxD = deltas.reduce((a, b) => Math.max(a, b), 0)
        const stalls = deltas.filter(d => d < mean * 0.2).length
        return {
            cov: mean > 0 ? sd / mean : 0,
            peakRatio: mean > 0 ? maxD / mean : 0,
            stallFrac: deltas.length > 0 ? stalls / deltas.length : 0,
            frames: deltas.length,
            tickFires,
        }
    } finally {
        handle.cancelStroke()
        handle.release()
    }
}

// Tick cadences to compare: 0 = no grow (inherent floor lag), 33 = current
// usePainting timer, 16 ≈ 60fps, 8 ≈ 120fps (the "drive per display frame"
// proposal). The lag should fall and the re-stamp count should rise as the
// cadence tightens -- that tradeoff is the whole point of the instrument.
const CADENCES = [0, 33, 16, 8]

benchSuite("brush-taper-lag", () => {
    // One measurement pass (iterations:1) that logs the full lag x cadence
    // matrix as [info] lines. Deterministic (explicit-time sim), so once is
    // enough; the wall-clock of this entry is incidental.
    bench("lag x cadence matrix (info)", () => {
        if (!native) { info("native canvas unavailable - skipped"); return }
        for (const b of BRUSHES) {
            for (const tick of CADENCES) {
                const m = simulate(b.settings, b.pressure, tick)
                const fill90Ms = (m.fill90Px / SPEED_PX_S) * 1000
                const label = tick === 0 ? "noTick" : `${tick}ms`
                info(
                    `${b.name} | tick=${label.padEnd(6)} ` +
                    `onset=${m.gapPx.toFixed(0).padStart(4)}px ` +
                    `fill50=${m.fill50Px.toFixed(0).padStart(4)}px ` +
                    `fill90=${m.fill90Px.toFixed(0).padStart(4)}px (${fill90Ms.toFixed(0).padStart(3)}ms) ` +
                    `restamp=${String(m.restamp).padStart(5)} bodyA=${m.bodyAlpha}`,
                )
            }
        }
    }, { warmup: 0, iterations: 1 })

    // Lever sweep (info): the cadence matrix shows tick rate does NOT move the
    // gap, so this isolates the levers that DO -- the convergence WINDOW
    // (catchupMs = taperEndLength*150) and the tip FLOOR (taperSize). Both are
    // coupled to the end-taper shape (shorter window / higher floor = less lag
    // but a shorter / blunter taper), which is the core tension to weigh.
    bench("lever sweep @ 33ms tick (info)", () => {
        if (!native) { info("native canvas unavailable - skipped"); return }
        const fill90 = (over: Partial<BrushDefinition>): number =>
            simulate(brush({
                smoothing: 0.3, taperStartLength: 0.25, taperEndLength: 0.4,
                taperSize: 0.9, taperOpacity: 0, taperPressure: 0.3, taperTip: 0,
                sizeMin: 0.003, sizeMax: 1, opacityMin: 0.01, opacityMax: 1, ...over,
            }), 0.5, 33).fill90Px
        info("window sweep (taperEndLength, ms=len*150, taperSize 0.9) -> fill90:")
        for (const end of [0.1, 0.2, 0.4, 0.8]) {
            info(`  end=${end} (~${(end * 150).toFixed(0)}ms)  fill90=${fill90({ taperEndLength: end }).toFixed(0).padStart(4)}px`)
        }
        info("floor sweep (taperSize, floor=1-size, taperEndLength 0.4) -> fill90:")
        for (const sz of [0.4, 0.7, 0.9, 1.0]) {
            info(`  size=${sz} (floor ${(1 - sz).toFixed(2)})  fill90=${fill90({ taperSize: sz }).toFixed(0).padStart(4)}px`)
        }
    }, { warmup: 0, iterations: 1 })

    // Stutter (info): the FELT jumpiness. The grow pulses at the tick rate, so
    // sampling every 120Hz frame, the per-frame ink advance is uneven at 33ms
    // (near-frozen frames then a jump) and should smooth out as the tick
    // approaches the frame rate. cov = jumpiness (0 = smooth); stall = fraction
    // of visibly-frozen frames. This is the axis fill90 (steady-state) misses.
    bench("stutter x cadence (info)", () => {
        if (!native) { info("native canvas unavailable - skipped"); return }
        for (const b of [BRUSHES[0], BRUSHES[1]]) {
            for (const tick of [33, 16, 8]) {
                const s = measureStutter(b.settings, b.pressure, tick)
                info(
                    `${b.name} | tick=${String(tick).padStart(2)}ms ` +
                    `jumpiness(cov)=${s.cov.toFixed(2)} ` +
                    `peak/mean=${s.peakRatio.toFixed(1)} ` +
                    `frozenFrames=${(s.stallFrac * 100).toFixed(0)}% ` +
                    `(${s.tickFires} ticks / ${s.frames} frames)`,
                )
            }
        }
    }, { warmup: 0, iterations: 1 })

    // Timing: full catch-up stroke (forward pass + ticks) at the current 33ms
    // cadence vs an 8ms (per-frame) cadence, for the strongest taper (most
    // re-stamp work). Baseline-able: a cadence change's GPU cost shows here.
    for (const tick of [33, 8]) {
        bench(`stroke cost StrongTaper tick=${tick}ms`, () => {
            if (!native) return
            simulate(BRUSHES[2].settings, BRUSHES[2].pressure, tick)
        }, { warmup: 1, iterations: 5 })
    }

    // #554 Phase C acceptance gate: dab recording ON vs OFF over the same
    // stroke driven at the app cadence — forceRender every ~33ms of sim
    // time runs App::Update, which fires the recorder's dab tick (crop
    // blit) and the mid-stroke small-patch drain exactly like production.
    // The ON-vs-OFF delta IS the recording overhead; both entries are
    // baseline-able so a regression in either shows against -Compare.
    // (Tick pacing runs on the real clock, so a fast bench pass fires
    // fewer ticks than 30/sec of sim time would — the gate is relative,
    // not an absolute capture count.)
    function strokeWithFrames(record: boolean): void {
        const settings = BRUSHES[0].settings
        const opts = brushSettingsToCanvasStrokeOpts(settings)
        const handle = magerie.canvas!.create(CANVAS_W, CANVAS_H)!
        const layer = handle.addLayer()
        try {
            if (record) {
                handle.startTimelapseRecording()
                handle.setTimelapseDabCapture(true)
            }
            if (!handle.beginStroke(layer, opts)) throw new Error("beginStroke failed")
            const coord = new StrokeCoordinator((d) => handle.dab(d.x, d.y, d.size, d.dabOpacity, d.rotation))
            coord.setCatchupEnabled(true)
            coord.beginStroke(START_X, CENTER_Y, BRUSHES[0].pressure, settings, "dab-rec-bench", 0)
            let lastTickMs = 0, lastFrameMs = 0
            for (let t = SAMPLE_DT_S; t <= SIM_END_S + 1e-9; t += SAMPLE_DT_S) {
                coord.strokeTo(START_X + SPEED_PX_S * t, CENTER_Y, BRUSHES[0].pressure, t)
                const tMs = t * 1000
                if (tMs - lastTickMs >= 33) { coord.tickCatchup(tMs); lastTickMs = tMs }
                if (tMs - lastFrameMs >= 33) { magerie.forceRender(); lastFrameMs = tMs }
            }
            handle.commitStroke()   // includes the commit-time patch + leftover fold
        } finally {
            handle.release()
        }
    }
    for (const record of [false, true]) {
        bench(`stroke cost StudioPen app-cadence dabRec=${record ? "ON" : "OFF"}`, () => {
            if (!native) return
            strokeWithFrames(record)
        }, { warmup: 1, iterations: 5 })
    }
})
