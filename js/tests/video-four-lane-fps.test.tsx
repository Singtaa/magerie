// The 4-lane matted board plays in real time (#1052). The Hero board (a
// 1672x940 lane under three matted looped lanes) played at ~1 fps in the
// Windows Video Monitor: every lane composited on the CPU, one after another.
// Synthetic clips of the same shape (test-helpers/fourLaneBoard); the test
// prints composite fps and each lane's read and blit cost per composite.
//
// #1112: the rate is a measurement of the machine as much as of the app: 30
// fps beside one other full, 10.7 beside two. So a full holds what load
// cannot move (the board plays and every composite is GPU work), and the
// 20 fps floor runs as its own timing job on a quiet machine (on the PC,
// the same filter with MAGERIE_TIMING_TESTS=1 through its lane):
//   node scripts/lane/lane.mjs run --label "<who>: four-lane fps" --kind timing-test --needs timing --cwd <checkout> \
//       -- env NP_ENV=MAGERIE_TIMING_TESTS=1 scripts/normal-prio.sh --cwd <checkout> ./test.sh --filter video-four-lane-fps

import { skip, describe, test, expect, settle, wallSleep, missing, optIn } from "./framework"
import { buildFourLaneBoard, FOUR_LANE_COMP } from "./test-helpers"

const WARMUP_MS = 1500
// The timing job's window; the suite's test holds no rate, only what every
// composite is, so a shorter window shows it as well.
const WINDOW_MS = 6000
const SUITE_WINDOW_MS = 1500
// A 30 fps composition; the Mac's GPU compositor keeps up.
const MIN_FPS = 20
const LANE_NAMES = ["pond", "rain", "steam", "disk"]

type Cost = ReturnType<typeof magerie.video._laneCostForTests>

/** Play the board for the window and read what it composited. */
async function playWindow(windowMs: number, seconds?: number): Promise<{ playing: boolean; clockMoved: boolean; composites: number; fps: number; cost: Cost }> {
    const board = await buildFourLaneBoard({ seconds })
    const sid = magerie.video.createSession(board.descriptor())
    try {
        expect(sid).toBeTruthy()
        magerie.video.seek(sid, 0)
        await settle("the first composite", () => (magerie.video.getStatus(sid)?.composeCount ?? 0) > 0, { budgetMs: 15000 })

        magerie.video.play(sid)
        await wallSleep(WARMUP_MS)
        const s0 = magerie.video.getStatus(sid)!
        magerie.video._laneCostForTests(sid, true)
        const t0 = Date.now()
        await wallSleep(windowMs)
        const s1 = magerie.video.getStatus(sid)!
        const wallSec = (Date.now() - t0) / 1000
        const cost = magerie.video._laneCostForTests(sid)
        magerie.video.pause(sid)

        const composites = (s1.composeCount ?? 0) - (s0.composeCount ?? 0)
        const fps = composites / wallSec
        const lines = [`[four-lane] ${FOUR_LANE_COMP.width}x${FOUR_LANE_COMP.height} @${FOUR_LANE_COMP.fps}: ` +
            `${fps.toFixed(1)} composites/s (${composites} in ${wallSec.toFixed(2)} s), clock ${(s1.time - s0.time).toFixed(2)} s`]
        if (cost && cost.composites > 0) {
            const n = cost.composites
            lines.push(`[four-lane] ${n} composites (${cost.gpuComposites} on the GPU, ${cost.liveCpuHops} CPU hops), ${(cost.composeMs / n).toFixed(1)} ms each`)
            lines.push(`[four-lane] ${cost.shows} shown (${cost.cpuShows} through CPU memory), ${(cost.showMs / Math.max(1, cost.shows)).toFixed(2)} ms of main thread each; ` +
                `${cost.hotFrames} drawn into the frame shown last, ${cost.gpuWaits} waited on the GPU to time their lanes`)
            for (const l of cost.lanes) {
                lines.push(`[four-lane]   ${LANE_NAMES[l.track] ?? `track ${l.track}`}: ` +
                    `${(l.reads / n).toFixed(1)} reads, ${(l.copies / n).toFixed(1)} copies, read ${(l.readMs / n).toFixed(1)} ms, blit ${(l.blitMs / n).toFixed(1)} ms per composite`)
            }
        } else {
            lines.push("[four-lane]   per-lane cost: not reported by this engine")
        }
        console.log(lines.join("\n"))
        return { playing: s1.playing, clockMoved: s1.time > s0.time, composites, fps, cost }
    } finally {
        if (sid) magerie.video.destroySession(sid)
        board.remove()
    }
}

function unavailable() {
    if (!magerie.video.isAvailable() || !magerie.gpu) return missing("video", "gpu")
    if (!magerie.video.capabilities().export) return missing("video-export")
    return null
}

describe("4-lane matted board, composite rate (#1052)", () => {
    test("plays through the window, every composite on the GPU, and reports each lane's cost", { timeout: 240000 }, async () => {
        const off = unavailable()
        if (off) return skip(off)
        // A 4 s board: the warmup and the window are 3 s of it.
        const r = await playWindow(SUITE_WINDOW_MS, 4)
        // Liveness: the session played through the window and composited.
        expect(JSON.stringify({ playing: r.playing, clockMoved: r.clockMoved, composited: r.composites > 0 }))
            .toBe(JSON.stringify({ playing: true, clockMoved: true, composited: true }))
        // What #1052 was, and what load cannot move: a lane composited on the
        // CPU. An engine that reports its composites draws every one on the
        // GPU and moves no frame through CPU memory: no live frame, and no
        // composite on its way to the Monitor's texture (#1052 b2: the frame
        // is shared with the renderer's device, not read back and uploaded).
        // Nor does a composite draw into the frame the Monitor took last: it
        // would wait on the GPU for the renderer's copy out of it, up to a
        // display refresh. The Mac's reports nothing: its compositor
        // (MagerieVideoCompositor) is Metal only.
        if (r.cost && r.cost.composites > 0) {
            expect(JSON.stringify({ gpu: r.cost.gpuComposites, cpuHops: r.cost.liveCpuHops, shown: r.cost.shows > 0, cpuShows: r.cost.cpuShows, hot: r.cost.hotFrames }))
                .toBe(JSON.stringify({ gpu: r.cost.composites, cpuHops: 0, shown: true, cpuShows: 0, hot: 0 }))
            // Nor does the decode thread wait for the GPU to finish a composite
            // just to time its lanes: those times are read a composite or more
            // later. Only a GPU three composites behind waits (a loaded box).
            expect(r.cost.gpuWaits <= r.cost.composites / 10 ? "rarely" : `${r.cost.gpuWaits} of ${r.cost.composites} waited`).toBe("rarely")
        }
    })

    test("composites at least 20 fps while playing (a timing job: MAGERIE_TIMING_TESTS=1)", { timeout: 240000 }, async () => {
        const off = unavailable()
        if (off) return skip(off)
        if (magerie.getenv?.("MAGERIE_TIMING_TESTS") !== "1") return skip(optIn("MAGERIE_TIMING_TESTS", "a lane --kind timing-test job on a quiet machine"))
        const r = await playWindow(WINDOW_MS)
        expect(r.playing && r.clockMoved).toBe(true)
        expect(r.fps >= MIN_FPS ? "keeps up" : `${r.fps.toFixed(1)} composites/s, under ${MIN_FPS}`).toBe("keeps up")
    })
})
