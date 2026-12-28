// The recorder's async-read settle (js/tests/video/settle.ts, #708).
//
// A Timeline clip pill fetches its filmstrip and a Video node its poster, each
// decoded off the main thread and landed on whichever `App::Update` follows.
// A take captured the first frame after the decode happened to finish, so the
// same frame of the same shot showed the strip in one take and the bare pill
// in the next (frame 157 of takes B and C). `magerie.video.pendingReads()`
// counts every read the video bindings issue until its callback has run or
// been dropped, and `settleVideoReads` waits on it before the capture.
//
// The recorder itself only registers under MAGERIE_RECORD, so this runs the
// same settle against the real engine in the normal suite.

import React from "react"
import { View } from "magerie-react"
import { describe, test, expect, skip, mountTestHarness, getRect, elementExists, auditLayout, flushAll, wallSleep, repoPath, missing } from "./framework"
import { settleVideoReads } from "./video"
import type { VideoReadCounters } from "./video"
import { ContextMenuProvider } from "../src/components"
import { NodeGraphWithProviders } from "./node-graph-utils"
import { PlaybackStore, createEmptyPlaybackSnapshot } from "../src/pipeline"
import type { PlaybackSnapshot } from "../src/pipeline"
import type { Graph } from "../src/node-graph/types"
import type { VideoTimelineParams, TimelineClip } from "../src/video"
import { _resetFilmstripCacheForTests } from "../src/node-graph/testing"

/** The recorder's pump and yield, verbatim. */
const pump = () => { flushAll(); magerie.forceRender() }
const yieldHost = async () => { await wallSleep(1) }

function fixturePath(): string {
    return repoPath("js/tests/fixtures/video/tiny.mp4")
}

/** Counters for the contract tests: `pending` reads out, `done` finished. */
function fakeReads(pending: number, done = 0): VideoReadCounters & { pending: number; done: number } {
    const r = {
        pending, done,
        pendingReads: () => r.pending,
        readsDone: () => r.done,
    }
    return r
}

describe("recorder read settle: the pass contract", () => {
    test("waits until nothing is out, then pumps once so the last result is laid out", async () => {
        const reads = fakeReads(3)
        let pumps = 0
        const r = await settleVideoReads(reads, 0, () => { pumps++ }, async () => { reads.pending--; reads.done++ })
        expect(r).toEqual({ iterations: 3, settled: true, done: 3 })
        expect(pumps).toBe(4)
    })

    test("a frame where no read finished costs nothing", async () => {
        const reads = fakeReads(0, 7)
        let pumps = 0
        const r = await settleVideoReads(reads, 7, () => { pumps++ }, async () => {})
        expect(r).toEqual({ iterations: 0, settled: true, done: 7 })
        expect(pumps).toBe(0)
    })

    test("a read that landed before the wait began still gets its pump", async () => {
        // Nothing out when the settle looks, but one read finished since the
        // previous frame: its callback set state during the frame's sleep, and
        // without a pump the capture would show it only on a slow machine.
        const reads = fakeReads(0, 8)
        let pumps = 0
        const r = await settleVideoReads(reads, 7, () => { pumps++ }, async () => {})
        expect(r).toEqual({ iterations: 0, settled: true, done: 8 })
        expect(pumps).toBe(1)
    })

    test("a read that never lands is reported at the budget, not waited on", async () => {
        const reads = fakeReads(1)
        let pumps = 0
        const r = await settleVideoReads(reads, 0, () => { pumps++ }, async () => {}, 5)
        expect(r).toEqual({ iterations: 5, settled: false, done: 0 })
        expect(pumps).toBe(5)
    })
})

// The real engine

function proxyNode(id: string, path: string) {
    return {
        id, type: "videoProxy", x: 60, y: 420, width: 200, height: 130, label: "Clip A",
        inputs: [],
        outputs: [{ id: `${id}-out-video`, name: "Video", type: "video" as const }],
        params: {
            sourcePath: path, sourceGuid: "gA",
            duration: 2, fps: 8, width: 64, height: 36, rotation: 0,
            hasAudio: false, codec: "avc1",
            proxyRef: "", proxyEnabled: false, proxyHeight: 540,
        },
    }
}

/** A Timeline whose one clip shows [0.5, 1.5) of the 2 s fixture, fed by a
 *  Video node: a filmstrip read for the pill, a poster read for the node. */
function timelineGraph(path: string): Graph {
    const params = {
        width: 1280, height: 720, fps: 30,
        tracks: [{ clips: [
            { id: "c1", sourceGuid: "gA", timelineStart: 0, duration: 1, sourceIn: 0.5, speed: 1 } as TimelineClip,
        ] }],
    } satisfies VideoTimelineParams
    return {
        nodes: [
            proxyNode("vp1", path),
            {
                id: "vt1", type: "videoTimeline", x: 60, y: 60, width: 500, height: 260,
                label: "Video Timeline",
                inputs: [
                    { id: "vt1-in-video-1", name: "Video 1", type: "video" },
                    { id: "vt1-in-video-2", name: "Video 2", type: "video" },
                ],
                outputs: [{ id: "vt1-out-video", name: "Video", type: "video" }],
                params,
            },
        ],
        connections: [
            { id: "cx1", fromNodeId: "vp1", fromPortId: "vp1-out-video", toNodeId: "vt1", toPortId: "vt1-in-video-1" },
        ],
    }
}

function seededStore(path: string): PlaybackStore {
    const store = new PlaybackStore()
    const desc = JSON.stringify({
        schemaVersion: 2, width: 64, height: 36, fps: 8, duration: 2,
        tracks: [{ clips: [{ sourceRef: { path, guid: "gA" }, timelineStart: 0, duration: 2, sourceIn: 0, speed: 1 }] }],
    })
    const snap: PlaybackSnapshot = {
        ...createEmptyPlaybackSnapshot(),
        nodeOutputTextures: new Map(),
        nodePortColors: new Map(),
        nodeVideoOutputs: new Map([["vp1", desc]]),
    }
    store.update(snap)
    return store
}

/** Mount the board as a take's frame sees it: one pump, no waiting. With
 *  `pump: false` the mount runs React and layout only, no `App::Update`, so
 *  no read can land before the caller looks: `forceRender` runs a whole
 *  Update, whose task-queue drain and timer tick deliver and render any read
 *  already decoded (on a fast box, the tiny fixture's strip). */
function mountBoard(path: string, opts: { pump?: boolean } = {}): void {
    magerie.setWindowSize(1400, 1200)
    mountTestHarness(
        <ContextMenuProvider>
            <NodeGraphWithProviders initialGraph={timelineGraph(path)} playbackStore={seededStore(path)} />
        </ContextMenuProvider>,
    )
    if (opts.pump ?? true) pump()
}

/** An element's laid-out width, -1 when it is not in the tree. */
const widthOf = (id: string) => elementExists(id) ? getRect(id).width : -1

/** Reads issued so far, process-wide. Monotonic, unlike pendingReads(): a
 *  read an earlier test left in flight can land inside the mount's pump, so a
 *  delta of pendingReads() would undercount what the mount issued. */
const readsIssued = () => magerie.video.readsDone() + magerie.video.pendingReads()

describe("recorder read settle: the real engine", () => {
    test("a frame captured after the settle shows the uncached clip's filmstrip and poster", async () => {
        if (!magerie.video.capabilities().filmstrip) return skip(missing("video-filmstrip"))
        _resetFilmstripCacheForTests()
        const since = magerie.video.readsDone()
        const issuedBefore = readsIssued()
        // No pump: the settle's own first pump stands in for the frame's.
        mountBoard(fixturePath(), { pump: false })
        // Liveness: the mount issued the pill's filmstrip and the node's
        // poster, and the strip has not landed: it delivers in App::Update,
        // which nothing has run since the mount. (A pumped mount let it land
        // on a fast box: 1 red in a Windows full run, #708.)
        expect(readsIssued() - issuedBefore).toBeGreaterThanOrEqual(2)
        expect(widthOf("timeline-clip-filmstrip-c1")).toBe(-1)
        const r = await settleVideoReads(magerie.video, since, pump, yieldHost)
        // What the capture would see, with no pump after the settle.
        expect(widthOf("timeline-clip-filmstrip-c1")).toBeGreaterThan(0)
        expect(widthOf("video-poster-vp1")).toBeGreaterThan(0)
        expect(JSON.stringify(auditLayout("node-graph").filter(i => i.severity === "error"))).toBe("[]")
        expect(r.settled).toBe(true)
        expect(magerie.video.pendingReads()).toBe(0)
        _resetFilmstripCacheForTests()
    })

    test("a board closed with reads in flight leaves none counted for the next take", async () => {
        if (!magerie.video.capabilities().filmstrip) return skip(missing("video-filmstrip"))
        _resetFilmstripCacheForTests()
        const since = magerie.video.readsDone()
        const issuedBefore = readsIssued()
        mountBoard(fixturePath())
        const issued = readsIssued() - issuedBefore
        expect(issued).toBeGreaterThanOrEqual(2)
        // Close the board before anything lands.
        mountTestHarness(<View testID="read-settle-closed" style={{ width: 10, height: 10 }} />)
        pump()
        expect(elementExists("timeline-clip-c1")).toBe(false)
        const r = await settleVideoReads(magerie.video, since, pump, yieldHost)
        expect(r.settled).toBe(true)
        expect(magerie.video.pendingReads()).toBe(0)
        expect(magerie.video.readsDone() - since).toBeGreaterThanOrEqual(issued)
        _resetFilmstripCacheForTests()
    })
})

describe("recorder read settle: a dropped read", () => {
    test("a read whose callback the engine drops stops counting", async () => {
        const before = magerie.video.pendingReads()
        const since = magerie.video.readsDone()
        const counted = magerie.video._cancelledReadForTests()
        if (counted < 0) return skip(missing("app-seam"))
        expect(counted).toBe(before + 1)
        // The task is cancelled, so its callback never runs; the queue
        // destroys it on the main thread's next completion pass.
        const r = await settleVideoReads(magerie.video, since, pump, yieldHost)
        expect(r.settled).toBe(true)
        expect(magerie.video.pendingReads()).toBe(0)
        expect(magerie.video.readsDone() - since).toBeGreaterThanOrEqual(1)
    })
})
