// Video Monitor loop.
//
// The `loop` param existed (default false) but nothing read it: the Monitor
// never handed it to its playback session, and no control set it. The loop
// toggle sits in the transport next to play, writes the param as one undoable
// change, and drives the native auto-loop (setLooping: the engine Tick
// rewinds and resumes at the end, video and audio together, #419 V2i) on the
// LIVE session, so turning it on mid-play needs no session rebuild.

import React, { useState } from "react"
import {
    skip, describe, test, expect, mountWithProviders, flushAll, click, expectElement, auditLayout, repoPath,
    missing, wallSleep,
} from "./framework"
import { PlaybackStore, type PlaybackSnapshot, createEmptyPlaybackSnapshot } from "../src/pipeline"
import { VideoMonitorNode } from "../src/node-graph/video/VideoMonitorNode"
import type { GraphNode } from "../src/node-graph/types"
import { makeSingleClipDescriptor } from "../src/video"
import { documentRoundTripAvailable, roundTripDocument } from "./test-helpers"
import { nodeRegistry } from "../src/nodes"

const STUB_DESC = JSON.stringify({
    schemaVersion: 2, width: 640, height: 360, fps: 30, duration: 2,
    tracks: [{ clips: [{ sourceRef: { path: "c.mp4", guid: "c", hasAudio: false }, timelineStart: 0, duration: 2, sourceIn: 0, speed: 1, audioEnabled: false }] }],
})

function seededStore(desc: string): PlaybackStore {
    const store = new PlaybackStore()
    const snap: PlaybackSnapshot = { ...createEmptyPlaybackSnapshot(), nodeVideoOutputs: new Map([["vm1", desc]]) }
    store.update(snap)
    return store
}

interface Calls { creates: number; looping: Array<{ session: string; loop: boolean }> }

function stubVideo(calls: Calls): () => void {
    const v = magerie.video as unknown as Record<string, unknown>
    const saved = { ...v }
    v.isAvailable = () => true
    v.createSession = () => { calls.creates++; return "sess1" }
    v.setDescriptor = () => {}
    v.destroySession = () => {}
    v.getStatus = () => ({ textureId: "tex1", time: 0, duration: 2, playing: false })
    v.seek = () => {}; v.play = () => {}; v.pause = () => {}; v.setSessionVolume = () => {}
    v.setLooping = (session: string, loop: boolean) => { calls.looping.push({ session, loop }) }
    return () => { Object.assign(v, saved) }
}

function monitorNode(params: Record<string, unknown>): GraphNode {
    return {
        id: "vm1", type: "videoMonitor", x: 60, y: 60, width: 360, height: 240, label: "Monitor",
        inputs: [{ id: "vm1-in-video", name: "Video", type: "video" }],
        outputs: [{ id: "vm1-out-video", name: "Video", type: "video" }], params,
    } as unknown as GraphNode
}

type Commit = { key: string; value: unknown; interim: boolean }

/** The Monitor with its params held the way the board holds them: a commit
 *  re-renders the node with the new value. */
function mountMonitor(store: PlaybackStore, initial: Record<string, unknown>, commits: Commit[] = []): void {
    function Board() {
        const [params, setParams] = useState(initial)
        return (
            <VideoMonitorNode
                node={monitorNode(params)} getScale={() => 1} isSelected
                playbackStore={store}
                chrome={{ onSelect: () => {}, onMove: () => {} }}
                onParamChange={(_id, key, value, phase) => {
                    commits.push({ key, value, interim: phase === "live" })
                    if (phase !== "live") setParams(p => ({ ...p, [key]: value }))
                }}
            />
        )
    }
    mountWithProviders(<Board />)
    flushAll()
}

describe("Video Monitor loop toggle", () => {
    test("the loop toggle sits in the transport next to play and is off by default", () => {
        const calls: Calls = { creates: 0, looping: [] }
        const restore = stubVideo(calls)
        try {
            mountMonitor(seededStore(STUB_DESC), {})
            expectElement("video-monitor-loop-vm1").toBeVisible()
            expectElement("video-monitor-loop-vm1").toBeInsideOf("video-transport-vm1")
            const play = magerie.findElementByTestId("video-play-vm1")!.getScreenRect()
            const loop = magerie.findElementByTestId("video-monitor-loop-vm1")!.getScreenRect()
            expect(loop.x).toBeGreaterThan(play.x + play.width - 1)
            expect(loop.x - (play.x + play.width)).toBeLessThan(16)
            expect(Math.abs((loop.y + loop.height / 2) - (play.y + play.height / 2))).toBeLessThan(2)
            expect(auditLayout("video-transport-vm1").filter(i => i.severity === "error")).toHaveLength(0)
            // Off by default: a fresh session is never told to loop.
            expect(calls.creates).toBe(1)
            expect(calls.looping).toEqual([])
        } finally { restore() }
    })

    test("a click commits loop as one undoable change and loops the live session; a second click stops it", () => {
        const calls: Calls = { creates: 0, looping: [] }
        const restore = stubVideo(calls)
        try {
            const commits: Commit[] = []
            mountMonitor(seededStore(STUB_DESC), {}, commits)
            click("video-monitor-loop-vm1")
            flushAll()
            expect(commits.filter(c => c.key === "loop")).toEqual([{ key: "loop", value: true, interim: false }])
            expect(calls.looping).toEqual([{ session: "sess1", loop: true }])
            click("video-monitor-loop-vm1")
            flushAll()
            expect(commits.filter(c => c.key === "loop").map(c => c.value)).toEqual([true, false])
            expect(calls.looping).toEqual([{ session: "sess1", loop: true }, { session: "sess1", loop: false }])
            // The same session throughout: toggling never rebuilds playback.
            expect(calls.creates).toBe(1)
        } finally { restore() }
    })

    test("a board saved with loop on opens looping", async () => {
        if (!documentRoundTripAvailable()) return skip(missing("document-store", "fs"))
        // Saved and reopened through the real .mage path (openDocumentCore).
        const doc = await roundTripDocument([
            { id: "vm1", type: "videoMonitor", label: "Monitor", params: { loop: true, volume: 1, muted: false } },
        ])
        const node = doc.graph.nodes.find(n => n.id === "vm1")!
        expect((node.params as Record<string, unknown>).loop).toBe(true)

        const calls: Calls = { creates: 0, looping: [] }
        const restore = stubVideo(calls)
        try {
            mountMonitor(seededStore(STUB_DESC), node.params as Record<string, unknown>)
            expect(calls.looping).toEqual([{ session: "sess1", loop: true }])
        } finally { restore() }
    })
})

// The node definition.
describe("Video Monitor loop default", () => {
    test("a new Video Monitor does not loop", () => {
        const def = nodeRegistry.get("videoMonitor")!
        expect((def.getDefaultParams?.() as { loop?: boolean }).loop).toBe(false)
    })
})

// Real playback (the Mac engine), real wall time

function fixturePath(): string {
    return repoPath("js/tests/fixtures/video/tiny-audio.mp4")
}
const INFO = { duration: 2, fps: 8, width: 64, height: 36, rotation: 0, hasAudio: true, codec: "avc1" }
type Frame = { time: number; playing: boolean; at: number }

async function sampleUntil(store: PlaybackStore, done: (f: Frame[]) => boolean, capMs = 10000, stepMs = 30): Promise<Frame[]> {
    const frames: Frame[] = []
    const start = Date.now()
    while (Date.now() - start < capMs) {
        const st = store.getVideoTransport("vm1")?.getStatus()
        if (st) frames.push({ time: st.time, playing: st.playing, at: Date.now() - start })
        if (done(frames)) break
        await wallSleep(stepMs)
    }
    return frames
}

/** Index of the first sample back in the first half after one near the end. */
function wrapIndex(frames: Frame[]): number {
    let nearEnd = false
    for (let i = 0; i < frames.length; i++) {
        if (frames[i].time >= INFO.duration - 0.25) nearEnd = true
        if (nearEnd && frames[i].time < INFO.duration * 0.5) return i
    }
    return -1
}

describe("Video Monitor loop, real playback", () => {
    test("with the toggle on, playback wraps from the end to the start without stopping", async () => {
        if (!magerie.video.isAvailable() || !magerie.gpu) return skip(missing("video", "gpu"))
        const path = fixturePath()
        if (!magerie.fs?.exists(path)) return skip(missing("fs"))
        const store = seededStore(JSON.stringify(makeSingleClipDescriptor({ path, guid: "monitor-loop" }, INFO)))
        mountMonitor(store, {})
        click("video-monitor-loop-vm1")
        flushAll()
        click("video-play-vm1")
        flushAll()
        const frames = await sampleUntil(store, f => { const i = wrapIndex(f); return i >= 0 && f.length > i + 12 })
        const w = wrapIndex(frames)
        expect(w).toBeGreaterThan(0)
        // Around the wrap it never reads as stopped.
        const around = frames.slice(Math.max(0, w - 6), w + 12)
        expect(around.filter(f => !f.playing).map(f => f.at)).toEqual([])
        // And it plays on into the next pass.
        expect(frames[frames.length - 1].time).toBeGreaterThan(frames[w].time)
        // The gapless bar (under one frame lost on the media clock at each
        // wrap) is pinned by the golden path, step 1b, in the real app in a
        // fresh process. It was kept out of here on the AVPlayer path (since
        // removed, #762): in THIS process only the first session that played
        // audio held it, a later one stalled ~210 ms at each item boundary,
        // so a bar here would have depended on shard order. The owned path
        // has no item boundary; a bar here is not measured on it yet.
        store.getVideoTransport("vm1")?.pause()
    })

    test("turning loop off at the loop point stops at the end, never frozen", async () => {
        // The toggle lands while the engine wraps (in a live check
        // 1 run in 5 left the player frozen at 0, reading as playing).
        if (!magerie.video.isAvailable() || !magerie.gpu) return skip(missing("video", "gpu"))
        const path = fixturePath()
        if (!magerie.fs?.exists(path)) return skip(missing("fs"))
        for (let round = 0; round < 4; round++) {
            const store = seededStore(JSON.stringify(makeSingleClipDescriptor({ path, guid: `monitor-loop-off-${round}` }, INFO)))
            mountMonitor(store, { loop: true })
            click("video-play-vm1")
            flushAll()
            // Ride to the wrap, then turn looping off the moment time jumps
            // back: the engine's seek to 0 is still landing.
            const ride = await sampleUntil(store, f => wrapIndex(f) >= 0, 6000, 5)
            // Liveness: the round really played through the end and wrapped,
            // and was still playing when the toggle went in.
            const w = wrapIndex(ride)
            expect(`round ${round}: ${w >= 0 && ride[w].playing ? "wrapped, playing" : `no playing wrap in ${ride.length} samples, last ${JSON.stringify(ride.slice(-3))}`}`)
                .toBe(`round ${round}: wrapped, playing`)
            click("video-monitor-loop-vm1")
            flushAll()
            const tail = await sampleUntil(store, f => f.length > 0 && !f[f.length - 1].playing, 5000)
            const last = tail[tail.length - 1]
            const verdict = `round ${round}: ${last.playing ? "playing" : "stopped"} at ${last.time >= INFO.duration - 0.25 ? "the end" : last.time.toFixed(2)}`
            const ok = `round ${round}: stopped at the end`
            expect(verdict === ok ? verdict : `${verdict} (${tail.length} samples after the toggle, first ${JSON.stringify(tail.slice(0, 4))})`).toBe(ok)
        }
    })

    test("turning loop on or off while it plays never stops it (#761)", async () => {
        // Each toggle swaps the player's queue (the looper's replicas <-> one
        // item). Emptying a playing AVQueuePlayer stopped it, and that stop
        // reached the player asynchronously, AFTER the swap's own play: about
        // one toggle in two left it stopped where it was (the loop-off test
        // above caught it about once in forty rounds, only at the wrap).
        if (!magerie.video.isAvailable() || !magerie.gpu) return skip(missing("video", "gpu"))
        const path = fixturePath()
        if (!magerie.fs?.exists(path)) return skip(missing("fs"))
        const store = seededStore(JSON.stringify(makeSingleClipDescriptor({ path, guid: "monitor-loop-toggles" }, INFO)))
        const commits: Commit[] = []
        mountMonitor(store, { loop: true }, commits)
        click("video-play-vm1")
        flushAll()
        const transport = store.getVideoTransport("vm1")!
        await sampleUntil(store, f => f.length > 0 && f[f.length - 1].playing && f[f.length - 1].time > 0.05)
        const stops: string[] = []
        // Off then on: SetLooping only flips a flag on both engines, so each
        // direction once pins it.
        const TOGGLES = 2
        for (let i = 1; i <= TOGGLES; i++) {
            click("video-monitor-loop-vm1")
            flushAll()
            // The stray stop lands 100-300 ms after the swap. Wall time: a
            // setTimeout sleep can end early (#671).
            await wallSleep(400)
            const st = transport.getStatus()!
            if (st.playing) continue
            // Loop off can legitimately run to the end of the 2 s clip.
            if (st.time >= INFO.duration - 0.25) { transport.seek(0); transport.play(); await wallSleep(100); continue }
            stops.push(`toggle ${i} (loop ${i % 2 === 1 ? "off" : "on"}): stopped at ${st.time.toFixed(3)}`)
            transport.play()
        }
        // Liveness: every toggle reached the node.
        expect(commits.filter(c => c.key === "loop").length).toBe(TOGGLES)
        expect(stops).toEqual([])
        transport.pause()
    })

    test("at the end, a seek then a play plays from the seek's target", async () => {
        // Seek queues its target for the next tick; Play went straight to the
        // player, which at the end of the item stopped at once, and the seek
        // then landed with it stopped. The #761 toggle test above restarts
        // this way after loop off runs to the end, and went red on it once
        // the output device changed the timing (48 kHz speakers, 2026-10-09).
        if (!magerie.video.isAvailable() || !magerie.gpu) return skip(missing("video", "gpu"))
        const path = fixturePath()
        if (!magerie.fs?.exists(path)) return skip(missing("fs"))
        const store = seededStore(JSON.stringify(makeSingleClipDescriptor({ path, guid: "monitor-end-restart" }, INFO)))
        mountMonitor(store, {})
        const transport = store.getVideoTransport("vm1")!
        const verdicts: string[] = []
        for (const target of [0, 0.5, 1]) {
            transport.seek(INFO.duration - 0.2)
            transport.play()
            const end = await sampleUntil(store, f => f.length > 2 && !f[f.length - 1].playing && f[f.length - 1].time >= INFO.duration - 0.05, 3000)
            const ended = end[end.length - 1]
            // Liveness: it really played to the end and stopped there.
            if (!ended || ended.playing || ended.time < INFO.duration - 0.05) { verdicts.push(`to ${target}: never reached the end (${JSON.stringify(end.slice(-2))})`); continue }
            transport.seek(target)
            transport.play()
            const run = await sampleUntil(store, f => f.length > 0 && f[f.length - 1].playing && f[f.length - 1].time > target + 0.1, 1500)
            const last = run[run.length - 1]
            verdicts.push(`to ${target}: ${last.playing && last.time > target + 0.1 && last.time < INFO.duration - 0.05 ? "plays from it" : `${last.playing ? "playing" : "stopped"} at ${last.time.toFixed(3)}`}`)
            transport.pause()
        }
        expect(verdicts.join("; ")).toBe("to 0: plays from it; to 0.5: plays from it; to 1: plays from it")
    })

    test("scrubbing while looping lands where the thumb is and keeps looping", async () => {
        if (!magerie.video.isAvailable() || !magerie.gpu) return skip(missing("video", "gpu"))
        const path = fixturePath()
        if (!magerie.fs?.exists(path)) return skip(missing("fs"))
        const store = seededStore(JSON.stringify(makeSingleClipDescriptor({ path, guid: "monitor-loop-scrub" }, INFO)))
        mountMonitor(store, { loop: true })
        click("video-play-vm1")
        flushAll()
        const transport = store.getVideoTransport("vm1")!
        await sampleUntil(store, f => f.length > 3 && f[f.length - 1].time > 0.3)
        transport.seek(1.5)
        const after = await sampleUntil(store, f => { const i = wrapIndex(f); return i >= 0 && f.length > i + 4 })
        // The seek lands within a few samples (it is coalesced natively).
        expect(after.slice(0, 6).some(f => f.time > 1.3)).toBe(true)
        expect(wrapIndex(after)).toBeGreaterThan(0)
        expect(after[after.length - 1].playing).toBe(true)
        transport.pause()
    })
})

