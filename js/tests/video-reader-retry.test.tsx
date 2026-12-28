// A frame reader that fails is made again (#1476).
//
// A Mac session reads its composed frames with an AVAssetReader. When the
// system fails one (seen under memory pressure, 21 Dec 2026), it answers as a
// reader that read its range out does, with no sample, and the session took it
// for that: a paused one held, a playing one was done, nothing asked for the
// frame again and the preview stayed blank. Now the reader is made again where
// it stood, three tries in all; a reader that fails every one stops there,
// the session says why (status.frameFailure) and the node shows it.
//
// `_failSessionReadsForTests(n)` fails the next n reads (-1: every one).
// Frames are named by their pixels (test-helpers/bandClip).

import React from "react"
import {
    describe, test, expect, skip, settle, missing, advanceFrames, wallSleep, flushAll,
    mountWithProviders, mountTestHarness, expectElement, elementExists, getText, auditLayout, repoPath,
} from "./framework"
import { View } from "../src/components"
import { FrameFailureNote } from "../src/node-graph/video/FrameFailureNote"
import { VideoMonitorNode } from "../src/node-graph/video/VideoMonitorNode"
import { PlaybackStore, createEmptyPlaybackSnapshot } from "../src/pipeline"
import type { GraphNode } from "../src/node-graph/types"
import { bandClip, bandDescriptor, bandFrameIn, bandScrubFrame } from "./test-helpers"

/** The engine's tries for one frame (kReadTries, AppleOwnedVideoFeed.mm). */
const TRIES = 3
const T = 0.52
/** Longer than the engine's waits between its tries, 100 and 400 ms. */
const PAST_THE_TRIES_MS = 900

const canFail = () => magerie.video.capabilities().playback && magerie.video._failSessionReadsForTests(0)
const composed = (sid: string) => magerie.video.getStatus(sid)?.composeCount ?? 0
const failure = (sid: string) => magerie.video.getStatus(sid)?.frameFailure ?? ""
const opened = (sid: string) => magerie.video._clockDiagForTests(sid)?.readersOpened ?? -1
const shown = (sid: string) => bandFrameIn(magerie.video.getStatus(sid)?.textureId ?? "")

/** Let `ms` of real time pass with the engine ticking. */
async function run(ms: number): Promise<void> {
    const end = Date.now() + ms
    while (Date.now() < end) { advanceFrames(1); await wallSleep(8) }
}

/** A paused session with its opening frame up and its reader at rest. */
async function restingSession(desc: string): Promise<string> {
    const sid = magerie.video.createSession(desc)
    await settle("the opening frame", () => composed(sid) >= 1 && !magerie.video.getStatus(sid)?.reading, { budgetMs: 10000 })
    return sid
}

describe("Video: a frame reader that fails is made again (#1476)", () => {
    test("one failure: the frame a seek asked for still composes", { timeout: 30000 }, async () => {
        if (!canFail()) return skip(missing("read-failure"))
        const desc = bandDescriptor(await bandClip())
        const want = await bandScrubFrame(desc, T)
        const sid = await restingSession(desc)
        try {
            const before = { composed: composed(sid), opened: opened(sid) }
            magerie.video._failSessionReadsForTests(1)
            magerie.video.seek(sid, T)
            await settle("the frame after a failed reader", () => composed(sid) > before.composed, { budgetMs: 5000 })
            expect(shown(sid)).toBe(want)
            // Liveness: a reader did fail, so the frame is a second one's.
            expect(opened(sid) - before.opened).toBe(2)
            expect(failure(sid)).toBe("")
        } finally {
            magerie.video._failSessionReadsForTests(0)
            magerie.video.destroySession(sid)
        }
    })

    test("one failure as the session opens: its first frame still composes", { timeout: 30000 }, async () => {
        if (!canFail()) return skip(missing("read-failure"))
        const desc = bandDescriptor(await bandClip())
        const want = await bandScrubFrame(desc, 0)
        magerie.video._failSessionReadsForTests(1)
        const sid = magerie.video.createSession(desc)
        try {
            await settle("the first frame", () => composed(sid) >= 1, { budgetMs: 5000 })
            expect(shown(sid)).toBe(want)
            expect(opened(sid)).toBe(2)
        } finally {
            magerie.video._failSessionReadsForTests(0)
            magerie.video.destroySession(sid)
        }
    })

    test("every read fails: three tries, no loop, the session says why, and the next seek reads again", { timeout: 30000 }, async () => {
        if (!canFail()) return skip(missing("read-failure"))
        const desc = bandDescriptor(await bandClip())
        const want = await bandScrubFrame(desc, T)
        const sid = await restingSession(desc)
        try {
            const before = { composed: composed(sid), opened: opened(sid) }
            magerie.video._failSessionReadsForTests(-1)
            magerie.video.seek(sid, T)
            await settle("the session says why", () => failure(sid) !== "", { budgetMs: 5000 })
            expect(failure(sid)).toContain("could not be read")
            await run(PAST_THE_TRIES_MS)
            expect(opened(sid) - before.opened).toBe(TRIES)
            expect(composed(sid)).toBe(before.composed)
            expect(magerie.video.getStatus(sid)?.reading).toBeUndefined()

            magerie.video._failSessionReadsForTests(0)
            magerie.video.seek(sid, T)
            await settle("the frame, asked for again", () => composed(sid) > before.composed, { budgetMs: 5000 })
            expect(shown(sid)).toBe(want)
            expect(failure(sid)).toBe("")
        } finally {
            magerie.video._failSessionReadsForTests(0)
            magerie.video.destroySession(sid)
        }
    })

    test("a looping play whose reads all fail stops trying too, and a pause reads the frame again", { timeout: 30000 }, async () => {
        if (!canFail()) return skip(missing("read-failure"))
        const sid = await restingSession(bandDescriptor(await bandClip()))
        try {
            magerie.video.setLooping(sid, true)
            magerie.video.play(sid)
            await settle("the play moves", () => (magerie.video.getStatus(sid)?.time ?? 0) > 0.2, { budgetMs: 5000 })
            const before = opened(sid)
            magerie.video._failSessionReadsForTests(-1)
            await settle("the session says why", () => failure(sid) !== "", { budgetMs: 8000 })
            await run(PAST_THE_TRIES_MS)
            // The reader open when the failures began fails first: two more.
            // At a wrap a pass opens its own, so it can be three.
            const tries = opened(sid) - before
            expect(tries >= TRIES - 1 && tries <= TRIES ? "stopped" : `${tries} readers opened`).toBe("stopped")

            magerie.video._failSessionReadsForTests(0)
            const frames = composed(sid)
            magerie.video.pause(sid)
            await settle("the paused frame", () => composed(sid) > frames, { budgetMs: 5000 })
            expect(failure(sid)).toBe("")
        } finally {
            magerie.video._failSessionReadsForTests(0)
            magerie.video.destroySession(sid)
        }
    })

    test("a paused session with nothing left to read says so, so no idle board keeps polling", { timeout: 30000 }, async () => {
        if (!canFail()) return skip(missing("read-failure"))
        const clip = await bandClip()
        const film = JSON.parse(bandDescriptor(clip)) as { duration: number }
        const tone = { path: repoPath("js/tests/fixtures/video/tiny-tone.m4a"), guid: "g-reader-rest-tone" }
        const cases: Array<[string, string, number | null, boolean]> = [
            ["at rest", bandDescriptor(clip), null, true],
            ["at the very end", bandDescriptor(clip), film.duration, true],
            ["no picture, only sound", JSON.stringify({
                width: 160, height: 48, fps: 10, duration: 2,
                tracks: [{ kind: "audio", clips: [{ kind: "audio", sourceRef: tone, timelineStart: 0, duration: 2, sourceIn: 0, speed: 1 }] }],
            }), null, false],
            ["its file is gone", bandDescriptor(`${clip}.gone.mp4`), null, false],
            ["no clips", JSON.stringify({ width: 160, height: 48, fps: 10, duration: 2, tracks: [{ clips: [] }] }), null, false],
        ]
        const got: string[] = []
        for (const [name, desc, seekTo, hasFrame] of cases) {
            const sid = magerie.video.createSession(desc)
            try {
                if (seekTo !== null) {
                    await settle(`${name}: the opening frame`, () => composed(sid) >= 1, { budgetMs: 10000 })
                    const n = composed(sid)
                    magerie.video.seek(sid, seekTo)
                    await settle(`${name}: its frame`, () => composed(sid) > n, { budgetMs: 10000 })
                } else if (hasFrame) {
                    await settle(`${name}: the opening frame`, () => composed(sid) >= 1, { budgetMs: 10000 })
                }
                await run(400)
                got.push(`${name}: ${magerie.video.getStatus(sid)?.reading ? "STILL READING" : "at rest"}`)
            } finally {
                magerie.video.destroySession(sid)
            }
        }
        expect(got).toEqual(cases.map(([name]) => `${name}: at rest`))
    })

    test("the note reads over a white frame, the worst ground a video gives it", () => {
        mountWithProviders(
            // eslint-disable-next-line magerie/no-raw-hex-colors -- a white video frame
            <View style={{ width: 360, height: 240, backgroundColor: "#ffffff" }}>
                <FrameFailureNote nodeId="n" failure="the video frame at 0.52 s could not be read" />
            </View>,
        )
        flushAll()
        expectElement("video-frame-failure-n").toBeVisible()
        expectElement("video-frame-failure-text-n").toMeetWCAG("AA")
        mountTestHarness(null)
    })

    test("a Monitor says that the frame could not be read, until one lands", { timeout: 30000 }, async () => {
        if (!canFail()) return skip(missing("read-failure"))
        const desc = bandDescriptor(await bandClip())
        const store = new PlaybackStore()
        store.update({ ...createEmptyPlaybackSnapshot(), nodeVideoOutputs: new Map([["vm1", desc]]) })
        const node = {
            id: "vm1", type: "videoMonitor", x: 60, y: 60, width: 360, height: 240, label: "Monitor",
            inputs: [{ id: "vm1-in-video", name: "Video", type: "video" }],
            outputs: [{ id: "vm1-out-video", name: "Video", type: "video" }],
            params: {},
        } as unknown as GraphNode
        const NOTE = "video-frame-failure-vm1"
        try {
            magerie.video._failSessionReadsForTests(-1)
            mountWithProviders(
                <View testID="root" style={{ width: 480, height: 360 }}>
                    <VideoMonitorNode
                        node={node} getScale={() => 1} isSelected={false} playbackStore={store}
                        chrome={{ onSelect: () => {}, onMove: () => {} }} onParamChange={() => {}}
                    />
                </View>,
            )
            flushAll()
            await settle("the note", () => { flushAll(); return elementExists(NOTE) }, { budgetMs: 8000 })
            expect(getText("video-frame-failure-text-vm1")).toBe("Frame could not be read")
            expectElement(NOTE).toBeVisible()
            expectElement(NOTE).toBeInsideOf("node-vm1")
            expect(auditLayout("root").filter(i => i.severity === "error")).toHaveLength(0)
            expect(store.getVideoTransport("vm1")?.getStatus()?.frameFailure ?? "").toContain("could not be read")

            magerie.video._failSessionReadsForTests(0)
            store.getVideoTransport("vm1")!.seek(T)
            await settle("the note goes", () => { flushAll(); return !elementExists(NOTE) }, { budgetMs: 8000 })
            await settle("the frame is up", () => !!store.getVideoTransport("vm1")?.getStatus() && elementExists("video-monitor-image-vm1"), { budgetMs: 5000 })
        } finally {
            magerie.video._failSessionReadsForTests(0)
            mountTestHarness(null)
        }
    })
})
