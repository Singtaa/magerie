// Video Monitor audio-only body (#435)
//
// An audio-only composition (every clip is audio-kind) fed into a Video Monitor
// used to render a black video frame - which reads as "broken" for audio. The
// monitor now swaps the video-texture area for an audio body: a waveform +
// playhead when a single source's peaks have resolved, else an audio-icon
// fallback. Detection is SEMANTIC (clip kind), not raster-size based, so an
// audio-only Timeline also qualifies. Transport / time readout are untouched.

import React from "react"
import { describe, test, expect, mountWithProviders, flushAll, elementExists } from "./framework"
import { PlaybackStore, type PlaybackSnapshot, createEmptyPlaybackSnapshot } from "../src/pipeline"
import { VideoMonitorNode } from "../src/node-graph/video/VideoMonitorNode"
import { _resetAudioPeaksCacheForTests, _seedAudioPeaksForTests } from "../src/video/testing"
import { WAVEFORM_BINS } from "../src/node-graph/videoWaveform"
import type { GraphNode } from "../src/node-graph/types"

const audioClip = (path: string) => ({
    sourceRef: { path, guid: path, hasAudio: true },
    timelineStart: 0, duration: 3, sourceIn: 0, speed: 1, kind: "audio", audioEnabled: true,
})
const videoClip = (path: string) => ({
    sourceRef: { path, guid: path, hasAudio: false },
    timelineStart: 0, duration: 3, sourceIn: 0, speed: 1, kind: "video", audioEnabled: false,
})
const desc = (clips: unknown[]) =>
    JSON.stringify({ schemaVersion: 2, width: 640, height: 360, fps: 30, duration: 3, tracks: [{ clips }] })

const AUDIO_ONE = desc([audioClip("a.mp3")])
const AUDIO_MULTI = desc([audioClip("a.mp3"), audioClip("b.mp3")])
const VIDEO_ONLY = desc([videoClip("v.mp4")])
const MIXED = desc([audioClip("a.mp3"), videoClip("v.mp4")])

function seededStore(descriptor: string): PlaybackStore {
    const store = new PlaybackStore()
    const snap: PlaybackSnapshot = {
        ...createEmptyPlaybackSnapshot(),
        nodeVideoOutputs: new Map([["vm1", descriptor]]),
    }
    store.update(snap)
    return store
}

function stubVideo(): () => void {
    const v = magerie.video as unknown as Record<string, unknown>
    const saved = { ...v }
    v.isAvailable = () => true
    v.createSession = () => "sess1"
    v.setDescriptor = () => {}
    v.destroySession = () => {}
    v.getStatus = () => ({ textureId: "tex1", time: 1.5, duration: 3, playing: false })
    v.seek = () => {}; v.play = () => {}; v.pause = () => {}; v.setSessionVolume = () => {}
    // audioPeaks stays inert; the waveform variant seeds the cache directly.
    v.audioPeaks = () => {}
    return () => { Object.assign(v, saved) }
}

function monitorNode(w = 320, h = 220): GraphNode {
    return {
        id: "vm1", type: "videoMonitor", x: 60, y: 60, width: w, height: h, label: "Monitor",
        inputs: [{ id: "vm1-in-video", name: "Video", type: "video" }],
        outputs: [{ id: "vm1-out-video", name: "Video", type: "video" }], params: {},
    } as unknown as GraphNode
}

function mountMonitor(store: PlaybackStore) {
    mountWithProviders(
        <VideoMonitorNode
            node={monitorNode()} getScale={() => 1} isSelected
            playbackStore={store}
            chrome={{ onSelect: () => {}, onMove: () => {} }} onParamChange={() => {}}
        />
    )
    flushAll()
}

describe("VideoMonitorNode audio-only body (#435)", () => {
    test("audio-only comp: the audio body renders and the video texture does NOT", () => {
        _resetAudioPeaksCacheForTests()
        const restore = stubVideo()
        try {
            mountMonitor(seededStore(AUDIO_ONE))
            expect(elementExists("monitor-audio-body-vm1")).toBe(true)
            expect(elementExists("video-monitor-image-vm1")).toBe(false)   // no black frame
        } finally { restore() }
    })

    test("video-only comp: NO audio body; the video texture renders", () => {
        _resetAudioPeaksCacheForTests()
        const restore = stubVideo()
        try {
            mountMonitor(seededStore(VIDEO_ONLY))
            expect(elementExists("monitor-audio-body-vm1")).toBe(false)
            expect(elementExists("video-monitor-image-vm1")).toBe(true)
        } finally { restore() }
    })

    test("mixed audio+video comp: NO audio body (it is not audio-only)", () => {
        _resetAudioPeaksCacheForTests()
        const restore = stubVideo()
        try {
            mountMonitor(seededStore(MIXED))
            expect(elementExists("monitor-audio-body-vm1")).toBe(false)
            expect(elementExists("video-monitor-image-vm1")).toBe(true)
        } finally { restore() }
    })

    test("multi-source audio: icon fallback (no single path -> no waveform)", () => {
        _resetAudioPeaksCacheForTests()
        // Even with peaks cached for one of the paths, two distinct sources means
        // no single meaningful waveform - fall back to the icon.
        _seedAudioPeaksForTests("a.mp3", WAVEFORM_BINS,[0.2, 0.6, 0.9, 0.4, 0.7])
        const restore = stubVideo()
        try {
            mountMonitor(seededStore(AUDIO_MULTI))
            expect(elementExists("monitor-audio-body-vm1")).toBe(true)
            expect(elementExists("monitor-audio-waveform-vm1")).toBe(false)   // icon fallback
        } finally { restore() }
    })

    test("single-source audio, peaks pending: icon fallback until they resolve", () => {
        _resetAudioPeaksCacheForTests()
        const restore = stubVideo()
        try {
            mountMonitor(seededStore(AUDIO_ONE))
            expect(elementExists("monitor-audio-body-vm1")).toBe(true)
            expect(elementExists("monitor-audio-waveform-vm1")).toBe(false)   // peaks not yet cached
        } finally { restore() }
    })

    test("single-source audio, peaks cached: the waveform variant renders", () => {
        _resetAudioPeaksCacheForTests()
        _seedAudioPeaksForTests("a.mp3", WAVEFORM_BINS,[0.1, 0.5, 0.9, 0.3, 0.8, 0.2, 0.6, 0.4])
        const restore = stubVideo()
        try {
            mountMonitor(seededStore(AUDIO_ONE))
            expect(elementExists("monitor-audio-body-vm1")).toBe(true)
            expect(elementExists("monitor-audio-waveform-vm1")).toBe(true)
        } finally { restore() }
    })
})
