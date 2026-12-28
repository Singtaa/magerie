// Recorder per-frame pipeline settle (#669).
//
// The bug: a node preview downstream of a param drag updated once, at the
// release, not during the drag. Mean luma of the Curves preview across a
// tone-curve drag (2.35 s to 3.35 s of the `filters` take):
//
//   frame | 130   | 145   | 160   | 175   | 190   | 201   | 210   | 260
//   YAVG  | 87.40 | 87.26 | 87.26 | 87.26 | 87.26 | 84.95 | 84.95 | 84.95
//
// Frame 201 is the release: one step across a second of drag.
//
// Not the app, not the settle SLEEP (SETTLE_MS 150 vs 8: byte-identical).
// `Pipeline::Tick`, the only thing that starts an execute epoch, runs once
// per `App::Update`, and in test mode only `magerie.forceRender()` calls
// `App::Update`: one scheduling decision per captured frame, against a wall
// clock the take does not control. Distinct preview values over a 30-frame
// drag by `debounceMs`: 1 at 0, 3 at 1, 23 at 8, 1 at 16, 1 at 33, 5 at 50,
// 4 at 100. A resonance, not a policy (the #667 species).
//
// This test drives the recorder's frame loop against the real pipeline and
// `NodePreview`, and reads the preview's own pixels (`readPixel`, what
// `captureScreenshot` writes). Without `settlePipeline` it reproduces the
// table (one step); with it the drag is live on almost every frame.
//
// Two traps. Read them before editing the waits in this file:
//
// 1. NO FIXED TIME BUDGET PER FRAME. `await sleep(8)` per frame flaked on
//    Windows in a full suite only. Not evaporated sleeps (measured in-suite at
//    `81627aca`: 98.8% and 92.7% of nominal) but PACE: alone, `sleep(8)`
//    takes 15.5 ms (Windows' 15.6 ms timer granularity) and D2D keeps up; in
//    a suite the timer resolution is already raised, the loop really runs at
//    8 ms, and the compose falls behind (16 of 24 frames moved, against a bar
//    of 16.8). So a frame pumps until the scheduler says the work is done;
//    `magerie.forceRender` blocks through `EndDraw` and the readback copy,
//    so a slow compose costs wall time, never a frame. Wait on a READING,
//    bounded by passes of `App::Update`, never on a duration.
//
// 2. THE OUTPUT HANDLE ID IS NOT "a frame was composed". A node's
//    `ImageHandle.id` is its `textureId` (`nativeOutputCodec`), and a node
//    re-executes into the texture it owns, so the id is stable: a wait on it
//    never fires and burns the pass budget. This file waits on the scheduler's
//    own dirty -> settled transition, with a liveness gate that the work was
//    picked up at all.

import React from "react"
import { describe, test, expect, mountTestHarness, flushAll, getRect, expectElement } from "./framework"
import { usePipeline } from "../src/pipeline"
import type { UsePipelineResult, ExecutableNode } from "../src/pipeline"
import { NodePreview } from "../src/node-graph"
import { View } from "../src/components"
import { getNodeRegistry } from "../src/nodes"
import { settlePipeline, pipelineSettled } from "./video"

const FRAMES = 24

/** Pump budget per wait: passes of `App::Update`, NOT milliseconds.
 *
 *  A sleep is no wait here: `setTimeout` fires off `JSRuntime::_currentTime`
 *  (`ScheduleTimer`: `triggerTime = _currentTime + delay`), which real frame
 *  deltas and every `magerie.advanceTime` in the suite both advance, so it
 *  costs its nominal time alone and close to nothing in a full suite (#671's
 *  class; the Windows in-suite flake).
 *
 *  A pass is a unit of WORK: `Pipeline::Tick` runs once per `App::Update`,
 *  so N pumps give the scheduler exactly N chances on any machine. 64 is far
 *  above the 1-3 a healthy frame needs; a frame past it is reported with its
 *  readings, not waited on. */
const MAX_PASSES = 64

/** `usePipeline`'s playback-flush interval: it publishes textures to
 *  `PlaybackStore` from `setTimeout(flushPlaybackState, 32)`. If that number
 *  changes there, this one follows, and the wait below stops working silently
 *  if it does not - which is why it is named rather than inlined. */
const PLAYBACK_FLUSH_MS = 32

/** Virtual milliseconds each pump pass advances, so ONE pass covers a whole
 *  flush interval on any platform.
 *
 *  Store-wait passes and their real cost by this constant (Mac), the
 *  dose-response that named the timer as the gate:
 *
 *    advance |  0 |  4 | 16 | 32
 *    passes  |  4 |  3 |  2 |  1
 *    real ms | 34 | 25 | 17 |  9
 *
 *  At 0, real frame deltas alone reach the 32 ms timer (34 ms of wall). A Mac
 *  pass costs ~8 ms, so four trip it; a Windows pass costs a fraction of a
 *  millisecond, and 64 do not. */
const PUMP_ADVANCE_MS = PLAYBACK_FLUSH_MS
/** The Stage's pipeline options, verbatim. */
const PIPE_OPTS = { autoExecute: true, debounceMs: 0 }

/** Has the pipeline got outstanding work? The negation of `settlePipeline`'s
 *  predicate: "the param change reached the scheduler and an epoch is owed".
 *
 *  The loop waits on the pipeline's own account of its progress, not on the
 *  pixels the test then measures (the wait and the assertion would be one
 *  statement), and not on the output handle id (stable across executions;
 *  trap 2 in the header). */
function workOutstanding(pipe: UsePipelineResult): boolean {
    return !pipelineSettled(pipe.engine)
}

/** Pump React + `App::Update` until `done()`, bounded by PASSES.
 *
 *  Synchronous on purpose: awaiting anything here would put a timer back in
 *  the loop and hand the wait to the virtual clock again. Returns the passes
 *  spent, which the caller reports when a frame misbehaves. */
function pumpUntil(done: () => boolean, maxPasses = MAX_PASSES): number {
    for (let pass = 0; pass < maxPasses; pass++) {
        if (done()) return pass
        flushAll()
        // Advance the RUNTIME clock, not just render: `usePipeline` publishes to
        // `PlaybackStore` from `setTimeout(flushPlaybackState, 32)`, and
        // `App::Update` advances that clock only by the real frame delta, so a
        // render-only pump races wall time to 32 ms (on Windows at e14da03d:
        // `split=2+64`, the cap exhausted one execute behind on every even
        // frame). Advancing makes the wait cost PASSES on both platforms. It
        // moves the take's virtual clock past the loop's 1/60 per frame, which
        // this graph (noise -> curves, nothing time-driven) does not feel.
        magerie.advanceTime(PUMP_ADVANCE_MS)
        magerie.forceRender()
    }
    return maxPasses
}

/** Mean luma of the preview as it is ON SCREEN, sampled on a five-point
 *  quincunx inside the preview rect. This is the measurement from the issue,
 *  taken off the framebuffer rather than off a texture id. */
function previewLuma(rect: { x: number; y: number; width: number; height: number }): number {
    const cx = Math.round(rect.x + rect.width / 2)
    const cy = Math.round(rect.y + rect.height / 2)
    const off = Math.round(Math.min(rect.width, rect.height) / 5)
    let sum = 0
    for (const [dx, dy] of [[0, 0], [-off, -off], [off, off], [-off, off], [off, -off]] as const) {
        const p = magerie.readPixel(cx + dx, cy + dy)
        sum += p ? 0.2126 * p.r + 0.7152 * p.g + 0.0722 * p.b : 0
    }
    return sum / 5
}

/** noise -> curves, the `filters` clip's shape reduced to two nodes. */
function buildGraph(pipe: UsePipelineResult): void {
    const registry = getNodeRegistry()
    const noise = registry.get("noise")!
    const curves = registry.get("curves")!
    const src: ExecutableNode = {
        id: "src", type: "noise", x: 0, y: 0, label: "src",
        inputs: [],
        outputs: [{ id: "out-image", name: "Image", type: "image" }],
        params: noise.getDefaultParams(),
    } as ExecutableNode
    const cur: ExecutableNode = {
        id: "cur", type: "curves", x: 300, y: 0, label: "cur",
        inputs: [{ id: "in-image", name: "Input", type: "image" }],
        outputs: [{ id: "out-image", name: "Output", type: "image" }],
        params: curves.getDefaultParams(),
    } as ExecutableNode
    pipe.setGraph([src, cur], [{
        id: "src->cur",
        fromNodeId: "src", fromPortId: "out-image",
        toNodeId: "cur", toPortId: "in-image",
    }])
}

/** The tone-curve midpoint at drag step `f`, rising 0.50 -> 0.85. `preset`
 *  must be "custom": a named preset wins over `points` in the executor. */
function curveAt(f: number): Record<string, unknown> {
    const y = 0.5 + (0.35 * f) / (FRAMES - 1)
    return { preset: "custom", points: [[0, 0], [0.5, y], [1, 1]] }
}

// The two texture readings the wait is built on, plus the per-frame probes
// that found them (#669 Windows follow-on). Measured on Windows at 82941ce5:
//
//   f=00 passes=2 pipeTex=tex_4109 storeTex=tex_4107 sigChanged=true  luma=128.00
//   f=01 passes=2 pipeTex=tex_4111 storeTex=tex_4107 sigChanged=false luma=128.00
//   f=02 passes=2 pipeTex=tex_4113 storeTex=tex_4111 sigChanged=true  luma=131.60
//   f=03 passes=2 pipeTex=tex_4115 storeTex=tex_4111 sigChanged=false luma=131.60
//
//   - `pipeTex` is NOT constant on Windows: a new texture per execute, two
//     ids per frame.
//   - `storeTex` is ONE FRAME BEHIND and moves every OTHER frame: the store
//     publishes the previous execute's texture.
//   - `sig` and `luma` change exactly with `storeTex`: the compose and the
//     readback are faithful; the JS-side publication through `PlaybackStore`
//     alternates, two Updates behind the scheduler going settled.
//
// Those lines are from the failing run; the green run's (8004bb64) were never
// captured, so the assertions stand in: `unsettled` and the distinct count
// are asserted (a store one execute behind fails at 12 of 24), and the
// pass-margin check guards the headroom.
//
// So the wait is NOT "the scheduler is settled" (on Windows the pixels are
// then one execute old) but "the store has published the output the pipeline
// holds", the state `NodePreview` renders from.
function pipeTex(pipe: UsePipelineResult): string {
    const out = pipe.engine.getNodeOutput("cur", "out-image")
    if (!out || out.type !== "image") return "none"
    return out.handle.isGPU ? out.handle.textureId : out.handle.id
}

function storeTex(pipe: UsePipelineResult): string {
    return pipe.playbackStore?.getSnapshot().nodeOutputTextures.get("cur") ?? "none"
}

/** The capture condition. Both halves are needed and they are not the same
 *  event on Windows: the scheduler can report settled while `PlaybackStore`
 *  still publishes the PREVIOUS execute's texture, which is what `NodePreview`
 *  renders and therefore what `readPixel` measures. Waiting on the scheduler
 *  alone captured a one-execute-old frame on every other frame. */
function readyToCapture(pipe: UsePipelineResult): boolean {
    return !workOutstanding(pipe) && storeTex(pipe) === pipeTex(pipe)
}

/** What one take of the drag observed, per frame. Kept so a failure can say
 *  WHICH reading stopped moving rather than only that an expectation missed. */
interface DragTake {
    /** On-screen preview luma at capture time. The measurement. */
    luma: number[]
    /** Frames on which the param change had actually reached the scheduler
     *  before the loop began waiting. The liveness gate: a wait for "settled"
     *  is satisfied for free by a scheduler that never picked the work up, and
     *  that reads exactly like the bug. */
    pickedUp: number
    /** Pump passes each frame needed to reach its capture condition. */
    passes: number[]
    /** Frames where the scheduler had settled but the store had not yet
     *  published the current texture, so the store was what the pump waited
     *  on. 0 means that half of the condition is inert on this platform. */
    storeLate: number
    /** Frames still unsettled at the moment the pixel was read. With the pump
     *  in place that means the pass cap was exhausted; with it removed it just
     *  means nobody ever waited. The pass counts tell the two apart. */
    unsettled: number
}

/**
 * One take of the drag. `settle` chooses whether the frame loop pumps the
 * pipeline before capturing: the whole difference the fix makes.
 *
 * The recorder's loop: apply the frame's inputs, advance the take's clock by
 * exactly 1/fps, capture. The wait in the middle is a pump bounded by PASSES,
 * on the scheduler's own state going from "work outstanding" back to settled:
 * `settlePipeline`'s own pump, which this test pins, with no clock in it.
 */
function runDrag(pipe: UsePipelineResult, rect: ReturnType<typeof getRect>, settle: boolean): DragTake {
    const luma: number[] = []
    const passes: number[] = []
    let pickedUp = 0
    let unsettled = 0
    let storeLate = 0

    for (let f = 0; f < FRAMES; f++) {
        pipe.updateNodeParams("cur", curveAt(f) as never)
        flushAll()
        magerie.advanceTime(1000 / 60)
        flushAll()

        // Read the gate BEFORE any pumping, and in BOTH arms. Once a pass has
        // run, a fast epoch has already closed and "was it picked up" can no
        // longer be told apart from "was it never marked". Measuring it in the
        // unpumped arm too is what lets a red run say WHICH half broke: the
        // scheduler seeing the change and the screen not following is the
        // #669 bug, and it must not be reported as a vacuous wait.
        if (workOutstanding(pipe)) pickedUp++

        if (settle) {
            // Pumped in two stages so the two halves can be told apart. The
            // total is what the frame cost; `storePasses` is the answer to
            // "did waiting on the store do anything on this platform", and it
            // is the number that decides whether this fix is real on Windows
            // or a no-op that happened to go green.
            const schedPasses = pumpUntil(() => !workOutstanding(pipe))
            const storePasses = pumpUntil(() => readyToCapture(pipe))
            if (storePasses > 0) storeLate++
            passes.push(schedPasses + storePasses)
            // One guaranteed compose after the pipeline goes quiet. `pumpUntil`
            // renders only on passes where the condition was still false, so a
            // frame that settled in zero passes would otherwise be read off the
            // PREVIOUS frame's framebuffer.
            flushAll()
            magerie.forceRender()
        } else {
            passes.push(0)
            magerie.forceRender()
        }
        if (!readyToCapture(pipe)) unsettled++
        luma.push(previewLuma(rect))

    }
    return { luma, pickedUp, passes, unsettled, storeLate }
}

const median = (xs: number[]): number =>
    xs.length === 0 ? 0 : [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]

const distinct = (values: number[]): number => new Set(values.map(v => v.toFixed(1))).size

describe("#669: the recorder settles the pipeline before it captures", () => {
    test("a param drag moves the preview on almost every frame, not once", async () => {
        let pipe: UsePipelineResult | null = null
        function Harness() {
            pipe = usePipeline(PIPE_OPTS)
            return (
                <View testID="stage" style={{ width: 520, height: 320, backgroundColor: "#000000" }}>
                    <NodePreview nodeId="cur" playbackStore={pipe.playbackStore} size={220} />
                </View>
            )
        }
        mountTestHarness(<Harness />)
        const p = pipe!
        buildGraph(p)
        await p.execute()
        // Warm-up, on readings rather than a clock the suite has already spent.
        // The condition is the drag's PRECONDITION, not what it measures: the
        // preview element mounted and seeded with a texture, the scheduler
        // quiet behind it. "Scheduler quiet" alone is not enough: `execute()`
        // above has finished, so it reads true on pass zero, no pump runs, and
        // `NodePreview` never gets the flush it needs to mount.
        // `findElementByTestId` returns undefined rather than throwing, so this
        // is a condition, not a try/catch.
        const PREVIEW = "node-preview-image-cur"
        const warmPasses = pumpUntil(() =>
            readyToCapture(p)
            && magerie.findElementByTestId(PREVIEW) !== undefined
            && previewLuma(getRect(PREVIEW)) > 0,
        )
        magerie.forceRender()

        // A warm-up that ran out of passes says so in its own words, with the
        // count. Without this the next line throws the framework's
        // element-not-found, which names the testID but not the wait that
        // failed to produce it - measured: a pump with its `forceRender`
        // removed dies exactly here, and "not found" alone does not point at
        // the pump.
        if (magerie.findElementByTestId(PREVIEW) === undefined) {
            throw new Error(
                `#669 warm-up: the preview never mounted after ${warmPasses} pump passes `
                + `(cap ${MAX_PASSES}), pipeline settled ${pipelineSettled(p.engine)}. `
                + `A pump that does not render cannot mount it.`,
            )
        }

        // Liveness: the preview is on screen with a texture in it before the
        // drag starts. Without this, a preview that never rendered would make
        // every luma below read 0 and the distinct count read 1 - the same
        // shape as the bug, for the opposite reason.
        expectElement("node-preview-image-cur").toBeVisible()
        const rect = getRect("node-preview-image-cur")
        expect(rect.width).toBeGreaterThan(0)
        const seeded = previewLuma(rect)
        if (!(seeded > 0)) {
            throw new Error(
                `#669 warm-up never seeded the preview: luma ${seeded.toFixed(2)} after `
                + `${warmPasses} pump passes (cap ${MAX_PASSES}), `
                + `pipeline settled ${pipelineSettled(p.engine)}, `
                + `preview rect ${rect.width}x${rect.height}`,
            )
        }

        const take = runDrag(p, rect, /*settle=*/true)
        const { luma } = take
        const moved = distinct(luma)
        const need = Math.floor(FRAMES * 0.7)

        // Liveness for the WAIT itself, before anything is claimed about the
        // screen. "Pump until the pipeline is settled" is satisfied instantly
        // by a pipeline that never picked the param change up, and a take
        // built on that wait would capture 24 stale frames and read exactly
        // like the bug. So: the scheduler owed work on essentially every
        // frame. (Not all 24: the last frame's epoch can close inside the
        // flush that precedes the gate.)
        if (take.pickedUp < FRAMES - 2) {
            throw new Error(
                `#669 settle: the wait was vacuous - the scheduler had work outstanding on only `
                + `${take.pickedUp} of ${FRAMES} frames, so "pump until settled" was a no-op. `
                + `A param change that never reaches the pipeline captures stale frames and `
                + `reads like the bug | pump passes med ${median(take.passes)}, `
                + `${take.unsettled} frame(s) unsettled at capture (cap ${MAX_PASSES})`,
            )
        }

        // Every frame was captured in a state the loop actually waited for.
        // Without this the pass cap is a silent fallback: a store that never
        // publishes burns 64 passes a frame and the test still goes green off
        // the guaranteed compose, just twenty times slower. Measured - that
        // exact break ran 13.9s against 1.5s and passed.
        if (take.unsettled > 0) {
            throw new Error(
                `#669 settle: ${take.unsettled} of ${FRAMES} frames were captured before the `
                + `pipeline and the store agreed, having exhausted ${MAX_PASSES} passes`
                + ` | store was late on ${take.storeLate}/${FRAMES} frames`
                + ` | pipeline tex ${pipeTex(p)}, store tex ${storeTex(p)}`
                + ` | pump passes med ${median(take.passes)}, max ${Math.max(...take.passes)}`,
            )
        }

        // Headroom under the pass cap, not merely "inside it". The wait runs on
        // a VIRTUAL clock, so the count should match on every platform (Mac: 3,
        // two to settle, one to publish); drifting toward 64 means something
        // costs wall time again. Guards the margin the green Windows run's
        // lost `split=` lines would have shown. 5x the measured cost.
        const worstPasses = Math.max(...take.passes)
        if (worstPasses > MAX_PASSES / 4) {
            throw new Error(
                `#669 settle: a frame needed ${worstPasses} pump passes against a cap of `
                + `${MAX_PASSES} - the wait has started costing wall time again rather than `
                + `passes | store late on ${take.storeLate}/${FRAMES}, med ${median(take.passes)}`
                + ` | PUMP_ADVANCE_MS=${PUMP_ADVANCE_MS} vs flush interval ${PLAYBACK_FLUSH_MS}`,
            )
        }

        // The drag is live: the preview takes a new value on nearly every
        // frame. The bug's signature is 1 (or 2, counting the release).
        //
        // Reported with every reading behind it, because "expected 1 to be
        // greater than 16" cannot distinguish the bug (pipeline composed each
        // frame, screen did not follow) from a dead harness (nothing composed
        // at all) from a starved pump (frames ran out of passes).
        if (!(moved > need)) {
            throw new Error(
                `#669 settle: preview moved on ${moved} of ${FRAMES} frames, need > ${need}`
                + ` | scheduler picked the change up on ${take.pickedUp}/${FRAMES} frames`
                + `, ${take.unsettled} frame(s) not ready at capture`
                + `, store was late on ${take.storeLate}/${FRAMES}`
                + ` | pump passes med ${median(take.passes)}, max ${Math.max(...take.passes)}`
                + ` | luma ${luma[0].toFixed(1)} -> ${luma[luma.length - 1].toFixed(1)}`,
            )
        }
        // And it travels: a rising midpoint lifts the whole image.
        if (!(luma[luma.length - 1] > luma[0] + 20)) {
            throw new Error(
                `#669 settle: the drag did not travel - luma ${luma[0].toFixed(1)} -> `
                + `${luma[luma.length - 1].toFixed(1)}, need a rise of 20`
                + ` | ${moved} distinct of ${FRAMES}, picked up ${take.pickedUp}`,
            )
        }

        // Quiet the pipeline instead of disposing it. The harness stays
        // mounted after a test, and usePipeline can have a 32ms flush timer
        // pending; that timer calls engine.releaseTexture, so disposing here
        // hands a later test a native call into a released Pipeline (it
        // aborts the whole binary with "recursive_mutex lock failed"). Empty
        // graph + autoExecute off is what stops this pipeline taking a Tick
        // on every forceRender for the rest of the suite.
        p.engine.setAutoExecute(false)
        p.setGraph([], [])
        flushAll()
        magerie.forceRender()
    })

    test("the pump reports what it could not settle instead of hanging", () => {
        // A target that never settles must return after the cap with
        // settled=false, so a wedged node costs a take one marker rather than
        // an hour of wall clock.
        const wedged = {
            getState: () => ({
                status: "executing" as const,
                nodeStates: new Map([["n", "executing" as const]]),
            }),
        }
        let pumped = 0
        const result = settlePipeline(wedged, () => { pumped++ }, 5)
        expect(pumped).toBe(5)
        expect(result.iterations).toBe(5)
        expect(result.settled).toBe(false)

        // And a settled target costs nothing.
        const idle = {
            getState: () => ({
                status: "idle" as const,
                nodeStates: new Map([["n", "clean" as const]]),
            }),
        }
        let idlePumps = 0
        const quiet = settlePipeline(idle, () => { idlePumps++ }, 5)
        expect(idlePumps).toBe(0)
        expect(quiet.settled).toBe(true)
    })
})
