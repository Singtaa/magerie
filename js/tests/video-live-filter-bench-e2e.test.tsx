// Live filter service measurement e2e (#455) - hard numbers under REAL
// continuous playback (play(), not seeks) at a realistic raster, through the
// PRODUCTION provider with a REAL board Invert fed the video (its region
// step, #1060). Prints a metrics line per
// scenario and asserts the behavioral contracts:
//
//   A. Fast chain during playback: high serve rate, NO flicker (the
//      user-reported radius-8 blur regression class), playback throughput
//      not stalled by the 66ms service timeout.
//   B. Slow provider (controlled 120ms delay): STABLE degrade - requests are
//      cooldown-spaced (~0.5s apart), not per-frame; transitions stay tiny.
//   C. Paused frame: a single seek serves filtered (no realtime budget).

import React, { useEffect, useRef } from "react"
import { skip, describe, test, expect, mountTestHarness, flushAll, shardCount, settle, wallSleep, missing } from "./framework"
import { writeTestVideo, solidFrame } from "./test-helpers"
import { usePipeline, toExecutableNodes } from "../src/pipeline"
import type { UsePipelineResult } from "../src/pipeline"
import { createGraphNode } from "../src/node-graph"
import { useLiveFrameService } from "../src/app"
import { isWindowsPlatform } from "../src/utils"

const EW = 960
const EH = 540
const EFPS = 30
let benchPipe: UsePipelineResult | null = null
let benchReady = false
function BenchHarness() {
    const pipe: UsePipelineResult = usePipeline({ autoExecute: false, debounceMs: 0 })
    useLiveFrameService({ pipelineEngine: pipe.engine })
    const readyRef = useRef(false)
    useEffect(() => {
        if (readyRef.current) return
        readyRef.current = true
        benchPipe = pipe
        benchReady = true
    }, [])
    return null
}

/** Proxy > Invert on the bench board: the Invert's one region step. */
async function invertStep(srcPath: string, seconds: number): Promise<string> {
    const pipe = benchPipe!
    const proxy = createGraphNode({ type: "videoProxy", id: "bench-proxy", x: 0, y: 0, params: {
        sourcePath: srcPath, sourceGuid: "gBench", duration: seconds, fps: EFPS, width: EW, height: EH,
        rotation: 0, hasAudio: false, codec: "avc1",
    } })
    const invert = createGraphNode({ type: "invert", id: "bench-inv", x: 300, y: 0 })
    pipe.setGraph(toExecutableNodes([proxy, invert]), [{
        id: "w-inv", fromNodeId: "bench-proxy", fromPortId: "bench-proxy-out-video", toNodeId: "bench-inv", toPortId: "bench-inv-in-image",
    }])
    await pipe.execute()
    const out = pipe.engine!.getNodeOutput("bench-inv", "out-image")
    if (!out || out.type !== "video") throw new Error(`the Invert gave ${out?.type ?? "nothing"}, not a video`)
    const steps = out.descriptor.filters ?? []
    // Liveness: the Invert lowered to one region step.
    expect(steps.length).toBe(1)
    return steps[0].ref
}

const writeSolidRed = (path: string, seconds: number) => writeTestVideo(path, solidFrame(EW, EH, [200, 0, 0]), { width: EW, height: EH, fps: EFPS, frames: seconds * EFPS })

const R_OFF = isWindowsPlatform() ? 0 : 2
/** Classify the CURRENT session frame: "filtered" (inverted: red low) /
 *  "original" (red high) / null (warmup or readback miss). */
function classifyFrame(sid: string): "filtered" | "original" | null {
    const st = magerie.video.getStatus(sid)
    if (!st?.textureId) return null
    const rb = magerie.gpu?.readbackTexture(st.textureId)
    if (!rb || rb.width !== EW) return null
    const i = (Math.floor(EH / 2) * rb.width + Math.floor(EW / 2)) * 4
    const red = rb.data[i + R_OFF]
    const green = rb.data[i + 1]
    if (red < 90 && green > 140) return "filtered"
    if (red > 140 && green < 90) return "original"
    return null
}

function descFor(srcPath: string, ref: string, seconds: number): string {
    return JSON.stringify({
        schemaVersion: 2, width: EW, height: EH, fps: EFPS, duration: seconds,
        tracks: [{ clips: [{
            sourceRef: { path: srcPath, guid: "gBench" }, timelineStart: 0, duration: seconds, sourceIn: 0, speed: 1,
            filters: [{ ref }],
        }] }],
    })
}

/** Play until the COMPOSITION clock has advanced `playedTargetSec`, sampling
 *  and classifying frames as fast as the main loop allows. Returns the
 *  sample stream and the wall/clock numbers.
 *
 *  The window is PLAYED time, not wall time (#653). A fixed 2000 ms of wall
 *  assumed wall time buys a predictable amount of playback; under
 *  `--parallel 4` three sibling shards contend for the GPU and the decoder,
 *  and it read `samples=0 played=0.00s`, reported as a service defect that
 *  was really an empty window. Every contract asserted here (serve RATE,
 *  flicker COUNT, degrade stability, cooldown spacing) is a property of
 *  playback, so a slow box now takes longer in wall and collects the same
 *  1.5 s of video.
 *
 *  `capMs` is the "playback is not advancing at all" detector, not a budget:
 *  it THROWS with the numbers rather than return a short sample set for an
 *  assertion downstream to misread. */
async function playAndSample(sid: string, playedTargetSec: number, capMs = 30000) {
    const samples: Array<"filtered" | "original"> = []
    magerie.video.seek(sid, 0)
    magerie.video.play(sid)
    const start = Date.now()
    let lastTime = 0
    for (;;) {
        flushAll()
        const c = classifyFrame(sid)
        if (c) samples.push(c)
        const st = magerie.video.getStatus(sid)
        if (st) lastTime = st.time
        if (lastTime >= playedTargetSec) break
        if (Date.now() - start > capMs) {
            magerie.video.pause(sid)
            throw new Error(
                `playAndSample: the composition clock reached only ${lastTime.toFixed(2)}s of ` +
                `${playedTargetSec}s after ${Date.now() - start}ms of wall (samples=${samples.length}). ` +
                `Playback is not advancing - this is a stalled session, not a slow box.`,
            )
        }
        await wallSleep(8)
    }
    magerie.video.pause(sid)
    return { samples, playedSec: lastTime, wallSec: (Date.now() - start) / 1000 }
}

/** Played seconds per scenario. 1.5 s at 30 fps is ~45 composition frames,
 *  three cooldown windows, and long enough for a flicker to show. */
const PLAYED_SEC = 1.5
/** Assert through a string that carries the measurement, so a failure says
 *  WHICH number was wrong and what it was. `expect(false).toBe(true)` is what
 *  made this bench's flake cost a reproduction run to place (#653/#671). */
function verdict(label: string, ok: boolean, detail: string): string {
    return ok ? `${label}: ok` : `${label}: ${detail}`
}

/** Liveness floor for the sample stream. Deliberately low and NOT a
 *  performance assertion (#653): sampling rate falls with machine load while
 *  the played window stays fixed, so this gates "sampling happened at all",
 *  which is what the absence-shaped assertions below need to not pass for
 *  free. On a quiet box this run collects 150+. */
const MIN_SAMPLES = 10

function transitions(samples: Array<"filtered" | "original">): number {
    let n = 0
    for (let i = 1; i < samples.length; i++) if (samples[i] !== samples[i - 1]) n++
    return n
}

describe("Live filter service bench (#455): hard numbers under real playback", () => {
    test("fast chain serves ~all frames without flicker; slow provider degrades stably", async () => {
        if (!magerie.video.isAvailable() || !magerie.gpu) return skip(missing("video", "gpu"))
        mountTestHarness(<BenchHarness />)
        await settle("benchReady", () => benchReady, { budgetMs: 15000 })

        const dir = magerie.fs.join(magerie.fs.tempDir, "magerie-live-bench-455")
        magerie.fs.mkdir(dir, true)
        const srcPath = await writeSolidRed(magerie.fs.join(dir, `red-${Date.now()}.mp4`), 4)
        expect(srcPath.length > 0).toBe(true)
        const invertRef = await invertStep(srcPath, 4)

        try {
            // A. Fast chain (real board Invert, production provider)
            //
            // SERIAL ONLY (#653). Part A measures the SERVE RATE against the
            // 66 ms realtime budget, which depends on how fast this box
            // answers: under `--parallel 4` some frames miss it and the
            // compositor degrades them to unfiltered. On this Mac at
            // `--parallel 4`:
            //
            //     serve rate: 90.9% - 60 filtered of 66
            //
            // That degrade is the DESIGNED behaviour (#455): the 95% bar is a
            // statement about a QUIET box, and no bar is both meaningful
            // serially and survivable under contention (flicker, `trans <= 2`,
            // is the same measurement). So part A is skipped where it cannot
            // mean anything. #590's rule for this class (scale patience, keep
            // the CORRECTNESS gate) does not apply: the thing under test IS a
            // real-time rate. Part B is load-independent and runs sharded.
            if (shardCount() > 1) {
                console.log(`BENCH fast: SKIPPED under --parallel ${shardCount()} - `
                    + `serve rate vs a 66ms realtime budget is not measurable while sibling `
                    + `shards contend for the GPU. Run serially for this number.`)
            } else {
                const sid = magerie.video.createSession(descFor(srcPath, invertRef, 4))
                expect(sid.length > 0).toBe(true)
                try {
                    // Let the first filtered frame land before the clock starts.
                    magerie.video.seek(sid, 0)
                    await settle("classifyFrame(sid) === 'filtered'", () => classifyFrame(sid) === "filtered", { budgetMs: 15000 })
                    const r = await playAndSample(sid, PLAYED_SEC)
                    const served = r.samples.filter(s => s === "filtered").length
                    const rate = served / Math.max(1, r.samples.length)
                    const trans = transitions(r.samples)
                    const realtime = r.playedSec / Math.max(0.001, r.wallSec)
                    console.log(`BENCH fast: samples=${r.samples.length} filtered=${(rate * 100).toFixed(1)}% `
                        + `transitions=${trans} played=${r.playedSec.toFixed(2)}s wall=${r.wallSec.toFixed(2)}s `
                        + `realtime=${realtime.toFixed(2)}x raster=${EW}x${EH}`)
                    // Liveness for the two assertions below: a rate over an empty
                    // sample stream is 0/1, and a flicker count over one is 0.
                    expect(verdict("sampling happened", r.samples.length >= MIN_SAMPLES,
                        `only ${r.samples.length} samples over ${r.playedSec.toFixed(2)}s played`))
                        .toBe("sampling happened: ok")
                    expect(verdict("serve rate", rate >= 0.95,
                        `${(rate * 100).toFixed(1)}% - ${served} filtered of ${r.samples.length}`))
                        .toBe("serve rate: ok")
                    expect(verdict("no flicker", trans <= 2, `${trans} transitions`))
                        .toBe("no flicker: ok")
                    // `realtime` is REPORTED, not gated (#653): played time over
                    // WALL time measures how busy the machine is as much as a
                    // stalled service, and the two look alike from inside. The
                    // old `playedSec >= wallSec * 0.75` gate was the absolute
                    // wall budget #653 is about. A sustained drop on a QUIET box
                    // is the signal to read off the line above.
                } finally {
                    magerie.video.destroySession(sid)
                }
            }

            // B. Slow provider (controlled 120ms delay) -> stable degrade
            {
                let requests = 0
                const requestTimes: number[] = []
                magerie.video.setLiveFrameProvider((requestId, _ref, _src, _t) => {
                    requests++
                    requestTimes.push(Date.now())
                    const t0 = Date.now()
                    let sink = 0
                    while (Date.now() - t0 < 120) sink += Math.sqrt(sink + 1)
                    void sink
                    magerie.video.completeLiveFrame(requestId, "")   // too slow AND failed
                })
                const sid = magerie.video.createSession(descFor(srcPath, "slow-ref", 4))
                expect(sid.length > 0).toBe(true)
                try {
                    const r = await playAndSample(sid, PLAYED_SEC)
                    const trans = transitions(r.samples)
                    const gaps = requestTimes.slice(1).map((t, i) => t - requestTimes[i])
                    const minGap = gaps.length ? Math.min(...gaps) : -1
                    // Cooldown is keyed on COMPOSITION time (t + 0.5), so the ask
                    // count is a property of the played window and not of the
                    // wall clock: at most one per 0.5 s of playback, plus slack
                    // for the boundary ask and the first uncooled one.
                    const maxRequests = Math.ceil(r.playedSec / 0.5) + 3
                    console.log(`BENCH slow: samples=${r.samples.length} requests=${requests} (cap ${maxRequests}) `
                        + `transitions=${trans} minRequestGapMs=${minGap} `
                        + `played=${r.playedSec.toFixed(2)}s wall=${r.wallSec.toFixed(2)}s`)
                    // Liveness first: "every sample was original" and "zero
                    // transitions" are both satisfied for free by an empty
                    // stream, which is exactly how this failed under load -
                    // samples=0 read as a clean stable degrade.
                    expect(verdict("sampling happened", r.samples.length >= MIN_SAMPLES,
                        `only ${r.samples.length} samples over ${r.playedSec.toFixed(2)}s played`))
                        .toBe("sampling happened: ok")
                    expect(verdict("cooldown spacing", requests >= 1 && requests <= maxRequests,
                        `${requests} asks over ${r.playedSec.toFixed(2)}s played, expected 1..${maxRequests}`))
                        .toBe("cooldown spacing: ok")
                    const nonOriginal = r.samples.filter(x => x !== "original").length
                    expect(verdict("stable degrade", nonOriginal === 0,
                        `${nonOriginal} of ${r.samples.length} samples were filtered`))
                        .toBe("stable degrade: ok")
                    expect(verdict("no flicker", trans === 0, `${trans} transitions`))
                        .toBe("no flicker: ok")
                } finally {
                    magerie.video.destroySession(sid)
                }
            }
        } finally {
            try { magerie.fs.delete(srcPath) } catch { /* temp sweep */ }
        }
    })
})
