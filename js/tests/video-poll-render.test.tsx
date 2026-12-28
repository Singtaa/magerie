// A playing video's status poll re-renders only what shows the time (#1056).
//
// The Monitor polls its session every 200 ms while it plays. Each poll set a
// fresh status in the Monitor's state, so the whole Monitor body re-rendered,
// and the transport it publishes set the Timeline's playhead state, so the
// whole Timeline re-rendered too: 31-41 ms of main thread per poll on the Hero
// board (Mac), a hitch every 200 ms while recording the composite under
// global Play. The time now lives in a LiveValue (node-graph/video/
// liveValue.ts) that only the leaves showing it follow: the scrub slider and
// timecode, the audio playhead, the gizmo, the Timeline's playhead line. The
// bodies re-render on play, pause and a new duration, and the Timeline also
// while it shows values at the playhead: the Inspector open on a selected
// clip, or a keyed clip's gizmo. A clip merely selected (a click on the
// Monitor picks one) does not count: on the Hero board that was the case,
// and the Timeline's body re-render was 8-13 ms of every poll.
//
// Each body counts its renders in an off-screen probe; the pause / the open
// Inspector at the end of each test is the probe's liveness gate.

import React from "react"
import { describe, test, expect, mountWithProviders, mountTestHarness, flushAll, getText, getRect, click, settle, elementExists } from "./framework"
import { PlaybackStore, type PlaybackSnapshot, createEmptyPlaybackSnapshot } from "../src/pipeline"
import { VideoMonitorNode } from "../src/node-graph/video/VideoMonitorNode"
import type { Graph, GraphNode } from "../src/node-graph/types"
import { ContextMenuProvider, View } from "../src/components"
import { NodeGraphWithProviders } from "./node-graph-utils"

const STUB_DESC = JSON.stringify({
    schemaVersion: 2, width: 640, height: 360, fps: 30, duration: 10,
    tracks: [{ clips: [{ sourceRef: { path: "c.mp4", guid: "c", hasAudio: false }, timelineStart: 0, duration: 10, sourceIn: 0, speed: 1, audioEnabled: false }] }],
})

interface PlayingVideo { time: number; playing: boolean; polls: number; restore(): void }

/** A scripted engine that plays: each status read while playing is 0.2 s on. */
function playingVideo(): PlayingVideo {
    const v = magerie.video as unknown as Record<string, unknown>
    const saved = { ...v }
    const fake: PlayingVideo = { time: 0, playing: true, polls: 0, restore: () => { Object.assign(v, saved) } }
    v.isAvailable = () => true
    v.createSession = () => "sess1"
    v.setDescriptor = () => {}
    v.destroySession = () => {}
    v.getStatus = () => {
        if (fake.playing) { fake.polls++; fake.time += 0.2 }
        return { textureId: "tex1", time: fake.time, duration: 10, playing: fake.playing, composeCount: 1, width: 64, height: 36 }
    }
    v.seek = () => {}
    v.seekAndPlay = () => { fake.playing = true }
    v.play = () => { fake.playing = true }
    v.pause = () => { fake.playing = false }
    v.setSessionVolume = () => {}
    v.setLooping = () => {}
    return fake
}

function monitorNode(): GraphNode {
    return {
        id: "vm1", type: "videoMonitor", x: 60, y: 60, width: 360, height: 240, label: "Monitor",
        inputs: [{ id: "vm1-in-video", name: "Video", type: "video" }],
        outputs: [{ id: "vm1-out-video", name: "Video", type: "video" }], params: {},
    } as unknown as GraphNode
}

/** One status poll's worth of time, and the renders it causes. */
function step(): void {
    magerie.advanceTime(200)
    flushAll()
}

const count = (testID: string) => Number(getText(testID))

describe("a playing video's status poll re-renders only what shows the time", () => {
    test("Monitor: the timecode and slider move, the body does not re-render; a pause does", () => {
        const fake = playingVideo()
        try {
            const store = new PlaybackStore()
            const snap: PlaybackSnapshot = { ...createEmptyPlaybackSnapshot(), nodeVideoOutputs: new Map([["vm1", STUB_DESC]]) }
            store.update(snap)
            mountWithProviders(
                <VideoMonitorNode node={monitorNode()} getScale={() => 1} isSelected playbackStore={store}
                    chrome={{ onSelect: () => {}, onMove: () => {} }} />,
            )
            flushAll()
            step()
            const renders = count("video-monitor-debug-renders-vm1")
            const polls = fake.polls
            const timecode = getText("video-time-vm1")
            for (let i = 0; i < 5; i++) step()
            // Liveness: the poll ran and the timecode followed it.
            expect(fake.polls - polls).toBeGreaterThan(3)
            expect(getText("video-time-vm1")).not.toBe(timecode)
            expect(`body renders over ${fake.polls - polls > 3 ? "4+" : fake.polls - polls} polls: ${count("video-monitor-debug-renders-vm1") - renders}`)
                .toBe("body renders over 4+ polls: 0")
            // A pause is a change the body shows (the play icon): it renders.
            click("video-play-vm1")
            flushAll()
            expect(count("video-monitor-debug-renders-vm1")).toBeGreaterThan(renders)
        } finally {
            mountTestHarness(<View />)
            fake.restore()
        }
    })

    test("Timeline: a playing Monitor moves the playhead line, not the body, with a clip selected too; with the Inspector open or a keyed clip the body follows", async () => {
        magerie.setWindowSize(1400, 1200)
        const store = new PlaybackStore()
        const graph: Graph = {
            nodes: [
                {
                    id: "vt1", type: "videoTimeline", x: 60, y: 60, width: 500, height: 260, label: "Video Timeline",
                    inputs: [{ id: "vt1-in-video-1", name: "Video 1", type: "video" as const }],
                    outputs: [{ id: "vt1-out-video", name: "Video", type: "video" as const }],
                    params: {
                        width: 1280, height: 720, fps: 30,
                        tracks: [{ clips: [
                            { id: "c1", sourceGuid: "gA", timelineStart: 0, duration: 5, sourceIn: 0, speed: 1 },
                            { id: "c2", sourceGuid: "gA", timelineStart: 5, duration: 5, sourceIn: 0, speed: 1, transformKeys: [
                                { t: 0, x: 0, y: 0, scale: 1, rotation: 0, opacity: 1 },
                                { t: 5, x: 0.5, y: 0, scale: 1, rotation: 0, opacity: 1 },
                            ] },
                        ] }],
                    },
                },
                {
                    id: "vm1", type: "videoMonitor", x: 800, y: 60, width: 320, height: 180, label: "Monitor",
                    inputs: [{ id: "vm1-in-video", name: "Video", type: "video" as const }],
                    outputs: [{ id: "vm1-out-video", name: "Video", type: "video" as const }],
                    params: { loop: false },
                },
            ],
            connections: [
                { id: "c-vt-vm", fromNodeId: "vt1", fromPortId: "vt1-out-video", toNodeId: "vm1", toPortId: "vm1-in-video" },
            ],
        }
        mountTestHarness(<ContextMenuProvider><NodeGraphWithProviders initialGraph={graph} playbackStore={store} /></ContextMenuProvider>)
        await settle("clips c1 and c2 laid out", () => getRect("timeline-clip-c1").width > 0 && getRect("timeline-clip-c2").width > 0)
        // The Monitor's transport, scripted: it plays, and each publish is a poll.
        let status = { time: 0, duration: 10, playing: true }
        store.registerVideoTransport("vm1", { seek: () => {}, play: () => {}, pause: () => {}, getStatus: () => status })
        const poll = () => {
            status = { ...status, time: status.time + 0.2 }
            store.publishVideoTransport()
            flushAll()
        }
        poll()
        const renders = count("timeline-debug-renders-vt1")
        const lineX = getRect("timeline-playhead-vt1").x
        for (let i = 0; i < 5; i++) poll()
        // Liveness: the playhead followed, on screen too.
        expect(getText("timeline-debug-playhead-vt1")).toBe("1.20")
        expect(getRect("timeline-playhead-vt1").x).toBeGreaterThan(lineX)
        expect(`body renders over 5 polls: ${count("timeline-debug-renders-vt1") - renders}`).toBe("body renders over 5 polls: 0")

        // A clip selected (as a click on the Monitor picks one): still only the line.
        click("timeline-clip-c1")
        flushAll()
        expect(getText("timeline-debug-selected-vt1")).toBe("c1")
        const selectedRenders = count("timeline-debug-renders-vt1")
        for (let i = 0; i < 3; i++) poll()
        expect(`with a clip selected, body renders over 3 polls: ${count("timeline-debug-renders-vt1") - selectedRenders}`)
            .toBe("with a clip selected, body renders over 3 polls: 0")
        // The Inspector shows the clip at the playhead: now the body follows.
        click("timeline-inspector-badge-vt1")
        flushAll()
        expect(elementExists("timeline-inspector-vt1")).toBe(true)
        const inspectorRenders = count("timeline-debug-renders-vt1")
        for (let i = 0; i < 3; i++) poll()
        expect(count("timeline-debug-renders-vt1") - inspectorRenders).toBeGreaterThan(2)
        // A keyed clip's transform at the playhead drives the Monitor gizmo: it
        // follows with the Inspector closed too.
        click("timeline-inspector-badge-vt1")
        click("timeline-clip-c2")
        flushAll()
        expect(elementExists("timeline-inspector-vt1")).toBe(false)
        expect(getText("timeline-debug-selected-vt1")).toBe("c2")
        const keyedRenders = count("timeline-debug-renders-vt1")
        for (let i = 0; i < 3; i++) poll()
        expect(count("timeline-debug-renders-vt1") - keyedRenders).toBeGreaterThan(2)
    })
})
