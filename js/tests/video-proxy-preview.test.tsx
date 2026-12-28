// Video Proxy in-place preview (#560 P2)
//
// Bin-preview contract: a Video Proxy plays its own clip in place, WITHOUT a
// Video Monitor. The session is LAZY (the perf contract: idle proxies cost
// zero - no createSession until the play press) and torn down on stop /
// unmount via the shared useVideoPlaybackSession descriptor gate. Any number
// play at once: a selection elsewhere ends none.
// The preview plays the node's OWN pipeline descriptor, so Optimize-on
// previews decode the proxy file with no descriptor assembly in the UI.
//
// Two suites: a stubbed one that counts the native calls (runs everywhere),
// and a real-engine one (capability-gated) that drives an actual session from
// the tiny.mp4 fixture and asserts the visible contract.

import React, { useState } from "react"
import { skip, describe, test, expect, mountWithProviders, flushAll, click, hover, elementExists, auditLayout, settle, getText, repoPath, missing } from "./framework"
import { PlaybackStore, type PlaybackSnapshot, createEmptyPlaybackSnapshot } from "../src/pipeline"
import { VideoProxyNode } from "../src/node-graph/video/VideoProxyNode"
import { View, Text, Pressable } from "../src/components"
import { makeSingleClipDescriptor, type VideoSourceInfo, type VideoProxyParams } from "../src/video"
import type { GraphNode } from "../src/node-graph/types"

function fixturePath(): string {
    return repoPath("js/tests/fixtures/video/tiny.mp4")
}

const FIXTURE_INFO: VideoSourceInfo = {
    duration: 2, fps: 8, width: 64, height: 36, rotation: 0, hasAudio: false, codec: "avc1",
}

function proxyParams(sourcePath: string): VideoProxyParams {
    return {
        sourcePath, sourceGuid: "guid-1",
        proxyKey: "", proxyRef: "", proxyEnabled: true, proxyHeight: 540,
        ...FIXTURE_INFO,
    }
}

function proxyNode(sourcePath: string): GraphNode {
    return {
        id: "vp1", type: "videoProxy", x: 40, y: 40, width: 240, height: 135, label: "Video Proxy",
        inputs: [],
        outputs: [{ id: "vp1-out-video", name: "Video", type: "video" }],
        params: proxyParams(sourcePath) as unknown as Record<string, unknown>,
    } as unknown as GraphNode
}

function descriptorFor(sourcePath: string): string {
    return JSON.stringify(makeSingleClipDescriptor({ path: sourcePath, guid: "guid-1" }, FIXTURE_INFO))
}

function seededStore(desc: string | undefined): PlaybackStore {
    const store = new PlaybackStore()
    const snap: PlaybackSnapshot = {
        ...createEmptyPlaybackSnapshot(),
        nodeVideoOutputs: new Map(desc ? [["vp1", desc]] : []),
    }
    store.update(snap)
    return store
}

// Stub harness (call counting)

// Unmount the PREVIOUS test's tree BEFORE installing the video stub: a prior
// suite's live monitor/preview session destroys itself during our next mount,
// and with the stub already installed that stray destroySession would count
// into our tally (order-dependent flake seen against
// video-monitor-select-manipulate in full runs).
function isolate(): void {
    mountWithProviders(<View />)
    flushAll()
}

interface VideoCalls {
    created: number
    destroyed: number
    played: number
    looping: boolean | null
    paused?: number
    desc?: string
}

function stubVideo(calls: VideoCalls): () => void {
    const v = magerie.video as unknown as Record<string, unknown>
    const saved = { ...v }
    v.isAvailable = () => true
    v.createSession = (d: string) => { calls.created++; calls.desc = d; return "sess1" }
    v.setDescriptor = (_s: string, d: string) => { calls.desc = d }
    v.destroySession = () => { calls.destroyed++ }
    v.getStatus = () => ({ textureId: "tex1", time: 0, duration: 2, playing: calls.played > 0 })
    v.play = () => { calls.played++ }
    v.setLooping = (_s: string, on: boolean) => { calls.looping = on }
    calls.paused = 0
    v.pause = () => { calls.paused = (calls.paused ?? 0) + 1 }
    v.seek = () => {}; v.setSessionVolume = () => {}
    // Poster path: never resolve, so these tests exercise the preview alone.
    v.thumbnail = () => {}
    return () => { Object.assign(v, saved) }
}

type ProxyProps = Partial<React.ComponentProps<typeof VideoProxyNode>>
function mountProxy(store: PlaybackStore, sourcePath: string, extra?: ProxyProps) {
    mountWithProviders(
        <VideoProxyNode
            node={proxyNode(sourcePath)} getScale={() => 1} isSelected
            playbackStore={store}
            chrome={{ onSelect: () => {}, onMove: () => {} }} onParamChange={() => {}}
            {...extra}
        />
    )
    flushAll()
}

// Deselect harness: play selects the node; the selection leaving it is not a stop.
function DeselectHarness({ store, sourcePath }: { store: PlaybackStore; sourcePath: string }) {
    const [selected, setSelected] = useState(true)
    return (
        <View style={{ width: 800, height: 600 }}>
            <VideoProxyNode
                node={proxyNode(sourcePath)} getScale={() => 1} isSelected={selected}
                playbackStore={store}
                chrome={{ onSelect: () => setSelected(true), onMove: () => {} }} onParamChange={() => {}}
            />
            <Pressable testID="deselect-btn" onPress={() => setSelected(false)}
                style={{ position: "absolute", left: 500, top: 10, width: 60, height: 24 }}>
                <Text>deselect</Text>
            </Pressable>
        </View>
    )
}

/** Two videos and the board's one selection between them. */
function TwoFilms({ store }: { store: PlaybackStore }) {
    const [selected, setSelected] = useState("")
    return (
        <View style={{ width: 800, height: 600 }}>
            {["vp1", "vp2"].map((id, i) => (
                <VideoProxyNode
                    key={id}
                    node={{ ...proxyNode(fixturePath()), id, x: 40 + i * 300 }} getScale={() => 1} isSelected={selected === id}
                    playbackStore={store}
                    chrome={{ onSelect: setSelected, onMove: () => {} }} onParamChange={() => {}}
                />
            ))}
            <Pressable testID="deselect-btn" onPress={() => setSelected("")}
                style={{ position: "absolute", left: 40, top: 400, width: 60, height: 24 }}>
                <Text>deselect</Text>
            </Pressable>
        </View>
    )
}

describe("Video Proxy preview - lifecycle (stubbed engine)", () => {
    // Voice Notes reads the frame a playing video shows when the person
    // says "this" at it: the store maps the node to its
    // live session, apart from the Monitors' transports.
    test("while it plays, the store answers the node's time, fps and frame; stopped, nothing; never a Monitor transport", () => {
        const calls: VideoCalls = { created: 0, destroyed: 0, played: 0, looping: null }
        isolate()
        const restore = stubVideo(calls)
        const v = magerie.video as unknown as Record<string, unknown>
        v.getStatus = () => ({ textureId: "tex1", time: 1.3, duration: 2, playing: true })
        try {
            const store = seededStore(descriptorFor(fixturePath()))
            mountProxy(store, fixturePath())
            expect(store.videoPlaybackAt("vp1")).toBe(null)
            click("video-preview-play-vp1")
            flushAll()
            // 1.3 s at the fixture's 8 fps: frame 10.
            expect(store.videoPlaybackAt("vp1")).toEqual({ time: 1.3, duration: 2, playing: true, fps: 8, frame: 10 })
            expect(store.getVideoTransportIds()).toEqual([])
            hover("node-vp1")
            flushAll()
            click("video-preview-play-vp1")
            flushAll()
            expect(store.videoPlaybackAt("vp1")).toBe(null)
        } finally {
            restore()
        }
    })

    test("LAZY session: nothing created at mount; play creates + starts a looping session from the node's own descriptor; stop destroys it", () => {
        const calls: VideoCalls = { created: 0, destroyed: 0, played: 0, looping: null }
        isolate()
        const restore = stubVideo(calls)
        try {
            const desc = descriptorFor(fixturePath())
            mountProxy(seededStore(desc), fixturePath())
            // Liveness: preview is possible (button mounted) yet NO session
            // exists - the idle-proxies-cost-zero contract.
            expect(elementExists("video-preview-play-vp1")).toBe(true)
            expect(calls.created).toBe(0)
            expect(getText("video-preview-state-vp1")).toBe("idle")

            click("video-preview-play-vp1")
            flushAll()
            expect(calls.created).toBe(1)
            expect(calls.desc).toBe(desc)          // verbatim pipeline output (proxyPath rides along)
            expect(calls.looping).toBe(true)       // bin preview loops natively
            expect(calls.played).toBeGreaterThan(0)
            expect(getText("video-preview-state-vp1")).toBe("previewing")
            expect(elementExists("video-preview-image-vp1")).toBe(true)
            expect(elementExists("video-preview-bar-vp1")).toBe(true)

            // While previewing the Stop affordance is hover-revealed
            // (unobstructed viewing): hover the body first, then click.
            hover("node-vp1")
            flushAll()
            click("video-preview-play-vp1")        // same affordance = Stop
            flushAll()
            expect(calls.destroyed).toBe(1)
            expect(getText("video-preview-state-vp1")).toBe("idle")
            expect(elementExists("video-preview-image-vp1")).toBe(false)
        } finally { restore() }
    })

    test("deselecting the node leaves it playing: same session, no pause; its own button, on hover, stops it", () => {
        const calls: VideoCalls = { created: 0, destroyed: 0, played: 0, looping: null }
        isolate()
        const restore = stubVideo(calls)
        try {
            mountWithProviders(<DeselectHarness store={seededStore(descriptorFor(fixturePath()))} sourcePath={fixturePath()} />)
            flushAll()
            click("video-preview-play-vp1")
            flushAll()
            expect(calls.created).toBe(1)          // liveness: the preview WAS running
            expect(getText("video-preview-state-vp1")).toBe("previewing")

            click("deselect-btn")
            flushAll()
            expect(calls.destroyed).toBe(0)
            expect(calls.paused).toBe(0)
            expect(calls.created).toBe(1)
            expect(getText("video-preview-state-vp1")).toBe("previewing")

            hover("node-vp1")
            flushAll()
            click("video-preview-play-vp1")
            flushAll()
            expect(calls.destroyed).toBe(1)
            expect(getText("video-preview-state-vp1")).toBe("idle")
        } finally { restore() }
    })

    test("a playing node that leaves the board takes its session with it", () => {
        const calls: VideoCalls = { created: 0, destroyed: 0, played: 0, looping: null }
        isolate()
        const restore = stubVideo(calls)
        try {
            mountProxy(seededStore(descriptorFor(fixturePath())), fixturePath(), { isSelected: false })
            hover("node-vp1")
            flushAll()
            click("video-preview-play-vp1")
            flushAll()
            expect(getText("video-preview-state-vp1")).toBe("previewing")
            mountWithProviders(<View />)
            flushAll()
            expect(calls.destroyed).toBe(1)
        } finally { restore() }
    })

    test("missing file keeps the Relink state clean: no play affordance at all", () => {
        const calls: VideoCalls = { created: 0, destroyed: 0, played: 0, looping: null }
        isolate()
        const restore = stubVideo(calls)
        try {
            const missing = "/definitely/not/here.mp4"
            // Descriptor present + engine available, so the ONLY reason the
            // affordance can be absent is the missing file.
            mountProxy(seededStore(descriptorFor(missing)), missing)
            expect(elementExists("video-missing-vp1")).toBe(true)   // liveness: missing state rendered
            expect(elementExists("video-relink-vp1")).toBe(true)
            expect(elementExists("video-preview-play-vp1")).toBe(false)
            expect(getText("video-preview-state-vp1")).toBe("idle")
        } finally { restore() }
    })

    test("no descriptor (pipeline not run / no store) -> no play affordance", () => {
        const calls: VideoCalls = { created: 0, destroyed: 0, played: 0, looping: null }
        isolate()
        const restore = stubVideo(calls)
        try {
            mountProxy(seededStore(undefined), fixturePath())
            // Liveness: the node body rendered with an existing file...
            expect(elementExists("video-preview-state-vp1")).toBe(true)
            expect(elementExists("video-missing-vp1")).toBe(false)
            // ...and only the absent descriptor withholds the affordance.
            expect(elementExists("video-preview-play-vp1")).toBe(false)
        } finally { restore() }
    })
})

// Real engine (capability-gated)

describe("Video Proxy preview - real session (tiny.mp4)", () => {
    test("play swaps the poster for live frames + scrub bar; stop restores the poster", async () => {
        if (!magerie.video.capabilities().playback) return skip(missing("video-playback"))
        mountProxy(seededStore(descriptorFor(fixturePath())), fixturePath())
        // Poster arrives async from the real thumbnail decode.
        await settle("elementExists('video-poster-vp1')", () => elementExists("video-poster-vp1"))

        click("video-preview-play-vp1")
        // A real session decodes on its own threads; the texture lands via the
        // 5Hz status poll.
        await settle("getText('video-preview-state-vp1') === 'previewing'", () => getText("video-preview-state-vp1") === "previewing")
        expect(elementExists("video-preview-image-vp1")).toBe(true)
        expect(elementExists("video-poster-vp1")).toBe(false)       // swapped, not stacked
        expect(elementExists("video-preview-bar-vp1")).toBe(true)
        expect(elementExists("video-preview-time-vp1")).toBe(true)
        expect(auditLayout("node-vp1").filter(i => i.severity === "error")).toHaveLength(0)

        hover("node-vp1")   // Stop is hover-revealed while previewing
        flushAll()
        click("video-preview-play-vp1")
        await settle("getText('video-preview-state-vp1') === 'idle'", () => getText("video-preview-state-vp1") === "idle")
        expect(elementExists("video-preview-image-vp1")).toBe(false)
        expect(elementExists("video-preview-bar-vp1")).toBe(false)
        expect(elementExists("video-poster-vp1")).toBe(true)        // poster restored
    })

    // Two takes side by side, compared while both run.
    test("two play at once: each keeps its own time through the other's play, a click on the board and the other's stop", async () => {
        if (!magerie.video.capabilities().playback) return skip(missing("video-playback"))
        const desc = descriptorFor(fixturePath()), store = new PlaybackStore()
        store.update({ ...createEmptyPlaybackSnapshot(), nodeVideoOutputs: new Map([["vp1", desc], ["vp2", desc]]) })
        mountWithProviders(<TwoFilms store={store} />)
        flushAll()
        const state = (id: string) => getText(`video-preview-state-${id}`)
        const now = (id: string) => store.videoPlaybackAt(id)
        const advances = async (id: string) => {
            const from = now(id)!.time
            await settle(`${id} moves on`, () => now(id)?.playing === true && now(id)!.time !== from, { pump: "wall" })
        }
        hover("node-vp1")
        flushAll()
        click("video-preview-play-vp1")
        await settle("the first plays", () => state("vp1") === "previewing", { pump: "wall" })
        hover("node-vp2")
        flushAll()
        click("video-preview-play-vp2")
        await settle("the second plays", () => state("vp2") === "previewing", { pump: "wall" })
        expect(state("vp1")).toBe("previewing")
        await advances("vp1")
        await advances("vp2")

        click("deselect-btn")
        flushAll()
        expect([state("vp1"), state("vp2")]).toEqual(["previewing", "previewing"])
        await advances("vp1")
        await advances("vp2")

        hover("node-vp1")
        flushAll()
        click("video-preview-play-vp1")
        flushAll()
        expect([state("vp1"), state("vp2")]).toEqual(["idle", "previewing"])
        await advances("vp2")
    })
})
